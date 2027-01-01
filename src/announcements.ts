import type { Company } from "./config";
import { getText } from "./http";
import { isNumber, isString, listOf, optional, parseJson, shape } from "./json";

/** `link` is the entry's own address when its source gives one, or else the page it is on. */
export type Entry = { date: string; text: string; link: string };
/** An entry before its link is resolved. */
type Dated = { date: string; text: string; link?: string };

const MONTHS = "jan feb mar apr may jun jul aug sep oct nov dec".split(" ");
const MONTH = "(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\\.?";
const FULL_DATE = new RegExp(
  `(?<![\\w/-])(?:${MONTH} (\\d{1,2})(?:st|nd|rd|th)?,? (20\\d\\d)|(\\d{1,2}) ${MONTH} (20\\d\\d)|(20\\d\\d)([-.])(\\d\\d)\\8(\\d\\d))(?![\\d/])`,
  "g",
);
const iso = (y: string, month: number, d: string) => `${y}-${String(month).padStart(2, "0")}-${d.padStart(2, "0")}`;
const monthNumber = (name: string) => MONTHS.indexOf(name.slice(0, 3).toLowerCase()) + 1;

function toDate(m: RegExpMatchArray): string {
  // One of three forms matched: "June 2, 2026", "2 June 2026" or "2026-06-02", which can also have dots.
  const [, usMonth, usDay = "", usYear = "", ukDay = "", ukMonth, ukYear = "", year = "", , month, day = ""] = m;
  if (usMonth) return iso(usYear, monthNumber(usMonth), usDay);
  if (ukMonth) return iso(ukYear, monthNumber(ukMonth), ukDay);
  return iso(year, Number(month), day);
}
const firstDate = (text: string) => {
  const m = [...text.matchAll(FULL_DATE)][0];
  return m ? toDate(m) : null;
};

