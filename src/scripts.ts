import { mkdir, rename } from "node:fs/promises";
import { dirname } from "node:path";
import { getText, mapLimit, PAUSE_MS } from "./http";
import type { Item } from "./sources";

/** Raise this when `extract` changes, so remembered files are read again. */
const VERSION = 1;
const MAX_FILES = 5000;
/** Kept low on purpose. The first read of a large site takes a few minutes, and later reads only fetch new files. */
const AT_ONCE = 2;
type Script = { refs: string[]; items: Item[] };

const unescape = (s: string) =>
  s.replace(/\\u\{?([0-9a-fA-F]{2,6})\}?/g, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/\\x([0-9a-fA-F]{2})/g, (_, hex) => String.fromCharCode(parseInt(hex, 16)))
    .replace(/\\n/g, " ").replace(/\\(.)/g, "$1").replace(/\s+/g, " ").trim();

const TEXT_ID = "[\\w-]+(?:\\.[\\w-]+)+";
const STRING = "(?:\"((?:[^\"\\\\]|\\\\.)*)\"|'((?:[^'\\\\]|\\\\.)*)'|`((?:[^`\\\\]|\\\\.)*)`)";
const MESSAGE = new RegExp(`\\bid:["'\`](${TEXT_ID})["'\`],defaultMessage:${STRING}`, "g");
const MESSAGE_REVERSED = new RegExp(`\\bdefaultMessage:${STRING},id:["'\`](${TEXT_ID})["'\`]`, "g");
/** A family name directly followed by a version, so icon and package names are left out. */
const MODEL = /(?<![\w./-])((?:gpt|sora|composer|grok|claude|claude-(?:opus|sonnet|haiku|fable|mythos))-\d(?!p\b)[a-z0-9.]*(?:-[a-z0-9][a-z0-9.]*)*|o\d(?:-(?:mini|pro|preview|deep-research)))(?![\w/])/g;
const FLAG = /["'`]([a-z][a-z0-9]*(?:_[a-z0-9]+)+_(?:enabled|flag|gate|beta|experiment|rollout|launch|killswitch))["'`]/g;
const PATH = /["'`](\/[a-z][\w-]*(?:\/(?:[\w:$.@-]|\{[^{}"'`]*\}|\[[^\]"'`]*\])+)*)\/?["'`]/g;
const NOT_A_PAGE = /^\/(?:cdn|assets|static|_next|mnt|images?|img|icons?|fonts?|media|marketing-static|tmp|etc|usr|dev|home|bin|var|proc|opt|root|blog|cdn-cgi|sentinel)(?:\/|$)|\.[a-z0-9]{2,5}$/i;

const pathId = (path: string) =>
  `PATH ${path.replace(/\$?\{[^}]*\}|\[[^\]]*\]|(?<=\/)[:$][\w.]+[?*]?/g, "{}").replace(/(.)\/$/, "$1")}`;

/** React Router lists every page of the app in one file, each pointing at its parent. */
function manifestPaths(text: string): string[] {
  if (!/__reactRouterManifest\s*=/.test(text)) return [];
  const value = `(?:["']([^"']*)["']|undefined|null)`;
  const routes = new Map<string, { parent?: string; path: string }>();
  for (const m of text.matchAll(new RegExp(`["']?id["']?:["']([^"']+)["'],["']?parentId["']?:${value},["']?path["']?:${value}`, "g"))) {
    routes.set(m[1]!, { parent: m[2], path: m[3] ?? "" });
  }
  const full = (id: string | undefined, depth = 0): string => {
    const route = id === undefined ? undefined : routes.get(id);
    return route && depth < 20 ? `${full(route.parent, depth + 1)}/${route.path}` : "";
  };
  return [...routes.keys()].map((id) => full(id).replace(/\/+/g, "/").replace(/\/\*?$/, "")).filter((p) => p.length > 1);
}

export function extract(text: string): Item[] {
  const items = new Map<string, Item>();
  const message = (id: string, raw: string) => {
    const copy = unescape(raw);
    if (copy) items.set(`TEXT ${id}`, { id: `TEXT ${id}`, summary: copy.slice(0, 160), copy: Bun.hash(copy.toLowerCase()).toString(36) });
  };
  for (const m of text.matchAll(MESSAGE)) message(m[1]!, m[2] ?? m[3] ?? m[4] ?? "");
  for (const m of text.matchAll(MESSAGE_REVERSED)) message(m[4]!, m[1] ?? m[2] ?? m[3] ?? "");
  const add = (id: string) => items.has(id) || items.set(id, { id });
  for (const m of text.matchAll(MODEL)) add(`MODEL ${m[1]!.replace(/\.+$/, "")}`);
  for (const m of text.matchAll(FLAG)) add(`FLAG ${m[1]}`);
  for (const path of [...[...text.matchAll(PATH)].map((m) => m[1]!), ...manifestPaths(text)]) {
    if (path.length > 2 && path.length < 140 && !NOT_A_PAGE.test(path)) add(pathId(path));
  }
  return [...items.values()];
}

/** Finds the other scripts a script loads. Bundlers write these names relative to different places, but keep them in one folder. */
export function scriptRefs(text: string, from: string): string[] {
  const folder = new URL(".", from);
  const refs = new Set<string>();
  const add = (written: string) => {
    const name = written.replace(/^\.?\//, "");
    const parts = name.split("/");
    const file = parts.pop()!;
    // "static/chunks/a.js" belongs to "/_next/static/chunks/". A path that ends elsewhere is something else.
    if (parts.length && !folder.pathname.endsWith(`/${parts.join("/")}/`)) return;
    // Built files carry a hash. "punctuation.definition.block.js" is a name from a code highlighter.
    const pieces = file.slice(0, -3).split(".");
    const built = pieces.length === 1 ? /^[\w~-]{8,}$/.test(pieces[0]!) : pieces.some((p) => /^[\w~-]{6,}$/.test(p) && /\d/.test(p));
    if (built) refs.add(new URL(file, folder).href);
  };
  for (const m of text.matchAll(/["'`]([^"'`()\s<>=,${}]*\.js)["'`]/g)) add(m[1]!);
  for (const m of text.matchAll(/(\d+)===?\w+\?["'`][^"'`]*?\$\{\w+\}([\w.~-]*\.js)["'`]/g)) add(`${m[1]}${m[2]}`);
  return [...refs];
}

/**
 * Reads the scripts that a page gives to a visitor who is not signed in, and everything they load.
 * File names change when their content does, so a file that was read once is not downloaded again.
 * After a failure, the next run continues from the files that were read.
 */
export async function readScripts(pages: string[], cachePath: string): Promise<Item[]> {
  const saved = Bun.file(cachePath);
  const cache = (await saved.exists()) ? ((await saved.json()) as { version: number; scripts: Record<string, Script> }) : null;
  const old = cache?.version === VERSION ? cache.scripts : {};
  const scripts: Record<string, Script> = {};
  let missing = 0;
  const save = async (all: Record<string, Script>) => {
    await mkdir(dirname(cachePath), { recursive: true });
    await Bun.write(`${cachePath}.tmp`, JSON.stringify({ version: VERSION, scripts: all }));
    await rename(`${cachePath}.tmp`, cachePath);
  };

  let next = new Set<string>();
  for (const page of pages) {
    const html = await getText(page);
    const found = [...html.matchAll(/["'(=]((?:https?:\/\/|\/)[^"'()\s<>\\]*?\.js)(?:\?[^"'\s\\]*)?\\?["')]/g)]
      .map((m) => new URL(m[1]!, page))
      .filter((u) => u.host === new URL(page).host && !/\/(?:cdn-cgi|sentinel|analytics)\//.test(u.pathname));
    if (!found.length) throw new Error(`${page}: no scripts found`);
    for (const u of found) next.add(u.origin + u.pathname);
  }
  while (next.size) {
    const batch = [...next];
    if (Object.keys(scripts).length + batch.length > MAX_FILES) throw new Error(`${pages[0]}: more than ${MAX_FILES} scripts`);
    const read = await mapLimit(batch, AT_ONCE, async (url): Promise<Script | null> => {
      if (old[url]) return old[url];
      await Bun.sleep(PAUSE_MS);
      const text = await getText(url).catch((error: Error) => {
        if (error.message.endsWith("HTTP 404")) return null;
        throw error;
      });
      return text === null ? null : (old[url] = { refs: scriptRefs(text, url), items: extract(text) });
    }).catch(async (error) => {
      await save(old);
      throw error;
    });
    next = new Set();
    read.forEach((script, i) => {
      if (script) scripts[batch[i]!] = script;
      else missing++;
    });
    for (const script of read) for (const ref of script?.refs ?? []) if (!(ref in scripts) && !batch.includes(ref)) next.add(ref);
  }
  const count = Object.keys(scripts).length;
  // A few names in the code are not real files. Many missing files means a new version went out while we were reading.
  if (!count || missing > 5 + count * 0.03) throw new Error(`${pages[0]}: ${missing} of ${count + missing} scripts are missing`);

  await save(scripts);
  const items = new Map<string, Item>();
  for (const script of Object.values(scripts)) for (const item of script.items) items.set(item.id, item);
  if (!items.size) throw new Error(`${pages[0]}: nothing readable in ${count} scripts`);
  return [...items.values()];
}
