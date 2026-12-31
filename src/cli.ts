import { mkdir } from "node:fs/promises";
import { dirname, join } from "node:path";
import { parseArgs } from "node:util";
import { backfill } from "./backfill";
import { loadCompanies } from "./config";
import { describe, digest } from "./digest";
import { check } from "./run";
import { Store } from "./store";

const USAGE = `Usage:
  bun run check    [--company id]                       Look for new endpoints and pages
  bun run report   [--company id]                       List everything still unannounced
  bun run backfill --company id --since 2026-09-01      Replay a spec's Git history
Options: --config file  --state folder  --digest file  --cache folder  --now time`;
/** At four runs a day, this is one full day without a reading. */
const RED_AFTER = 4;

const root = join(import.meta.dir, "..");
const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: {
    company: { type: "string" }, since: { type: "string" }, digest: { type: "string" }, now: { type: "string" },
    config: { type: "string", default: join(root, "companies.json") },
    cache: { type: "string", default: join(root, ".cache") },
    state: { type: "string", default: join(root, "state") },
  },
});

const all = await loadCompanies(values.config);
const companies = values.company ? all.filter((c) => c.id === values.company) : all;
if (!companies.length) throw new Error(`No company called "${values.company}" in ${values.config}`);
const store = new Store(values.state);
const day = new Date(values.now ?? Date.now()).toISOString().slice(0, 10);

switch (positionals[0]) {
  case "check": {
    const { changes, problems } = await check(store, companies, day, values.cache);
    const text = digest(changes, companies);
    if (text && values.digest) {
      await mkdir(dirname(values.digest), { recursive: true });
      await Bun.write(values.digest, text);
    }
    console.log(text || "Nothing new.");
    for (const p of problems) console.error(`Could not read ${p.company.name} (${p.inARow} in a row): ${p.message}`);
    if (problems.some((p) => p.inARow >= RED_AFTER)) process.exitCode = 1;
    break;
  }
  case "report": {
    const findings = await store.findings();
    for (const c of companies) {
      const open = findings.filter((f) => f.company === c.id && f.state === "unannounced").sort((a, b) => a.firstSeen.localeCompare(b.firstSeen));
      if (!open.length) continue;
      console.log(`## ${c.name}\n`);
      for (const [title, group] of [["No public page found", open.filter((f) => !f.docs)], ["Has a public page", open.filter((f) => f.docs)]] as const) {
        if (group.length) console.log(`**${title}**\n\n${group.map((f) => `${describe(f)} First seen ${f.firstSeen}.`).join("\n")}\n`);
      }
    }
    break;
  }
  case "backfill": {
    const [company] = companies;
    if (!values.company || !company || !values.since || !/^\d{4}-\d\d-\d\d$/.test(values.since)) throw new Error(USAGE);
    await backfill(store, company, values.since);
    break;
  }
  default:
    console.error(USAGE);
    process.exitCode = 1;
}
