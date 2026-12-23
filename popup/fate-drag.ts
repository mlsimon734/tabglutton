// Dragging a digest row into another section. A section on screen takes the
// drop itself. The ones that are not (scrolled away, empty, or absent because
// the rows are grouped by site or topic) wait as buckets laid over the header
// and the bottom bar for as long as the drag lasts, so no drag has to scroll
// and no bucket ever opens under the pointer or over a row.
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
/** How much of a section has to show for it to take the drop itself. */
const VISIBLE_PX = 56;

export interface FateDragHost {
  /** The row under a press, or null when it cannot be moved. */
  row: (index: number) => { fate: DigestFate; card: HTMLElement } | null;
  count: (fate: DigestFate) => number;
  /** A press held long enough to lift the row but never moved: a slow click. */
  click: (index: number) => void;
  /** Make the move. Resolves to the row where it now is, when it is drawn. */
  drop: (index: number, fate: DigestFate) => Promise<HTMLElement | null>;
}

export interface FateDrag {
  /** A row is lifted: the list must not be rebuilt. */
  readonly active: boolean;
}

/**
 * The fates that need a bucket, by the edge they wait at: the ones before the
 * row's own fate at the top and the ones after it at the bottom, which is where
 * their sections are, or would be.
 */
export function bucketFates(
  own: DigestFate,
  onScreen: ReadonlySet<DigestFate>,
): { top: DigestFate[]; bottom: DigestFate[] } {
  const at = DIGEST_FATES.indexOf(own);
  const away = (fate: DigestFate): boolean => fate !== own && !onScreen.has(fate);
  return {
    top: DIGEST_FATES.slice(0, at).filter(away),
    bottom: DIGEST_FATES.slice(at + 1).filter(away),
  };
}

/** Whether enough of a box shows between the two bars to be dropped on. */
export function showsEnough(
  box: { top: number; bottom: number },
  view: { top: number; bottom: number },
): boolean {
  const shown = Math.min(box.bottom, view.bottom) - Math.max(box.top, view.top);
  return shown >= Math.min(VISIBLE_PX, box.bottom - box.top);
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
  const docks = { top: dock("is-top"), bottom: dock("is-bottom") };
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

  const drawDocks = (p: Press): void => {
    const fates = bucketFates(p.fate, new Set(sections().map((s) => s.fate)));
    for (const edge of ["top", "bottom"] as const) {
      const now = fates[edge].map((fate) => bucket(fate, host.count(fate), edge));
      docks[edge].firstElementChild?.replaceChildren(...now);
      docks[edge].classList.toggle("is-on", now.length > 0);
    }
  };

  /** The bucket at this point: each dock reaches out to its edge of the window. */
  const bucketAt = (p: Press): Target | null => {
    if (Math.hypot(p.x - p.x0, p.y - p.y0) < ARM_PX) return null;
    if (p.x < 0 || p.x > innerWidth || p.y < 0 || p.y > innerHeight) return null;
    for (const edge of ["top", "bottom"] as const) {
      const el = docks[edge];
      if (!el.classList.contains("is-on")) continue;
      const box = el.getBoundingClientRect();
      if (edge === "top" ? p.y > box.bottom : p.y < box.top) continue;
      const items = [...el.querySelectorAll<HTMLElement>(".fate-bucket")];
      const hit = items.find((i) => p.x <= i.getBoundingClientRect().right) ?? items.at(-1);
      if (hit) return { fate: hit.dataset.fate as DigestFate, el: hit };
    }
    return null;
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
    const x = Math.min(p.x + 14, innerWidth - width - 8);
    let y = p.y > innerHeight / 2 ? p.y - height - 12 : p.y + 16;
    // Over a bucket the card waits just outside the bar, clear of the names in it.
    const bar = target?.el.closest(".fate-dock")?.getBoundingClientRect();
    if (bar) y = bar.top <= 0 ? bar.bottom + 8 : bar.top - height - 8;
    p.card.style.transform = `translate(${Math.round(x)}px, ${Math.round(y)}px)`;
  };

  const lift = (p: Press): void => {
    if (p.lifted) return;
    clearTimeout(p.hold);
    p.lifted = true;
    p.li.classList.add("is-lifted");
    document.body.classList.add("is-fate-dragging");
    document.body.append(p.card, docks.top, docks.bottom);
    drawDocks(p);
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
    docks.top.remove();
    docks.bottom.remove();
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
      if (!bucketAt(press)) drawDocks(press);
      aim(press);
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
      if (e.key === "Escape") cancel();
    },
    { capture: true },
  );

  return {
    get active() {
      return press?.lifted === true;
    },
  };
}

function dock(edge: string): HTMLElement {
  const el = document.createElement("div");
  el.className = `fate-dock ${edge}`;
  el.setAttribute("aria-hidden", "true");
  const tray = document.createElement("div");
  tray.className = "fate-dock-tray";
  el.append(tray);
  return el;
}

function bucket(fate: DigestFate, count: number, edge: "top" | "bottom"): HTMLElement {
  const el = document.createElement("div");
  el.className = "fate-bucket";
  el.dataset.fate = fate;
  const parts: Array<[string, string]> = [
    ["fate-bucket-arrow", edge === "top" ? "↑" : "↓"],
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
