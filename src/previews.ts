import { decode } from "./announcements";
import type { Company } from "./config";
import { type Finding, linksOf } from "./findings";
import { getFile, mapLimit, messageOf, ReadError } from "./http";
import { isString, optional, shape } from "./json";
import type { Store } from "./store";

/** What a page says about itself for others to show beside a link. Pictures are file names in `state/pictures`. */
export type Preview = { title: string; description?: string; picture?: string; icon?: string };
export const isPreview = shape<Preview>({ title: isString, description: optional(isString), picture: optional(isString), icon: optional(isString) });

/** A bulk change can add hundreds of pages at once. The rest wait for the next run. */
const PAGES_PER_RUN = 60;
const PAGES_AT_ONCE = 4;
/** Twice the size they are shown at, for sharp screens. */
const PICTURE_WIDTH = 640;
const ICON_WIDTH = 32;
/** The card shows about three lines. */
const MAX_DESCRIPTION = 300;

/** Two links to different parts of one page share a preview. */
export const pageOf = (link: string) => link.replace(/#.*/, "");

/** Links come from other sites, so an address on this network must never be read and then shown to everyone. */
function isPublic(url: string, trusted: Set<string>): boolean {
  const { protocol, hostname, origin } = new URL(url);
  return trusted.has(origin) || (protocol === "https:" && /\.[a-z][a-z0-9-]*$/i.test(hostname) && !/\.(local|localhost|internal|lan|home|arpa)$/i.test(hostname));
}

type Head = { meta: Map<string, string>; title: string; icons: { href: string; rel: string; type: string }[] };
async function readHead(html: string): Promise<Head> {
  const head: Head = { meta: new Map(), title: "", icons: [] };
  let titles = 0;
  const rewriter = new HTMLRewriter()
    .on("meta", {
      element(tag) {
        const name = (tag.getAttribute("property") ?? tag.getAttribute("name"))?.toLowerCase();
        const content = decode(tag.getAttribute("content") ?? "").replace(/\s+/g, " ").trim();
        if (name && content && !head.meta.has(name)) head.meta.set(name, content);
      },
    })
    // Drawings inside a page can have titles too, so only the first one counts.
    .on("title", { element() { titles++; }, text(part) { if (titles === 1) head.title += part.text; } })
    .on("link[rel][href]", {
      element(tag) {
        const rel = tag.getAttribute("rel")?.toLowerCase() ?? "";
        const href = decode(tag.getAttribute("href") ?? "");
        if (/(^|\s)(icon|apple-touch-icon)(\s|$)/.test(rel)) head.icons.push({ href, rel, type: tag.getAttribute("type") ?? "" });
      },
    });
  await rewriter.transform(new Response(html)).text();
  head.title = decode(head.title).replace(/\s+/g, " ").trim();
  return head;
}

/** Saves a small copy of a picture, so that looking at a preview tells the other site nothing. */
async function copyPicture(store: Store, address: string | undefined, page: string, trusted: Set<string>, width: number): Promise<string | undefined> {
  if (!address || !URL.canParse(address, page)) return undefined;
  const { href } = new URL(address, page);
  if (!isPublic(href, trusted)) return undefined;
  try {
    const { bytes, url } = await getFile(href);
    if (!isPublic(url, trusted)) return undefined;
    return await store.savePicture(await new Bun.Image(bytes).resize(width, width, { fit: "inside", withoutEnlargement: true }).webp({ quality: 80 }).bytes());
  } catch {
    // Some are drawings or formats that cannot be resized. The words are enough.
    return undefined;
  }
}

async function readPreview(store: Store, page: string, trusted: Set<string>): Promise<Preview | null> {
  const { bytes, url } = await getFile(page);
  if (!isPublic(url, trusted)) return null;
  const { meta, title: written, icons } = await readHead(new TextDecoder().decode(bytes));
  const title = meta.get("og:title") ?? written;
  if (!title) return null;
  const description = meta.get("og:description") ?? meta.get("description");
  // Icons for a home screen are always pictures on a solid ground, so they work on light and dark.
  const best = icons.find(({ rel }) => rel.includes("apple-touch-icon")) ?? icons.find(({ href, type }) => type === "image/png" || /\.png(\?|$)/.test(href));
  const [picture, icon] = await Promise.all([
    copyPicture(store, meta.get("og:image") ?? meta.get("twitter:image"), url, trusted, PICTURE_WIDTH),
    copyPicture(store, best?.href, url, trusted, ICON_WIDTH),
  ]);
  return {
    title,
    ...(description && { description: description.length > MAX_DESCRIPTION ? `${description.slice(0, MAX_DESCRIPTION - 1).trimEnd()}\u2026` : description }),
    ...(picture && { picture }),
    ...(icon && { icon }),
  };
}

/** Reads each linked page once. A preview is an extra, so nothing here can stop a run. */
export async function readPreviews(store: Store, companies: Company[], findings: Finding[]) {
  const previews = await store.previews();
  const trusted = new Set(companies.flatMap((c) => [...c.announcements, ...(c.blogs ?? []), ...c.sitemaps]).map((url) => new URL(url).origin));
  const mine = new Set(companies.map((c) => c.id));
  const pages = new Set(findings.filter((f) => mine.has(f.company)).sort((a, b) => b.firstSeen.localeCompare(a.firstSeen)).flatMap(linksOf).map(pageOf));
  const unread = [...pages].filter((page) => !(page in previews) && isPublic(page, trusted)).slice(0, PAGES_PER_RUN);
  if (!unread.length) return;
  await mapLimit(unread, PAGES_AT_ONCE, async (page) => {
    try {
      previews[page] = await readPreview(store, page, trusted);
    } catch (error) {
      // A site that says no is not asked again. One that is down is.
      if (error instanceof ReadError && (error.refused || (error.status && error.status < 500 && error.status !== 429))) previews[page] = null;
      else console.error(`No preview for ${page}: ${messageOf(error)}`);
    }
  });
  await store.savePreviews(previews);
}
