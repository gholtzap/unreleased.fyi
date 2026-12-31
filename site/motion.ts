// Shows how the page got from one state to the next. Only moves, clips and fades what is already laid out, so no frame needs a new layout.
const EASE = "cubic-bezier(.32, .72, 0, 1)";
/** The same curve for an animation that is played backwards. */
const EASE_BACKWARDS = "cubic-bezier(1, 0, .68, .28)";
const TIME = 320;

const still = matchMedia("(prefers-reduced-motion: reduce)");

type Fold = { details: HTMLDetailsElement; parts: Animation[]; closing: boolean };
const folds = new Map<HTMLDetailsElement, Fold>();
let slides: Animation[] = [];

function settle({ details, parts, closing }: Fold) {
  folds.delete(details);
  if (closing) details.open = false;
  delete details.dataset["closing"];
  for (const part of parts) part.cancel();
}

/** Everything below an element that is on screen before or after it grows by some height. */
function below(element: Element, height: number): Element[] {
  const found: Element[] = [];
  for (let node: Element | null = element; node && node !== document.body; node = node.parentElement) {
    for (let next = node.nextElementSibling; next && next.getBoundingClientRect().top - height < innerHeight; next = next.nextElementSibling) found.push(next);
  }
  return found;
}

function start(details: HTMLDetailsElement, closing: boolean) {
  const content = details.lastElementChild;
  // Folding a day to measure it can already make the browser scroll.
  const bottom = scrollY + innerHeight;
  details.open = false;
  const folded = details.offsetHeight;
  const page = document.documentElement.scrollHeight;
  details.open = true;
  const height = details.offsetHeight - folded;
  // The page is about to become too short for where the reader is, so the browser will scroll it.
  if (!content || (closing && bottom > page)) {
    details.open = !closing;
    return;
  }

  const timing: KeyframeAnimationOptions = { duration: TIME, easing: closing ? EASE_BACKWARDS : EASE, fill: "both", composite: "add" };
  // Lines in a day are a little wider than the day.
  const parts = [content.animate({ clipPath: ["inset(0 -16px 100%)", "inset(0 -16px 0)"] }, { ...timing, composite: "replace" })];
  for (const node of below(details, height)) parts.push(node.animate({ transform: [`translateY(${-height}px)`, "none"] }, timing));

  const fold: Fold = { details, parts, closing };
  folds.set(details, fold);
  if (closing) {
    details.dataset["closing"] = "";
    for (const part of parts) part.reverse();
  }
  parts[0]?.addEventListener("finish", () => settle(fold));
}

/** Unrolls what a summary opens and slides the rest of the page along. A second click turns it around. */
document.addEventListener("click", (event) => {
  const details = event.target instanceof Element ? event.target.closest("summary")?.parentElement : null;
  if (still.matches || !(details instanceof HTMLDetailsElement)) return;
  event.preventDefault();
  const fold = folds.get(details);
  if (!fold) return start(details, details.open);
  fold.closing = !fold.closing;
  details.toggleAttribute("data-closing", fold.closing);
  for (const part of fold.parts) part.reverse();
});

/** Makes a change to the page, then slides what stayed to its new place and fades in what is new. */
export function glide(nodes: HTMLElement[], change: () => void) {
  if (still.matches) return change();
  for (const fold of [...folds.values()]) settle(fold);
  const before = new Map(nodes.filter((node) => node.offsetParent).map((node) => [node, node.getBoundingClientRect().top]));
  for (const slide of slides) slide.cancel();
  change();

  const seen = (top: number | undefined) => top !== undefined && top < innerHeight;
  const moves = nodes.filter((node) => node.offsetParent).map((node) => ({ node, from: before.get(node), to: node.getBoundingClientRect().top })).filter(({ from, to }) => seen(from) || seen(to));
  slides = moves.flatMap(({ node, from, to }) => {
    if (from === to) return [];
    if (from === undefined) return [node.animate({ opacity: [0, 1] }, { duration: TIME - 80, delay: 80, easing: "ease-out", fill: "backwards" })];
    // Nothing has to come from further away than just off screen.
    const distance = Math.max(-innerHeight, Math.min(from - to, innerHeight));
    return [node.animate({ transform: [`translateY(${distance}px)`, "none"] }, { duration: TIME, easing: EASE })];
  });
}
