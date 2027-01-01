// Builds the real page from saved findings and reads what a visitor would get.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { dayLabel, leadingDays, shortDate } from "../site/days";
import { type Day, type Entry, full, row, words } from "../site/draw";
import type { Finding } from "../src/findings";

const findings: Finding[] = [
  { company: "acme", kind: "endpoint", key: "/v1/zebras", firstSeen: "2026-12-29", items: ["GET /v1/zebras", "POST /v1/zebras"], summary: "List zebras", notPublic: true, state: "unannounced", docs: "https://acme.test/docs/zebras" },
  { company: "acme", kind: "endpoint", key: "DELETE /v1/agents/{}", firstSeen: "2026-12-31", items: ["DELETE /v1/agents/{}"], summary: "Delete <b>an</b> agent", notPublic: true, state: "unannounced" },
  { company: "globex", kind: "page", key: "https://globex.test/moon", firstSeen: "2026-12-29", items: ["https://globex.test/moon"], state: "announced", announcedOn: "2026-12-30", leadDays: 1, quote: "we went to the moon", link: "https://globex.test/log/moon?a=1&b=2#top" },
  { company: "acme", kind: "endpoint", key: "/v1/bulk", firstSeen: "2026-12-31", items: Array.from({ length: 20 }, (_, i) => `GET /v1/bulk/${i}`), state: "unannounced" },
  { company: "globex", kind: "endpoint", key: "/v1/lasers", firstSeen: "2026-12-01", items: ["GET /v1/lasers"], state: "withdrawn", withdrawnOn: "2026-12-29" },
];

let dir = "";
let html = "";
type Shown = { day: string; text: string; html: string };
let days: Shown[] = [];
let leads: Shown[] = [];
const part = (id: string) => html.match(new RegExp(`<script type="[^"]+" id="${id}">(.*?)</script>`, "s"))?.[1] ?? "";
const visible = (drawn: string) => drawn.replaceAll("<wbr>", "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
/** Draws each day the way the page does, from what the page was sent. */
function shown(draw: (entry: Entry) => string): Shown[] {
  const names = [...html.matchAll(/<label>.*?<span>(.*?)<\/span>/g)].map(([, name]) => name);
  const sent = `${part("newest")}\n${part("rest")}`.split("\n").filter(Boolean).map((line): Day => JSON.parse(line));
  return (JSON.parse(part("days")) as [string][]).map(([day], i) => {
    const drawn = (sent[i] ?? []).map(([company, entries]) => `${names[company]} ${entries.map(draw).join("")}`).join(" ");
    return { day, text: visible(drawn), html: drawn };
  });
}
beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "unannounced-site-"));
  writeFileSync(join(dir, "findings.json"), JSON.stringify(findings));
  mkdirSync(join(dir, "pictures"));
  for (const name of ["moon.webp", "old.webp"]) writeFileSync(join(dir, "pictures", name), name);
  writeFileSync(join(dir, "previews.json"), JSON.stringify({
    "https://globex.test/log/moon?a=1&b=2": { title: "We <went>", picture: "moon.webp" },
    "https://globex.test/moon": null,
    "https://globex.test/forgotten": { title: "Old", picture: "old.webp" },
  }));
  writeFileSync(join(dir, "companies.json"), JSON.stringify([
    { id: "globex", name: "Globex", specs: [], sitemaps: [], announcements: ["https://globex.test/log"] },
    { id: "acme", name: "Acme", specs: [], sitemaps: [], announcements: ["https://acme.test/log"] },
  ]));
  const run = Bun.spawn(["bun", join(import.meta.dir, "../site/build.ts"), join(dir, "out"), dir, join(dir, "companies.json")], { stderr: "pipe" });
  if (await run.exited) throw new Error(await new Response(run.stderr).text());
  html = readFileSync(join(dir, "out/index.html"), "utf8");
  days = shown(row);
  leads = shown(full);
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const on = (day: string) => days.find((d) => d.day === day)?.text ?? "";
const open = (day: string) => leads.find((d) => d.day === day)?.text ?? "";

test("days run from newest to oldest, and days without findings are left out", () => {
  expect(days.map((d) => d.day)).toEqual(["2026-12-31", "2026-12-29", "2026-12-01"]);
});

