// Dragging a digest row into another section. A section on screen takes the
// drop itself. The ones that are not (scrolled away, empty, or absent because
// the rows are grouped by site or topic) wait as buckets in a rail to the right
// of the list, level with the row, for as long as the drag lasts, so no drag has to scroll. Sections
// are reached by going up or down and buckets by going across, so neither is
// hit on the way to the other. The rail lies over the preview pane, which a drag
// has no use for; without one (a narrow window) it lies over the side of the
// list away from the pointer.
//
// Pointer only: the keys 1-5 already do the same move, so everything drawn here
// is `aria-hidden`. Positions are read as geometry, not from `event.target`,
// because the digest takes no pointer events during a drag (no hover, no peek).

import { DIGEST_FATES, type DigestFate } from "../src/bridge-protocol.js";
import { FATE_NAME } from "../src/digest-lens.js";

/** A press this long lifts the row without moving, which is how the buckets are looked at. */
const HOLD_MS = 220;
/** A press that travels this far lifts it at once. */
const LIFT_PX = 6;
/** A bucket is no target until the pointer has gone this far from the press. */
const ARM_PX = 24;
/** The rail opens at least this far across from the press. */
const CLEAR_PX = 64;
/** The rail keeps this far from the header and the bottom bar. */
const RAIL_GAP_PX = 8;
/** How much of a section has to show for it to take the drop itself. */
const VISIBLE_PX = 56;

export interface FateDragHost {
  /** The row under a press, or null when it cannot be moved. */
  row: (index: number) => { fate: DigestFate; card: HTMLElement } | null;
  count: (fate: DigestFate) => number;
  /** Select the row: a press that lifted it but never moved (a slow click), or Escape. */
  click: (index: number) => void;
  /** Make the move. Resolves to the row where it now is, when it is drawn. */
  drop: (index: number, fate: DigestFate) => Promise<HTMLElement | null>;
}

export interface FateDrag {
  /** A row is lifted: the list must not be rebuilt. */
  readonly active: boolean;
}

/** The fates that need a bucket, in section order: not the row's own, and not on screen. */
export function bucketFates(own: DigestFate, onScreen: ReadonlySet<DigestFate>): DigestFate[] {
  return DIGEST_FATES.filter((fate) => fate !== own && !onScreen.has(fate));
}

interface Span {
  left: number;
  right: number;
}

/**
 * Where the rail's left edge goes. Beside the list, at the start of the preview
 * pane, or a little further when the row was taken by its right end. With no
 * pane it lies over the right of the list, or over the left when the press was
 * too near the right and the left is further from it.
 */
export function railLeft(x0: number, width: number, list: Span, pane: Span | null): number {
  if (pane) return Math.min(Math.max(pane.left, x0 + CLEAR_PX), pane.right - width);
  const right = list.right - width;
  const clearance = right - x0;
  return clearance >= CLEAR_PX || clearance >= x0 - (list.left + width) ? right : list.left;
}

/** Whether enough of a box shows between the two bars to be dropped on. */
export function showsEnough(
  box: { top: number; bottom: number },
  view: { top: number; bottom: number },
): boolean {
  const shown = Math.min(box.bottom, view.bottom) - Math.max(box.top, view.top);
  return shown >= Math.min(VISIBLE_PX, box.bottom - box.top);
}

/** Where the rail's top edge goes: level with the press, kept between the two bars. */
export function railTop(y0: number, height: number, view: { top: number; bottom: number }): number {
  const lowest = view.bottom - height - RAIL_GAP_PX;
  return Math.max(view.top + RAIL_GAP_PX, Math.min(y0 - height / 2, lowest));
}

interface Press {
  index: number;
  fate: DigestFate;
  li: HTMLElement;
  card: HTMLElement;
  x0: number;
  y0: number;
  x: number;
  y: number;
  hold: ReturnType<typeof setTimeout>;
  lifted: boolean;
  travelled: boolean;
}

interface Target {
  fate: DigestFate;
  el: HTMLElement;
}

