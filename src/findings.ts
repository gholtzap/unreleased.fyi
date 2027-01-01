import { type Entry, findMention, isVague, words } from "./announcements";
import { either, isBoolean, isNumber, isString, listOf, literal, optional, shape } from "./json";
import type { Item, Kind } from "./sources";

/**
 * A finding is one new feature: an address and everything under it.
 *
 * | From        | Event                          | To          |
 * | ----------- | ------------------------------ | ----------- |
 * | (new)       | appears, changelog is silent   | unannounced |
 * | (new)       | appears, changelog names it    | announced   |
 * | unannounced | changelog names it             | announced   |
 * | unannounced | every item is gone             | withdrawn   |
 * | withdrawn   | an item returns                | unannounced |
 * | withdrawn   | changelog names it             | announced   |
 *
 * Items in scripts are never withdrawn, because sites serve several builds at once.
 * "announced" is final. All changes go through `advance`.
 */
type Base = {
  company: string;
  kind: Kind;
  key: string;
  firstSeen: string;
  items: string[];
  summary?: string;
  notPublic?: boolean;
  /** A public page about the feature, when one exists. */
  docs?: string;
};
type Unannounced = Base & { state: "unannounced" };
type Withdrawn = Base & { state: "withdrawn"; withdrawnOn: string };
type Announced = Base & { state: "announced"; announcedOn: string; leadDays: number; quote: string; link: string };
export type Finding = Unannounced | Withdrawn | Announced;

const baseFields = {
  company: isString, kind: literal<Kind>("endpoint", "page", "code"), key: isString, firstSeen: isString, items: listOf(isString),
  summary: optional(isString), notPublic: optional(isBoolean), docs: optional(isString),
};
export const isFinding = either(
  shape<Unannounced>({ ...baseFields, state: literal("unannounced") }),
  either(
    shape<Withdrawn>({ ...baseFields, state: literal("withdrawn"), withdrawnOn: isString }),
    shape<Announced>({ ...baseFields, state: literal("announced"), announcedOn: isString, leadDays: isNumber, quote: isString, link: isString }),
  ),
);
/** The addresses on the timeline that open in a browser. A page that went away has nothing to show. */
export function linksOf(f: Finding): string[] {
  const pages = f.kind === "page" && f.state !== "withdrawn" ? f.items.filter((id) => /^https:\/\/[^*]+$/.test(id)) : [];
  return f.state === "announced" ? [f.link, ...pages] : pages;
}
/** What stays the same when the state changes. */
function baseOf(finding: Unannounced | Withdrawn): Base {
  if (finding.state === "withdrawn") {
    const { state, withdrawnOn, ...rest } = finding;
    return rest;
  }
  const { state, ...rest } = finding;
  return rest;
}
export type Change = { type: "found" | "announced" | "withdrawn"; finding: Finding };

const DAY = 86_400_000;
const daysBetween = (from: string, to: string) => Math.round((Date.parse(to) - Date.parse(from)) / DAY);
const shiftDays = (day: string, n: number) => new Date(Date.parse(day) + n * DAY).toISOString().slice(0, 10);
/** Changelogs sometimes run a little ahead of the spec. Older mentions are about something else. */
const LOOK_BACK_DAYS = 45;
/** Fewer new strings than this is a small wording change. They wait until there are enough. */
const MIN_STRINGS = 3;
/** More new siblings than this is one bulk change, not many features. */
const MAX_SIBLINGS = 6;

const pathOf = (id: string) => id.replace(/^[A-Z]+ /, "");
function prefixes(id: string): string[] {
  const path = pathOf(id);
  const origin = path.match(/^https?:\/\/[^/]+/)?.[0] ?? "";
  const out: string[] = [];
  let at = origin;
  for (const segment of path.slice(origin.length).split("/").filter(Boolean)) {
    at += `/${segment}`;
    out.push(at);
  }
  return out;
}
const isStructural = (prefix: string) => /^(\{\}|v\d+\w*|api|beta|docs|en)$/i.test(prefix.split("/").at(-1) ?? "");

/** The longest address all items share, without a trailing parameter. */
function sharedPrefix(items: Item[]): string {
  const [first = [], ...rest] = items.map((i) => prefixes(i.id));
  const shared = first.filter((p, i) => rest.every((r) => r[i] === p));
  while (shared.at(-1)?.endsWith("/{}")) shared.pop();
  return shared.at(-1) ?? "";
}

