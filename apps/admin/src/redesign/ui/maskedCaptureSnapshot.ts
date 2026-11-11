import {
  PERSONAL_DATA_ATTRIBUTE,
  markedTextsOnPage,
  personalValuePattern,
  usablePersonalValues,
} from "@/lib/diagnostics/redact";

import { CaptureError } from "./maskedCaptureError";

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

export type Rect = { x: number; y: number; w: number; h: number };
/** Top left, top right, bottom right, bottom left. */
export type Radii = [number, number, number, number];
export type BorderSide = {
  width: number;
  color: string;
  style: "solid" | "dashed" | "dotted";
};
export type Shadow = {
  x: number;
  y: number;
  blur: number;
  spread: number;
  color: string;
};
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
/** Letters read across the whole page, and from any one run of text. */
const MAX_GLYPHS = 250_000;
const MAX_TEXT_RUN = 4_000;
/** The longest whole marked value looked for elsewhere on the page. */
const MAX_MARKED_VALUE = 120;
const MIN_MARKED_VALUE = 3;
const SVG_NAMESPACE = "http://www.w3.org/2000/svg";
const BULLETS = "••••••";

// Fallbacks for a canvas, used only when the page's own computed style leaves a
// colour empty; a colour the page sets always wins. They are never a style the
// admin shows.
// design-ok: canvas fallbacks, not UI styling.
const FALLBACK_INK = "rgb(0, 0, 0)";
const FALLBACK_SHADOW = "rgba(0, 0, 0, 0.25)";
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
/** Input types that are not text the admin typed. */
const NOT_TYPED_TEXT = new Set([
  "checkbox",
  "radio",
  "button",
  "submit",
  "reset",
  "image",
  "color",
  "range",
  "hidden",
]);
const BUTTON_TYPES = new Set(["button", "submit", "reset"]);

type State = {
  win: Window;
  doc: Document;
  range: Range;
  width: number;
  height: number;
  ops: DrawOp[];
  pattern: RegExp | null;
  maxElements: number;
  visited: number;
  glyphs: number;
  covered: number;
};

function px(value: string | undefined): number {
  const parsed = parseFloat(value ?? "");
  return Number.isFinite(parsed) ? parsed : 0;
}

function numberOr(value: string | undefined, fallback: number): number {
  const parsed = parseFloat(value ?? "");
  return Number.isFinite(parsed) ? parsed : fallback;
}

/** 0 for a colour that paints nothing, else 1 or the alpha the colour carries. */
function alphaOf(color: string | undefined): number {
  const value = (color ?? "").trim().toLowerCase();
  if (value === "" || value === "transparent") return 0;
  const legacy = /^rgba?\(([^)]*)\)$/.exec(value);
  if (legacy) {
    const parts = legacy[1].split(/[\s,/]+/).filter(Boolean);
    if (parts.length >= 4) {
      const last = parts[3];
      return last.endsWith("%") ? parseFloat(last) / 100 : numberOr(last, 1);
    }
    return 1;
  }
  const modern = /\/\s*([\d.]+)(%?)\s*\)$/.exec(value);
  if (modern) {
    const amount = parseFloat(modern[1]);
    return modern[2] ? amount / 100 : amount;
  }
  return 1;
}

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

/** The four corners as the page shows them, scaled down the way CSS does when they do not fit. */
function radiiOf(cs: CSSStyleDeclaration, rect: Rect): Radii {
  const corner = (value: string | undefined) => {
    const first = (value ?? "").trim().split(/\s+/)[0] ?? "";
    return first.endsWith("%")
      ? (parseFloat(first) / 100) * Math.min(rect.w, rect.h) || 0
      : px(first);
  };
  const [tl, tr, br, bl] = [
    cs.borderTopLeftRadius,
    cs.borderTopRightRadius,
    cs.borderBottomRightRadius,
    cs.borderBottomLeftRadius,
  ].map(corner);
  const fit = (room: number, sum: number) => (sum > room ? room / sum : 1);
  const scale = Math.min(
    fit(rect.w, tl + tr),
    fit(rect.w, bl + br),
    fit(rect.h, tl + bl),
    fit(rect.h, tr + br),
  );
  return [tl * scale, tr * scale, br * scale, bl * scale];
}

