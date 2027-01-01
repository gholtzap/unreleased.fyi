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
/** From nucleo-social-media. */
const GITHUB = `<svg viewBox="0 0 32 32" aria-hidden="true"><path d="M16,2.345c7.735,0,14,6.265,14,14-.002,6.015-3.839,11.359-9.537,13.282-.7,.14-.963-.298-.963-.665,0-.473,.018-1.978,.018-3.85,0-1.312-.437-2.152-.945-2.59,3.115-.35,6.388-1.54,6.388-6.912,0-1.54-.543-2.783-1.435-3.762,.14-.35,.63-1.785-.14-3.71,0,0-1.173-.385-3.85,1.435-1.12-.315-2.31-.472-3.5-.472s-2.38,.157-3.5,.472c-2.677-1.802-3.85-1.435-3.85-1.435-.77,1.925-.28,3.36-.14,3.71-.892,.98-1.435,2.24-1.435,3.762,0,5.355,3.255,6.563,6.37,6.913-.403,.35-.77,.963-.893,1.872-.805,.368-2.818,.963-4.077-1.155-.263-.42-1.05-1.452-2.152-1.435-1.173,.018-.472,.665,.017,.927,.595,.332,1.277,1.575,1.435,1.978,.28,.787,1.19,2.293,4.707,1.645,0,1.173,.018,2.275,.018,2.607,0,.368-.263,.787-.963,.665-5.719-1.904-9.576-7.255-9.573-13.283,0-7.735,6.265-14,14-14Z"/></svg>`;
const CHEVRON = icon("15.25 6.5 9 12.75 2.75 6.5");

const choice = ({ id, name }: Company) => `<label><input type="checkbox" value="${id}">${CHECK}<span>${escape(name)}</span></label>`;

/** Escapes "<", which could end the surrounding script. */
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
  GITHUB,
  CHECK,
  // The first paint needs the counts for every day and the newest days in full.
  DAYS: data(days.map(([day], i) => [day, ...(entries[i] ?? []).flatMap(([company, mine]) => [company, mine.length])])),
  NEWEST: entries.slice(0, LEADING).map(data).join("\n"),
  SCRIPT: await output(".js"),
  // Older days go last, so they do not delay the first paint.
  REST: entries.slice(LEADING).map(data).join("\n"),
};
const template = await Bun.file(join(import.meta.dir, "index.html")).text();
await mkdir(out, { recursive: true });
await Bun.write(join(out, "index.html"), template.replace(/%([A-Z]+)%/g, (whole: string, name: string) => parts[name] ?? whole));
// Loaded when someone first points at a link.
const saved = await store.previews();
const previews = Object.fromEntries([...new Set(findings.flatMap(linksOf).map(pageOf))].flatMap((page) => (saved[page] ? [[page, saved[page]]] : [])));
await Bun.write(join(out, "previews.json"), JSON.stringify(previews));
await mkdir(join(out, "pictures"), { recursive: true });
for (const name of new Set(Object.values(previews).flatMap(({ picture, icon }) => [picture, icon]))) if (name) await cp(store.picturePath(name), join(out, "pictures", name));
console.log(`${findings.length} findings on ${days.length} days written to ${join(out, "index.html")}`);
