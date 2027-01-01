// Runs the real command against a small company site served from this process.
import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type Finding, isFinding } from "../src/findings";
import { listOf, parseJson } from "../src/json";

const areFindings = listOf(isFinding);

type Reply = string | number | Blob;
let site: Record<string, Reply> = {};
let server: ReturnType<typeof Bun.serve>;
let dir = "";
let requests: string[] = [];

const spec = (paths: Record<string, object>) => JSON.stringify({ openapi: "3.1.0", paths });
const op = (summary: string, extra = {}) => ({ summary, ...extra });
const urls = (...paths: string[]) =>
  `<urlset>${paths.map((p) => `<url><loc>https://acme.test${p}</loc></url>`).join("")}</urlset>`;
const index = (...children: string[]) =>
  `<sitemapindex>${children.map((c) => `<sitemap><loc>${server.url}${c}</loc></sitemap>`).join("")}</sitemapindex>`;

const BASE_SPEC = { "/v1/agents": { get: op("List agents") }, "/v1/agents/{agent_id}": { get: op("Get an agent") } };
const OLD_NEWS = "# Changelog\n\n### March 1, 2026\n\nAgents are here. We also store memory now.\n\n### January 5, 2026\n\nHello.\n";

beforeAll(() => {
  server = Bun.serve({
    port: 0,
    fetch(req) {
      const name = new URL(req.url).pathname.slice(1);
      requests.push(name);
      const reply = site[name];
      if (reply === "challenge") return new Response("Just a moment...", { status: 429, headers: { "cf-mitigated": "challenge" } });
      if (typeof reply === "string" || reply instanceof Blob) return new Response(reply);
      return new Response("no", { status: reply ?? 404 });
    },
  });
});
afterAll(() => server.stop(true));

beforeEach(() => {
  if (dir) rmSync(dir, { recursive: true, force: true });
  dir = mkdtempSync(join(tmpdir(), "unannounced-"));
  site = {
    "openapi.json": spec(BASE_SPEC),
    // The translated part is missing on purpose: it must never be requested.
    "sitemap.xml": index("pages.xml", "docs.xml", "pages__de.xml"),
    "pages.xml": urls("/", "/pricing", "/features/agents"),
    "docs.xml": urls("/docs/agents"),
    "changelog.md": OLD_NEWS,
  };
  writeFileSync(
    join(dir, "companies.json"),
    JSON.stringify([
      {
        id: "acme",
        name: "Acme",
        specs: [{ id: "api", url: `${server.url}openapi.json`, format: "openapi" }],
        sitemaps: [`${server.url}sitemap.xml`],
        announcements: [`${server.url}changelog.md`],
      },
    ]),
  );
});

