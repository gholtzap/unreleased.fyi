import { join } from "node:path";
import { type Entry, readAnnouncements } from "./announcements";
import { type Company, specUrl } from "./config";
import { advance, type Change, type Finding } from "./findings";
import { getText, mapLimit, messageOf } from "./http";
import { readPreviews } from "./previews";
import { type Item, type Kind, parseSpec, readSitemap } from "./sources";
import { readScripts } from "./scripts";
import type { Store } from "./store";

export type Read = { source: string; kind: Kind; items: Item[] };
type Reading = { reads: Read[]; entries: Entry[] };

/** Specs and sitemaps can be tens of megabytes, so only a few companies are held in memory at once. */
const COMPANIES_AT_ONCE = 6;

/** Whether a page is one this company's settings ask to follow. */
function isFollowed(company: Company, page: string): boolean {
  const has = (part: string) => `${page}/`.includes(part);
  return (company.onlyPages?.some(has) ?? true) && !company.ignorePages?.some(has);
}

const sitemapId = (url: string) => {
  const { host, pathname } = new URL(url);
  return `pages-${host.replace(/^www\./, "")}${pathname}`.replace(/[^\w.-]+/g, "-");
};

async function readCompany(company: Company, cacheDir: string): Promise<Reading> {
  const [entries, ...reads] = await Promise.all([
    readAnnouncements(company),
    ...company.specs.map(async (spec): Promise<Read> => {
      const url = specUrl(spec);
      const text = await getText(url);
      try {
        return { source: spec.id, kind: "endpoint", items: parseSpec(text, spec.format) };
      } catch (error) {
        throw new Error(`${url}: ${messageOf(error).slice(0, 200)}`);
      }
    }),
    ...company.sitemaps.map(async (url): Promise<Read> => {
      const pages = await readSitemap(url);
      return { source: sitemapId(url), kind: "page", items: pages.filter((p) => isFollowed(company, p.id)) };
    }),
    ...(company.scripts?.length
      ? [readScripts(company.scripts, company.scriptHosts ?? [], join(cacheDir, `${company.id}.json`)).then((items): Read => ({ source: "scripts", kind: "code", items }))]
      : []),
  ]);
  return { entries, reads };
}

async function tryReading(company: Company, cacheDir: string): Promise<{ ok: Reading } | { error: string }> {
  try {
    return { ok: await readCompany(company, cacheDir) };
  } catch (error) {
    return { error: messageOf(error) };
  }
}

/** What is stored for an item. Text is stored by name and by its words. */
const knownIds = (i: Item) => (i.copy ? [i.id, `COPY ${i.copy}`] : [i.id]);

/** Compares one complete reading of a company with what is stored, then saves the result. */
export async function record(store: Store, company: Company, day: string, reads: Read[], entries: Entry[], findings: Finding[]) {
  const stored = await Promise.all(reads.map((r) => store.known(company.id, r.source)));
  const pages = reads.filter((r) => r.kind === "page").flatMap((r) => r.items.map((i) => i.id));
  const changes: Change[] = [];
  const waiting = new Set<string>();
  for (const kind of ["endpoint", "page", "code"] as const) {
    const mine = reads.map((read, i) => ({ read, old: stored[i] ?? null })).filter(({ read }) => read.kind === kind);
    if (!mine.length) continue;
    const known = new Set(mine.flatMap(({ read, old }) => [...(old ?? read.items.flatMap(knownIds))]));
    const added = new Map(
      mine.filter(({ old }) => old).flatMap(({ read }) => read.items).filter((i) => !known.has(i.id)).map((i) => [i.id, i]),
    );
    const result = advance(findings, {
      company: company.id, kind, day, known, entries, pages,
      present: mine.flatMap(({ read }) => read.items),
      added: [...added.values()],
    });
    findings = result.findings;
    changes.push(...result.changes);
    for (const id of result.waiting) waiting.add(id);
  }
  // Findings are saved first. If the run stops here, the next one sees the same items and merges them.
  await store.saveFindings(findings);
  await Promise.all(reads.map((r, i) => store.saveKnown(company.id, r.source, [...(stored[i] ?? []), ...r.items.filter((x) => !waiting.has(x.id)).flatMap(knownIds)])));
  return { findings, changes };
}

export async function check(store: Store, companies: Company[], day: string, cacheDir: string) {
  let findings = await store.findings();
  const failures = await store.failures();
  const changes: Change[] = [];
  const problems: { company: Company; message: string; inARow: number }[] = [];
  // Reading waits on the network, so companies are read together and recorded in turn.
  const readings = await mapLimit(companies, COMPANIES_AT_ONCE, async (company) => ({ company, result: await tryReading(company, cacheDir) }));
  for (const { company, result } of readings) {
    if ("error" in result) {
      const inARow = (failures[company.id] ?? 0) + 1;
      failures[company.id] = inARow;
      problems.push({ company, message: result.error, inARow });
      continue;
    }
    delete failures[company.id];
    const saved = await record(store, company, day, result.ok.reads, result.ok.entries, findings);
    findings = saved.findings;
    changes.push(...saved.changes);
  }
  await store.saveFailures(failures);
  await readPreviews(store, companies, findings);
  return { changes, problems };
}
