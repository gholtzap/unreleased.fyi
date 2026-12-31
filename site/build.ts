// Writes the timeline as one static page. Usage: bun site/build.ts [output folder] [state folder] [company list]
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { type Company, loadCompanies } from "../src/config";
import type { Finding } from "../src/findings";
import { Store } from "../src/store";
import { shortDate } from "./days";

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

/** Pages can be opened. Endpoints cannot. */
function address(id: string, className = ""): string {
  const code = `<code${className && ` class="${className}"`}>${breakable(id)}</code>`;
  return /^https:\/\/[^*]+$/.test(id) ? `<a href="${escape(id)}" target="_blank" rel="noreferrer">${code}</a>` : code;
}

function row({ day, gone, finding: f }: Moment): string {
  const [only] = f.items.length === 1 ? f.items : [];
  const name = only ?? f.key;
  const match = f.state === "announced" ? f : undefined;
  const opens = !only || match !== undefined;

  const facts: string[] = [];
  if (!only) facts.push(`<span class="opens">${count(f.items.length, UNIT[f.kind])}</span>`);
  // For a group, the saved description belongs to just one of its endpoints.
  if (f.summary && (only || f.kind === "code")) facts.push(`<span>${escape(f.summary)}</span>`);
  if (f.notPublic) facts.push(`<span>${only ? "Marked" : "At least one marked"} not public</span>`);

  const status = gone ? `Removed, first seen ${shortDate(f.firstSeen, day)}`
    : f.state === "withdrawn" ? `Removed ${shortDate(f.withdrawnOn, day)}`
    : match ? `<span class="opens">Changelog match ${shortDate(match.announcedOn, day)}</span>`
    : "No changelog match";
  const mark = gone ? "gone" : "";
  const line = `<div class="what">${opens ? `<code${mark && ` class="${mark}"`}>${breakable(name)}</code>` : address(name, mark)}${facts.length ? `<div class="facts">${facts.join(" ")}</div>` : ""}</div>
<div class="status">${status}</div>`;
  if (!opens) return `<li><div class="row">${line}</div></li>`;

  const items = !only || f.kind === "page" ? `<ul class="items">${f.items.map((id) => `<li>${address(id)}</li>`).join("\n")}</ul>` : "";
  const quote = match ? `<blockquote>${escape(match.quote)}</blockquote>` : "";
  return `<li><details><summary class="row">${line}</summary><div class="more">${quote}${items}</div></details></li>`;
}

function section(day: string, moments: Moment[], companies: Company[]): string {
  const byCompany = Map.groupBy(moments, (m) => m.finding.company);
  const blocks = companies.flatMap(({ id, name }) => {
    const mine = byCompany.get(id);
    if (!mine) return [];
    const rows = mine.sort((a, b) => Number(a.gone) - Number(b.gone) || a.finding.key.localeCompare(b.finding.key));
    return `<div class="company" data-company="${id}"><h3>${escape(name)}</h3><ul>${rows.map(row).join("\n")}</ul></div>`;
  });
  return `<section class="day" data-day="${day}"><h2>${shortDate(day, day)}</h2><div class="found">${blocks.join("\n")}</div></section>`;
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

const built = await Bun.build({ entrypoints: [join(import.meta.dir, "page.ts")], minify: true, target: "browser" });
const [script] = built.outputs;
if (!built.success || !script) throw new AggregateError(built.logs, "The page script did not build");

const parts: Record<string, string> = {
  STYLE: await Bun.file(join(import.meta.dir, "style.css")).text(),
  COMPANIES: withFindings.map((c) => `<option value="${c.id}">${escape(c.name)}</option>`).join(""),
  DAYS: days.map(([day, found]) => section(day, found, companies)).join("\n"),
  SCRIPT: await script.text(),
};
const template = await Bun.file(join(import.meta.dir, "index.html")).text();
await mkdir(out, { recursive: true });
await Bun.write(join(out, "index.html"), template.replace(/%(STYLE|COMPANIES|DAYS|SCRIPT)%/g, (_: string, name: string) => parts[name] ?? ""));
console.log(`${findings.length} findings on ${days.length} days written to ${join(out, "index.html")}`);
