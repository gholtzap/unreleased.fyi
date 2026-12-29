import { mkdir, rename } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { Finding } from "./findings";

/** State is plain files so that Git shows exactly what changed and when. */
export class Store {
  constructor(private dir: string) {}

  /** Null means the source has never been read. */
  async known(company: string, source: string): Promise<Set<string> | null> {
    const file = Bun.file(this.knownPath(company, source));
    return (await file.exists()) ? new Set((await file.text()).split("\n").filter(Boolean)) : null;
  }
  saveKnown = (company: string, source: string, ids: Iterable<string>) =>
    this.write(this.knownPath(company, source), [...new Set(ids)].sort().join("\n") + "\n");

  findings = () => this.json<Finding[]>("findings.json", []);
  saveFindings = (findings: Finding[]) => this.write(join(this.dir, "findings.json"), JSON.stringify(findings, null, 1) + "\n");

  /** Failed runs in a row, by company. */
  failures = () => this.json<Record<string, number>>("failures.json", {});
  saveFailures = (f: Record<string, number>) => this.write(join(this.dir, "failures.json"), JSON.stringify(f, null, 1) + "\n");

  private knownPath = (company: string, source: string) => join(this.dir, "known", company, `${source}.txt`);
  private async json<T>(name: string, empty: T): Promise<T> {
    const file = Bun.file(join(this.dir, name));
    return (await file.exists()) ? ((await file.json()) as T) : empty;
  }
  private async write(path: string, text: string) {
    await mkdir(dirname(path), { recursive: true });
    await Bun.write(`${path}.tmp`, text);
    await rename(`${path}.tmp`, path);
  }
}
