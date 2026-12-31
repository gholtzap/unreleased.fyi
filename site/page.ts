// Names the days from the reader's own date, and filters by company.
import { dayLabel } from "./days";

function find<T extends HTMLElement>(id: string, type: new () => T): T {
  const node = document.getElementById(id);
  if (!(node instanceof type)) throw new Error(`The page has no "${id}" of the right kind`);
  return node;
}
const pick = find("company", HTMLSelectElement);
const nothing = find("nothing", HTMLElement);
const days = [...document.querySelectorAll<HTMLElement>(".day[data-day]")];

function draw() {
  const now = new Date();
  const today = [now.getFullYear(), now.getMonth() + 1, now.getDate()].map((n) => String(n).padStart(2, "0")).join("-");
  const company = [...pick.options].some((o) => o.value === location.hash.slice(1)) ? location.hash.slice(1) : "";
  pick.value = company;
  let foundToday = false;
  for (const day of days) {
    let shown = false;
    for (const block of day.querySelectorAll<HTMLElement>(".company")) {
      block.hidden = company !== "" && block.dataset["company"] !== company;
      shown ||= !block.hidden;
    }
    day.hidden = !shown;
    const label = dayLabel(day.dataset["day"] ?? "", today);
    const heading = day.querySelector("h2");
    if (heading) heading.textContent = label;
    foundToday ||= shown && label === "Today";
  }
  nothing.hidden = foundToday;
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
