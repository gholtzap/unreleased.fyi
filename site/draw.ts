// Turns findings into HTML. The build shortens them, and the page draws only the days someone looks at.
import type { Finding } from "../src/findings";
import { shortDate } from "./days";

/** A finding is on the day it appeared and, if it went away, on that day too. */
export type Moment = { day: string; gone: boolean; finding: Finding };

/** What a visitor can see of one finding on one day, as short as it can be sent. "items" has one address on each line, and empty values at the end are left out. */
export type Entry = [name: string, items?: string, facts?: string | string[], status?: string, quote?: string, gone?: 0 | 1, unit?: string];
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
    facts.length ? facts : "", status, f.state === "announced" ? f.quote : "", gone ? 1 : 0,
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

/** Pages can be opened. Endpoints cannot. */
function address(id: string, gone: 0 | 1 = 0): string {
  const code = `<code${named(gone)}>${breakable(id)}</code>`;
  return /^https:\/\/[^*]+$/.test(id) ? `<a href="${escape(id)}" target="_blank" rel="noreferrer">${code}</a>` : code;
}
const list = (name: string, ids: string[], gone?: 0 | 1) => `<ul class="${name}">${ids.map((id) => `<li>${address(id, gone)}</li>`).join("")}</ul>`;
const notes = (parts: string[]) => (parts.length ? `<div class="facts">${parts.join(" ")}</div>` : "");
const plain = (facts: string | string[]) => [facts].flat().filter(Boolean).map((fact) => `<span>${escape(fact)}</span>`);

/** A finding in an earlier day: one line that opens. */
export function row([name, items = "", facts = "", status = "", quote = "", gone = 0, unit = UNIT.endpoint as string]: Entry): string {
  const group = addresses(items, name);
  const opens = group.length > 0 || quote !== "";
  const told = quote ? `<span class="opens">${status}</span>` : status;
  const line = `<div class="what">${opens ? `<code${named(gone)}>${breakable(name)}</code>` : address(name, gone)}${notes([...(group.length ? [`<span class="opens">${count(group.length, unit)}</span>`] : []), ...plain(facts)])}</div>${told && `<div class="status">${told}</div>`}`;
  if (!opens) return `<li><div class="row">${line}</div></li>`;
  // A single page with a match is repeated under it as a link.
  const ids = !group.length && unit === UNIT.page ? [name] : group;
  return `<li><details><summary class="row">${line}</summary><div class="more">${quote && `<blockquote>${escape(quote)}</blockquote>`}${ids.length ? list("items", ids) : ""}</div></details></li>`;
}

/** A finding in the open day: every address in view. */
export function full([name, items = "", facts = "", status = "", quote = "", gone = 0, unit = UNIT.endpoint as string]: Entry): string {
  const ids = items ? addresses(items, name) : [name];
  const shown = ids.length > LISTED ? ids.slice(0, LISTED - 2) : ids;
  const rest = ids.slice(shown.length);
  const more = rest.length ? `<details><summary><span class="opens">${count(rest.length, `more ${unit}`)}</span></summary>${list("ids", rest, gone)}</details>` : "";
  const result = quote ? `<details><summary><span class="opens">${status}</span></summary><blockquote>${escape(quote)}</blockquote></details>` : status && `<div class="status">${status}</div>`;
  return `<li>${list("ids", shown, gone)}${more}${notes(plain(facts))}${result}</li>`;
}

/** The same words without any layout, so searching the page also finds what is in a folded day. */
export const words = ([name, items = "", facts = "", status = "", quote = ""]: Entry) => [name, ...addresses(items, name)].map(withoutTag).concat(facts, status, quote).join(" ");
