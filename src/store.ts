import { mkdir, rename } from "node:fs/promises";
import { dirname, join } from "node:path";
import { type Finding, isFinding } from "./findings";
import { type Check, either, isNull, isNumber, type Json, listOf, parseJson, recordOf } from "./json";
import { isPreview, type Preview } from "./previews";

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

  findings = () => this.json("findings.json", listOf(isFinding), []);
  saveFindings = (findings: Finding[]) => this.write(join(this.dir, "findings.json"), JSON.stringify(findings, null, 1) + "\n");

  /** Failed runs in a row, by company. */
  failures = () => this.json("failures.json", recordOf(isNumber), {});
  saveFailures = (f: Record<string, number>) => this.write(join(this.dir, "failures.json"), JSON.stringify(f, null, 1) + "\n");

  /** What linked pages say about themselves, by address. Null means a page has nothing to show or cannot be read. */
  previews = () => this.json("previews.json", recordOf(either(isPreview, isNull)), {});
  savePreviews = (previews: Record<string, Preview | null>) =>
    this.write(join(this.dir, "previews.json"), JSON.stringify(Object.fromEntries(Object.entries(previews).sort(([a], [b]) => (a < b ? -1 : 1))), null, 1) + "\n");
  picturePath = (name: string) => join(this.dir, "pictures", name);
  /** Named after its contents, so pages that share a picture share the file. */
  async savePicture(bytes: Uint8Array): Promise<string> {
    const name = `${Bun.hash(bytes).toString(36)}.webp`;
    await this.write(this.picturePath(name), bytes);
    return name;
  }

  private knownPath = (company: string, source: string) => join(this.dir, "known", company, `${source}.txt`);
  private async json<T extends Json>(name: string, check: Check<T>, empty: T): Promise<T> {
    const path = join(this.dir, name);
    const file = Bun.file(path);
    if (!(await file.exists())) return empty;
    const saved = parseJson(await file.text());
    if (!check(saved)) throw new Error(`${path}: the saved data does not have the expected fields`);
    return saved;
  }
  private async write(path: string, text: string | Uint8Array) {
    await mkdir(dirname(path), { recursive: true });
    await Bun.write(`${path}.tmp`, text);
    await rename(`${path}.tmp`, path);
  }
}
