/**
 * The wordmark's hover animation: the word opens into toothed jaws and snaps shut on a tab.
 * Pages load this as its own module script; the CSS half is in popup/controls.css.
 *
 * At rest the header is plain text. The drawing is made from that text when the pointer
 * arrives and removed when the animation ends, so there is no second copy of the lettering
 * to keep in step with the font.
 */

/** One letter's advance box in hundredths of an em, from the start of the word. */
export interface LetterBox {
  char: string;
  left: number;
  right: number;
}

export interface Jaws {
  upperClip: string;
  lowerClip: string;
  upperTeeth: string[];
  /** `edge` says which side of the letter a half tooth stands on; whole teeth have none. */
  lowerTeeth: { points: string; edge?: "left" | "right" }[];
}

type Point = readonly [number, number];

/** The seam the jaws part along, through the middle of the x-height. Up is negative. */
const SEAM_TOP = -38;
const SEAM_BOTTOM = -16;
const TOOTH_WIDTH = 25;
/** Side bearings: a tooth belongs to its letter's ink, so the gaps between letters stay. */
const BEARING = 2;
/** The T meets the seam only at its stem, which is this far in from either side. */
const T_STEM_INSET = 22;

const points = (list: readonly Point[]): string =>
  list.map(([x, y]) => `${Math.round(x * 10) / 10},${y}`).join(" ");

/** The zigzag cut and the teeth that fill each letter out to it. */
export function jawsFor(letters: readonly LetterBox[]): Jaws {
  const seam: Point[] = [[-30, SEAM_TOP]];
  const upperTeeth: string[] = [];
  const lowerTeeth: Jaws["lowerTeeth"] = [];

  for (const letter of letters) {
    const inset = letter.char === "T" ? T_STEM_INSET : BEARING;
    const left = letter.left + inset;
    const right = letter.right - inset;
    const count = Math.max(1, Math.round((right - left) / TOOTH_WIDTH));
    const width = (right - left) / count;

    seam.push([left, SEAM_TOP]);
    for (let i = 0; i < count; i++) {
      const start = left + i * width;
      const tip: Point = [start + width / 2, SEAM_BOTTOM];
      seam.push(tip, [start + width, SEAM_TOP]);
      upperTeeth.push(points([[start, SEAM_TOP], [start + width, SEAM_TOP], tip]));
    }

    const base = (x: number): Point => [x, SEAM_BOTTOM];
    lowerTeeth.push({
      points: points([[left, SEAM_TOP], base(left + width / 2), base(left)]),
      edge: "left",
    });
    for (let i = 1; i < count; i++) {
      const x = left + i * width;
      lowerTeeth.push({
        points: points([[x, SEAM_TOP], base(x - width / 2), base(x + width / 2)]),
      });
    }
    lowerTeeth.push({
      points: points([[right, SEAM_TOP], base(right - width / 2), base(right)]),
      edge: "right",
    });
  }

  const end = (letters.at(-1)?.right ?? 0) + 30;
  seam.push([end, SEAM_TOP]);
  const back = [...seam].reverse();
  return {
    upperClip: points([[-30, -120], [end, -120], ...back]),
    lowerClip: points([[-30, 50], [end, 50], ...back]),
    upperTeeth,
    lowerTeeth,
  };
}

/** The tab from icons/logo-mark.svg, before anyone bit it; tests pin it to that file. */
export const TAB =
  "M12 56C9.8 56 8 54.2 8 52V20C8 18.3 9.3 17 11 17H13C16.5 17 16 10 19.5 10H26.5C30 10 29.5 17 33 17H50C51.1 17 52 17.9 52 19V52C52 54.2 50.2 56 48 56H12Z";

function svgEl(name: string, attrs: Record<string, string>, ...children: Element[]): SVGElement {
  const el = document.createElementNS("http://www.w3.org/2000/svg", name);
  for (const [key, value] of Object.entries(attrs)) el.setAttribute(key, value);
  el.append(...children);
  return el;
}

/** Where the browser actually set each letter, kerning and tracking included. */
function measure(text: Text, fontSize: number): LetterBox[] {
  const range = document.createRange();
  let origin = 0;
  return [...text.data].map((char, i) => {
    range.setStart(text, i);
    range.setEnd(text, i + 1);
    const box = range.getBoundingClientRect();
    if (i === 0) origin = box.left;
    const em = (x: number): number => ((x - origin) / fontSize) * 100;
    return { char, left: em(box.left), right: em(box.right) };
  });
}

function draw(letters: readonly LetterBox[]): SVGElement {
  const jaws = jawsFor(letters);
  const word = (clip: string): SVGElement => {
    const text = svgEl("text", { x: letters.map((l) => l.left.toFixed(2)).join(" "), y: "0" });
    text.textContent = letters.map((l) => l.char).join("");
    return svgEl("g", { "clip-path": `url(#${clip})` }, text);
  };
  const clip = (id: string, shape: string): SVGElement =>
    svgEl("clipPath", { id }, svgEl("polygon", { points: shape }));
  const end = letters.at(-1)?.right ?? 0;

  return svgEl(
    "svg",
    { class: "jaws", viewBox: "0 -100 100 100", "aria-hidden": "true" },
    clip("jaws-upper", jaws.upperClip),
    clip("jaws-lower", jaws.lowerClip),
    svgEl(
      "g",
      { class: "jaws-tab" },
      svgEl("path", { d: TAB, transform: `translate(${end - 32} -61)` }),
    ),
    svgEl(
      "g",
      { class: "jaw jaw-lower" },
      word("jaws-lower"),
      ...jaws.lowerTeeth.map(({ points: shape, edge }) =>
        svgEl("polygon", { points: shape, class: edge ? `tooth tooth-${edge}` : "tooth" }),
      ),
    ),
    svgEl(
      "g",
      { class: "jaw jaw-upper" },
      word("jaws-upper"),
      ...jaws.upperTeeth.map((shape) => svgEl("polygon", { points: shape, class: "tooth" })),
    ),
  );
}

/** Wraps the page's title and plays the jaws when the pointer reaches it or the mark. */
function mountWordmark(): void {
  const title = document.querySelector("h1.title");
  const text = title?.firstChild;
  if (!title || !(text instanceof Text)) return;

  const word = document.createElement("span");
  word.className = "wordmark-text";
  word.append(text);
  const wordmark = document.createElement("span");
  wordmark.className = "wordmark";
  wordmark.append(word);
  title.append(wordmark);

  const play = (): void => {
    if (wordmark.querySelector(".jaws")) return;
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const jaws = draw(measure(text, parseFloat(getComputedStyle(title).fontSize)));
    const stage = document.createElement("span");
    stage.className = "wordmark-stage";
    stage.append(jaws);
    // The drawing's own animation spans the whole piece; the parts' ends bubble through here too.
    jaws.addEventListener("animationend", (event) => {
      if (event.target === jaws) stage.remove();
    });
    wordmark.prepend(stage);
  };
  wordmark.addEventListener("pointerenter", play);
  document.getElementById("logo-mark")?.addEventListener("pointerenter", play);
}

if (typeof document !== "undefined") mountWordmark();
