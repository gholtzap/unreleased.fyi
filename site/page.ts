// Names the days from the reader's own date, opens the newest one, and filters by company.
import { dayLabel, leadingDays } from "./days";

function find<T extends HTMLElement>(id: string, type: new () => T): T {
  const node = document.getElementById(id);
  if (!(node instanceof type)) throw new Error(`The page has no "${id}" of the right kind`);
  return node;
}
function within<T extends HTMLElement>(parent: HTMLElement, selector: string): T {
  const node = parent.querySelector<T>(selector);
  if (!node) throw new Error(`A day has no "${selector}"`);
  return node;
}
const dated = (selector: string) => [...document.querySelectorAll<HTMLElement>(selector)].map((node) => ({ node, day: node.dataset["day"] ?? "" }));

const pick = find("company", HTMLSelectElement);
const nothing = find("nothing", HTMLElement);
const leads = dated(".lead");
const days = dated(".day");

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
  const company = [...pick.options].some((o) => o.value === location.hash.slice(1)) ? location.hash.slice(1) : "";
  pick.value = company;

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

pick.addEventListener("change", () => {
  history.replaceState(null, "", pick.value ? `#${pick.value}` : location.pathname);
  draw();
  scrollTo(0, 0);
});
addEventListener("hashchange", draw);
// A tab left open overnight must not keep calling yesterday "Today".
document.addEventListener("visibilitychange", draw);
draw();
document.body.dataset["ready"] = "";
