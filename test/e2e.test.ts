// Runs the real command against a small company site served from this process.
import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

type Reply = string | number;
let site: Record<string, Reply> = {};
let server: ReturnType<typeof Bun.serve>;
let dir = "";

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
      const reply = site[new URL(req.url).pathname.slice(1)];
      if (typeof reply === "string") return new Response(reply);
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
  const proc = Bun.spawn(
    ["bun", join(import.meta.dir, "../src/cli.ts"), "check", "--config", join(dir, "companies.json"),
      "--state", join(dir, "state"), "--digest", digest, "--now", `${day}T12:00:00Z`],
    { stdout: "pipe", stderr: "pipe", env: { ...process.env, UNANNOUNCED_RETRY_MS: "1" } },
  );
  const [out, err, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
  return { code, log: out + err, digest: existsSync(digest) ? readFileSync(digest, "utf8") : "" };
}
const findings = () => JSON.parse(readFileSync(join(dir, "state/findings.json"), "utf8")) as any[];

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
  expect(findings()[0]).toMatchObject({ state: "unannounced", firstSeen: "2026-06-02" });
  expect(findings()[0].items).toHaveLength(3);

  expect((await check("2026-06-03")).digest).toBe("");

  site["changelog.md"] = `### June 20, 2026\n\nMemory stores let agents keep notes.\n\n${OLD_NEWS}`;
  const closed = await check("2026-06-21");
  expect(findings()[0]).toMatchObject({ state: "announced", announcedOn: "2026-06-20", leadDays: 18 });
  expect(closed.digest).toContain("18 days");
});

test("something announced the same day is not reported", async () => {
  await check("2026-06-01");
  site["openapi.json"] = spec({ ...BASE_SPEC, "/v1/exports": { get: op("List exports") } });
  site["changelog.md"] = `### June 2, 2026\n\nThe Exports API is available.\n\n${OLD_NEWS}`;
  expect((await check("2026-06-02")).digest).toBe("");
  expect(findings()[0]).toMatchObject({ state: "announced", leadDays: 0 });
});

test("an old changelog entry does not hide a new endpoint with the same word", async () => {
  await check("2026-06-01");
  site["openapi.json"] = spec({ ...BASE_SPEC, "/v1/memory": { get: op("Read memory") } });
  await check("2026-06-02");
  expect(findings()[0].state).toBe("unannounced");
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
  expect(findings()[0].state).toBe("withdrawn");
  site["openapi.json"] = more;
  await check("2026-06-04");
  expect(findings()).toHaveLength(1);
  expect(findings()[0]).toMatchObject({ state: "unannounced", firstSeen: "2026-06-02" });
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

test("a docs page that appears later is attached to the open finding", async () => {
  await check("2026-06-01");
  site["openapi.json"] = spec({ ...BASE_SPEC, "/v1/gift_cards": { get: op("List gift cards") } });
  await check("2026-06-02");
  expect(findings()[0].docs).toBeUndefined();
  site["docs.xml"] = urls("/docs/agents", "/docs/payments/gift-cards");
  await check("2026-06-03");
  expect(findings()[0]).toMatchObject({ state: "unannounced", docs: "https://acme.test/docs/payments/gift-cards" });
});

test("a top-level resource closes on its own name", async () => {
  await check("2026-06-01");
  site["openapi.json"] = spec({ ...BASE_SPEC, "/suppressions": { get: op("List suppressions") }, "/usage": { get: op("Read usage") } });
  await check("2026-06-02");
  site["changelog.md"] = `### June 20, 2026\n\nSee usage in the dashboard.\n\n${OLD_NEWS}`;
  await check("2026-06-20");
  expect(findings().map((f) => f.state)).toEqual(["unannounced", "unannounced"]);
  site["changelog.md"] = `### June 28, 2026\n\nManage email suppressions. Read limits with the Account Usage API.\n\n${OLD_NEWS}`;
  await check("2026-06-28");
  expect(findings().map((f) => f.state)).toEqual(["announced", "announced"]);
});
