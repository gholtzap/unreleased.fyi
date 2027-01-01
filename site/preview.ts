// Shows a card about the page behind a link while the mouse or the keyboard is on it. Touch just opens the link.
import type { Preview } from "../src/previews";

/** Long enough that moving across the page shows nothing. */
const WAIT = 300;
/** Time to move from the link to the card, or on to the next link. */
const GRACE = 300;
const GAP = 8;
const EDGE = 16;

function need<T extends Element>(selector: string, type: new () => T): T {
  const node = document.querySelector(selector);
  if (!(node instanceof type)) throw new Error(`The page has no "${selector}" of the right kind`);
  return node;
}
const main = need("main", HTMLElement);
const card = need("#preview", HTMLAnchorElement);
const picture = need("#preview .picture", HTMLImageElement);
const icon = need("#preview .site img", HTMLImageElement);
const site = need("#preview .site span", HTMLElement);
const title = need("#preview strong", HTMLElement);
const about = need("#preview .about", HTMLElement);

type Previews = Record<string, Preview>;
async function load(): Promise<Previews> {
  try {
    const reply = await fetch("/previews.json");
    return reply.ok ? ((await reply.json()) as Previews) : {};
  } catch {
    // Without previews, links still work.
    return {};
  }
}
let previews: Promise<Previews> | undefined;
/** Read once, when someone first points at a link. */
const read = () => previews ??= load();

/** The link the card is about, or will be. */
let link: HTMLAnchorElement | null = null;
let opening = 0;
let closing = 0;

function show(image: HTMLImageElement, name: string | undefined) {
  image.hidden = !name;
  // The last page's picture must not stay while the next one loads.
  image.removeAttribute("src");
  if (name) image.src = `/pictures/${name}`;
}

function hide() {
  clearTimeout(opening);
  clearTimeout(closing);
  link?.removeAttribute("aria-describedby");
  link = null;
  if (card.matches(":popover-open")) card.hidePopover();
}

/** The right edge of a day's page addresses. Beside it, the card covers none of them, so the mouse can run down the list. */
function besideList(over: HTMLAnchorElement): number | undefined {
  if (over.matches(".match")) return undefined;
  const list = over.closest(".lead, .found")?.querySelectorAll("a:not(.match) code") ?? [];
  const left = Math.max(...[...list].map((address) => address.getBoundingClientRect().right)) + EDGE;
  return left + card.offsetWidth + EDGE <= document.documentElement.clientWidth ? left : undefined;
}

/** Beside a list of pages when there is room. Otherwise under the link and in line with it, or above it near the bottom of the window. */
function place(over: HTMLAnchorElement, x = 0) {
  const box = over.getBoundingClientRect();
  const { offsetWidth: width, offsetHeight: height } = card;
  const beside = besideList(over);
  if (beside !== undefined) {
    card.style.translate = `${Math.round(beside)}px ${Math.round(Math.max(EDGE, Math.min(box.top - GAP, innerHeight - height - EDGE)))}px`;
    return;
  }
  // At the far end of a long address, the card is under the mouse instead.
  const left = x > box.left + width ? x - width / 2 : box.left;
  const end = Math.min(main.getBoundingClientRect().right, document.documentElement.clientWidth - EDGE);
  const below = box.bottom + GAP;
  const above = box.top - GAP - height;
  const top = below + height + EDGE > innerHeight && above >= EDGE ? above : below;
  card.style.translate = `${Math.round(Math.max(EDGE, Math.min(left, end - width)))}px ${Math.round(top)}px`;
}

function point(at: HTMLAnchorElement, x?: number) {
  clearTimeout(closing);
  if (at === link) return;
  clearTimeout(opening);
  const isOpen = card.matches(":popover-open");
  link?.removeAttribute("aria-describedby");
  link = at;
  const found = read().then((all) => all[at.href.replace(/#.*/, "")]);
  opening = window.setTimeout(async () => {
    const preview = await found;
    if (link !== at) return;
    if (!preview) return hide();
    card.href = at.href;
    show(picture, preview.picture);
    show(icon, preview.icon);
    site.textContent = at.hostname.replace(/^www\./, "");
    title.textContent = preview.title;
    about.textContent = preview.description ?? "";
    about.hidden = !preview.description;
    at.setAttribute("aria-describedby", card.id);
    if (!isOpen) card.showPopover();
    place(at, x);
  }, isOpen ? 0 : WAIT);
}
function leave() {
  clearTimeout(closing);
  closing = window.setTimeout(() => {
    // The card can have moved under a mouse that is still.
    if (!card.matches(":hover")) hide();
  }, GRACE);
}

const linkOf = (target: EventTarget | null) => (target instanceof Element ? target.closest<HTMLAnchorElement>("main a") : null);
document.addEventListener("pointerover", (event) => {
  if (event.pointerType !== "mouse") return;
  const over = linkOf(event.target);
  if (over) point(over, event.clientX);
  else if (event.target instanceof Node && card.contains(event.target)) clearTimeout(closing);
  else if (link) leave();
});
document.documentElement.addEventListener("pointerleave", () => { if (link) leave(); });
document.addEventListener("focusin", ({ target }) => {
  const at = linkOf(target);
  if (at?.matches(":focus-visible")) point(at);
});
document.addEventListener("focusout", ({ target }) => { if (linkOf(target) === link) hide(); });
document.addEventListener("keydown", ({ key }) => { if (key === "Escape") hide(); });
document.addEventListener("pointerdown", ({ target }) => { if (!(target instanceof Node && card.contains(target))) hide(); });
card.addEventListener("click", hide);
addEventListener("scroll", hide, { passive: true });
for (const image of [picture, icon]) image.addEventListener("error", () => { if (image.hasAttribute("src")) image.hidden = true; });
