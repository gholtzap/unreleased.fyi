import { getText } from "./http";

export type Entry = { date: string; text: string };

const MONTHS = "jan feb mar apr may jun jul aug sep oct nov dec".split(" ");
const MONTH = "(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\\.?";
const FULL_DATE = new RegExp(
  `(?<![\\w/-])(?:${MONTH} (\\d{1,2})(?:st|nd|rd|th)?,? (20\\d\\d)|(\\d{1,2}) ${MONTH} (20\\d\\d)|(20\\d\\d)-(\\d\\d)-(\\d\\d))(?![\\d/])`,
  "g",
);
const iso = (y: string, month: number, d: string) => `${y}-${String(month).padStart(2, "0")}-${d.padStart(2, "0")}`;
const monthNumber = (name: string) => MONTHS.indexOf(name.slice(0, 3).toLowerCase()) + 1;

function toDate(m: RegExpMatchArray): string {
  if (m[1]) return iso(m[3]!, monthNumber(m[1]), m[2]!);
  if (m[5]) return iso(m[6]!, monthNumber(m[5]), m[4]!);
  return iso(m[7]!, Number(m[8]), m[9]!);
}
const firstDate = (text: string) => {
  const m = [...text.matchAll(FULL_DATE)][0];
  return m ? toDate(m) : null;
};

const decode = (s: string) =>
  s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#x?27;|&#39;|&apos;/g, "'").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&");
const stripTags = (s: string) => s.replace(/<!\[CDATA\[|\]\]>/g, "").replace(/<[^>]+>/g, " ");

