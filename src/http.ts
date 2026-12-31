const RETRY_MS = Number(process.env.UNANNOUNCED_RETRY_MS ?? 1500);
/** The pause between files when reading many from one site. */
export const PAUSE_MS = RETRY_MS / 10;
const MAX_BYTES = 80 * 1024 * 1024;

/** Reads one public file. Never sends credentials. */
export async function getText(url: string): Promise<string> {
  let last = "";
  for (let attempt = 0; attempt < 3; attempt++) {
    if (attempt) await Bun.sleep(RETRY_MS * attempt);
    let res: Response;
    try {
      res = await fetch(url, {
        headers: { "user-agent": "unannounced/1.0 (public page monitor)" },
        signal: AbortSignal.timeout(45_000),
      });
      if (res.ok) {
        const bytes = new Uint8Array(await res.arrayBuffer());
        if (bytes.length > MAX_BYTES) throw new Error("larger than 80 MB");
        const plain = bytes[0] === 0x1f && bytes[1] === 0x8b ? Bun.gunzipSync(bytes) : bytes;
        return new TextDecoder().decode(plain);
      }
      last = `HTTP ${res.status}`;
      await res.body?.cancel();
      // A bot challenge is an answer: do not ask again.
      if (res.headers.get("cf-mitigated") === "challenge") {
        last = `HTTP ${res.status}, the site refuses automated visitors`;
        break;
      }
      if (res.status < 500 && res.status !== 429) break;
    } catch (error) {
      last = error instanceof Error ? error.message : String(error);
    }
  }
  throw new Error(`${url}: ${last}`);
}

/** Runs work over a list with a limit on how much is in flight. Stops at the first error. Results keep the list's order. */
export async function mapLimit<T, R>(items: T[], limit: number, work: (item: T) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  let failed = false;
  const worker = async () => {
    while (next < items.length && !failed) {
      const i = next++;
      try {
        results[i] = await work(items[i]!);
      } catch (error) {
        failed = true;
        throw error;
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}
