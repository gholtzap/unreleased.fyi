import type { Company } from "./config";
import type { Change, Finding } from "./findings";

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;
const LIMIT = 25;

export function describe(f: Finding): string {
  const what = f.items.length === 1 ? `\`${f.items[0]}\`` : `\`${f.key}\` (${plural(f.items.length, f.kind)})`;
  const notes = [
    f.summary,
    f.notPublic && "It is marked not public in the company's own spec.",
    f.docs && `A public page may cover it: ${f.docs}`,
  ].filter(Boolean);
  return `- ${[what, ...notes].map((s) => (/[.!?]$/.test(s as string) ? s : `${s}.`)).join(" ")}`;
}

export function digest(changes: Change[], companies: Company[]): string {
  const blocks: string[] = [];
  for (const company of companies) {
    const mine = changes.filter((c) => c.finding.company === company.id);
    if (!mine.length) continue;
    const of = (type: Change["type"]) => mine.filter((c) => c.type === type).map((c) => c.finding);
    const lines = [`## ${company.name}`];
    const section = (title: string, findings: Finding[], line: (f: Finding) => string) => {
      if (!findings.length) return;
      lines.push("", `**${title}**`, "", ...findings.slice(0, LIMIT).map(line));
      if (findings.length > LIMIT) lines.push(`- And ${findings.length - LIMIT} more in \`state/findings.json\`.`);
    };
    // Items with no public page come first, because they are the least known.
    section("New, and not in the changelog", of("found").sort((a, b) => Number(!!a.docs) - Number(!!b.docs)), describe);
    section("Now announced", of("announced"), (f) =>
      f.state === "announced" ? `- \`${f.key}\`, ${plural(Math.max(0, f.leadDays), "day")} after it first appeared. Changelog: "${f.quote}"` : "");
    section("Withdrawn", of("withdrawn"), (f) => `- \`${f.key}\` was removed. It first appeared on ${f.firstSeen}.`);
    blocks.push(lines.join("\n"));
  }
  return blocks.length ? blocks.join("\n\n") + "\n" : "";
}
