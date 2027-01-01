// Names the days from the reader's own date, opens the newest one, and filters by companies.
import { dayLabel, leadingDays } from "./days";
import { type Day, type Entry, escape, full, row, words } from "./draw";
import { glide } from "./motion";
import "./preview";

function find<T extends HTMLElement>(id: string, type: new () => T): T {
  const node = document.getElementById(id);
  if (!(node instanceof type)) throw new Error(`The page has no "${id}" of the right kind`);
  return node;
}
function within<T extends HTMLElement>(parent: HTMLElement, selector: string): T {
  const node = parent.querySelector<T>(selector);
  if (!node) throw new Error(`An element has no "${selector}"`);
  return node;
}
const button = find("company", HTMLButtonElement);
const menu = find("companies", HTMLElement);
const all = within<HTMLButtonElement>(menu, "button");
/** The companies, in the order that the data numbers them. */
const boxes = [...menu.querySelectorAll("input")].map((node) => ({ node, name: node.labels?.[0]?.textContent.trim() ?? "" }));
/** The lines of the menu, from top to bottom. */
const lines: { node: HTMLElement; name: string }[] = [{ node: all, name: all.textContent.trim() }, ...boxes];
const nothing = find("nothing", HTMLElement);
const earlier = find("earlier", HTMLElement);

/** Days run from newest to oldest. Each is its date, then a company and its number of findings, and so on. */
const index: [day: string, ...counts: number[]][] = JSON.parse(find("days", HTMLScriptElement).text);
/** What was found on each day, as text until someone looks at it. */
const saved = find("newest", HTMLScriptElement).text.split("\n");

/** Runs once everything has arrived. The older days come after the script. */
function loaded(run: () => void) {
  if (document.readyState === "loading") addEventListener("DOMContentLoaded", run, { once: true });
  else run();
}

addEventListener("DOMContentLoaded", () => {
  const rest = find("rest", HTMLScriptElement).text;
  if (rest) saved.push(...rest.split("\n"));
});

const blocks = (at: number, draw: (entry: Entry) => string) => (JSON.parse(saved[at] ?? "[]") as Day)
  .map(([company, entries]) => `<div class="company" data-company="${company}"><h3>${escape(boxes[company]?.name ?? "")}</h3><ul>${entries.map(draw).join("")}</ul></div>`).join("");

earlier.innerHTML = index.map(([day]) => `<details class="day" data-day="${day}"><summary><h2></h2><span class="names"></span><span class="dots" aria-hidden="true"></span><span class="count"></span></summary><div class="found"></div></details>`).join("");
const days = index.map(([day, ...counts], at) => {
  const node = earlier.children[at];
  if (!(node instanceof HTMLDetailsElement)) throw new Error(`${day} was not drawn`);
  const companies = counts.flatMap((company, i) => (i % 2 ? [] : [{ company, count: counts[i + 1] ?? 0 }]));
  return { day, at, node, companies, heading: within(node, "h2"), names: within(node, ".names"), dots: within(node, ".dots"), count: within(node, ".count"), found: within(node, ".found"), shown: "", filled: false };
});
type Line = (typeof days)[number];

let chosen = new Set<number>();
const isChosen = (company: number) => !chosen.size || chosen.has(company);
function hideOthers(node: HTMLElement) {
  for (const block of node.querySelectorAll<HTMLElement>(".company")) block.hidden = !isChosen(Number(block.dataset["company"]));
}

/** One dot for each finding: full rows of 25, then what is left. Each part is its last dot with the others as its shadows, because hundreds of elements are slow to lay out. */
function dots(count: number): string {
  const block = (across: number, down: number) => {
    if (!across || !down) return "";
    const others = Array.from({ length: across * down - 1 }, (_, i) => `${-9 * ((i + 1) % across)}px ${-9 * Math.floor((i + 1) / across)}px`);
    return `<i style="margin:${9 * (down - 1)}px 0 0 ${9 * (across - 1)}px;box-shadow:${others.join() || "none"}"></i>`;
  };
  return block(25, Math.floor(count / 25)) + block(count % 25, 1);
}