test("companies are listed by name, in the menu and within a day", () => {
  expect([...html.matchAll(/<input type="checkbox" value="([^"]+)"/g)].map(([, id]) => id)).toEqual(["acme", "globex"]);
  expect(on("2026-12-29")).toMatch(/Acme.*Globex/);
});

test("a finding is named by its address, never by a description of one of its endpoints", () => {
  expect(on("2026-12-29")).toContain("/v1/zebras 2 endpoints At least one marked not public");
  expect(on("2026-12-29")).toContain("GET /v1/zebras POST /v1/zebras");
  expect(html).not.toContain("List zebras");
  // The docs page is found by a similar name, so it is a guess.
  expect(html).not.toContain("acme.test/docs/zebras");
});

test("a single endpoint keeps the company's own description, as plain text", () => {
  expect(on("2026-12-31")).toContain("DELETE /v1/agents/{} Delete &lt;b&gt;an&lt;/b&gt; agent Marked not public");
  expect(days.map((d) => d.html).join()).not.toContain("<b>an</b>");
  // The data is inside a script, which text from another site must not be able to end.
  expect(part("newest")).not.toContain("<");
});

test("a changelog match shows its date and leads to the changelog, without quoting it", () => {
  expect(on("2026-12-29")).toContain("Changelog match Dec 30");
  for (const drawn of [days, leads]) {
    expect(drawn[1]?.html).toContain('<a class="match" href="https://globex.test/log/moon?a=1&amp;b=2#top" target="_blank" rel="noreferrer">Changelog match Dec 30</a>');
  }
  expect(html).not.toContain("we went to the moon");
  expect(html).not.toMatch(/\d+ days? early/);
});

test("a finding without a match says nothing about it, and nothing is highlighted", () => {
  expect(html).not.toContain("No changelog match");
  expect(days.map((d) => d.html).join()).not.toContain('<div class="status"></div>');
  expect(html).not.toContain("Highlighted");
  expect(html).not.toContain("--mark");
});

test("a removed endpoint is on the day it appeared and on the day it went away", () => {
  expect(on("2026-12-01")).toContain("GET /v1/lasers Removed Dec 29");
  expect(on("2026-12-29")).toContain("GET /v1/lasers Removed, first seen Dec 1");
});

test("days are named from the reader's own date", () => {
  expect(dayLabel("2026-12-31", "2026-12-31")).toBe("Today");
  expect(dayLabel("2026-12-30", "2026-12-31")).toBe("Yesterday");
  expect(dayLabel("2026-12-29", "2026-12-31")).toBe("Dec 29");
  // Across a new year.
  expect(dayLabel("2026-12-31", "2027-01-01")).toBe("Yesterday");
  expect(dayLabel("2026-12-29", "2027-01-01")).toBe("Dec 29");
  // Findings are dated in UTC, which can already be tomorrow for the reader.
  expect(dayLabel("2027-01-01", "2026-12-31")).toBe("Today");
  // The same month a year ago needs its year.
  expect(dayLabel("2026-01-13", "2026-12-31")).toBe("Jan 13, 2026");
  expect(dayLabel("2026-03-05", "2026-12-31")).toBe("Mar 5");
});

test("the open day shows every address without a click, and folds only a long group", () => {
  expect(open("2026-12-31")).toContain("Acme GET /v1/bulk/0");
  expect(open("2026-12-31")).toContain("GET /v1/bulk/5 14 more endpoints GET /v1/bulk/6");
  expect(open("2026-12-31")).toContain("DELETE /v1/agents/{} Delete &lt;b&gt;an&lt;/b&gt; agent Marked not public");
  expect(open("2026-12-29")).toContain("GET /v1/zebras POST /v1/zebras At least one marked not public");
});

test("the page is told how many findings each company has on each day", () => {
  expect(JSON.parse(part("days"))).toEqual([["2026-12-31", 0, 2], ["2026-12-29", 0, 1, 1, 2], ["2026-12-01", 1, 1]]);
});

test("the newest days are sent before the script, and the others after it", () => {
  expect(part("newest").split("\n")).toHaveLength(2);
  expect(part("rest").split("\n")).toHaveLength(1);
  expect(html.indexOf('id="newest"')).toBeLessThan(html.indexOf("<script>"));
  expect(html.indexOf('id="rest"')).toBeGreaterThan(html.indexOf("<script>"));
});

test("a folded day can be searched for anything it shows", () => {
  const searched = shown((entry) => ` ${words(entry)} `);
  expect(searched[1]?.text).toContain("/v1/zebras GET /v1/zebras POST /v1/zebras At least one marked not public");
  expect(searched[1]?.text).toContain("globex.test/moon Changelog match Dec 30");
});

test("previews are sent apart from the page, and only for links that are on it", () => {
  expect(JSON.parse(readFileSync(join(dir, "out/previews.json"), "utf8"))).toEqual({ "https://globex.test/log/moon?a=1&b=2": { title: "We <went>", picture: "moon.webp" } });
  expect(readdirSync(join(dir, "out/pictures"))).toEqual(["moon.webp"]);
  expect(html).not.toContain("moon.webp");
});

test("dates read as the browser would write them", () => {
  for (let i = 0; i < 800; i++) {
    const day = new Date(Date.UTC(2025, 0, 1) + i * 86_400_000).toISOString().slice(0, 10);
    const options = { month: "short", day: "numeric", timeZone: "UTC" } as const;
    expect([new Date(day).toLocaleDateString("en-US", options), new Date(day).toLocaleDateString("en-US", { ...options, year: "numeric" })]).toContain(shortDate(day, "2026-12-31"));
  }
});

test("the open day is today's, or the newest one when today has nothing", () => {
  expect(leadingDays(["2026-12-31", "2026-12-29"], "2026-12-31")).toEqual(["2026-12-31"]);
  expect(leadingDays(["2026-12-31", "2026-12-29"], "2027-01-02")).toEqual(["2026-12-31"]);
  // Already tomorrow in UTC: both days are the reader's today.
  expect(leadingDays(["2027-01-01", "2026-12-31", "2026-12-29"], "2026-12-31")).toEqual(["2027-01-01", "2026-12-31"]);
  expect(leadingDays([], "2026-12-31")).toEqual([]);
});
