import { readAnnouncements } from "./announcements";
import { type Company, specUrl } from "./config";
import type { Finding } from "./findings";
import { getTextIfFound, mapLimit } from "./http";
import { isString, listOf, parseJson, shape } from "./json";
import { parseSpec } from "./sources";
import { type Read, record } from "./run";
import type { Store } from "./store";

type Commit = { sha: string; day: string };
type GitHubCommit = { sha: string; commit: { committer: { date: string } } };
const isGitHubCommits = listOf(shape<GitHubCommit>({ sha: isString, commit: shape({ committer: shape({ date: isString }) }) }));

/** The last commit of each day that touched the file, oldest first. */
async function dailyCommits(repo: string, ref: string, path: string, since: string): Promise<Commit[]> {
  const byDay = new Map<string, Commit>();
  const token = process.env["GITHUB_TOKEN"];
  for (let page = 1; ; page++) {
    const url = `https://api.github.com/repos/${repo}/commits?sha=${ref}&path=${encodeURIComponent(path)}&since=${since}T00:00:00Z&per_page=100&page=${page}`;
    const res = await fetch(url, { headers: token ? { authorization: `Bearer ${token}` } : {} });
    if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
    const batch = parseJson(await res.text());
    if (!isGitHubCommits(batch)) throw new Error(`${url}: not a list of commits`);
    for (const c of batch) {
      const day = c.commit.committer.date.slice(0, 10);
      if (!byDay.has(day)) byDay.set(day, { sha: c.sha, day });
    }
    if (batch.length < 100) return [...byDay.values()].reverse();
  }
}

/** Replays a spec's Git history through the same rules as a live run. Sitemaps have no history to replay. */
export async function backfill(store: Store, company: Company, since: string) {
  const entries = await readAnnouncements(company.announcements);
  let findings: Finding[] = await store.findings();
  if (findings.some((f) => f.company === company.id)) throw new Error(`${company.id} already has findings`);
  for (const spec of company.specs) {
    if (!("github" in spec)) continue;
    if (await store.known(company.id, spec.id)) throw new Error(`${company.id}/${spec.id} has already been read`);
    const commits = await dailyCommits(spec.github, spec.ref, spec.path, since);
    const reads = await mapLimit(commits, 6, async ({ sha, day }): Promise<{ day: string; read: Read } | null> => {
      // The file may not exist yet, or may have been removed, at this commit.
      const text = await getTextIfFound(specUrl(spec, sha));
      return text === null ? null : { day, read: { source: spec.id, kind: "endpoint", items: parseSpec(text, spec.format) } };
    });
    for (const step of reads) {
      if (step) ({ findings } = await record(store, company, step.day, [step.read], entries, findings));
    }
    console.log(`${company.name}: replayed ${reads.filter(Boolean).length} days`);
  }
}
