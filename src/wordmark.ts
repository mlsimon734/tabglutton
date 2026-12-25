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

type Point = readonly [number, number];

/** Where the jaws part: the middle of the x-height. Up is negative. */
export const SEAM = -27;
const FANG = 18;

/**
 * The strokes each letter of Young Serif has at the seam, as left and right edges from the
 * letter's own origin. Every fang stands on one of these, which is what lines it up with the
 * text: a tooth anywhere else hangs in a gap. Re-measure if the font or the seam changes.
 */
export const STROKES: Record<string, readonly Point[]> = {
  T: [[30.8, 46.8]],
  a: [
    [3.1, 16],
    [39.3, 53.4],
  ],
  b: [
    [7.6, 21.6],
    [44.7, 57.9],
  ],
  g: [
    [3.9, 16.1],
    [33.8, 46.6],
  ],
  l: [[10.4, 24.2]],
  u: [
    [10.3, 24.4],
    [43.7, 57.9],
  ],
  t: [[10.6, 24.7]],
  o: [
    [3.1, 15.5],
    [40.8, 54.3],
  ],
  n: [
    [10.5, 24.6],
    [43.9, 58],
  ],
};

/** The strokes of a whole word, sharpened: down for the upper jaw, up for the lower. */
export function fangsFor(letters: readonly LetterBox[], jaw: "upper" | "lower"): string[] {
  const down = jaw === "upper" ? 1 : -1;
  const tip = SEAM + down * FANG;
  // One unit up into the letter, so no hairline shows where the two shapes meet.
  const base = SEAM - down;
  return letters.flatMap(({ char, left }) =>
    (STROKES[char] ?? []).map(([from, to]) => {
      const at = (x: number): string => (left + x).toFixed(1);
      return `${at(from)},${base} ${at(to)},${base} ${at((from + to) / 2)},${tip}`;
    }),
  );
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
  const end = letters.at(-1)?.right ?? 0;
  const jaw = (side: "upper" | "lower"): SVGElement => {
    const text = svgEl("text", { x: letters.map((l) => l.left.toFixed(2)).join(" "), y: "0" });
    text.textContent = letters.map((l) => l.char).join("");
    const half = { x: "-30", width: `${end + 60}`, height: "100" };
    const y = side === "upper" ? SEAM - 100 : SEAM;
    return svgEl(
      "g",
      { class: `jaw jaw-${side}` },
      svgEl("clipPath", { id: `jaw-${side}` }, svgEl("rect", { ...half, y: `${y}` })),
      svgEl("g", { "clip-path": `url(#jaw-${side})` }, text),
      ...fangsFor(letters, side).map((points) => svgEl("polygon", { points, class: "fang" })),
    );
  };

  return svgEl(
    "svg",
    { class: "jaws", viewBox: "0 -100 100 100", "aria-hidden": "true" },
    svgEl(
      "g",
      { class: "jaws-tab" },
      svgEl("path", { d: TAB, transform: `translate(${end - 32} -67)` }),
    ),
    jaw("lower"),
    jaw("upper"),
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
