import { PERSONAL_DATA_ATTRIBUTE } from "@/lib/diagnostics/redact";

import { CaptureError } from "./maskedCaptureError";
import { isIdCopy } from "./maskedCaptureShapes";
import {
  alphaOf,
  borderSide,
  clipsContent,
  layerOf,
  numberOr,
  radiiOf,
  shadowsOf,
  type BorderSide,
  type Radii,
  type Rect,
  type Shadow,
} from "./maskedCaptureStyle";

/**
 * The first half of the masked screenshot (#5710 E4): one synchronous read of
 * the live page into a list of things to draw, with personal data left out of
 * the list. The second half (`maskedCapturePaint.ts`) only replays the list
 * onto a canvas.
 *
 * WHY A LIST AND NOT A COPY OF THE PAGE. The usual screenshot-in-the-page
 * trick copies the page's markup into an SVG and lets the browser draw it.
 * This frame has a sticky rail, a fixed dock and a document that scrolls, and
 * an SVG image cannot load the page's fonts or its scroll position. Reading
 * the live layout (`getBoundingClientRect` knows where everything really is)
 * and drawing boxes and letters at those places needs none of that, and canvas
 * text uses the fonts the page already loaded. It also makes the one rule that
 * matters easy to prove: an element the page marks with `data-personal` is
 * never read, so it is never in the list, so it can never be drawn. An email,
 * a phone number, a member id, or an IdCopy is covered the same way even when
 * the page never marked it.
 *
 * WHAT IS IN THE LIST. Fills, borders and shadows of boxes, text (each letter
 * at the box the layout gave it), inline icons (a cleaned copy of the markup,
 * drawn by the second half), and three stand-ins:
 * - `block`: personal data, covered. An element marked `data-personal`, and
 *   every IdCopy, is one opaque block at its box and nothing inside it is
 *   looked at. A marked value, and any email, phone number or member id, is
 *   covered wherever else it shows.
 * - `media`: a picture, video, canvas or frame, left out. An admin page can
 *   show a document photo no page has marked; none is ever drawn.
 * - the typed value of a field is never read: a filled field shows dots.
 * Background images, outlines, gradients and pseudo-elements are not drawn.
 *
 * ONE PASS, NO AWAIT. The page can change between two reads (a toast fades, a
 * table refetches), so the whole list is built in one call and the rest of
 * the capture works from it, never from the page.
 *
 * Before the list is returned, it is checked once more (`assertNoMarkedValues`)
 * and refused if a marked value is anywhere in it. That check cannot fire when
 * the code above is right; it is there so that a later change to it fails
 * closed, not open.
 */

/** One letter (or letter with its marks) at the top left of its own box. */
export type Glyph = { text: string; x: number; top: number; height: number };

export type DrawOp =
  | {
      kind: "fill";
      rect: Rect;
      radii: Radii;
      color: string;
      alpha: number;
      shadows: Shadow[];
    }
  | {
      kind: "stroke";
      rect: Rect;
      radii: Radii;
      /** Top, right, bottom, left. */
      sides: [BorderSide, BorderSide, BorderSide, BorderSide];
      alpha: number;
    }
  | {
      kind: "text";
      font: string;
      color: string;
      alpha: number;
      letterSpacing: string;
      /** `ascent`: the glyph's `top` is its line's top. `middle`: centred on top + height / 2. */
      baseline: "ascent" | "middle";
      align?: "left" | "center";
      glyphs: Glyph[];
    }
  | { kind: "block"; rect: Rect; radii: Radii; alpha: number }
  | { kind: "media"; rect: Rect; radii: Radii; alpha: number }
  /** A checked box's tick or a chosen radio's dot, drawn as a shape: no font has to hold a tick. */
  | {
      kind: "mark";
      shape: "tick" | "dot";
      rect: Rect;
      color: string;
      alpha: number;
    }
  | { kind: "svg"; rect: Rect; markup: string; alpha: number }
  | { kind: "clip"; rect: Rect; radii: Radii }
  | { kind: "unclip" };

export type PageSnapshot = {
  width: number;
  height: number;
  background: string;
  ops: DrawOp[];
  /** Places personal data was covered: marked elements and marked values met elsewhere. */
  coveredCount: number;
};

type Options = {
  /** Most elements read before the page is refused as too large. */
  maxElements?: number;
};

