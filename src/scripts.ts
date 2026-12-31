import { mkdir, rename } from "node:fs/promises";
import { dirname } from "node:path";
import { getText, getTextIfFound, mapLimit, PAUSE_MS } from "./http";
import { isBoolean, isNumber, isString, listOf, optional, parseJson, recordOf, shape } from "./json";
import type { Item } from "./sources";

/** Raise this when `extract` changes, so remembered files are read again. */
const VERSION = 1;
const MAX_FILES = 5000;
/** File hosts answer with any of these when a file does not exist. */
const ABSENT = [400, 403, 404];
/** Kept low on purpose. The first read of a large site takes a few minutes, and later reads only fetch new files. */
const AT_ONCE = 2;
type Script = { refs: string[]; items: Item[] };
type Cache = { version: number; scripts: Record<string, Script> };
const isCache = shape<Cache>({
  version: isNumber,
  scripts: recordOf(shape<Script>({
    refs: listOf(isString),
    items: listOf(shape<Item>({ id: isString, summary: optional(isString), notPublic: optional(isBoolean), copy: optional(isString) })),
  })),
});
/** What earlier runs read. Nothing, when the file is from another version. */
async function readCache(path: string): Promise<Record<string, Script>> {
  const file = Bun.file(path);
  if (!(await file.exists())) return {};
  const cache = parseJson(await file.text());
  return isCache(cache) && cache.version === VERSION ? cache.scripts : {};
}

const unescape = (s: string) =>
  s.replace(/\\u\{?([0-9a-fA-F]{2,6})\}?/g, (_: string, hex: string) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/\\x([0-9a-fA-F]{2})/g, (_: string, hex: string) => String.fromCharCode(parseInt(hex, 16)))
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
  const routes = new Map<string, { parent: string | undefined; path: string }>();
  for (const [, id = "", parent, path = ""] of text.matchAll(new RegExp(`["']?id["']?:["']([^"']+)["'],["']?parentId["']?:${value},["']?path["']?:${value}`, "g"))) {
    routes.set(id, { parent, path });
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
  for (const [, id = "", a, b, c] of text.matchAll(MESSAGE)) message(id, a ?? b ?? c ?? "");
  for (const [, a, b, c, id = ""] of text.matchAll(MESSAGE_REVERSED)) message(id, a ?? b ?? c ?? "");
  const add = (id: string) => {
    if (!items.has(id)) items.set(id, { id });
  };
  for (const [, name = ""] of text.matchAll(MODEL)) add(`MODEL ${name.replace(/\.+$/, "")}`);
  for (const [, name = ""] of text.matchAll(FLAG)) add(`FLAG ${name}`);
  for (const path of [...[...text.matchAll(PATH)].flatMap((m) => m[1] ?? []), ...manifestPaths(text)]) {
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
    const file = parts.pop() ?? "";
    // "static/chunks/a.js" belongs to "/_next/static/chunks/". A path that ends elsewhere is something else.
    if (parts.length && !folder.pathname.endsWith(`/${parts.join("/")}/`)) return;
    // Built files carry a hash. "punctuation.definition.block.js" is a name from a code highlighter.
    const pieces = file.slice(0, -3).split(".");
    const built = pieces.length === 1 ? pieces.every((p) => /^[\w~-]{8,}$/.test(p)) : pieces.some((p) => /^[\w~-]{6,}$/.test(p) && /\d/.test(p));
    if (built) refs.add(new URL(file, folder).href);
  };
  // A name used as a key, as in {"./a.js":"123"}, is a module inside this file. A name like ".b76a.js" is the end of one.
  for (const [, opening, name = "", colon] of text.matchAll(/([{,]\s*)?["'`]([^"'`()\s<>=,${}]*\.js)["'`](\s*:)?/g)) {
    if (!(opening && colon) && !/^\.\w/.test(name)) add(name);
  }
  for (const [, number = "", rest = ""] of text.matchAll(/(\d+)===?\w+\?["'`][^"'`]*?\$\{\w+\}([\w.~-]*\.js)["'`]/g)) add(`${number}${rest}`);
  for (const [, number = "", rest = ""] of text.matchAll(/(\d+)===\w+\)return\s*["'`]{2}\+\w+\+["'`](\.[\w.~-]*\.js)["'`]/g)) add(`${number}${rest}`);
  return [...refs];
}

/**
 * Reads the scripts that a page gives to a visitor who is not signed in, and everything they load.
 * File names change when their content does, so a file that was read once is not downloaded again.
 * After a failure, the next run continues from the files that were read.
 */
export async function readScripts(pages: string[], hosts: string[], cachePath: string): Promise<Item[]> {
  const old = await readCache(cachePath);
  const scripts: Record<string, Script> = {};
  let missing = 0;
  const onPage = new Set<string>();
  const save = async (all: Record<string, Script>) => {
    await mkdir(dirname(cachePath), { recursive: true });
    await Bun.write(`${cachePath}.tmp`, JSON.stringify({ version: VERSION, scripts: all }));
    await rename(`${cachePath}.tmp`, cachePath);
  };

  const readOne = async (url: string): Promise<{ url: string; script: Script | null }> => {
    if (old[url]) return { url, script: old[url] };
    await Bun.sleep(PAUSE_MS);
    const text = await getTextIfFound(url, onPage.has(url) ? [404] : ABSENT);
    if (text === null) return { url, script: null };
    const script = { refs: scriptRefs(text, url), items: extract(text) };
    old[url] = script;
    return { url, script };
  };
  const readBatch = async (batch: string[]) => {
    try {
      return await mapLimit(batch, AT_ONCE, readOne);
    } catch (error) {
      await save(old);
      throw error;
    }
  };

  for (const page of pages) {
    const html = await getText(page);
    const found = [...html.matchAll(/["'(=]((?:https?:\/\/|\/)[^"'()\s<>\\]*?\.js)(?:\?[^"'\s\\]*)?\\?["')]/g)]
      .map(([, address = ""]) => new URL(address, page))
      .filter((u) => [new URL(page).host, ...hosts].includes(u.host) && !/\/(?:cdn-cgi|sentinel|analytics)\//.test(u.pathname));
    if (!found.length) throw new Error(`${page}: no scripts found`);
    for (const u of found) onPage.add(u.origin + u.pathname);
  }
  let next = new Set(onPage);
  while (next.size) {
    const batch = [...next];
    if (Object.keys(scripts).length + batch.length > MAX_FILES) throw new Error(`${pages[0]}: more than ${MAX_FILES} scripts`);
    const read = await readBatch(batch);
    next = new Set();
    for (const { url, script } of read) {
      if (script) scripts[url] = script;
      else missing++;
    }
    for (const { script } of read) for (const ref of script?.refs ?? []) if (!(ref in scripts) && !batch.includes(ref)) next.add(ref);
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