/** Draws an earlier day when it is first opened. */
function fill(line: Line) {
  if (line.filled) return;
  line.filled = true;
  line.found.innerHTML = blocks(line.at, row);
  hideOthers(line.found);
}

const leads = new Map<Line, HTMLElement>();
/** A day as the page's main content. */
function lead(line: Line): HTMLElement {
  const drawn = leads.get(line);
  if (drawn) return drawn;
  const node = document.createElement("section");
  node.className = "lead";
  node.dataset["day"] = line.day;
  node.innerHTML = `<h2></h2>${blocks(line.at, full)}`;
  const older = [...leads].filter(([{ at }]) => at > line.at).sort(([a], [b]) => a.at - b.at)[0]?.[1];
  (older ?? earlier).before(node);
  leads.set(line, node);
  return node;
}

function draw() {
  const now = new Date();
  const today = [now.getFullYear(), now.getMonth() + 1, now.getDate()].map((n) => String(n).padStart(2, "0")).join("-");

  const asked = new Set(location.hash.slice(1).split(","));
  for (const { node } of boxes) node.checked = asked.has(node.value);
  const picked = boxes.filter(({ node }) => node.checked);
  chosen = new Set(picked.map((box) => boxes.indexOf(box)));
  const label = !picked.length ? "All companies" : picked.length > 2 ? `${picked.length} companies` : picked.map(({ name }) => name).join(", ");
  within(button, "span").textContent = label;
  button.ariaLabel = `Companies: ${label}`;
  button.classList.toggle("chosen", picked.length > 0);
  all.ariaPressed = String(!picked.length);
  // The menu opens with the first chosen line focused.
  for (const { node } of lines) node.autofocus = node === (picked[0]?.node ?? all);

  const found = days.map((line) => ({ line, companies: line.companies.filter(({ company }) => isChosen(company)) }));
  const open = leadingDays(found.filter(({ companies }) => companies.length).map(({ line }) => line.day), today);
  nothing.hidden = open.some((day) => dayLabel(day, today) === "Today");

  for (const { line } of found) if (open.includes(line.day)) lead(line);
  for (const [{ day }, node] of leads) {
    node.hidden = !open.includes(day);
    hideOthers(node);
    const heading = within(node, "h2");
    heading.textContent = dayLabel(day, today);
    // A second "Today" continues the first.
    heading.hidden = open.indexOf(day) > 0;
  }
  for (const { line, companies } of found) {
    line.node.hidden = !companies.length || open.includes(line.day);
    // Most days look the same after a change.
    const shown = `${dayLabel(line.day, today)} ${companies.map(({ company }) => company).join()}`;
    if (line.node.hidden || line.shown === shown) continue;
    line.shown = shown;
    line.heading.textContent = dayLabel(line.day, today);
    line.names.textContent = companies.map(({ company }) => boxes[company]?.name).join(", ");
    const count = companies.reduce((sum, each) => sum + each.count, 0);
    line.count.textContent = String(count);
    line.dots.innerHTML = dots(count);
    if (line.filled) hideOthers(line.found);
  }
}
/** Everything a filter can move. */
const movable = () => [nothing, ...document.querySelectorAll<HTMLElement>(".lead h2, .lead .company"), ...days.map(({ node }) => node)];
/** Draws the page again and shows what moved. An older day can only be drawn once it has arrived. */
const redraw = () => loaded(() => glide(movable, draw));

document.addEventListener("click", (event) => {
  const summary = event.target instanceof Element ? event.target.closest<HTMLElement>(".day > summary") : null;
  const line = summary && days.find(({ node }) => node === summary.parentElement);
  if (!line) return;
  if (document.readyState !== "loading") return fill(line);
  // Too early: the day opens as soon as it has arrived.
  event.preventDefault();
  event.stopPropagation();
  loaded(() => summary.click());
}, true);
// Searching the page opens a day without a click.
document.addEventListener("toggle", ({ target }) => {
  const line = days.find(({ node }) => node === target);
  if (line?.node.open) fill(line);
}, true);