const DEFAULT_MAX_ELEMENTS = 20_000;

// Fallbacks for a canvas, used only when the page's own computed style leaves a
// colour empty; a colour the page sets always wins. They are never a style the
// admin shows.
// design-ok: canvas fallbacks, not UI styling.
const FALLBACK_LIGHT_PAGE = "#ffffff";
const FALLBACK_DARK_PAGE = "#000000";

/** Never painted: no box of their own, or only a way to describe the page. */
const NEVER_PAINTED = new Set([
  "script",
  "style",
  "link",
  "meta",
  "title",
  "template",
  "noscript",
  "head",
  "base",
  "datalist",
  "option",
  "optgroup",
]);
/** Left out, whatever they show. */
const LEFT_OUT = new Set([
  "img",
  "picture",
  "video",
  "canvas",
  "iframe",
  "object",
  "embed",
  "frame",
]);

type State = {
  win: Window;
  doc: Document;
  range: Range;
  width: number;
  height: number;
  ops: DrawOp[];
  maxElements: number;
  visited: number;
  covered: number;
};

function hasArea(rect: Rect): boolean {
  return rect.w > 0 && rect.h > 0;
}

function rectOf(el: Element): Rect {
  const box = el.getBoundingClientRect();
  return { x: box.left, y: box.top, w: box.width, h: box.height };
}

function isOutside(state: State, rect: Rect): boolean {
  return (
    hasArea(rect) &&
    (rect.x >= state.width ||
      rect.y >= state.height ||
      rect.x + rect.w <= 0 ||
      rect.y + rect.h <= 0)
  );
}

/** A box that is not in the window may still hold a fixed one that is. */
function holdsFixed(state: State, el: Element): boolean {
  if (el.childElementCount === 0) return false;
  for (const inner of el.querySelectorAll("*")) {
    if (state.win.getComputedStyle(inner).position === "fixed") return true;
  }
  return false;
}

function textBounds(state: State, node: Text): Rect | null {
  state.range.selectNodeContents(node);
  const box = state.range.getBoundingClientRect();
  return { x: box.left, y: box.top, w: box.width, h: box.height };
}

function block(state: State, rect: Rect, radii: Radii, alpha: number): void {
  state.ops.push({ kind: "block", rect, radii, alpha });
  state.covered += 1;
}

/** Covers a marked element, or what is inside it when it has no box (`display: contents`). */
function coverElement(
  state: State,
  el: Element,
  cs: CSSStyleDeclaration,
  alpha: number,
): void {
  if (cs.visibility === "hidden" || cs.visibility === "collapse") return;
  const rect = rectOf(el);
  if (hasArea(rect)) {
    block(state, rect, radiiOf(cs, rect), alpha);
    return;
  }
  for (const child of el.childNodes) {
    if (child.nodeType === 1) {
      const inner = child as Element;
      if (NEVER_PAINTED.has(inner.localName)) continue;
      const box = rectOf(inner);
      if (hasArea(box)) block(state, box, [0, 0, 0, 0], alpha);
      else coverElement(state, inner, state.win.getComputedStyle(inner), alpha);
    } else if (child.nodeType === 3) {
      const box = textBounds(state, child as Text);
      if (box && hasArea(box)) block(state, box, [0, 0, 0, 0], alpha);
    }
  }
}

function paintBox(
  state: State,
  rect: Rect,
  cs: CSSStyleDeclaration,
  alpha: number,
): void {
  const radii = radiiOf(cs, rect);
  if (alphaOf(cs.backgroundColor) > 0) {
    state.ops.push({
      kind: "fill",
      rect,
      radii,
      color: cs.backgroundColor,
      alpha,
      shadows: shadowsOf(cs),
    });
  }
  const sides: [BorderSide, BorderSide, BorderSide, BorderSide] = [
    borderSide(cs, "Top"),
    borderSide(cs, "Right"),
    borderSide(cs, "Bottom"),
    borderSide(cs, "Left"),
  ];
  if (sides.some((side) => side.width > 0 && alphaOf(side.color) > 0)) {
    state.ops.push({ kind: "stroke", rect, radii, sides, alpha });
  }
}

type Layered = {
  node: Element;
  cs: CSSStyleDeclaration;
  z: number;
  order: number;
};

