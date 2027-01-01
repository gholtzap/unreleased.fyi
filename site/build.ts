// Writes the timeline as one static page. Usage: bun site/build.ts [output folder] [state folder] [company list]
import { cp, mkdir } from "node:fs/promises";
import { join } from "node:path";
import { type Company, loadCompanies } from "../src/config";
import { linksOf } from "../src/findings";
import { pageOf } from "../src/previews";
import { Store } from "../src/store";
import { LEADING } from "./days";
import { type Day, entryOf, escape, type Moment } from "./draw";

const root = join(import.meta.dir, "..");
const [out = join(root, "dist"), state = join(root, "state"), list = join(root, "companies.json")] = process.argv.slice(2);

/** Shapes from nucleo-ui-essential-outline-18, drawn with a 1px stroke. */
const icon = (points: string) => `<svg viewBox="0 0 18 18" aria-hidden="true"><polyline points="${points}"/></svg>`;
const CHECK = icon("2.75 9.25 6.75 14.25 15.25 3.75");
const CHEVRON = icon("15.25 6.5 9 12.75 2.75 6.5");

/** A company in the filter menu. */
const choice = ({ id, name }: Company) => `<label><input type="checkbox" value="${id}">${CHECK}<span>${escape(name)}</span></label>`;

/** Data for the page script. "<" could end the script it is in. */
const data = (value: unknown) => JSON.stringify(value).replaceAll("<", "\\u003c");

const companies = (await loadCompanies(list)).sort((a, b) => a.name.localeCompare(b.name));
const store = new Store(state);
const findings = await store.findings();
const strangers = new Set(findings.map((f) => f.company)).difference(new Set(companies.map((c) => c.id)));
if (strangers.size) throw new Error(`Findings for companies that are not in ${list}: ${[...strangers].join(", ")}`);

const moments = findings.flatMap((finding): Moment[] => [
  { day: finding.firstSeen, gone: false, finding },
  ...(finding.state === "withdrawn" ? [{ day: finding.withdrawnOn, gone: true, finding }] : []),
]);
const days = [...Map.groupBy(moments, (m) => m.day)].sort(([a], [b]) => b.localeCompare(a));
const withFindings = companies.filter((c) => findings.some((f) => f.company === c.id));

const place = new Map(withFindings.map((c, i) => [c.id, i]));
const entries = days.map(([, found]): Day => [...Map.groupBy(found, (m) => place.get(m.finding.company) ?? -1)]
  .sort(([a], [b]) => a - b)
  .map(([company, mine]) => [company, mine.sort((a, b) => Number(a.gone) - Number(b.gone) || a.finding.key.localeCompare(b.finding.key)).map(entryOf)]));

const built = await Bun.build({ entrypoints: ["page.ts", "style.css"].map((name) => join(import.meta.dir, name)), minify: true, target: "browser", format: "iife" });
if (!built.success) throw new AggregateError(built.logs, "The page script did not build");
const output = async (type: string) => {
  const file = built.outputs.find((o) => o.path.endsWith(type));
  if (!file) throw new Error(`The build made no ${type} file`);
  return (await file.text()).trim();
};

const parts: Record<string, string> = {
  STYLE: await output(".css"),
  COMPANIES: withFindings.map(choice).join(""),
  CHEVRON,
  CHECK,
  // Enough to draw the page at once: how many findings each company has on each day, and the newest days in full.
  DAYS: data(days.map(([day], i) => [day, ...(entries[i] ?? []).flatMap(([company, mine]) => [company, mine.length])])),
  NEWEST: entries.slice(0, LEADING).map(data).join("\n"),
  SCRIPT: await output(".js"),
  // The rest comes last, so nobody waits for it.
  REST: entries.slice(LEADING).map(data).join("\n"),
};
const template = await Bun.file(join(import.meta.dir, "index.html")).text();
await mkdir(out, { recursive: true });
await Bun.write(join(out, "index.html"), template.replace(/%([A-Z]+)%/g, (whole: string, name: string) => parts[name] ?? whole));
// Previews are their own file, which is read when someone first points at a link.
const saved = await store.previews();
const previews = Object.fromEntries([...new Set(findings.flatMap(linksOf).map(pageOf))].flatMap((page) => (saved[page] ? [[page, saved[page]]] : [])));
await Bun.write(join(out, "previews.json"), JSON.stringify(previews));
await mkdir(join(out, "pictures"), { recursive: true });
for (const name of new Set(Object.values(previews).flatMap(({ picture, icon }) => [picture, icon]))) if (name) await cp(store.picturePath(name), join(out, "pictures", name));
console.log(`${findings.length} findings on ${days.length} days written to ${join(out, "index.html")}`);