/** Groups new items under the shortest address that did not exist before. */
export function groupNew(added: Item[], known: Iterable<string>, collapse = false): Map<string, Item[]> {
  const old = new Set<string>();
  const oldPaths = new Set<string>();
  for (const id of known) {
    oldPaths.add(pathOf(id));
    for (const p of prefixes(id)) old.add(p);
  }
  const groups = new Map<string, Item[]>();
  const add = (key: string, item: Item) => groups.set(key, [...(groups.get(key) ?? []), item]);
  for (const item of added) {
    const all = prefixes(item.id);
    const root = all.find((p) => !old.has(p) && !isStructural(p));
    // A new method on a known path stands alone.
    add(root ?? (oldPaths.has(pathOf(item.id)) ? item.id : (all.at(-1) ?? item.id)), item);
  }
  // "/v1/tools" with one new thing inside is really that one thing.
  for (const [key, items] of [...groups]) {
    const shared = sharedPrefix(items);
    if (shared.length <= key.length || !shared.startsWith(key)) continue;
    groups.delete(key);
    groups.set(shared, items);
  }
  const siblings = Map.groupBy(groups.keys(), (key) => key.slice(0, key.lastIndexOf("/")));
  for (const [parent, keys] of siblings) {
    if (keys.length <= MAX_SIBLINGS || !(collapse || keys.every((k) => k.startsWith("http")))) continue;
    const items = keys.flatMap((k) => groups.get(k) ?? []);
    for (const k of keys) groups.delete(k);
    groups.set(`${parent}/*`, items);
  }
  return groups;
}

/** Picks the strings that say most: plain sentences first, without placeholders, and short enough to scan. */
function quoteTexts(texts: string[]): string {
  const plain = texts.filter((t) => !/[{}<>]/.test(t));
  return (plain.length ? plain : texts)
    .sort((a, b) => b.length - a.length)
    .slice(0, 4)
    .map((t) => `"${t.length > 110 ? `${t.slice(0, 107).trimEnd()}...` : t}"`)
    .join(", ");
}

const asPath = (id: string) => `/${id.slice(5).replaceAll(".", "/")}`;

/** Groups what is new in a site's scripts. `waiting` holds text that is too little to report yet. */
function groupCode(added: Item[], known: Set<string>): { groups: Map<string, Item[]>; waiting: Set<string> } {
  const groups = new Map<string, Item[]>();
  const waiting = new Set<string>();
  for (const item of added) if (item.id.startsWith("FLAG ")) groups.set(item.id, [item]);
  // "gpt-9-zebra-2027-01-01" is a copy of "gpt-9-zebra", not another model.
  for (const item of added.filter((i) => i.id.startsWith("MODEL "))) {
    const key = item.id.replace(/(-20\d\d-\d\d-\d\d|-shared|-long-context|-latest)+$/, "");
    if (key === item.id || !known.has(key)) groups.set(key, [...(groups.get(key) ?? []), item]);
  }

  const ofType = (type: string) => [...known].filter((id) => id.startsWith(`${type} `));
  const paths = added.filter((i) => i.id.startsWith("PATH "));
  for (const [key, items] of groupNew(paths, ofType("PATH"), true)) {
    // "/settings" is not new when "/settings/profile" was already there.
    if (!key.startsWith("PATH ") && !ofType("PATH").some((id) => id.startsWith(`PATH ${key}/`))) groups.set(`PATH ${key}`, items);
  }

  const texts = added.filter((i) => i.id.startsWith("TEXT ") && !known.has(`COPY ${i.copy}`));
  const byPath = new Map(texts.map((i) => [asPath(i.id), i]));
  const asItems = [...byPath.keys()].map((id) => ({ id }));
  const oldPaths = new Set(ofType("TEXT").map(asPath));
  for (const [key, found] of groupNew(asItems, oldPaths, true)) {
    // One new string in an existing group is an edit, not a feature.
    const alone = byPath.get(key);
    if (alone) {
      if (![...oldPaths].some((p) => p.startsWith(`${key.slice(0, key.lastIndexOf("/"))}/`))) waiting.add(alone.id);
      continue;
    }
    const items = found.flatMap((i) => byPath.get(i.id) ?? []);
    if (items.length < MIN_STRINGS) for (const i of items) waiting.add(i.id);
    else groups.set(`TEXT ${key.slice(1).replaceAll("/", ".")}`, items);
  }
  return { groups, waiting };
}

