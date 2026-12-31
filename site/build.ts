// Writes the timeline as one static page. Usage: bun site/build.ts [output folder] [state folder] [company list]
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { type Company, loadCompanies } from "../src/config";
import type { Finding } from "../src/findings";
import { Store } from "../src/store";
import { LEADING, shortDate } from "./days";

/** A finding is on the day it appeared and, if it went away, on that day too. */
type Moment = { day: string; gone: boolean; finding: Finding };

const root = join(import.meta.dir, "..");
const [out = join(root, "dist"), state = join(root, "state"), list = join(root, "companies.json")] = process.argv.slice(2);

/** Text comes from other sites, so all of it goes through here. */
const escape = (text: string) => Bun.escapeHTML(text);
const withoutTag = (id: string) => id.replace(/^(TEXT|PATH|MODEL|FLAG) /, "").replace(/^https:\/\//, "");
/** An address too long for its line breaks after a slash. */
const breakable = (id: string) => escape(withoutTag(id)).replace(/(?<=[^/\s])\/(?=[^/])/g, "/<wbr>");
const count = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;
const UNIT = { endpoint: "endpoint", page: "page", code: "item" } as const;
/** A group in the open day lists this many addresses before folding the rest. */
const LISTED = 8;

/** Shapes from nucleo-ui-essential-outline-18, drawn with a 1px stroke. */
const icon = (points: string) => `<svg viewBox="0 0 18 18" aria-hidden="true"><polyline points="${points}"/></svg>`;
const CHECK = icon("2.75 9.25 6.75 14.25 15.25 3.75");
const CHEVRON = icon("15.25 6.5 9 12.75 2.75 6.5");

/** A line in the company menu. The page script marks the chosen one and writes when each company last had a finding. */
const choice = (id: string, name: string) => `<a href="#${id}">${CHECK}<span>${escape(name)}</span><span class="when"></span></a>`;

/** Pages can be opened. Endpoints cannot. */
function address(id: string, className = ""): string {
  const code = `<code${className && ` class="${className}"`}>${breakable(id)}</code>`;
  return /^https:\/\/[^*]+$/.test(id) ? `<a href="${escape(id)}" target="_blank" rel="noreferrer">${code}</a>` : code;
}

const single = (f: Finding) => (f.items.length === 1 ? f.items[0] : undefined);

function facts(f: Finding): string[] {
  const only = single(f);
  return [
    // For a group, the saved description belongs to just one of its endpoints.
    ...(f.summary && (only || f.kind === "code") ? [`<span>${escape(f.summary)}</span>`] : []),
    ...(f.notPublic ? [`<span>${only ? "Marked" : "At least one marked"} not public</span>`] : []),
  ];
}

/** Empty for a finding that is still there and has no changelog match. */
function status({ day, gone, finding: f }: Moment): string {
  return gone ? `Removed, first seen ${shortDate(f.firstSeen, day)}`
    : f.state === "withdrawn" ? `Removed ${shortDate(f.withdrawnOn, day)}`
    : f.state === "announced" ? `<span class="opens">Changelog match ${shortDate(f.announcedOn, day)}</span>`
    : "";
}

function outcome(moment: Moment): string {
  const text = status(moment);
  return text && `<div class="status">${text}</div>`;
}

/** A finding in an earlier day: one line that opens. */
function row(moment: Moment): string {
  const { gone, finding: f } = moment;
  const only = single(f);
  const name = only ?? f.key;
  const match = f.state === "announced" ? f : undefined;
  const opens = !only || match !== undefined;
  const notes = [...(only ? [] : [`<span class="opens">${count(f.items.length, UNIT[f.kind])}</span>`]), ...facts(f)];
  const mark = gone ? "gone" : "";
  const line = `<div class="what">${opens ? `<code${mark && ` class="${mark}"`}>${breakable(name)}</code>` : address(name, mark)}${notes.length ? `<div class="facts">${notes.join(" ")}</div>` : ""}</div>${outcome(moment)}`;
  if (!opens) return `<li><div class="row">${line}</div></li>`;

  const items = !only || f.kind === "page" ? `<ul class="items">${f.items.map((id) => `<li>${address(id)}</li>`).join("\n")}</ul>` : "";
  const quote = match ? `<blockquote>${escape(match.quote)}</blockquote>` : "";
  return `<li><details><summary class="row">${line}</summary><div class="more">${quote}${items}</div></details></li>`;
}

/** A finding in the open day: every address in view. */
function full(moment: Moment): string {
  const { gone, finding: f } = moment;
  const list = (ids: string[]) => `<ul class="ids">${ids.map((id) => `<li>${address(id, gone ? "gone" : "")}</li>`).join("\n")}</ul>`;
  const shown = f.items.length > LISTED ? f.items.slice(0, LISTED - 2) : f.items;
  const rest = f.items.slice(shown.length);
  const more = rest.length ? `<details><summary><span class="opens">${count(rest.length, `more ${UNIT[f.kind]}`)}</span></summary>${list(rest)}</details>` : "";
  const notes = facts(f);
  const result = f.state === "announced"
    ? `<details><summary>${status(moment)}</summary><blockquote>${escape(f.quote)}</blockquote></details>`
    : outcome(moment);
  return `<li>${list(shown)}${more}${notes.length ? `<div class="facts">${notes.join(" ")}</div>` : ""}${result}</li>`;
}

/** The findings of one day under their company's name. */
function blocks(moments: Moment[], companies: Company[], draw: (moment: Moment) => string): string[] {
  const byCompany = Map.groupBy(moments, (m) => m.finding.company);
  return companies.flatMap(({ id, name }) => {
    const mine = byCompany.get(id);
    if (!mine) return [];
    const rows = mine.sort((a, b) => Number(a.gone) - Number(b.gone) || a.finding.key.localeCompare(b.finding.key));
    return `<div class="company" data-company="${id}"><h3>${escape(name)}</h3><ul>${rows.map(draw).join("\n")}</ul></div>`;
  });
}

/** A day as the page's main content. The page script picks which one to show. */
function open(day: string, moments: Moment[], companies: Company[]): string {
  return `<section class="lead" data-day="${day}" hidden><h2>${shortDate(day, day)}</h2>${blocks(moments, companies, full).join("\n")}</section>`;
}

/** A day folded to one line. The page script writes its companies and count, because both depend on the filter. */
function folded(day: string, moments: Moment[], companies: Company[]): string {
  return `<details class="day" data-day="${day}"><summary><h2>${shortDate(day, day)}</h2><span class="names"></span><span class="dots" aria-hidden="true">${"<i></i>".repeat(moments.length)}</span><span class="count"></span></summary>
<div class="found">${blocks(moments, companies, row).join("\n")}</div></details>`;
}

const companies = (await loadCompanies(list)).sort((a, b) => a.name.localeCompare(b.name));
const findings = await new Store(state).findings();
const strangers = new Set(findings.map((f) => f.company)).difference(new Set(companies.map((c) => c.id)));
if (strangers.size) throw new Error(`Findings for companies that are not in ${list}: ${[...strangers].join(", ")}`);

const moments = findings.flatMap((finding): Moment[] => [
  { day: finding.firstSeen, gone: false, finding },
  ...(finding.state === "withdrawn" ? [{ day: finding.withdrawnOn, gone: true, finding }] : []),
]);
const days = [...Map.groupBy(moments, (m) => m.day)].sort(([a], [b]) => b.localeCompare(a));
const withFindings = companies.filter((c) => findings.some((f) => f.company === c.id));

// Filtered or not, the open days are always among the newest ones of each company in them.
const newest = new Map(withFindings.map((c) => [c.id, new Set(days.filter(([, found]) => found.some((m) => m.finding.company === c.id)).slice(0, LEADING).map(([day]) => day))]));
const leads = days.flatMap(([day, found]) => {
  const mine = found.filter((m) => newest.get(m.finding.company)?.has(day));
  return mine.length ? [open(day, mine, companies)] : [];
});

const built = await Bun.build({ entrypoints: [join(import.meta.dir, "page.ts")], minify: true, target: "browser" });
const [script] = built.outputs;
if (!built.success || !script) throw new AggregateError(built.logs, "The page script did not build");

const parts: Record<string, string> = {
  STYLE: await Bun.file(join(import.meta.dir, "style.css")).text(),
  COMPANIES: [choice("", "All companies"), "<hr>", ...withFindings.map((c) => choice(c.id, c.name))].join("\n"),
  CHEVRON,
  LEADS: leads.join("\n"),
  DAYS: days.map(([day, found]) => folded(day, found, companies)).join("\n"),
  SCRIPT: await script.text(),
};
const template = await Bun.file(join(import.meta.dir, "index.html")).text();
await mkdir(out, { recursive: true });
await Bun.write(join(out, "index.html"), template.replace(/%(STYLE|COMPANIES|CHEVRON|LEADS|DAYS|SCRIPT)%/g, (_: string, name: string) => parts[name] ?? ""));
console.log(`${findings.length} findings on ${days.length} days written to ${join(out, "index.html")}`);
