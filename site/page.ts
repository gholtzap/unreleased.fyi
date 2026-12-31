// Names the days from the reader's own date, opens the newest one, and filters by companies.
import { dayLabel, leadingDays } from "./days";
import { glide } from "./motion";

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
const dated = (selector: string) => [...document.querySelectorAll<HTMLElement>(selector)].map((node) => ({ node, day: node.dataset["day"] ?? "" }));

const button = find("company", HTMLButtonElement);
const menu = find("companies", HTMLElement);
const all = within<HTMLButtonElement>(menu, "button");
const boxes = [...menu.querySelectorAll("input")].map((node) => ({ node, name: node.labels?.[0]?.textContent.trim() ?? "" }));
/** The lines of the menu, from top to bottom. */
const lines: { node: HTMLElement; name: string }[] = [{ node: all, name: all.textContent.trim() }, ...boxes];
const nothing = find("nothing", HTMLElement);
const leads = dated(".lead");
const days = dated(".day");
/** Everything a filter can move. */
const movable = [...document.querySelectorAll<HTMLElement>("#nothing, .lead h2, .lead .company, .day")];

/** Hides the companies that are not chosen and returns the blocks that stay. Choosing none means all of them. */
function filter(node: HTMLElement, chosen: Set<string>): HTMLElement[] {
  return [...node.querySelectorAll<HTMLElement>(".company")].filter((block) => {
    block.hidden = chosen.size > 0 && !chosen.has(block.dataset["company"] ?? "");
    return !block.hidden;
  });
}

function draw() {
  const now = new Date();
  const today = [now.getFullYear(), now.getMonth() + 1, now.getDate()].map((n) => String(n).padStart(2, "0")).join("-");

  const asked = new Set(location.hash.slice(1).split(","));
  for (const { node } of boxes) node.checked = asked.has(node.value);
  const picked = boxes.filter(({ node }) => node.checked);
  const chosen = new Set(picked.map(({ node }) => node.value));
  const label = !picked.length ? "All companies" : picked.length > 2 ? `${picked.length} companies` : picked.map(({ name }) => name).join(", ");
  within(button, "span").textContent = label;
  button.ariaLabel = `Companies: ${label}`;
  button.classList.toggle("chosen", picked.length > 0);
  all.ariaPressed = String(!picked.length);
  // The menu opens with the first chosen line focused.
  for (const { node } of lines) node.autofocus = node === (picked[0]?.node ?? all);

  const found = days.map(({ node, day }) => ({ node, day, blocks: filter(node, chosen) }));
  const open = leadingDays(found.filter((d) => d.blocks.length).map((d) => d.day), today);
  nothing.hidden = open.some((day) => dayLabel(day, today) === "Today");

  for (const { node, day } of leads) {
    node.hidden = !open.includes(day);
    filter(node, chosen);
    const heading = within(node, "h2");
    heading.textContent = dayLabel(day, today);
    // A second "Today" continues the first.
    heading.hidden = open.indexOf(day) > 0;
  }
  for (const { node, day, blocks } of found) {
    node.hidden = !blocks.length || open.includes(day);
    within(node, "h2").textContent = dayLabel(day, today);
    within(node, ".names").textContent = blocks.map((block) => within(block, "h3").textContent).join(", ");
    const count = blocks.reduce((sum, block) => sum + block.querySelectorAll(":scope > ul > li").length, 0);
    within(node, ".count").textContent = String(count);
    node.querySelectorAll<HTMLElement>(".dots i").forEach((dot, i) => { dot.hidden = i >= count; });
  }
}

/** Puts the ticked companies in the address. Back undoes everything picked since the menu opened. */
let picking = false;
function choose() {
  const chosen = boxes.filter(({ node }) => node.checked).map(({ node }) => node.value).join(",");
  const address = location.pathname + location.search + (chosen && `#${chosen}`);
  if (picking) history.replaceState(null, "", address);
  else history.pushState(null, "", address);
  picking = true;
  glide(movable, draw);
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
addEventListener("hashchange", () => glide(movable, draw));
// A tab left open overnight must not keep calling yesterday "Today".
document.addEventListener("visibilitychange", draw);
draw();
document.body.dataset["ready"] = "";