function walkChildren(
  state: State,
  el: Element,
  cs: CSSStyleDeclaration,
  alpha: number,
): void {
  const parentLaysOut = /\b(flex|grid)\b/.test(cs.display ?? "");
  const back: Layered[] = [];
  const flow: Layered[] = [];
  const front: Layered[] = [];
  let order = 0;
  for (const child of el.childNodes) {
    order += 1;
    // Text is not read yet: only elements are walked.
    if (child.nodeType !== 1) continue;
    const inner = child as Element;
    if (NEVER_PAINTED.has(inner.localName)) continue;
    const innerCs = state.win.getComputedStyle(inner);
    const layer = layerOf(innerCs, parentLaysOut);
    const entry = { node: inner, cs: innerCs, z: layer.z, order };
    if (!layer.positioned) flow.push(entry);
    else if (layer.z < 0) back.push(entry);
    else front.push(entry);
  }
  const byLayer = (a: Layered, b: Layered) => a.z - b.z || a.order - b.order;
  for (const entry of [
    ...back.sort(byLayer),
    ...flow,
    ...front.sort(byLayer),
  ]) {
    walkElement(state, entry.node, entry.cs, alpha);
  }
}

function walkElement(
  state: State,
  el: Element,
  cs: CSSStyleDeclaration,
  parentAlpha: number,
): void {
  state.visited += 1;
  if (state.visited > state.maxElements) throw new CaptureError("pageTooLarge");
  const tag = el.localName;
  if (NEVER_PAINTED.has(tag) || cs.display === "none") return;
  const alpha = parentAlpha * numberOr(cs.opacity, 1);
  if (alpha <= 0) return;

  // Marked, or an IdCopy: covered whole, and nothing inside it is looked at.
  if (el.hasAttribute(PERSONAL_DATA_ATTRIBUTE) || isIdCopy(el)) {
    coverElement(state, el, cs, alpha);
    return;
  }

  const rect = rectOf(el);
  if (isOutside(state, rect) && !holdsFixed(state, el)) return;
  const visible = cs.visibility !== "hidden" && cs.visibility !== "collapse";

  if (LEFT_OUT.has(tag)) {
    if (visible && hasArea(rect)) {
      state.ops.push({ kind: "media", rect, radii: radiiOf(cs, rect), alpha });
    }
    return;
  }
  if (tag === "svg") {
    // An inline graphic is covered whole: its markup is not read.
    if (visible && hasArea(rect)) block(state, rect, [0, 0, 0, 0], alpha);
    return;
  }

  if (visible && hasArea(rect)) paintBox(state, rect, cs, alpha);
  const clips = hasArea(rect) && tag !== "body" && clipsContent(cs);
  if (clips) {
    state.ops.push({ kind: "clip", rect, radii: radiiOf(cs, rect) });
  }
  // A field's box is drawn above; nothing it holds is read.
  if (tag !== "input" && tag !== "textarea" && tag !== "select") {
    walkChildren(state, el, cs, alpha);
  }
  if (clips) state.ops.push({ kind: "unclip" });
}

function pageBackground(win: Window, doc: Document): string {
  for (const el of [doc.documentElement, doc.body]) {
    const color = win.getComputedStyle(el).backgroundColor;
    if (alphaOf(color) > 0) return color;
  }
  return doc.documentElement.classList.contains("dark")
    ? FALLBACK_DARK_PAGE
    : FALLBACK_LIGHT_PAGE;
}

export function snapshotPage(options: Options = {}): PageSnapshot {
  const doc = typeof document === "undefined" ? null : document;
  const win = doc?.defaultView;
  if (!doc || !win || !doc.body) throw new CaptureError("unsupported");

  const state: State = {
    win,
    doc,
    range: doc.createRange(),
    width: win.innerWidth,
    height: win.innerHeight,
    ops: [],
    maxElements: options.maxElements ?? DEFAULT_MAX_ELEMENTS,
    visited: 0,
    covered: 0,
  };

  try {
    walkElement(state, doc.body, win.getComputedStyle(doc.body), 1);
  } catch (error) {
    if (error instanceof CaptureError) throw error;
    throw new CaptureError("maskFailed");
  }

  return {
    width: state.width,
    height: state.height,
    background: pageBackground(win, doc),
    ops: state.ops,
    coveredCount: state.covered,
  };
}
