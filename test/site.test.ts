// Builds the real page from saved findings and reads what a visitor would get.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { dayLabel, leadingDays } from "../site/days";
import type { Finding } from "../src/findings";

const findings: Finding[] = [
  { company: "acme", kind: "endpoint", key: "/v1/zebras", firstSeen: "2026-12-29", items: ["GET /v1/zebras", "POST /v1/zebras"], summary: "List zebras", notPublic: true, state: "unannounced", docs: "https://acme.test/docs/zebras" },
  { company: "acme", kind: "endpoint", key: "DELETE /v1/agents/{}", firstSeen: "2026-12-31", items: ["DELETE /v1/agents/{}"], summary: "Delete <b>an</b> agent", notPublic: true, state: "unannounced" },
  { company: "globex", kind: "page", key: "https://globex.test/moon", firstSeen: "2026-12-29", items: ["https://globex.test/moon"], state: "announced", announcedOn: "2026-12-30", leadDays: 1, quote: "we went to the moon" },
  { company: "acme", kind: "endpoint", key: "/v1/bulk", firstSeen: "2026-12-31", items: Array.from({ length: 20 }, (_, i) => `GET /v1/bulk/${i}`), state: "unannounced" },
  { company: "globex", kind: "endpoint", key: "/v1/lasers", firstSeen: "2026-12-01", items: ["GET /v1/lasers"], state: "withdrawn", withdrawnOn: "2026-12-29" },
];

let dir = "";
let html = "";
type Day = { day: string; text: string };
let days: Day[] = [];
let leads: Day[] = [];
/** Each element of a class as its day and its text. */
const read = (tag: string, name: string): Day[] => html.split(`<${tag} class="${name}" data-day="`).slice(1).map((part) => ({
  day: part.slice(0, 10),
  text: part.slice(part.indexOf(">") + 1).split(/<section|<div id="earlier"|<details class="day"|<script/)[0]!.replaceAll("<wbr>", "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim(),
}));
beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "unannounced-site-"));
  writeFileSync(join(dir, "findings.json"), JSON.stringify(findings));
  writeFileSync(join(dir, "companies.json"), JSON.stringify([
    { id: "globex", name: "Globex", specs: [], sitemaps: [], announcements: ["https://globex.test/log"] },
    { id: "acme", name: "Acme", specs: [], sitemaps: [], announcements: ["https://acme.test/log"] },
  ]));
  const run = Bun.spawn(["bun", join(import.meta.dir, "../site/build.ts"), join(dir, "out"), dir, join(dir, "companies.json")], { stderr: "pipe" });
  if (await run.exited) throw new Error(await new Response(run.stderr).text());
  html = readFileSync(join(dir, "out/index.html"), "utf8");
  days = read("details", "day");
  leads = read("section", "lead");
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const on = (day: string) => days.find((d) => d.day === day)?.text ?? "";
const open = (day: string) => leads.find((d) => d.day === day)?.text ?? "";

test("days run from newest to oldest, and days without findings are left out", () => {
  expect(days.map((d) => d.day)).toEqual(["2026-12-31", "2026-12-29", "2026-12-01"]);
});

test("companies are listed by name, in the menu and within a day", () => {
  expect([...html.matchAll(/<option value="([^"]+)"/g)].map(([, id]) => id)).toEqual(["acme", "globex"]);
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
  expect(html).not.toContain("<b>an</b>");
});

test("a changelog match shows its date and exact words, and claims nothing more", () => {
  expect(on("2026-12-29")).toContain("Changelog match Dec 30");
  expect(on("2026-12-29")).toContain("we went to the moon");
  expect(html).not.toMatch(/\d+ days? early/);
});

test("a finding without a match says so in the same plain words, and nothing is highlighted", () => {
  expect(on("2026-12-31")).toContain("Marked not public No changelog match");
  expect(on("2026-12-29")).toContain("At least one marked not public No changelog match");
  expect(days.map((d) => d.text).join().match(/No changelog match/g)).toHaveLength(3);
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
  expect(open("2026-12-31")).toContain("DELETE /v1/agents/{} Delete &lt;b&gt;an&lt;/b&gt; agent Marked not public No changelog match");
  expect(open("2026-12-29")).toContain("GET /v1/zebras POST /v1/zebras At least one marked not public No changelog match");
});

test("each company's newest days can be opened, so a filter always has one to show", () => {
  expect(leads.map((d) => d.day)).toEqual(["2026-12-31", "2026-12-29", "2026-12-01"]);
  expect(open("2026-12-01")).toContain("Globex GET /v1/lasers Removed Dec 29");
});

test("the open day is today's, or the newest one when today has nothing", () => {
  expect(leadingDays(["2026-12-31", "2026-12-29"], "2026-12-31")).toEqual(["2026-12-31"]);
  expect(leadingDays(["2026-12-31", "2026-12-29"], "2027-01-02")).toEqual(["2026-12-31"]);
  // Already tomorrow in UTC: both days are the reader's today.
  expect(leadingDays(["2027-01-01", "2026-12-31", "2026-12-29"], "2026-12-31")).toEqual(["2027-01-01", "2026-12-31"]);
  expect(leadingDays([], "2026-12-31")).toEqual([]);
});