export function mountFateDrag(root: HTMLElement, host: FateDragHost): FateDrag {
  const rail = document.createElement("div");
  rail.className = "fate-rail";
  rail.setAttribute("aria-hidden", "true");
  let press: Press | null = null;
  let target: Target | null = null;

  /** The strip between the two bars, where the list can be seen. */
  const view = (): { top: number; bottom: number } => {
    const style = getComputedStyle(root);
    const px = (name: string): number => parseFloat(style.getPropertyValue(name)) || 0;
    return { top: px("--chrome-top"), bottom: innerHeight - px("--chrome-bottom") };
  };

  const sections = (): Target[] => {
    const area = view();
    return [...root.querySelectorAll<HTMLElement>(".digest-section[data-fate]")]
      .filter((el) => showsEnough(el.getBoundingClientRect(), area))
      .map((el) => ({ fate: el.dataset.fate as DigestFate, el }));
  };

  const drawRail = (p: Press): void => {
    const fates = bucketFates(p.fate, new Set(sections().map((s) => s.fate)));
    const own = DIGEST_FATES.indexOf(p.fate);
    rail.replaceChildren(
      ...fates.map((fate) => bucket(fate, host.count(fate), DIGEST_FATES.indexOf(fate) < own)),
    );
    rail.classList.toggle("is-on", fates.length > 0);
    const list = root.querySelector(".desk-list")?.getBoundingClientRect();
    if (fates.length === 0 || !list) return;
    const pane = root.querySelector(".desk-pane")?.getBoundingClientRect();
    const left = railLeft(p.x0, rail.offsetWidth, list, pane && pane.width > 0 ? pane : null);
    rail.style.left = `${Math.round(left)}px`;
    rail.style.top = `${Math.round(railTop(p.y0, rail.offsetHeight, view()))}px`;
  };

  /** The bucket at this point: the rail reaches out, away from the press, to the window's edge. */
  const bucketAt = (p: Press): Target | null => {
    if (!rail.classList.contains("is-on")) return null;
    if (Math.hypot(p.x - p.x0, p.y - p.y0) < ARM_PX) return null;
    if (p.x < 0 || p.x > innerWidth) return null;
    const box = rail.getBoundingClientRect();
    if (p.y < box.top || p.y > box.bottom) return null;
    if (box.left > p.x0 ? p.x < box.left : p.x > box.right) return null;
    const items = [...rail.querySelectorAll<HTMLElement>(".fate-bucket")];
    const hit = items.find((i) => p.y <= i.getBoundingClientRect().bottom) ?? items.at(-1);
    return hit ? { fate: hit.dataset.fate as DigestFate, el: hit } : null;
  };

  const sectionAt = (p: Press): Target | null => {
    const area = view();
    if (p.y < area.top || p.y > area.bottom) return null;
    const hit = sections().find(({ el }) => {
      const box = el.getBoundingClientRect();
      return p.x >= box.left && p.x <= box.right && p.y >= box.top && p.y <= box.bottom;
    });
    return hit && hit.fate !== p.fate ? hit : null;
  };

  const aim = (p: Press): void => {
    const next = bucketAt(p) ?? sectionAt(p);
    if (next?.el !== target?.el) {
      target?.el.classList.remove("is-drop");
      next?.el.classList.add("is-drop");
    }
    target = next;
  };

  const place = (p: Press): void => {
    const { offsetWidth: width, offsetHeight: height } = p.card;
    const y = p.y > innerHeight / 2 ? p.y - height - 12 : p.y + 16;
    let x = Math.min(p.x + 14, innerWidth - width - 8);
    // The card waits beside the rail, clear of the names in it.
    if (rail.classList.contains("is-on")) {
      const box = rail.getBoundingClientRect();
      x = box.left > p.x0 ? Math.min(x, box.left - width - 8) : Math.max(x, box.right + 8);
      x = Math.max(8, x);
    }
    p.card.style.transform = `translate(${Math.round(x)}px, ${Math.round(y)}px)`;
  };

  const lift = (p: Press): void => {
    if (p.lifted) return;
    clearTimeout(p.hold);
    p.lifted = true;
    p.li.classList.add("is-lifted");
    document.body.classList.add("is-fate-dragging");
    document.body.append(p.card, rail);
    drawRail(p);
    aim(p);
    place(p);
  };

  /** Put everything back but the card, which `settle` takes away. */
  const end = (): void => {
    if (!press) return;
    clearTimeout(press.hold);
    press.li.classList.remove("is-lifted");
    target?.el.classList.remove("is-drop");
    document.body.classList.remove("is-fate-dragging");
    rail.remove();
    press = null;
    target = null;
  };

  const cancel = (): void => {
    const p = press;
    end();
    if (p?.lifted) settle(p.card, p.li);
  };

  root.addEventListener("pointerdown", (e) => {
    const from = e.target as HTMLElement;
    const li = from.closest<HTMLElement>(".dk-row[data-index]");
    // Touch scrolls the list; ctrl-click on macOS is the context menu.
    if (!li || e.button !== 0 || e.ctrlKey || e.pointerType === "touch") return;
    if (from.closest("button, input")) return;
    const index = Number(li.dataset.index);
    const row = host.row(index);
    if (!row) return;
    end();
    const { clientX: x, clientY: y } = e;
    const hold = setTimeout(() => press && lift(press), HOLD_MS);
    press = { index, ...row, li, x0: x, y0: y, x, y, hold, lifted: false, travelled: false };
  });

  document.addEventListener("pointermove", (e) => {
    const p = press;
    if (!p) return;
    p.x = e.clientX;
    p.y = e.clientY;
    if (Math.hypot(p.x - p.x0, p.y - p.y0) >= LIFT_PX) p.travelled = true;
    if (p.travelled) lift(p);
    if (!p.lifted) return;
    aim(p);
    place(p);
  });

  document.addEventListener("pointerup", () => {
    const p = press;
    if (!p) return;
    const to = target?.fate;
    if (!p.lifted || to === undefined) {
      if (p.lifted) swallowClick();
      cancel();
      if (p.lifted && !p.travelled) host.click(p.index);
      return;
    }
    swallowClick();
    end();
    void host.drop(p.index, to).then((li) => settle(p.card, li));
  });

  document.addEventListener("pointercancel", cancel);
  document.addEventListener("contextmenu", cancel);
  window.addEventListener("blur", cancel);

  // The wheel still scrolls under a drag, and changes which sections show.
  document.addEventListener(
    "scroll",
    () => {
      if (!press?.lifted) return;
      if (!bucketAt(press)) drawRail(press);
      aim(press);
      place(press);
    },
    { capture: true, passive: true },
  );

  // A key pressed mid-drag would move, regroup or close under the lifted row.
  document.addEventListener(
    "keydown",
    (e) => {
      if (!press?.lifted) return;
      e.preventDefault();
      e.stopPropagation();
      if (e.key !== "Escape") return;
      const { index } = press;
      cancel();
      // The press left DOM focus on this row and the key made it visible, which
      // opens the hover card of any row but the selected one.
      host.click(index);
    },
    { capture: true },
  );

  return {
    get active() {
      return press?.lifted === true;
    },
  };
}

