const RETRY_MS = Number(process.env["UNANNOUNCED_RETRY_MS"] ?? 1500);
/** The pause between files when reading many from one site. */
export const PAUSE_MS = RETRY_MS / 10;
const MAX_BYTES = 80 * 1024 * 1024;

export const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/** A file that could not be read. `status` is missing when the site never answered, or when it refuses automated visitors. */
export class ReadError extends Error {
  constructor(message: string, readonly status: number | undefined, readonly refused: boolean) {
    super(message);
  }
}

/** Reads a file that may not exist. Only the answers in `absent` give null; every other failure is an error. */
export async function getTextIfFound(url: string, absent = [404]): Promise<string | null> {
  try {
    return await getText(url);
  } catch (error) {
    if (error instanceof ReadError && error.status && absent.includes(error.status)) return null;
    throw error;
  }
}

export const getText = async (url: string) => new TextDecoder().decode((await getFile(url)).bytes);

/** Reads one public file. Never sends credentials. `url` in the answer is where the file was in the end. */
export async function getFile(url: string): Promise<{ bytes: Uint8Array<ArrayBuffer>; url: string }> {
  let last = "";
  let refused = false;
  let status: number | undefined;
  for (let attempt = 0; attempt < 3; attempt++) {
    if (attempt) await Bun.sleep(RETRY_MS * attempt);
    status = undefined;
    try {
      const res = await fetch(url, {
        headers: { "user-agent": "unannounced/1.0 (public page monitor)" },
        signal: AbortSignal.timeout(45_000),
      });
      if (res.ok) {
        const bytes = new Uint8Array(await res.arrayBuffer());
        if (bytes.length > MAX_BYTES) throw new Error("larger than 80 MB");
        return { bytes: bytes[0] === 0x1f && bytes[1] === 0x8b ? Bun.gunzipSync(bytes) : bytes, url: res.url };
      }
      status = res.status;
      last = `HTTP ${res.status}`;
      await res.body?.cancel();
      // A bot challenge is an answer: do not ask again.
      if (res.headers.get("cf-mitigated") === "challenge") {
        last = `HTTP ${res.status}, the site refuses automated visitors`;
        status = undefined;
        refused = true;
        break;
      }
      if (res.status < 500 && res.status !== 429) break;
    } catch (error) {
      last = messageOf(error);
    }
  }
  throw new ReadError(`${url}: ${last}`, status, refused);
}

/** Runs work over a list with a limit on how much is in flight. Stops at the first error. Results keep the list's order. */
export async function mapLimit<T, R>(items: T[], limit: number, work: (item: T) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length);
  // The workers share one queue, so each item is taken once.
  const queue = items.entries();
  let failed = false;
  const worker = async () => {
    for (const [i, item] of queue) {
      if (failed) return;
      try {
        results[i] = await work(item);
      } catch (error) {
        failed = true;
        throw error;
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}