/** Puts the ticked companies in the address. Back undoes everything picked since the menu opened. */
let picking = false;
function choose() {
  const chosen = boxes.filter(({ node }) => node.checked).map(({ node }) => node.value).join(",");
  const address = location.pathname + location.search + (chosen && `#${chosen}`);
  if (picking) history.replaceState(null, "", address);
  else history.pushState(null, "", address);
  picking = true;
  redraw();
}

function move(to: number) {
  lines[Math.max(0, Math.min(to, lines.length - 1))]?.node.focus();
}

/** Typing the start of a name moves to it. The same letter again moves to the next name with it. */
let typed = "";
let forget = 0;
function type(letter: string, from: number) {
  clearTimeout(forget);
  forget = window.setTimeout(() => { typed = ""; }, 800);
  typed += letter.toLowerCase();
  const start = [...typed].every((l) => l === typed[0]) ? typed.slice(0, 1) : typed;
  const after = start.length === 1 ? from + 1 : from;
  const order = [...lines.slice(after), ...lines.slice(0, after)];
  order.find(({ name }) => name.toLowerCase().startsWith(start))?.node.focus();
}

button.addEventListener("keydown", (event) => {
  if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
  event.preventDefault();
  menu.showPopover();
});
menu.addEventListener("beforetoggle", () => { typed = ""; picking = false; });
menu.addEventListener("toggle", () => menu.querySelector(":focus")?.scrollIntoView({ block: "nearest" }));
menu.addEventListener("change", choose);
all.addEventListener("click", () => {
  if (all.ariaPressed === "true") return;
  for (const { node } of boxes) node.checked = false;
  choose();
});
menu.addEventListener("keydown", (event) => {
  if (event.metaKey || event.ctrlKey || event.altKey) return;
  const at = lines.findIndex(({ node }) => node === document.activeElement);
  const spells = typed !== "" && lines.some(({ name }) => name.toLowerCase().startsWith(`${typed} `));
  if (event.key === "Tab") return menu.hidePopover();
  if (event.key === "ArrowDown") move(at + 1);
  else if (event.key === "ArrowUp") move(at - 1);
  else if (event.key === "Home") move(0);
  else if (event.key === "End") move(lines.length - 1);
  else if (event.key === "Enter" || (event.key === " " && !spells)) {
    typed = "";
    if (!event.repeat) lines[at]?.node.click();
  } else if (event.key.length === 1) type(event.key, at);
  else return;
  event.preventDefault();
});
// Some browsers also press a focused control when Space is let go.
menu.addEventListener("keyup", (event) => { if (event.key === " ") event.preventDefault(); });
// Pressing the mouse must not take the focus from the line under it.
menu.addEventListener("mousedown", (event) => { if (event.target !== menu) event.preventDefault(); });
// One line is lit at a time, whether the mouse or the keyboard got there last.
menu.addEventListener("pointermove", (event) => {
  if (event.pointerType !== "mouse" || !(event.target instanceof Element)) return;
  const line = event.target.closest("label, button")?.querySelector("input") ?? event.target.closest("button");
  if (line && line !== document.activeElement) line.focus({ preventScroll: true });
});
addEventListener("hashchange", redraw);
// A tab left open overnight must not keep calling yesterday "Today".
document.addEventListener("visibilitychange", () => loaded(draw));

function start() {
  draw();
  document.body.dataset["ready"] = "";
}
// A link to one company can need any day.
if (location.hash) loaded(start);
else start();
loaded(() => setTimeout(() => {
  for (const line of days) if (!line.filled) line.found.textContent = (JSON.parse(saved[line.at] ?? "[]") as Day).map(([company, entries]) => `${boxes[company]?.name} ${entries.map(words).join(" ")}`).join(" ");
}));