async function check(day: string) {
  const digest = join(dir, "digest.md");
  rmSync(digest, { force: true });
  requests = [];
  const proc = Bun.spawn(
    ["bun", join(import.meta.dir, "../src/cli.ts"), "check", "--config", join(dir, "companies.json"),
      "--state", join(dir, "state"), "--digest", digest, "--cache", join(dir, "cache"), "--now", `${day}T12:00:00Z`],
    { stdout: "pipe", stderr: "pipe", env: { ...process.env, UNANNOUNCED_RETRY_MS: "1" } },
  );
  const [out, err, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
  return { code, log: out + err, digest: existsSync(digest) ? readFileSync(digest, "utf8") : "" };
}
function findings(): Finding[] {
  const saved = parseJson(readFileSync(join(dir, "state/findings.json"), "utf8"));
  if (!areFindings(saved)) throw new Error("findings.json holds something that is not a finding");
  return saved;
}
function firstFinding(): Finding {
  const [first] = findings();
  if (!first) throw new Error("There are no findings");
  return first;
}

test("the first run records what exists and reports nothing", async () => {
  const run = await check("2026-06-01");
  expect(run.code).toBe(0);
  expect(run.digest).toBe("");
  expect(findings()).toEqual([]);
});

test("a new endpoint is reported once, then closed with its lead time when the changelog names it", async () => {
  await check("2026-06-01");
  site["openapi.json"] = spec({
    ...BASE_SPEC,
    "/v1/agents/memory_stores": { get: op("List memory stores"), post: op("Create a memory store") },
    "/v1/agents/memory_stores/{store_id}/items": { get: op("List items") },
  });
  const found = await check("2026-06-02");
  expect(found.digest).toContain("Acme");
  expect(found.digest).toContain("/v1/agents/memory_stores");
  expect(findings()).toHaveLength(1);
  expect(firstFinding()).toMatchObject({ state: "unannounced", firstSeen: "2026-06-02" });
  expect(firstFinding().items).toHaveLength(3);

  expect((await check("2026-06-03")).digest).toBe("");

  site["changelog.md"] = `### June 20, 2026\n\nMemory stores let agents keep notes.\n\n${OLD_NEWS}`;
  const closed = await check("2026-06-21");
  expect(firstFinding()).toMatchObject({ state: "announced", announcedOn: "2026-06-20", leadDays: 18 });
  expect(closed.digest).toContain("18 days");
});

test("something announced the same day is not reported", async () => {
  await check("2026-06-01");
  site["openapi.json"] = spec({ ...BASE_SPEC, "/v1/exports": { get: op("List exports") } });
  site["changelog.md"] = `### June 2, 2026\n\nThe Exports API is available.\n\n${OLD_NEWS}`;
  expect((await check("2026-06-02")).digest).toBe("");
  expect(firstFinding()).toMatchObject({ state: "announced", leadDays: 0 });
});

test("an old changelog entry does not hide a new endpoint with the same word", async () => {
  await check("2026-06-01");
  site["openapi.json"] = spec({ ...BASE_SPEC, "/v1/memory": { get: op("Read memory") } });
  await check("2026-06-02");
  expect(firstFinding().state).toBe("unannounced");
});

test("a new page is reported, while blog posts, translations and renamed parameters are not", async () => {
  await check("2026-06-01");
  site["pages.xml"] = urls("/", "/pricing", "/features/agents", "/features/voice-cloning", "/blog/hiring", "/de/features/agents");
  site["openapi.json"] = spec({ "/v1/agents": BASE_SPEC["/v1/agents"], "/v1/agents/{id}": { get: op("Get an agent") } });
  const run = await check("2026-06-02");
  expect(findings().map((f) => f.key)).toEqual(["https://acme.test/features/voice-cloning"]);
  expect(run.digest).toContain("voice-cloning");
});

test("a failed source records nothing, so the next good run still finds the change", async () => {
  await check("2026-06-01");
  site["docs.xml"] = 500;
  site["pages.xml"] = urls("/", "/pricing", "/features/agents", "/features/voice-cloning");
  const bad = await check("2026-06-02");
  expect(bad.log).toContain("docs.xml");
  expect(findings()).toEqual([]);
  site["docs.xml"] = urls("/docs/agents");
  await check("2026-06-03");
  expect(findings()).toHaveLength(1);
});

test("an unreadable changelog stops that company, because nothing can be called unannounced", async () => {
  await check("2026-06-01");
  site["openapi.json"] = spec({ ...BASE_SPEC, "/v1/exports": { get: op("List exports") } });
  site["changelog.md"] = "<html>Just a moment...</html>";
  const run = await check("2026-06-02");
  expect(findings()).toEqual([]);
  expect(run.log).toContain("changelog.md");
});

test("repeated failures turn the run red", async () => {
  await check("2026-06-01");
  site["openapi.json"] = 503;
  const codes = [];
  for (const day of ["02", "03", "04", "05"]) codes.push((await check(`2026-06-${day}`)).code);
  expect(codes).toEqual([0, 0, 0, 1]);
});

test("an endpoint that disappears is withdrawn, and reopens if it returns", async () => {
  await check("2026-06-01");
  const more = spec({ ...BASE_SPEC, "/v1/exports": { get: op("List exports", { "x-acmeNotPublic": true }) } });
  site["openapi.json"] = more;
  expect((await check("2026-06-02")).digest).toContain("marked not public");
  site["openapi.json"] = spec(BASE_SPEC);
  expect((await check("2026-06-03")).digest).toContain("removed");
  expect(firstFinding().state).toBe("withdrawn");
  site["openapi.json"] = more;
  await check("2026-06-04");
  expect(findings()).toHaveLength(1);
  expect(firstFinding()).toMatchObject({ state: "unannounced", firstSeen: "2026-06-02" });
});

test("a common word used for something else does not close a finding", async () => {
  await check("2026-06-01");
  site["openapi.json"] = spec({
    ...BASE_SPEC,
    "/v1/agents/{agent_id}/traces": { get: op("List traces") },
    "/v1/billing/contracts": { get: op("List contracts") },
    "/v1/tools/acme_code/managed_settings": { get: op("Read managed settings") },
    "/v1/agents/{agent_id}": { get: op("Get an agent"), delete: op("Delete an agent") },
  });
  await check("2026-06-02");
  expect(findings().map((f) => f.key).sort()).toEqual([
    "/v1/agents/{}/traces", "/v1/billing/contracts", "/v1/tools/acme_code/managed_settings", "DELETE /v1/agents/{}",
  ]);
  site["changelog.md"] = `### June 20, 2026\n\nTeams trace attack paths with Acme Code. We refined error contracts. Agents are faster.\n\n${OLD_NEWS}`;
  await check("2026-06-21");
  expect(findings().map((f) => f.state)).toEqual(Array(4).fill("unannounced"));

  site["changelog.md"] = `### July 1, 2026\n\n- Agents now return traces.\n- The Contracts API is here.\n- Admins get managed settings.\n- You can delete an agent.\n\n${OLD_NEWS}`;
  await check("2026-07-02");
  expect(findings().map((f) => f.state)).toEqual(Array(4).fill("announced"));
});

test("one shared word, or words far apart, do not close a finding", async () => {
  await check("2026-06-01");
  site["openapi.json"] = spec({
    ...BASE_SPEC,
    "/v1/teams": { get: op("List teams") },
    "/v1/avatar": { get: op("Get an avatar") },
    "/v1/runners/deprecations": { get: op("List deprecations") },
    "/v1/policies/copilot_in_the_cloud": { get: op("Read the policy") },
    "/v1/chats/{chat_id}/delete": { post: op("Delete a chat") },
  });
  await check("2026-06-02");
  expect(findings()).toHaveLength(5);
  site["changelog.md"] = `### June 3, 2026\n\nTeams collaborate faster. Models deprecated: see the deprecation date. We launched Avatar backgrounds. Where Copilot cloud tasks run. POST /v1/chats/{id}/keys returns a new error.\n\n${OLD_NEWS}`;
  await check("2026-06-04");
  expect(findings().map((f) => f.state)).toEqual(Array(5).fill("unannounced"));
});

test("an entry that names the exact address wins over an earlier one with similar words", async () => {
  await check("2026-06-01");
  site["openapi.json"] = spec({ ...BASE_SPEC, "/v1/runners/{runner_id}/policies": { get: op("List policies") } });
  await check("2026-06-02");
  site["changelog.md"] = `### June 5, 2026\n\nCall GET /v1/runners/:runner_id/policies to list them.\n\n### June 3, 2026\n\nRunner policies are easier to read.\n\n${OLD_NEWS}`;
  await check("2026-06-06");
  expect(firstFinding()).toMatchObject({ state: "announced", announcedOn: "2026-06-05" });
});

test("a docs page that appears later is attached to the open finding", async () => {
  await check("2026-06-01");
  site["openapi.json"] = spec({ ...BASE_SPEC, "/v1/gift_cards": { get: op("List gift cards") } });
  await check("2026-06-02");
  expect(firstFinding().docs).toBeUndefined();
  site["docs.xml"] = urls("/docs/agents", "/docs/payments/gift-cards");
  await check("2026-06-03");
  expect(firstFinding()).toMatchObject({ state: "unannounced", docs: "https://acme.test/docs/payments/gift-cards" });
});

test("a top-level resource closes on its own name", async () => {
  await check("2026-06-01");
  site["openapi.json"] = spec({ ...BASE_SPEC, "/suppressions": { get: op("List suppressions") }, "/usage": { get: op("Read usage") } });
  await check("2026-06-02");
  site["changelog.md"] = `### June 20, 2026\n\nSee usage in the dashboard.\n\n${OLD_NEWS}`;
  await check("2026-06-20");
  expect(findings().map((f) => f.state)).toEqual(["unannounced", "unannounced"]);
  site["changelog.md"] = `### June 28, 2026\n\nIntroducing Suppressions. Read limits with the Account Usage API.\n\n${OLD_NEWS}`;
  await check("2026-06-28");
  expect(findings().map((f) => f.state)).toEqual(["announced", "announced"]);
});

// An app page that loads one script, which loads others from the same folder in the ways real bundlers write it.
const message = (id: string, text: string) => `{id:"${id}",defaultMessage:"${text}"}`;
const BASE_TEXT = [message("settings.profile.title", "Your profile"), message("settings.profile.save", "Save")];
function app(chunk: string, name = "c1.aaaa1111") {
  site["app"] = `<html><script src="/build/assets/main.${Bun.hash(name).toString(36)}.js"></script><script src="https://other.test/x.js"></script></html>`;
  for (const key of Object.keys(site)) if (key.startsWith("build/")) delete site[key];
  site[`build/assets/main.${Bun.hash(name).toString(36)}.js`] =
    `import("./${name}.js");n=e=>77===e?\`assets/\${e}.bbbb2222.js\`:0;x="assets/style.dddd4444.js";s="punctuation.definition.block.js"`;
  site[`build/assets/${name}.js`] = chunk;
  site["build/assets/77.bbbb2222.js"] = `r="/settings/profile";m="gpt-5-mini"`;
  site["build/assets/style.dddd4444.js"] = `[${BASE_TEXT.join()}]`;
}
async function appCompany() {
  app("x=1");
  writeFileSync(
    join(dir, "companies.json"),
    JSON.stringify([{ id: "acme-app", name: "Acme app", specs: [], sitemaps: [], scripts: [`${server.url}app`], announcements: [`${server.url}changelog.md`] }]),
  );
  const first = await check("2026-06-01");
  expect(first.log).toContain("Nothing new");
  expect(first.code).toBe(0);
  expect(findings()).toEqual([]);
  expect(requests.some((r) => r.includes("punctuation"))).toBe(false);
}
const VAULT = [message("settings.vault.title", "Secret vault"), message("settings.vault.add", "Add a \\u201csecret\\u201d"), message("settings.vault.empty", "No secrets yet")];

test("new interface text, page paths, models and flags in scripts are reported", async () => {
  await appCompany();
  app(`[${VAULT.join()}];p="/settings/vault/\${encodeURIComponent(e.id)}";m="gpt-9-zebra";d="gpt-9-zebra-2026-06-01";k="gpt-5-mini-2026-06-01";f("vault_sharing_enabled")`, "c2.cccc3333");
  const run = await check("2026-06-02");
  expect(findings().map((f) => f.key).sort()).toEqual([
    "FLAG vault_sharing_enabled", "MODEL gpt-9-zebra", "PATH /settings/vault", "TEXT settings.vault",
  ]);
  expect(run.digest).toContain("Secret vault");
  expect(run.digest).toContain("Add a \u201csecret\u201d");
  // Files already read keep their names, so they are not downloaded again.
  expect(requests).not.toContain("build/assets/77.bbbb2222.js");
  expect((await check("2026-06-03")).digest).toBe("");

  site["changelog.md"] = `### June 9, 2026\n\nMeet GPT-9 Zebra. Share a vault from Settings.\n\n${OLD_NEWS}`;
  await check("2026-06-09");
  const state = Object.fromEntries(findings().map((f) => [f.key, f.state]));
  expect(state["MODEL gpt-9-zebra"]).toBe("announced");
  expect(state["FLAG vault_sharing_enabled"]).toBe("unannounced");
});

test("reworded labels and text that only moved are not reported", async () => {
  await appCompany();
  app(`[${message("settings.profile.hint", "Shown to your team")},${message("account.card.a", "Your profile")},${message("account.card.b", "Save")}]`, "c3.eeee5555");
  await check("2026-06-02");
  expect(findings()).toEqual([]);
});

test("a feature that arrives a few strings at a time is reported once there is enough of it", async () => {
  await appCompany();
  app(`[${VAULT.slice(0, 2).join()}]`, "c4.ffff6666");
  await check("2026-06-02");
  expect(findings()).toEqual([]);
  app(`[${VAULT.join()}]`, "c5.abab7777");
  await check("2026-06-03");
  expect(findings().map((f) => f.key)).toEqual(["TEXT settings.vault"]);
});

test("text that leaves the scripts does not count as withdrawn, because sites serve several builds at once", async () => {
  await appCompany();
  app(`[${VAULT.join()}]`, "c6.cdcd8888");
  await check("2026-06-02");
  app("x=2", "c7.efef9999");
  expect((await check("2026-06-03")).digest).toBe("");
  expect(firstFinding().state).toBe("unannounced");
});

test("a script that fails to load records nothing for that site", async () => {
  await appCompany();
  app(`[${VAULT.join()}]`, "c8.adad1234");
  site["build/assets/style.dddd4444.js"] = `[${BASE_TEXT.join()}]`;
  site["build/assets/c8.adad1234.js"] = 503;
  const bad = await check("2026-06-02");
  expect(bad.log).toContain("c8.adad1234.js");
  expect(findings()).toEqual([]);
});

test("ordinary words from interface text ids do not close a finding, but a product name does", async () => {
  await appCompany();
  const group = (id: string) => ["a", "b", "c"].map((k) => message(`${id}.${k}`, `${id} ${k}`)).join();
  app(`[${group("taxPrep.header")},${group("settings.calculator")},${group("settings.moonrise")}]`, "d1.aaaa4321");
  site["changelog.md"] = `### June 2, 2026\n\nAdded refreshed authentication headers. The chat now opens a calculator faster. Try Moonrise today.\n\n${OLD_NEWS}`;
  await check("2026-06-02");
  expect(Object.fromEntries(findings().map((f) => [f.key, f.state]))).toEqual({
    "TEXT taxPrep.header": "unannounced", "TEXT settings.calculator": "unannounced", "TEXT settings.moonrise": "announced",
  });
});

test("many new strings directly inside an existing group are reported together", async () => {
  await appCompany();
  app(`[${Array.from({ length: 12 }, (_, i) => message(`settings.profile.badge${i}`, `Badge number ${i}`)).join()}]`, "d2.bbbb4321");
  await check("2026-06-02");
  expect(findings().map((f) => [f.key, f.items.length])).toEqual([["TEXT settings.profile.*", 12]]);
});

test("a site that refuses the reader is left alone, and the next run continues from what was read", async () => {
  await appCompany();
  app(`[${VAULT.join()}]`, "e1.aaaa8765");
  const part = (i: number) => `part${i}.abcd${1000 + i}.js`;
  const later = Array.from({ length: 40 }, (_, i) => part(i));
  site["build/assets/e1.aaaa8765.js"] += later.map((f) => `;import("./${f}")`).join("");
  for (const f of later) site[`build/assets/${f}`] = "x=1";
  site[`build/assets/${part(10)}`] = "challenge";
  const refused = await check("2026-06-02");
  expect(refused.log).toContain("refuses automated visitors");
  expect(findings()).toEqual([]);
  expect(requests.filter((r) => r.endsWith(part(10))).length).toBe(1);
  expect(requests.some((r) => r.endsWith(part(20)))).toBe(false);

  site[`build/assets/${part(10)}`] = "x=1";
  await check("2026-06-03");
  expect(requests.some((r) => r.endsWith(part(2)))).toBe(false);
  expect(requests.some((r) => r.endsWith(part(20)))).toBe(true);
  expect(findings().map((f) => f.key)).toEqual(["TEXT settings.vault"]);
});

test("saved findings with the wrong shape stop the run and are left as they were", async () => {
  await check("2026-06-01");
  const damaged = JSON.stringify([{ company: "acme", kind: "endpoint", key: "/v1/exports", firstSeen: "2026-06-01", items: ["GET /v1/exports"], state: "announced" }]);
  writeFileSync(join(dir, "state/findings.json"), damaged);
  const run = await check("2026-06-02");
  expect(run.code).not.toBe(0);
  expect(run.log).toContain("findings.json");
  expect(readFileSync(join(dir, "state/findings.json"), "utf8")).toBe(damaged);
});

/** Changes one setting of the test company. */
function configure(change: object) {
  const path = join(dir, "companies.json");
  const listed = parseJson(readFileSync(path, "utf8"));
  if (!Array.isArray(listed)) throw new Error("companies.json is not a list");
  writeFileSync(path, JSON.stringify(listed.map((company) => Object.assign({}, company, change))));
}

test("only pages in the chosen part of a sitemap are followed", async () => {
  configure({ onlyPages: ["/us/"] });
  await check("2026-06-01");
  site["pages.xml"] = urls("/", "/pricing", "/features/agents", "/us/moonrise", "/ca/moonrise");
  await check("2026-06-02");
  expect(findings().map((f) => f.key)).toEqual(["https://acme.test/us/moonrise"]);
});

test("scripts on another host are read only when that host is listed", async () => {
  await appCompany();
  // The same server under another name stands in for a site's own file host.
  const files = `http://127.0.0.1:${server.port}/`;
  site["app"] += `<script src="${files}cdn/extra.eeee5555.js"></script>`;
  site["cdn/extra.eeee5555.js"] = `f("moonrise_sharing_enabled")`;
  await check("2026-06-02");
  expect(requests).not.toContain("cdn/extra.eeee5555.js");
  configure({ scriptHosts: [new URL(files).host] });
  await check("2026-06-03");
  expect(findings().map((f) => f.key)).toEqual(["FLAG moonrise_sharing_enabled"]);
});

const DATED = {
  "a feed that wraps its dates": `<?xml version="1.0"?><feed><entry><link rel="self" href="https://acme.test/feed"/><link href="https://acme.test/blog/moonrise?a=1&amp;b=2"/><updated><![CDATA[2026-06-02T14:59:13.771Z]]></updated><title><![CDATA[Meet Moonrise]]></title></entry></feed>`,
  "a page that writes dates only for machines": `<html><body><article><time dateTime="2026-06-02T10:00:00Z">2 hours ago</time><h2>Meet Moonrise</h2></article></body></html>`,
  "a page that writes dates with dots": `<html><body><h2>2026.06.02</h2><a href="/changelog/moonrise"><p>Meet Moonrise</p></a><a href="/about">About</a></body></html>`,
  // "bumped_at" is the last reply, not the announcement.
  "a forum's list of topics": JSON.stringify({ topic_list: { topics: [{ title: "Hello", created_at: "2026-06-03T01:00:00.000Z", bumped_at: "2026-06-08T00:00:00Z", slug: "hello" }, { title: "Meet Moonrise", excerpt: "Hello", created_at: "2026-06-02T21:45:04.119Z", bumped_at: "2026-06-09T00:00:00Z", slug: "meet-moonrise", id: 7 }] } }),
};
/** Where each of them says the entry is. The third of them names no address, so its page is used. */
const LINKS: Record<string, string> = {
  "a feed that wraps its dates": "https://acme.test/blog/moonrise?a=1&b=2",
  "a page that writes dates only for machines": "/changelog",
  "a page that writes dates with dots": "/changelog/moonrise",
  "a forum's list of topics": "/t/meet-moonrise/7",
};
for (const [name, text] of Object.entries(DATED)) {
  test(`announcements are read from ${name}`, async () => {
    site["changelog.md"] = text;
    await check("2026-06-01");
    site["pages.xml"] = urls("/", "/pricing", "/features/agents", "/moonrise");
    const run = await check("2026-06-03");
    expect(run.log).not.toContain("Could not read");
    expect(firstFinding()).toMatchObject({ state: "announced", announcedOn: "2026-06-02", link: new URL(LINKS[name] ?? "", server.url).href });
  });
}

const PNG = new Blob([Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64")]);
test("a linked page is read once for its own title, description and picture", async () => {
  const post = (head: string) => `<html><head>${head}</head><body><svg><title>Logo</title></svg></body></html>`;
  await check("2026-06-01");
  site["openapi.json"] = spec({ ...BASE_SPEC, "/v1/moonrise": { get: op("Get Moonrise") }, "/v1/sunset": { get: op("Get Sunset") }, "/v1/router": { get: op("Get Router") } });
  const at = (day: string, title: string, link: string) => `<item><title>${title}</title><link>${link}</link><pubDate>${day} Jun 2026</pubDate></item>`;
  // The last one is an address on a home network, which must never be read and then shown to everyone.
  site["changelog.md"] = `<rss>${at("2", "Meet Moonrise", `${server.url}moonrise#top`)}${at("2", "Meet Sunset", `${server.url}sunset`)}${at("2", "Meet Router", "http://192.168.1.1/")}</rss>`;
  site["moonrise"] = post(`<title>Moonrise | Acme</title><meta property="og:title" content="Moonrise &amp; more"><meta name="description" content="It&#39;s  here"><meta property="og:image" content="/moon.png"><link rel="icon" href="/broken.png" type="image/png">`);
  site["moon.png"] = PNG;
  site["broken.png"] = "not a picture";
  const run = await check("2026-06-02");
  expect(run.code).toBe(0);
  const previews = () => parseJson(readFileSync(join(dir, "state/previews.json"), "utf8"));
  const picture = readdirSync(join(dir, "state/pictures"));
  expect(picture).toHaveLength(1);
  // Sunset's page does not exist, so it is not asked for again.
  expect(previews()).toEqual({ [`${server.url}moonrise`]: { title: "Moonrise & more", description: "It's here", picture: picture[0] ?? "" }, [`${server.url}sunset`]: null });
  await check("2026-06-03");
  expect(requests).not.toContain("moonrise");
  expect(requests).not.toContain("sunset");
});

test("a linked page that is down is asked for again, and does not fail the run", async () => {
  await check("2026-06-01");
  site["openapi.json"] = spec({ ...BASE_SPEC, "/v1/moonrise": { get: op("Get Moonrise") } });
  site["changelog.md"] = `<rss><item><title>Meet Moonrise</title><link>${server.url}moonrise</link><pubDate>2 Jun 2026</pubDate></item></rss>`;
  site["moonrise"] = 503;
  const run = await check("2026-06-02");
  expect(run.code).toBe(0);
  expect(run.log).toContain("No preview for");
  site["moonrise"] = "<title>Moonrise</title>";
  await check("2026-06-03");
  expect(parseJson(readFileSync(join(dir, "state/previews.json"), "utf8"))).toEqual({ [`${server.url}moonrise`]: { title: "Moonrise" } });
});

test("a long blog post announces only what its title or summary names", async () => {
  const post = (title: string, summary: string) =>
    `<item><title>${title}</title><description>${summary}</description><pubDate>Tue, 02 Jun 2026 00:00:00 GMT</pubDate><content:encoded><![CDATA[Leave no inbox unread, and export your thoughts.]]></content:encoded></item>`;
  configure({ announcements: [], blogs: [`${server.url}blog.xml`] });
  site["blog.xml"] = `<rss><channel>${post("Announcing Moonrise", "It is here")}${post("How we work", "Our habits")}</channel></rss>`;
  await check("2026-06-01");
  site["openapi.json"] = spec({ ...BASE_SPEC, "/v1/inboxes": { get: op("List inboxes") }, "/v1/moonrise": { get: op("Get Moonrise") } });
  await check("2026-06-02");
  expect(Object.fromEntries(findings().map((f) => [f.key, f.state]))).toEqual({ "/v1/inboxes": "unannounced", "/v1/moonrise": "announced" });
});

test("names in code that are not real files do not stop a site from being read", async () => {
  await appCompany();
  app(`[${VAULT.join()}];i={"./sprites-1f3fd-40.js":"700173"};w("service-worker.js")`, "f1.aaaa9876");
  // Some file hosts answer "forbidden" when a file does not exist.
  site["build/assets/service-worker.js"] = 403;
  await check("2026-06-02");
  expect(requests).not.toContain("build/assets/sprites-1f3fd-40.js");
  expect(requests).toContain("build/assets/service-worker.js");
  expect(findings().map((f) => f.key)).toEqual(["TEXT settings.vault"]);
});

test("a script that the page itself loads must be readable", async () => {
  await appCompany();
  app(`[${VAULT.join()}]`, "f2.bbbb9876");
  site["app"] += `<script src="/build/assets/more.cccc9876.js"></script>`;
  site["build/assets/more.cccc9876.js"] = 403;
  const bad = await check("2026-06-02");
  expect(bad.log).toContain("more.cccc9876.js");
  expect(findings()).toEqual([]);
});

test("a script whose name is put together from a number is read under its full name", async () => {
  await appCompany();
  app(`if(928873===e)return""+e+".b76a52f6.js"`, "f3.dddd9876");
  site["build/assets/928873.b76a52f6.js"] = `[${VAULT.join()}]`;
  await check("2026-06-02");
  expect(requests).not.toContain("build/assets/.b76a52f6.js");
  expect(findings().map((f) => f.key)).toEqual(["TEXT settings.vault"]);
});
