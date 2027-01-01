// Turns findings into HTML. The build shortens them, and the page draws only the days someone looks at.
import type { Finding } from "../src/findings";
import { shortDate } from "./days";

/** A finding is on the day it appeared and, if it went away, on that day too. */
export type Moment = { day: string; gone: boolean; finding: Finding };

/** What a visitor can see of one finding on one day, as short as it can be sent. "items" has one address on each line, and empty values at the end are left out. */
export type Entry = [name: string, items?: string, facts?: string | string[], status?: string, link?: string, gone?: 0 | 1, unit?: string];
/** The findings of one day, by the company's place in the menu. */
export type Day = [company: number, entries: Entry[]][];

/** Most findings are endpoints, so those do not say it. */
const UNIT = { endpoint: "endpoint", page: "page", code: "item" } as const;
/** A group in the open day lists this many addresses before folding the rest. */
const LISTED = 8;

/** "GET /v1/files/{}" in the group "/v1/files" is sent as "GET~/{}". No address has "~" right after its method. */
const shorten = (item: string, group: string) => item.replace(/^([A-Z]*) ?(.*)$/s, (whole, method: string, path: string) => (path.startsWith(group) ? `${method}~${path.slice(group.length)}` : whole));
/** Every address of a group, in full. */
const addresses = (items: string, group: string) => (items ? items.split("\n").map((item) => item.replace(/^([A-Z]*)~/, (_, method: string) => (method && `${method} `) + group)) : []);

export function entryOf({ day, gone, finding: f }: Moment): Entry {
  const only = f.items.length === 1 ? f.items[0] : undefined;
  const facts = [
    // For a group, the saved description belongs to just one of its endpoints.
    ...(f.summary && (only || f.kind === "code") ? [f.summary] : []),
    ...(f.notPublic ? [`${only ? "Marked" : "At least one marked"} not public`] : []),
  ];
  // Empty for a finding that is still there and has no changelog match.
  const status = gone ? `Removed, first seen ${shortDate(f.firstSeen, day)}`
    : f.state === "withdrawn" ? `Removed ${shortDate(f.withdrawnOn, day)}`
    : f.state === "announced" ? `Changelog match ${shortDate(f.announcedOn, day)}`
    : "";
  const entry: Required<Entry> = [
    only ?? f.key,
    only ? "" : f.items.map((item) => shorten(item, f.key)).join("\n"),
    facts.length ? facts : "", status, f.state === "announced" ? f.link : "", gone ? 1 : 0,
    f.kind === "endpoint" ? "" : UNIT[f.kind],
  ];
  let length = entry.length;
  while (length > 1 && !entry[length - 1]) length--;
  return entry.slice(0, length) as Entry;
}

const CODES: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#x27;" };
/** Text comes from other sites, so all of it goes through here. */
export const escape = (text: string) => text.replace(/[&<>"']/g, (c) => CODES[c] ?? c);
const withoutTag = (id: string) => id.replace(/^(TEXT|PATH|MODEL|FLAG) /, "").replace(/^https:\/\//, "");
/** An address too long for its line breaks after a slash. */
const breakable = (id: string) => escape(withoutTag(id)).replace(/([^/\s])\/(?=[^/])/g, "$1/<wbr>");
const count = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;
const named = (gone: 0 | 1) => (gone ? ' class="gone"' : "");

const anchor = (href: string, shown: string, name = "") => `<a${name} href="${escape(href)}" target="_blank" rel="noreferrer">${shown}</a>`;
/** Pages can be opened. Endpoints cannot. */
function address(id: string, gone: 0 | 1 = 0): string {
  const code = `<code${named(gone)}>${breakable(id)}</code>`;
  return /^https:\/\/[^*]+$/.test(id) ? anchor(id, code) : code;
}
const list = (name: string, ids: string[], gone?: 0 | 1) => `<ul class="${name}">${ids.map((id) => `<li>${address(id, gone)}</li>`).join("")}</ul>`;
/** What became of a finding. A match leads to the changelog, so readers can judge it for themselves. */
const fate = (status: string, link: string) => (status && `<div class="status">${link ? anchor(link, status, ' class="match"') : status}</div>`);
const notes = (parts: string[]) => (parts.length ? `<div class="facts">${parts.join(" ")}</div>` : "");
const plain = (facts: string | string[]) => [facts].flat().filter(Boolean).map((fact) => `<span>${escape(fact)}</span>`);

/** A finding in an earlier day: one line, which opens when it is a group. */
export function row([name, items = "", facts = "", status = "", link = "", gone = 0, unit = UNIT.endpoint as string]: Entry): string {
  const group = addresses(items, name);
  const title = group.length ? `<code${named(gone)}>${breakable(name)}</code>` : address(name, gone);
  const line = `<div class="what">${title}${notes([...(group.length ? [`<span class="opens">${count(group.length, unit)}</span>`] : []), ...plain(facts)])}</div>${fate(status, link)}`;
  return group.length
    ? `<li><details><summary class="row">${line}</summary><div class="more">${list("items", group)}</div></details></li>`
    : `<li><div class="row">${line}</div></li>`;
}

/** A finding in the open day: every address in view. */
export function full([name, items = "", facts = "", status = "", link = "", gone = 0, unit = UNIT.endpoint as string]: Entry): string {
  const ids = items ? addresses(items, name) : [name];
  const shown = ids.length > LISTED ? ids.slice(0, LISTED - 2) : ids;
  const rest = ids.slice(shown.length);
  const more = rest.length ? `<details><summary><span class="opens">${count(rest.length, `more ${unit}`)}</span></summary>${list("ids", rest, gone)}</details>` : "";
  return `<li>${list("ids", shown, gone)}${more}${notes(plain(facts))}${fate(status, link)}</li>`;
}

/** The same words without any layout, so searching the page also finds what is in a folded day. */
export const words = ([name, items = "", facts = "", status = ""]: Entry) => [name, ...addresses(items, name)].map(withoutTag).concat(facts, status).join(" ");
