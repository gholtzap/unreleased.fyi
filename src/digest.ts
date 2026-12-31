import type { Company } from "./config";
import type { Change, Finding } from "./findings";

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;
const LIMIT = 25;

const NAMES: Record<string, string> = { TEXT: "Interface text", PATH: "Page path", MODEL: "Model name", FLAG: "Flag" };

export function describe(f: Finding): string {
  if (f.kind === "code") {
    const [, tag = "", name = ""] = f.key.match(/^([A-Z]+) (.*)/) ?? [];
    const count = f.items.length > 1 ? ` (${plural(f.items.length, tag === "TEXT" ? "string" : "path")})` : "";
    return `- ${NAMES[tag] ?? "Script"} \`${name}\`${count}${f.summary ? `: ${f.summary}` : ""}`.replace(/([^.!?])$/, "$1.");
  }
  const what = f.items.length === 1 ? `\`${f.items[0]}\`` : `\`${f.key}\` (${plural(f.items.length, f.kind)})`;
  const parts = [what];
  if (f.summary) parts.push(f.summary);
  if (f.notPublic) parts.push("It is marked not public in the company's own spec.");
  if (f.docs) parts.push(`A public page may cover it: ${f.docs}`);
  return `- ${parts.map((s) => (/[.!?]$/.test(s) ? s : `${s}.`)).join(" ")}`;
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