function feedEntries(text: string): Entry[] {
  return [...text.matchAll(/<(item|entry)[\s>][\s\S]*?<\/\1>/g)].flatMap(([block]) => {
    const stamp = block.match(/<(pubDate|published|updated|dc:date)[^>]*>([^<]+)</)?.[2] ?? "";
    const date = stamp.match(/^\s*(20\d\d-\d\d-\d\d)/)?.[1] ?? firstDate(stamp);
    const links = [...block.matchAll(/https?:\/\/[^\s"'<>]+/g)].map((m) => m[0]).join(" ");
    return date ? [{ date, text: stripTags(decode(stripTags(block))) + " " + links }] : [];
  });
}

/** Splits on dated headings. Dates inside sentences are ignored, because they often name other days. */
function headingEntries(text: string): Entry[] {
  const entries: Entry[] = [];
  let year = "";
  for (const line of text.split("\n")) {
    const heading = line.match(/^#{1,6}\s+(.*)/)?.[1];
    if (heading) {
      const full = firstDate(heading);
      const monthYear = heading.match(new RegExp(`^${MONTH},? (20\\d\\d)`));
      const monthDay = heading.match(new RegExp(`^${MONTH} (\\d{1,2})$`));
      if (full) entries.push({ date: full, text: "" });
      else if (monthYear) year = monthYear[2]!;
      else if (monthDay && year) entries.push({ date: iso(year, monthNumber(monthDay[1]!), monthDay[2]!), text: "" });
    }
    const current = entries.at(-1);
    if (current) current.text += line + "\n";
  }
  return entries;
}

function looseEntries(text: string): Entry[] {
  const marks = [...text.matchAll(FULL_DATE)];
  return marks.map((m, i) => ({
    date: toDate(m),
    // Some pages put the title above its date, so the newest entry keeps the text before it.
    text: text.slice(i ? m.index : 0, marks[i + 1]?.index ?? text.length),
  }));
}

export function parseAnnouncements(raw: string): Entry[] {
  if (/<(rss|feed)[\s>]/.test(raw.slice(0, 2000))) return feedEntries(raw);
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

export async function readAnnouncements(urls: string[]): Promise<Entry[]> {
  const all = await Promise.all(
    urls.map(async (url) => {
      const entries = parseAnnouncements(await getText(url));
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
/** Where something lives, not what it is. */
const SCOPES = new Set("organization organizations project projects workspace workspaces account accounts".split(" "));
export const isVague = (word: string) => VAGUE.has(word) || word.length < 4;
const SKIP = new Set("the a an and or of for to in on with your how from by is new".split(" "));

/** What a new method on an existing path would be called in a sentence. */
const VERBS: Record<string, string> = {
  GET: "get|retrieve|list|read|view", POST: "create|add|update|edit|change", PUT: "update|replace|set|change",
  PATCH: "update|edit|rename|change|modify", DELETE: "delete|remove|revoke",
};
/** This close to the first sighting, one shared word is enough. Later, it is usually a coincidence. */
const NEAR_DAYS = 3;

/**
 * Finds the earliest entry that names the thing at `key`: a path like "/v1/agents/memory_stores",
 * a method and path, or a page address. When the evidence is weak it finds nothing, because a wrong
 * match hides a real finding while a missed one only leaves it on the list.
 */
export function findMention(key: string, firstSeen: string, entries: Entry[]): { date: string; quote: string } | null {
  const method = key.match(/^([A-Z]+) /)?.[1];
  const isPage = key.startsWith("http");
  const path = key.replace(/^[A-Z]+ /, "").replace(/^https?:\/\/[^/]+/, "");
  const segments = path.split("/").filter((s) => s && s !== "{}" && s !== "*" && !/^v\d/.test(s));
  while (segments.length > 1 && /^(get|list|create|update|delete)$/.test(segments.at(-1)!)) segments.pop();
  const last = segments.at(-1);
  if (!last) return null;
  const useful = (s: string | undefined) => words(s ?? "").filter((w) => !SKIP.has(w));
  // Nearby, and in the same sentence.
  const near = "(?:(?![.!?]\\s|\\n).){1,60}?";
  const phrase = (parts: string[], gap: string) => new RegExp(`(?<![a-z0-9])${parts.join(gap)}(?![a-z0-9])`, "i");

  const strong: RegExp[] = [];
  const weak: RegExp[] = [];
  const tail = segments.slice(segments.slice(-2).some((s) => words(s).every(isVague)) ? -3 : -2);
  const name = useful(last);
  const noun = name.map(wordPattern).join("[\\s_-]+");
  if (method) {
    if (name.length) strong.push(phrase([`(?:${VERBS[method] ?? method})(?:s|d|ed|ing)?`, noun], "\\W+(?:\\w+\\W+){0,2}?"));
  } else {
    if (tail.length > 1) strong.push(new RegExp(`${tail.map(escape).join("(?:/[^/\\s]*)?/")}(?![\\w-])`, "i"));
    const parent = useful(segments.at(-2)).filter((w) => !VAGUE.has(w) && !SCOPES.has(w)).map(wordPattern);
    const topLevel = segments.length === 1;
    const distinctive = name.filter((w) => !isVague(w)).length;
    if (name.length > 1 && distinctive) strong.push(phrase(name.map(wordPattern), isPage ? "\\W+(?:\\w+\\W+){0,4}?" : "[\\s_-]+"));
    if (name.length && parent.length) strong.push(phrase([noun, ...parent], near), phrase([...parent, noun], near));
    if (distinctive || (topLevel && name.length)) strong.push(phrase([noun, "(?:api|endpoint)s?"], "\\s+"));
    if (distinctive && noun) ((isPage || topLevel) && name[0]!.length > 5 ? strong : weak).push(phrase([noun], ""));
  }
  for (const entry of entries) {
    const isNear = Math.abs(Date.parse(entry.date) - Date.parse(firstSeen)) <= NEAR_DAYS * 86_400_000;
    for (const pattern of isNear ? [...strong, ...weak] : strong) {
      const m = entry.text.match(pattern);
      if (!m) continue;
      const quote = entry.text.slice(Math.max(0, m.index! - 60), m.index! + m[0].length + 60)
        .replace(/\]\([^)\s]*\)?/g, "]").replace(/[\[\]*|`#]/g, "").replace(/\s+/g, " ").trim();
      return { date: entry.date, quote };
    }
  }
  return null;
}