const character = (code: number) => (code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : "");
export const decode = (s: string) =>
  s.replace(/&#x([0-9a-f]+);/gi, (_, code: string) => character(parseInt(code, 16))).replace(/&#(\d+);/g, (_, code: string) => character(Number(code)))
    .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&");
const stripTags = (s: string) => s.replace(/<!\[CDATA\[|\]\]>/g, "").replace(/<[^>]+>/g, " ");

function feedEntries(text: string): Dated[] {
  return [...text.matchAll(/<(item|entry)[\s>][\s\S]*?<\/\1>/g)].flatMap(([block]) => {
    const stamp = block.match(/<(pubDate|published|updated|dc:date)[^>]*>\s*(?:<!\[CDATA\[)?([^<\]]+)/)?.[2] ?? "";
    const date = stamp.match(/^\s*(20\d\d-\d\d-\d\d)/)?.[1] ?? firstDate(stamp);
    const links = [...block.matchAll(/https?:\/\/[^\s"'<>]+/g)].map((m) => m[0]).join(" ");
    // RSS writes <link>address</link>. Atom writes <link href="address"/>, and can add links to other things.
    const own = block.match(/<link>\s*(?:<!\[CDATA\[)?\s*(https?:[^<\]\s]+)/)?.[1]
      ?? [...block.matchAll(/<link\b[^>]*>/g)].map(([tag]) => tag).find((tag) => !/\brel=["'](?!alternate)/.test(tag))?.match(/\bhref=["'](https?:[^"']+)/)?.[1];
    return date ? [{ date, text: block.split("</title>").map((part) => stripTags(decode(stripTags(part)))).join("\n") + " " + links, ...(own && { link: decode(own) }) }] : [];
  });
}

/** The list of topics that a Discourse forum gives for a category. */
type Topic = { title: string; created_at: string; excerpt?: string; id?: number; slug?: string };
const isTopic = shape<Topic>({ title: isString, created_at: isString, excerpt: optional(isString), id: optional(isNumber), slug: optional(isString) });
const isForum = shape({ topic_list: shape({ topics: listOf(isTopic) }) });
function forumEntries(text: string): Dated[] {
  const list = parseJson(text);
  return isForum(list) ? list.topic_list.topics.map((t) => ({ date: t.created_at.slice(0, 10), text: `${t.title}\n${t.excerpt ?? ""}`, ...(t.id && t.slug && { link: `/t/${t.slug}/${t.id}` }) })) : [];
}

/** Splits on dated headings. Dates inside sentences are ignored, because they often name other days. */
function headingEntries(text: string): Dated[] {
  const entries: Dated[] = [];
  let year = "";
  for (const line of text.split("\n")) {
    const heading = line.match(/^#{1,6}\s+(.*)/)?.[1];
    if (heading) {
      const full = firstDate(heading);
      const newYear = heading.match(new RegExp(`^${MONTH},? (20\\d\\d)`))?.[2];
      const [, month, day] = heading.match(new RegExp(`^${MONTH} (\\d{1,2})$`)) ?? [];
      if (full) entries.push({ date: full, text: "" });
      else if (newYear) year = newYear;
      else if (month && day && year) entries.push({ date: iso(year, monthNumber(month), day), text: "" });
    }
    const current = entries.at(-1);
    if (current) current.text += line + "\n";
  }
  return entries;
}

function looseEntries(text: string): Dated[] {
  const marks = [...text.matchAll(FULL_DATE)];
  return marks.map((m, i) => ({
    date: toDate(m),
    // Some pages put the title above its date, so the newest entry keeps the text before it.
    text: text.slice(i ? m.index : 0, marks[i + 1]?.index ?? text.length),
  }));
}

/** The page a visitor would open. Documentation sites serve the same page as text with ".md" at the end, and forums as data with ".json". */
const visitorPage = (url: string) => url.replace(/\.(md|json)(\?.*)?$/, "");

export function parseAnnouncements(raw: string, url: string): Entry[] {
  const isFeed = /<(rss|feed)[\s>]/.test(raw.slice(0, 2000));
  const page = isFeed ? new URL(url).origin : visitorPage(url);
  return read(raw).map(({ date, text, link }) => ({ date, text, link: link ? new URL(link, url).href : page }));
}

function read(raw: string): Dated[] {
  if (/<(rss|feed)[\s>]/.test(raw.slice(0, 2000))) return feedEntries(raw);
  if (raw.startsWith('{"')) return forumEntries(raw);
  const entries = pageEntries(raw);
  if (entries.length) return entries;
  // Some pages say "2 hours ago" and give the date only in the tag.
  return pageEntries(raw.replace(/<time\b[^>]*\bdatetime="(20\d\d-\d\d-\d\d)[^"]*"[^>]*>/gi, " $1 "));
}

function pageEntries(raw: string): Dated[] {
  let text = raw;
  if (/<html[\s>]/i.test(raw.slice(0, 2000))) {
    text = decode(
      raw
        .replace(/<(script|style|svg|noscript)\b[\s\S]*?<\/\1>/gi, " ")
        .replace(/\s+/g, " ")
        .replace(/<h[1-6][^>]*>/gi, "\n# ")
        .replace(/<\/h[1-6]>/gi, "\n")
        // Links often name the endpoint when the sentence does not.
        .replace(/<a\b[^>]*href="([^"]+)"[^>]*>/gi, " $1 ")
        .replace(/<[^>]+>/g, " "),
    ).replace(/[ \t]+/g, " ").replace(/^ +/gm, "");
  }
  const byHeading = headingEntries(text);
  return byHeading.length >= 3 ? byHeading : looseEntries(text);
}

export async function readAnnouncements({ announcements, blogs = [] }: Pick<Company, "announcements" | "blogs">): Promise<Entry[]> {
  const all = await Promise.all(
    [...announcements, ...blogs].map(async (url) => {
      const text = await getText(url);
      const entries = parseAnnouncements(blogs.includes(url) ? text.replace(/<(content(?::encoded)?)[\s>][\s\S]*?<\/\1>/g, "") : text, url);
      if (!entries.length) throw new Error(`${url}: no dated entries found`);
      return entries;
    }),
  );
  return all.flat().sort((a, b) => a.date.localeCompare(b.date));
}

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** Matches singular and plural. "memory_stores" also finds "memory store". */
const wordPattern = (w: string) => {
  const stem = w.length > 4 ? w.replace(/ies$/, "").replace(/(?<=(?:x|ch|sh|ss))es$/, "").replace(/(?<!s)s$/, "") : w;
  return `${escape(stem)}(?:s|es|y|ies)?`;
};
export const words = (segment: string) =>
  segment.replace(/([a-z])([A-Z])/g, "$1 $2").toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);

const VAGUE = new Set(
  "list get create update delete search status config settings info data item items user users me test events event usage logs files file report reports summary run runs send batch validate enable disable cancel start stop access metadata details history messages keys key groups members features product products solutions docs guides guide api use cases overview introduction".split(" "),
);
const SCOPES = new Set("organization organizations project projects workspace workspaces account accounts".split(" "));
export const isVague = (word: string) => VAGUE.has(word) || word.length < 4;
/** Parts of a screen. Interface text ids often end with one: "taxPrep.header". */
const UI_PARTS = new Set("header footer title subtitle body modal dialog banner card button menu panel page section row label tooltip toast form list table tab tabs sidebar nav".split(" "));
const SKIP = new Set("the a an and or of for to in on with your how from by is new".split(" "));

/** Words right before the name of something new. */
const LAUNCH = "(?:(?:[Aa]nnounc|[Ii]ntroduc|[Ll]aunch|[Rr]eleas|[Uu]nveil)(?:ed|ing)|[Mm]eet)";

/** How a changelog would describe a new method on an existing path. */
const VERBS: Record<string, string> = {
  GET: "get|retrieve|list|read|view", POST: "create|add|update|edit|change", PUT: "update|replace|set|change",
  PATCH: "update|edit|rename|change|modify", DELETE: "delete|remove|revoke",
};
const quoteAt = (text: string, m: RegExpExecArray) =>
  text.slice(Math.max(0, m.index - 60), m.index + m[0].length + 60)
    .replace(/\]\([^)\s]*\)?/g, "]").replace(/[\[\]*|`#]/g, "").replace(/\s+/g, " ").trim();
/** Prefers the entry's own page below the changelog: the link on the match's line, or the only one in the entry. */
function linkAt({ text, link }: Entry, m: RegExpExecArray): string {
  const below = `${link.replace(/\/$/, "")}/`;
  const links = [...text.matchAll(/(?<=^|[\s(])(?:https?:\/)?\/[^\s()<>"']+/g)]
    .filter(([address]) => URL.canParse(address, link))
    .map((found) => ({ at: found.index, href: visitorPage(new URL(found[0], link).href) }))
    .filter(({ href }) => href.startsWith(below) && href.length > below.length && !href.includes("#"));
  const end = m.index + m[0].length;
  const beside = links.filter(({ at }) => !text.slice(Math.min(at, m.index), Math.max(at, end)).includes("\n"));
  const only = new Set(links.map(({ href }) => href)).size === 1 ? links[0] : undefined;
  return (beside.findLast(({ at }) => at < end) ?? beside[0] ?? only)?.href ?? link;
}

/**
 * Finds the earliest entry that names the thing at `key`: a path like "/v1/agents/memory_stores",
 * a method and path, or a page address. Entries before `since` are ignored. Weak evidence finds
 * nothing, because a wrong match hides a real finding.
 */
export function findMention(key: string, since: string, entries: Entry[]): { date: string; quote: string; link: string } | null {
  const [, tag] = key.match(/^([A-Z]+) /) ?? [];
  const method = tag && tag in VERBS ? tag : undefined;
  const isPage = key.startsWith("http") || tag === "PATH" || tag === "TEXT";
  let path = key.replace(/^[A-Z]+ /, "");
  if (tag === "TEXT") path = `/${path.replace(/\.\*?/g, "/")}`;
  if (tag === "FLAG") path = `/${path.replace(/(_ui)?_[a-z]+$/, "")}`;
  path = path.replace(/^https?:\/\/[^/]+/, "");
  const segments = path.split("/").filter((s) => s && s !== "{}" && s !== "*" && !/^v?\d+(\D|$)/.test(s));
  while (segments.length > 1 && /^(get|list|create)$/.test(segments.at(-1) ?? "")) segments.pop();
  if (tag === "TEXT") while (segments.length > 1 && words(segments.at(-1) ?? "").every((w) => UI_PARTS.has(w))) segments.pop();
  // Names in code are often everyday words, so they need better evidence.
  const isCode = tag === "PATH" || tag === "TEXT" || tag === "FLAG";
  const last = segments.at(-1);
  if (!last) return null;
  const useful = (s: string | undefined) => words(s ?? "").filter((w) => !SKIP.has(w));
  // At most a few words between them, in the same sentence.
  const near = "(?![a-z0-9])(?:(?![.!?]\\s|\\n)[^a-z0-9])+(?:[a-z0-9’'&]+(?:(?![.!?]\\s|\\n)[^a-z0-9])+){0,2}?";
  const phrase = (parts: string[], gap: string) => new RegExp(`(?<![a-z0-9_])${parts.join(gap)}(?![a-z0-9])`, "i");

  if (tag === "MODEL") {
    // "gpt-9-zebra" is written "GPT-9 Zebra" in prose. A longer version number is a different model.
    const name = new RegExp(`(?<![\\w.-])${last.split(/[-.]/).map(escape).join("[\\s.-]")}(?![\\w]|[.-]\\d)`, "i");
    for (const entry of entries.filter((e) => e.date >= since)) {
      const m = name.exec(entry.text);
      if (m) return { date: entry.date, quote: quoteAt(entry.text, m), link: linkAt(entry, m) };
    }
    return null;
  }
  // "/v1/files/{}/copy" can be written "/v1/files/:file_id/copy" or "v1/files/{file_id}/copy".
  const parts = path.split("/").filter(Boolean);
  const exact = isCode || parts.length < 2 ? [] : [new RegExp(`${method ? `(?<![A-Za-z])${method}\\W+(?:https?://[^/\\s]+)?/?` : "(?<![\\w}])"}${parts.map((p) => (p === "{}" ? "[^/\\s]+" : escape(p))).join("/")}(?![\\w-]|/[\\w{:])`, "i")];
  const strong: RegExp[] = [];
  const tail = segments.slice(segments.slice(-2).some((s) => words(s).every(isVague)) ? -3 : -2);
  const name = useful(last);
  const [firstWord = ""] = name;
  // Only the last word can be singular or plural: "researcher program" is not "researchers program".
  const noun = name.map((w, i) => (i < name.length - 1 ? escape(w) : wordPattern(w))).join("[\\s_-]+");
  /** Keeps small words, so "copilot_in_the_cloud" does not match "Copilot cloud". */
  const whole = words(last).map((w, i, all) => (i < all.length - 1 ? escape(w) : wordPattern(w)));
  if (method) {
    if (name.length) strong.push(phrase([`(?:${VERBS[method] ?? method})(?:s|d|ed|ing)?`, `${noun}(?!\\.\\w)`], "\\W+(?:(?:an?|the|your|and \\w+)\\W+)*"));
  } else {
    if (tail.length > 1) strong.push(new RegExp(`${tail.map(escape).join("(?:/[^/\\s]*)?/")}(?![\\w-]|/[\\w{:])`, "i"));
    // "chatgpt.tasks": the first part is an area of the app, which nearly every entry mentions.
    const parent = (tag === "TEXT" && segments.length === 2 ? [] : useful(segments.at(-2))).filter((w) => !VAGUE.has(w) && !SCOPES.has(w)).map(wordPattern);
    const topLevel = segments.length === 1;
    const distinctive = name.filter((w) => !isVague(w)).length;
    if (name.length > 1 && distinctive) strong.push(phrase(whole, isPage && !isCode ? "\\W+(?:\\w+\\W+){0,2}?" : "[\\s_-]+"));
    if (name.length && parent.length) strong.push(phrase([noun, ...parent], near), phrase([...parent, noun], near));
    if (distinctive || (topLevel && name.length)) strong.push(phrase([noun, "(?:api|endpoint)s?"], "\\s+"));
    if (distinctive && name.length === 1) {
      // "Daybreak" is a product and "headers" is a word. For a site or an API, a capital is not enough: "Teams" can start any title.
      const capital = `${firstWord.charAt(0).toUpperCase()}${noun.slice(1)}(?![A-Za-z0-9])`;
      strong.push(new RegExp(isCode ? `(?<![A-Za-z0-9])${capital}` : `(?<![A-Za-z])${LAUNCH}\\s+(?:[\\w’']+\\s+)?${capital}(?![^\\S\\n]+(?!https?:|for |in |is |and |to |on )\\w)`));
    }
  }
  const recent = entries.filter((e) => e.date >= since);
  // An exact address wins over similar words in an earlier entry.
  for (const patterns of [exact, strong]) for (const entry of recent) for (const pattern of patterns) {
    const m = pattern.exec(entry.text);
    if (m) return { date: entry.date, quote: quoteAt(entry.text, m), link: linkAt(entry, m) };
  }
  return null;
}