/** Finds a page with the feature's name as one part of its address, so readers can tell "quiet" from "secret". */
function findDocs(key: string, pages: string[]): string | undefined {
  const stem = (segment: string) => words(segment).map((w) => w.replace(/s$/, "")).join("-");
  const segments = pathOf(key).split("/").filter((s) => s && s !== "{}" && s !== "*" && !/^v\d/.test(s));
  const name = segments.at(-1);
  if (!name) return undefined;
  // "cancel" or "usage" alone could be anything, so its parent has to be in the address too.
  const wanted = (words(name).every(isVague) ? segments.slice(-2) : [name]).map(stem);
  if (wanted.length === 1 && isVague(name)) return undefined;
  return pages.find((page) => {
    const parts = page.split("/").slice(3).map(stem);
    return wanted.every((w) => parts.includes(w));
  });
}

export type Observation = {
  company: string;
  kind: Kind;
  day: string;
  /** Everything ever seen before this run. */
  known: Set<string>;
  /** Everything visible now. */
  present: Item[];
  /** Items to consider new. Items from a source's first read are left out. */
  added: Item[];
  entries: Entry[];
  pages: string[];
};

/** The only place a finding is created or changes state. Running it twice on the same input changes nothing. */
export function advance(findings: Finding[], seen: Observation): { findings: Finding[]; changes: Change[]; waiting: Set<string> } {
  const { company, kind, day } = seen;
  const visible = seen.entries.filter((e) => e.date <= day);
  const changes: Change[] = [];
  const present = new Set(seen.present.map((i) => i.id));
  const recent = (firstSeen: string) => visible.filter((e) => e.date >= shiftDays(firstSeen, -LOOK_BACK_DAYS));
  const announce = (base: Base): Announced | null => {
    const mention = findMention(base.key, base.firstSeen, base.key.startsWith("MODEL ") ? visible : recent(base.firstSeen));
    return mention && {
      ...base,
      state: "announced",
      announcedOn: mention.date,
      leadDays: daysBetween(base.firstSeen, mention.date),
      quote: mention.quote,
      link: mention.link,
    };
  };

  const next = findings.map((finding): Finding => {
    if (finding.company !== company || finding.kind !== kind || finding.state === "announced") return finding;
    const { state } = finding;
    const stored = baseOf(finding);
    const docs = stored.docs ?? (kind === "endpoint" ? findDocs(stored.key, seen.pages) : undefined);
    const base: Base = { ...stored, ...(docs && { docs }) };
    const announced = announce(base);
    if (announced) {
      changes.push({ type: "announced", finding: announced });
      return announced;
    }
    const here = base.items.some((id) => present.has(id));
    if (state === "unannounced" && !here && kind !== "code") {
      const withdrawn: Finding = { ...base, state: "withdrawn", withdrawnOn: day };
      changes.push({ type: "withdrawn", finding: withdrawn });
      return withdrawn;
    }
    if (state === "withdrawn" && here) {
      const reopened: Finding = { ...base, state: "unannounced" };
      changes.push({ type: "found", finding: reopened });
      return reopened;
    }
    return docs === undefined || docs === stored.docs ? finding : { ...finding, docs };
  });

  const { groups, waiting } = kind === "code" ? groupCode(seen.added, seen.known) : { groups: groupNew(seen.added, seen.known), waiting: new Set<string>() };
  for (const [key, items] of groups) {
    const open = next.find(
      (f) => f.company === company && f.kind === kind && f.state !== "announced" && (key === f.key || key.startsWith(`${f.key}/`) || key.startsWith(`${f.key}.`) || items.every((i) => f.items.includes(i.id))),
    );
    if (open) {
      next[next.indexOf(open)] = { ...open, items: [...new Set([...open.items, ...items.map((i) => i.id)])].sort() };
      continue;
    }
    const texts = [...new Set(items.flatMap((i) => i.summary ?? []))];
    const summary = kind === "code" ? quoteTexts(texts) : texts[0];
    const docs = kind === "endpoint" ? findDocs(key, seen.pages) : undefined;
    const base: Base = {
      company, kind, key, firstSeen: day, items: items.map((i) => i.id).sort(),
      ...(summary && { summary }),
      ...(items.some((i) => i.notPublic) && { notPublic: true }),
      ...(docs && { docs }),
    };
    const announced = announce(base);
    if (announced) next.push({ ...announced, leadDays: Math.max(0, announced.leadDays) });
    else {
      const found: Finding = { ...base, state: "unannounced" };
      next.push(found);
      changes.push({ type: "found", finding: found });
    }
  }
  return { findings: next, changes, waiting };
}