function bucket(fate: DigestFate, count: number, above: boolean): HTMLElement {
  const el = document.createElement("div");
  el.className = "fate-bucket";
  el.dataset.fate = fate;
  const parts: Array<[string, string]> = [
    ["fate-bucket-arrow", above ? "↑" : "↓"],
    ["", FATE_NAME[fate]],
    ["fate-bucket-count", String(count)],
  ];
  for (const [className, text] of parts) {
    const span = document.createElement("span");
    if (className) span.className = className;
    span.textContent = text;
    el.append(span);
  }
  return el;
}

/** The click a release makes would focus whatever row it landed on. */
function swallowClick(): void {
  const stop = (e: Event): void => e.stopPropagation();
  document.addEventListener("click", stop, { capture: true, once: true });
  setTimeout(() => document.removeEventListener("click", stop, { capture: true }), 0);
}

/** Send the card to the row it became, or fade it where it is when that row is off screen. */
function settle(card: HTMLElement, li: HTMLElement | null): void {
  const box = li?.getBoundingClientRect();
  const shows = box !== undefined && box.bottom > 0 && box.top < innerHeight && box.height > 0;
  const still = matchMedia("(prefers-reduced-motion: reduce)").matches;
  if (still) {
    card.remove();
    return;
  }
  const transform = shows ? `translate(${box.left}px, ${box.top}px)` : card.style.transform;
  card
    .animate([{}, { transform, opacity: 0 }], {
      duration: 180,
      easing: "cubic-bezier(0.2, 0.8, 0.2, 1)",
      fill: "forwards",
    })
    .finished.finally(() => card.remove());
}