function splitTopLevel(value: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < value.length; i += 1) {
    const char = value[i];
    if (char === "(") depth += 1;
    else if (char === ")") depth -= 1;
    else if (char === "," && depth === 0) {
      parts.push(value.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(value.slice(start));
  return parts;
}

/** The outer shadows of a box (an inset one is inside it and is not drawn). */
function shadowsOf(cs: CSSStyleDeclaration): Shadow[] {
  const value = cs.boxShadow;
  if (!value || value === "none") return [];
  const shadows: Shadow[] = [];
  for (const part of splitTopLevel(value)) {
    if (/\binset\b/.test(part)) continue;
    const lengths = [...part.matchAll(/(-?\d*\.?\d+)px/g)].map((m) =>
      parseFloat(m[1]),
    );
    if (lengths.length < 2) continue;
    const color = part
      .replace(/(-?\d*\.?\d+)px/g, "")
      .replace(/\binset\b/g, "")
      .trim();
    shadows.push({
      x: lengths[0],
      y: lengths[1],
      blur: lengths[2] ?? 0,
      spread: lengths[3] ?? 0,
      color: color || FALLBACK_SHADOW,
    });
  }
  return shadows.slice(0, 3);
}

function borderSide(
  cs: CSSStyleDeclaration,
  side: "Top" | "Right" | "Bottom" | "Left",
): BorderSide {
  const read = (suffix: string) =>
    cs.getPropertyValue(`border-${side.toLowerCase()}-${suffix}`) ||
    (cs as unknown as Record<string, string>)[
      `border${side}${suffix[0].toUpperCase()}${suffix.slice(1)}`
    ] ||
    "";
  const style = read("style");
  const width = style === "none" || style === "hidden" ? 0 : px(read("width"));
  return {
    width,
    color: read("color") || FALLBACK_INK,
    style: style === "dashed" || style === "dotted" ? style : "solid",
  };
}

/** The font the canvas needs, from the longhands (a browser may leave the shorthand empty). */
function fontOf(cs: CSSStyleDeclaration): string {
  const style =
    cs.fontStyle && cs.fontStyle !== "normal" ? `${cs.fontStyle} ` : "";
  const weight = cs.fontWeight || "normal";
  const size = cs.fontSize || "16px";
  const family = cs.fontFamily || "sans-serif";
  return `${style}${weight} ${size} ${family}`;
}

function layerOf(
  cs: CSSStyleDeclaration,
  parentLaysOut: boolean,
): { positioned: boolean; z: number } {
  const position = cs.position || "static";
  const z = parseInt(cs.zIndex, 10);
  const hasZ = Number.isFinite(z) && (position !== "static" || parentLaysOut);
  const transformed = !!cs.transform && cs.transform !== "none";
  return {
    positioned:
      position !== "static" ||
      hasZ ||
      numberOr(cs.opacity, 1) < 1 ||
      transformed,
    z: hasZ ? z : 0,
  };
}

function clipsContent(cs: CSSStyleDeclaration): boolean {
  return /\b(hidden|clip|auto|scroll)\b/.test(
    `${cs.overflowX ?? ""} ${cs.overflowY ?? ""} ${cs.overflow ?? ""}`,
  );
}

/** The letters of `text`, a letter and its combining marks as one (Thai, Vietnamese). */
function graphemes(
  text: string,
): Array<{ text: string; start: number; end: number }> {
  const out: Array<{ text: string; start: number; end: number }> = [];
  if (typeof Intl !== "undefined" && "Segmenter" in Intl) {
    const segmenter = new Intl.Segmenter(undefined, {
      granularity: "grapheme",
    });
    for (const part of segmenter.segment(text)) {
      out.push({
        text: part.segment,
        start: part.index,
        end: part.index + part.segment.length,
      });
    }
    return out;
  }
  let index = 0;
  for (const char of text) {
    const last = out[out.length - 1];
    if (last && /^\p{M}$/u.test(char)) {
      last.text += char;
      last.end += char.length;
    } else {
      out.push({ text: char, start: index, end: index + char.length });
    }
    index += char.length;
  }
  return out;
}

function glyphRect(
  state: State,
  node: Text,
  start: number,
  end: number,
): Rect | null {
  state.range.setStart(node, start);
  state.range.setEnd(node, end);
  const box = state.range.getBoundingClientRect();
  // A space the layout collapsed has no box at all.
  if (box.width === 0 && box.height === 0) return null;
  return { x: box.left, y: box.top, w: box.width, h: box.height };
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

/**
 * Covers letters. A bar that starts where the last one ended, on the same line,
 * is the same bar: a name React renders as three text nodes is one place.
 */
function coverLetters(state: State, rect: Rect, alpha: number): void {
  const last = state.ops[state.ops.length - 1];
  if (
    last?.kind === "block" &&
    last.alpha === alpha &&
    Math.abs(last.rect.y - rect.y) <= 2 &&
    Math.abs(last.rect.x + last.rect.w - rect.x) <= 1
  ) {
    last.rect = {
      x: last.rect.x,
      y: Math.min(last.rect.y, rect.y),
      w: rect.x + rect.w - last.rect.x,
      h: Math.max(last.rect.h, rect.h),
    };
    return;
  }
  block(state, rect, [2, 2, 2, 2], alpha);
}

/**
 * Where each text node of `run` (nodes that sit side by side under one parent)
 * holds a marked value, as offsets into that node. The nodes are read as one
 * text, because a name is often several: React renders `{first} {last}` as
 * "Somchai", " " and "Jaidee".
 */
/**
 * Shapes that are personal even when no element is marked. No lookbehind
 * (Safari before 16.4). Prices, dates and brand names do not match: a phone
 * is a Thai mobile or a number that starts with +, and a bare id is 12 to 20
 * digits with no separator, a 24-hex ObjectId, a UUID, or an IdCopy code.
 */
const EMAIL_SHAPE = /[\p{L}\p{N}._%+-]+@[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)+/gu;
const UUID_SHAPE =
  /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi;
const OBJECT_ID_SHAPE = /\b[0-9a-f]{24}\b/gi;
const ID_COPY_CODE_SHAPE = /\b[A-Z]{2,6}-\d{6,12}\b/g;
const THAI_PHONE_SHAPE = /(?:^|[^\d])(0[689](?:[\s.-]?\d){8})(?!\d)/g;
const INTL_PHONE_SHAPE = /(?:^|[^\d])(\+(?:[\s().-]?\d){8,15})(?!\d)/g;
const LONG_ID_SHAPE = /(?:^|[^\d])(\d{12,20})(?!\d)/g;
const PERSONAL_SHAPES = [
  EMAIL_SHAPE,
  UUID_SHAPE,
  OBJECT_ID_SHAPE,
  ID_COPY_CODE_SHAPE,
  THAI_PHONE_SHAPE,
  INTL_PHONE_SHAPE,
  LONG_ID_SHAPE,
] as const;

/** Where `text` holds a personal shape. A capture group is the value; the full match may include one leading character. */
function personalRanges(text: string): Array<[number, number]> {
  const ranges: Array<[number, number]> = [];
  for (const pattern of PERSONAL_SHAPES) {
    pattern.lastIndex = 0;
    for (const match of text.matchAll(pattern)) {
      const index = match.index ?? 0;
      const value = match[1];
      if (value === undefined) {
        ranges.push([index, index + match[0].length]);
      } else {
        const from = index + match[0].length - value.length;
        ranges.push([from, from + value.length]);
      }
    }
  }
  return ranges;
}

function containsPersonalShape(text: string): boolean {
  return personalRanges(text).length > 0;
}

function assignSpans(
  run: Text[],
  starts: number[],
  ranges: Array<[number, number]>,
  spans: Map<Text, Array<[number, number]>>,
): void {
  for (const [from, to] of ranges) {
    run.forEach((node, i) => {
      const origin = starts[i] ?? 0;
      const start = Math.max(from, origin) - origin;
      const end = Math.min(to, origin + node.data.length) - origin;
      if (start >= end) return;
      const list = spans.get(node) ?? [];
      list.push([start, end]);
      spans.set(node, list);
    });
  }
}

/** Where a run holds an email, a phone number or a member id, as offsets into each text node. */
function shapeSpans(run: Text[]): Map<Text, Array<[number, number]>> {
  const spans = new Map<Text, Array<[number, number]>>();
  if (run.length === 0) return spans;
  const starts: number[] = [];
  let combined = "";
  for (const node of run) {
    starts.push(combined.length);
    combined += node.data;
  }
  assignSpans(run, starts, personalRanges(combined), spans);
  return spans;
}

/** IdCopy's id span. Every one is personal, whatever the id looks like. */
function isIdCopy(el: Element): boolean {
  return (
    el.classList.contains("font-ggc-mono") &&
    (el.classList.contains("text-ggc-id") ||
      el.classList.contains("text-ggc-id-body"))
  );
}

function markedSpans(
  state: State,
  run: Text[],
): Map<Text, Array<[number, number]>> {
  const spans = new Map<Text, Array<[number, number]>>();
  const pattern = state.pattern;
  if (!pattern || run.length === 0) return spans;
  const starts: number[] = [];
  let combined = "";
  for (const node of run) {
    starts.push(combined.length);
    combined += node.data;
  }
  for (const match of combined.matchAll(pattern)) {
    const from = (match.index ?? 0) + match[1].length;
    const to = from + match[2].length;
    run.forEach((node, i) => {
      const start = Math.max(from, starts[i]) - starts[i];
      const end = Math.min(to, starts[i] + node.data.length) - starts[i];
      if (start >= end) return;
      const list = spans.get(node) ?? [];
      list.push([start, end]);
      spans.set(node, list);
    });
  }
  return spans;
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

/**
 * A copy of an inline graphic that is safe to draw alone: nothing that runs,
 * loads or names anything, and `currentColor` resolved to the colour the page
 * shows. Null when it holds text or a marked value, which cannot be drawn
 * safely, so the caller covers the graphic instead.
 */
function svgMarkup(
  state: State,
  svg: Element,
  rect: Rect,
  color: string,
): string | null {
  if (svg.querySelector(`[${PERSONAL_DATA_ATTRIBUTE}]`)) return null;
  if (svg.querySelector("text, tspan, textPath")) return null;
  const clone = svg.cloneNode(true) as Element;
  for (const unsafe of clone.querySelectorAll(
    "script, foreignObject, image, style, link, title, desc, metadata, iframe, object, embed, video, audio, canvas",
  )) {
    unsafe.remove();
  }
  for (const part of [clone, ...clone.querySelectorAll("*")]) {
    // The names are a copy: attributes are removed while they are walked.
    for (const attributeName of part.getAttributeNames()) {
      const name = attributeName.toLowerCase();
      const value = part.getAttribute(attributeName) ?? "";
      if (name.startsWith("on")) part.removeAttribute(attributeName);
      else if (
        (name === "href" || name === "xlink:href") &&
        !value.startsWith("#")
      ) {
        part.removeAttribute(attributeName);
      } else if (name === "style") {
        part.setAttribute(
          attributeName,
          value.replace(/url\([^)]*\)/gi, "none"),
        );
      }
    }
  }
  clone.setAttribute("xmlns", SVG_NAMESPACE);
  clone.setAttribute("width", String(rect.w));
  clone.setAttribute("height", String(rect.h));
  clone.setAttribute("style", `color:${color || FALLBACK_INK}`);
  const markup = new XMLSerializer().serializeToString(clone);
  const pattern = state.pattern;
  if (pattern) {
    pattern.lastIndex = 0;
    if (pattern.test(svg.textContent ?? "")) return null;
  }
  if (
    containsPersonalShape(markup) ||
    containsPersonalShape(svg.textContent ?? "")
  ) {
    return null;
  }
  return markup;
}

/** A line of words, drawn once from the left of a field and clipped to it. */
function fieldLabel(
  state: State,
  rect: Rect,
  cs: CSSStyleDeclaration,
  alpha: number,
  text: string,
  options: { muted?: boolean; centered?: boolean } = {},
): void {
  const left = rect.x + px(cs.borderLeftWidth) + px(cs.paddingLeft);
  const inner: Rect = {
    x: rect.x + px(cs.borderLeftWidth),
    y: rect.y,
    w: Math.max(0, rect.w - px(cs.borderLeftWidth) - px(cs.borderRightWidth)),
    h: rect.h,
  };
  state.ops.push({ kind: "clip", rect: inner, radii: [0, 0, 0, 0] });
  state.ops.push({
    kind: "text",
    font: fontOf(cs),
    color: cs.color || FALLBACK_INK,
    alpha: options.muted ? alpha * 0.55 : alpha,
    letterSpacing: cs.letterSpacing || "normal",
    baseline: "middle",
    align: options.centered ? "center" : "left",
    glyphs: [
      {
        text,
        x: options.centered ? rect.x + rect.w / 2 : left,
        top: rect.y,
        height: rect.h,
      },
    ],
  });
  state.ops.push({ kind: "unclip" });
}

function matchesMarked(state: State, text: string): boolean {
  const pattern = state.pattern;
  if (!pattern) return false;
  pattern.lastIndex = 0;
  return pattern.test(text);
}

/** An input, textarea or select: its box is drawn, its typed value never is. */
function drawField(
  state: State,
  el: Element,
  rect: Rect,
  cs: CSSStyleDeclaration,
  alpha: number,
): void {
  if (!hasArea(rect)) return;
  const tag = el.localName;
  if (tag === "select") {
    const select = el as HTMLSelectElement;
    const option =
      select.options?.[select.selectedIndex] ?? select.selectedOptions?.[0];
    const chosen = option?.text ?? option?.textContent ?? "";
    if (matchesMarked(state, chosen) || containsPersonalShape(chosen)) {
      block(state, rect, radiiOf(cs, rect), alpha);
    } else if (chosen.trim() !== "") {
      fieldLabel(state, rect, cs, alpha, chosen.trim());
    }
    return;
  }
  if (tag === "textarea") {
    const field = el as HTMLTextAreaElement;
    if (field.value !== "")
      fieldLabel(state, rect, cs, alpha, BULLETS, { muted: true });
    else if (field.placeholder && containsPersonalShape(field.placeholder))
      block(state, rect, radiiOf(cs, rect), alpha);
    else if (field.placeholder && !matchesMarked(state, field.placeholder))
      fieldLabel(state, rect, cs, alpha, field.placeholder, { muted: true });
    return;
  }
  const input = el as HTMLInputElement;
  const type = (input.type || "text").toLowerCase();
  if (type === "checkbox" || type === "radio") {
    if (input.checked) {
      state.ops.push({
        kind: "mark",
        shape: type === "radio" ? "dot" : "tick",
        rect,
        color: cs.color || FALLBACK_INK,
        alpha,
      });
    }
    return;
  }
  if (BUTTON_TYPES.has(type)) {
    const label = (input.value || "").trim();
    if (containsPersonalShape(label)) {
      block(state, rect, radiiOf(cs, rect), alpha);
    } else if (label !== "" && !matchesMarked(state, label)) {
      fieldLabel(state, rect, cs, alpha, label, { centered: true });
    }
    return;
  }
  if (NOT_TYPED_TEXT.has(type)) return;
  if (input.value !== "") {
    fieldLabel(state, rect, cs, alpha, BULLETS, { muted: true });
  } else if (input.placeholder && containsPersonalShape(input.placeholder)) {
    block(state, rect, radiiOf(cs, rect), alpha);
  } else if (input.placeholder && !matchesMarked(state, input.placeholder)) {
    fieldLabel(state, rect, cs, alpha, input.placeholder, { muted: true });
  }
}

function walkText(
  state: State,
  node: Text,
  cs: CSSStyleDeclaration,
  alpha: number,
  spans: Array<[number, number]>,
): void {
  const data = node.data.slice(0, MAX_TEXT_RUN);
  // A space is not drawn, but one inside a marked value is covered with it.
  if (data.trim() === "" && spans.length === 0) return;
  if (cs.visibility === "hidden" || cs.visibility === "collapse") return;
  const bounds = textBounds(state, node);
  if (!bounds || !hasArea(bounds) || isOutside(state, bounds)) return;

  const transform = cs.textTransform;
  const glyphs: Glyph[] = [];
  let covering: { x1: number; y1: number; x2: number; y2: number } | null =
    null;
  const endCover = () => {
    if (!covering) return;
    coverLetters(
      state,
      {
        x: covering.x1,
        y: covering.y1,
        w: covering.x2 - covering.x1,
        h: covering.y2 - covering.y1,
      },
      alpha,
    );
    covering = null;
  };

  for (const letter of graphemes(data)) {
    state.glyphs += 1;
    if (state.glyphs > MAX_GLYPHS) throw new CaptureError("pageTooLarge");
    const box = glyphRect(state, node, letter.start, letter.end);
    if (!box) continue;
    const covered = spans.some(
      ([start, end]) => letter.start < end && letter.end > start,
    );
    if (covered) {
      if (covering && Math.abs(box.y - covering.y1) <= 2) {
        covering.x2 = Math.max(covering.x2, box.x + box.w);
        covering.y2 = Math.max(covering.y2, box.y + box.h);
      } else {
        endCover();
        covering = {
          x1: box.x,
          y1: box.y,
          x2: box.x + box.w,
          y2: box.y + box.h,
        };
      }
      continue;
    }
    endCover();
    glyphs.push({
      text:
        transform === "uppercase"
          ? letter.text.toUpperCase()
          : transform === "lowercase"
            ? letter.text.toLowerCase()
            : letter.text,
      x: box.x,
      top: box.y,
      height: box.h,
    });
  }
  endCover();
  if (glyphs.length === 0) return;
  state.ops.push({
    kind: "text",
    font: fontOf(cs),
    color: cs.color || FALLBACK_INK,
    alpha,
    letterSpacing: cs.letterSpacing || "normal",
    baseline: "ascent",
    glyphs,
  });
}

type Layered = {
  node: Element | Text;
  cs: CSSStyleDeclaration | null;
  z: number;
  order: number;
  /** For a text node: where a marked value sits in it. */
  spans: Array<[number, number]>;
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
  // Text nodes side by side are read as one text for a marked value.
  const spans = new Map<Text, Array<[number, number]>>();
  let run: Text[] = [];
  const endRun = () => {
    const found = markedSpans(state, run);
    for (const [node, extra] of shapeSpans(run)) {
      const list = found.get(node) ?? [];
      list.push(...extra);
      found.set(node, list);
    }
    for (const [node, list] of found) spans.set(node, list);
    run = [];
  };
  for (const child of el.childNodes) {
    if (child.nodeType === 3) run.push(child as Text);
    else endRun();
  }
  endRun();
  for (const child of el.childNodes) {
    order += 1;
    if (child.nodeType === 3) {
      flow.push({
        node: child as Text,
        cs: null,
        z: 0,
        order,
        spans: spans.get(child as Text) ?? [],
      });
    } else if (child.nodeType === 1) {
      const inner = child as Element;
      if (NEVER_PAINTED.has(inner.localName)) continue;
      const innerCs = state.win.getComputedStyle(inner);
      const layer = layerOf(innerCs, parentLaysOut);
      const entry = { node: inner, cs: innerCs, z: layer.z, order, spans: [] };
      if (!layer.positioned) flow.push(entry);
      else if (layer.z < 0) back.push(entry);
      else front.push(entry);
    }
  }
  const byLayer = (a: Layered, b: Layered) => a.z - b.z || a.order - b.order;
  for (const entry of [
    ...back.sort(byLayer),
    ...flow,
    ...front.sort(byLayer),
  ]) {
    if (entry.cs) walkElement(state, entry.node as Element, entry.cs, alpha);
    else walkText(state, entry.node as Text, cs, alpha, entry.spans);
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
    if (visible && hasArea(rect)) {
      const markup = svgMarkup(state, el, rect, cs.color);
      if (markup === null) block(state, rect, [0, 0, 0, 0], alpha);
      else state.ops.push({ kind: "svg", rect, markup, alpha });
    }
    return;
  }

  if (visible && hasArea(rect)) paintBox(state, rect, cs, alpha);
  const clips = hasArea(rect) && tag !== "body" && clipsContent(cs);
  if (clips) {
    state.ops.push({ kind: "clip", rect, radii: radiiOf(cs, rect) });
  }
  if (tag === "input" || tag === "textarea" || tag === "select") {
    if (visible) drawField(state, el, rect, cs, alpha);
  } else {
    walkChildren(state, el, cs, alpha);
  }
  if (clips) state.ops.push({ kind: "unclip" });
}

/** Every letter of a run, a new line as a space, so a value split across lines is still one value. */
function glyphsText(glyphs: readonly Glyph[]): string {
  let text = "";
  let top = glyphs[0]?.top ?? 0;
  for (const glyph of glyphs) {
    if (Math.abs(glyph.top - top) > 2 && !text.endsWith(" ")) text += " ";
    top = glyph.top;
    text += glyph.text;
  }
  return text;
}

/**
 * Refuses a list in which any of `values` is drawn: in a run of text (letters
 * joined, any case) or in an icon's markup. It names no value.
 */
export function assertNoMarkedValues(
  ops: readonly DrawOp[],
  values: readonly string[],
): void {
  const pattern = personalValuePattern(values);
  if (!pattern) return;
  for (const op of ops) {
    const drawn =
      op.kind === "text"
        ? glyphsText(op.glyphs)
        : op.kind === "svg"
          ? op.markup
          : null;
    if (drawn === null) continue;
    pattern.lastIndex = 0;
    if (pattern.test(drawn)) throw new CaptureError("maskFailed");
  }
}

/** Refuses a list that still draws an email, a phone number or a member id. */
function assertNoPersonalShapes(ops: readonly DrawOp[]): void {
  for (const op of ops) {
    const drawn =
      op.kind === "text"
        ? glyphsText(op.glyphs)
        : op.kind === "svg"
          ? op.markup
          : null;
    if (drawn !== null && containsPersonalShape(drawn)) {
      throw new CaptureError("maskFailed");
    }
  }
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

/**
 * Reads the visible page into a list of things to draw (see the file's note).
 * Synchronous, and touches nothing on the page. Throws a `CaptureError`:
 * `pageTooLarge` past `maxElements` elements, `maskFailed` when the list
 * still holds a marked value or a personal shape, or when masking throws,
 * `unsupported` outside a browser. A mask failure returns no picture.
 */
export function snapshotPage(options: Options = {}): PageSnapshot {
  const doc = typeof document === "undefined" ? null : document;
  const win = doc?.defaultView;
  if (!doc || !win || !doc.body) throw new CaptureError("unsupported");

  const markedValues = usablePersonalValues(
    markedTextsOnPage(doc)
      .map((text) => text.replace(/\s+/g, " ").trim())
      .filter(
        (text) =>
          text.length >= MIN_MARKED_VALUE && text.length <= MAX_MARKED_VALUE,
      ),
  );
  const state: State = {
    win,
    doc,
    range: doc.createRange(),
    width: win.innerWidth,
    height: win.innerHeight,
    ops: [],
    pattern: personalValuePattern(markedValues),
    maxElements: options.maxElements ?? DEFAULT_MAX_ELEMENTS,
    visited: 0,
    glyphs: 0,
    covered: 0,
  };

  try {
    walkElement(state, doc.body, win.getComputedStyle(doc.body), 1);
    assertNoMarkedValues(state.ops, markedValues);
    assertNoPersonalShapes(state.ops);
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
