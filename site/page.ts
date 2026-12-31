// Names the days from the reader's own date, opens the newest one, and filters by company.
import { dayLabel, leadingDays } from "./days";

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
const choices = [...menu.querySelectorAll("a")].map((link) => ({ link, company: link.hash.slice(1), name: within(link, "span").textContent }));
const nothing = find("nothing", HTMLElement);
const leads = dated(".lead");
const days = dated(".day");
/** Each company's newest day. Days run from newest to oldest. */
const latest = new Map(choices.map(({ company }) => [company, days.find(({ node }) => node.querySelector(`.company[data-company="${company}"]`))?.day]));

/** Hides the other companies and returns the blocks that stay. */
function filter(node: HTMLElement, company: string): HTMLElement[] {
  return [...node.querySelectorAll<HTMLElement>(".company")].filter((block) => {
    block.hidden = company !== "" && block.dataset["company"] !== company;
    return !block.hidden;
  });
}

function draw() {
  const now = new Date();
  const today = [now.getFullYear(), now.getMonth() + 1, now.getDate()].map((n) => String(n).padStart(2, "0")).join("-");
  const chosen = choices.find((c) => c.company === location.hash.slice(1)) ?? choices[0];
  if (!chosen) throw new Error("The company menu is empty");
  const { company } = chosen;

  within(button, "span").textContent = chosen.name;
  button.ariaLabel = `Company: ${chosen.name}`;
  button.classList.toggle("chosen", company !== "");
  for (const choice of choices) {
    choice.link.ariaCurrent = choice === chosen ? "true" : null;
    // The menu opens with this one focused.
    choice.link.autofocus = choice === chosen;
    const day = latest.get(choice.company);
    within(choice.link, ".when").textContent = day ? dayLabel(day, today) : "";
  }

  const found = days.map(({ node, day }) => ({ node, day, blocks: filter(node, company) }));
  const open = leadingDays(found.filter((d) => d.blocks.length).map((d) => d.day), today);
  nothing.hidden = open.some((day) => dayLabel(day, today) === "Today");

  for (const { node, day } of leads) {
    node.hidden = !open.includes(day);
    filter(node, company);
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

function move(to: number) {
  choices[Math.max(0, Math.min(to, choices.length - 1))]?.link.focus();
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
  const order = [...choices.slice(after), ...choices.slice(0, after)];
  order.find((c) => c.name.toLowerCase().startsWith(start))?.link.focus();
}

button.addEventListener("keydown", (event) => {
  if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
  event.preventDefault();
  menu.showPopover();
});
menu.addEventListener("beforetoggle", () => { typed = ""; });
menu.addEventListener("toggle", () => menu.querySelector(":focus")?.scrollIntoView({ block: "nearest" }));
menu.addEventListener("keydown", (event) => {
  if (event.metaKey || event.ctrlKey || event.altKey) return;
  const at = choices.findIndex((c) => c.link === document.activeElement);
  if (event.key === "Tab") return menu.hidePopover();
  if (event.key === "ArrowDown") move(at + 1);
  else if (event.key === "ArrowUp") move(at - 1);
  else if (event.key === "Home") move(0);
  else if (event.key === "End") move(choices.length - 1);
  else if (event.key === " " && !typed) choices[at]?.link.click();
  else if (event.key.length === 1) type(event.key, at);
  else return;
  event.preventDefault();
});
for (const { link, company } of choices) {
  // One line is lit at a time, whether the mouse or the keyboard got there last.
  link.addEventListener("pointermove", (event) => {
    if (event.pointerType === "mouse" && document.activeElement !== link) link.focus({ preventScroll: true });
  });
  link.addEventListener("click", (event) => {
    if (event.metaKey || event.ctrlKey || event.shiftKey) return;
    event.preventDefault();
    menu.hidePopover();
    if (company === location.hash.slice(1)) return;
    // A new entry, so Back undoes the choice.
    history.pushState(null, "", company ? `#${company}` : location.pathname + location.search);
    draw();
    scrollTo(0, 0);
  });
}
addEventListener("hashchange", draw);
// A tab left open overnight must not keep calling yesterday "Today".
document.addEventListener("visibilitychange", draw);
draw();
document.body.dataset["ready"] = "";
