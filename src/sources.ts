import type { SpecFormat } from "./config";
import { getText, mapLimit } from "./http";
import { entriesOf, isObject, isString, type Json, parseJson } from "./json";

/** "code" is what a site's scripts mention: interface text, page paths, models and flags. */
export type Kind = "endpoint" | "page" | "code";
/**
 * `id` is what we compare between runs: "GET /v1/things/{}", a page address, or "TEXT settings.title".
 * `copy` identifies interface text by its words, so text that only moved can be recognised.
 */
export type Item = { id: string; summary?: string; notPublic?: boolean; copy?: string };

const METHODS = new Set(["get", "post", "put", "patch", "delete"]);
const NOT_PUBLIC = /^x-.*(not-?public|internal|private|hidden|unreleased)/i;

/** Parameter names and query flags change without the endpoint changing, so they are left out. */
const endpointId = (method: string, path: string) =>
  `${method.toUpperCase()} ${path.replace(/\?.*$/, "").replace(/\{[^}]*\}/g, "{}").replace(/(.)\/$/, "$1")}`;

/** Bun gives YAML no type. It only builds the kinds of value that JSON has. */
const parseYaml = (text: string) => Bun.YAML.parse(text) as Json;

export function parseSpec(text: string, format: SpecFormat): Item[] {
  const items = new Map<string, Item>();
  if (format === "sdk-api-md") {
    for (const [, method = "", path = ""] of text.matchAll(/title="(get|post|put|patch|delete) ([^"]+)"/g)) {
      const id = endpointId(method, path);
      items.set(id, { id });
    }
  } else {
    const doc = text.trimStart().startsWith("{") ? parseJson(text) : parseYaml(text);
    for (const [path, entry] of entriesOf(isObject(doc) ? doc["paths"] : undefined)) {
      for (const [method, op] of entriesOf(entry)) {
        if (!METHODS.has(method)) continue;
        const id = endpointId(method, path);
        const about = isObject(op) ? [op["summary"], op["description"]] : [];
        const summary = (about.filter(isString).find((s) => s) ?? "")
          .replace(/<[^>]+>/g, "").replace(/\s+/g, " ").trim().slice(0, 160);
        const notPublic = entriesOf(op).some(([k, v]) => NOT_PUBLIC.test(k) && v === true);
        items.set(id, { id, ...(summary && { summary }), ...(notPublic && { notPublic }) });
      }
    }
  }
  if (!items.size) throw new Error("no endpoints found in the file");
  return [...items.values()];
}

const LANGUAGES = new Set(
  "ar bg bn cs da de el es et fa fi fil fr he hi hr hu id it iw ja jp ko kr lt lv ms nb nl no pl pt ro ru sk sl sr sv ta te th tr uk ur vi zh cn tw br mx".split(" "),
);
const isTranslation = (segment: string) => {
  const [lang = "", region] = segment.toLowerCase().split(/[-_]/);
  return region ? /^[a-z]{2}$/.test(lang) && /^([a-z]{2}|hans|hant|419|latn)$/.test(region) && segment.toLowerCase() !== "en-us" : LANGUAGES.has(lang);
};
/** Pages that are announcements themselves, or that say nothing about the product. */
const NOISE = new Set(
  "blog blogs changelog changelogs news newsroom press customers customer-stories case-studies stories careers jobs legal events event webinars authors author tag tags category categories podcast community forum team templates showcase research index".split(" "),
);

export function pageId(url: string): string | null {
  const u = URL.parse(url.trim().replace(/&amp;/g, "&"));
  if (!u) return null;
  const segments = u.pathname.split("/").filter(Boolean);
  if (segments.slice(0, 2).some(isTranslation) || segments.slice(0, 3).some((s) => NOISE.has(s.toLowerCase()))) return null;
  return `${u.origin}${u.pathname.replace(/(.)\/$/, "$1")}`;
}

/** Catches "/de/sitemap.xml" and "/sitemap/pages__de.xml". */
function isTranslatedSitemap(url: string): boolean {
  const segments = (URL.parse(url)?.pathname ?? "").split("/").filter(Boolean);
  const suffix = segments.at(-1)?.match(/__([a-z]{2}(?:-[a-z]+)?)\.xml/i)?.[1];
  return segments.slice(0, 2).some(isTranslation) || (!!suffix && isTranslation(suffix));
}

/** Reads a sitemap and everything it points to. One missing part fails the whole read. */
export async function readSitemap(url: string, depth = 0): Promise<Item[]> {
  const text = await getText(url);
  const locs = [...text.matchAll(/<loc>\s*(?:<!\[CDATA\[)?\s*([^<\]]+?)\s*(?:\]\]>)?\s*<\/loc>/g)].flatMap((m) => m[1] ?? []);
  if (!/<sitemapindex[\s>]/.test(text)) {
    if (!/<urlset[\s>]/.test(text)) throw new Error(`${url}: not a sitemap`);
    const ids = new Set(locs.map(pageId).filter((id) => id !== null));
    return [...ids].map((id) => ({ id }));
  }
  if (depth > 2) throw new Error(`${url}: sitemaps nested too deeply`);
  const children = locs.filter((loc) => !isTranslatedSitemap(loc));
  if (!children.length) throw new Error(`${url}: empty sitemap index`);
  const parts = await mapLimit(children, 6, (child) => readSitemap(child, depth + 1));
  return [...new Map(parts.flat().map((item) => [item.id, item])).values()];
}
