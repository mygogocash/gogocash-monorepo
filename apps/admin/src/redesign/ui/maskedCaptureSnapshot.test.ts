// @vitest-environment happy-dom
/**
 * The masked screenshot's first half (#5710 E4): one synchronous read of the
 * live page into a list of things to draw, with personal data left out of the
 * list. happy-dom has no layout, so every box and every letter's box is placed
 * by the test (`place`, `PAINT_STEP` pixels a letter); styles come from inline
 * `style` attributes, which happy-dom resolves.
 *
 * The rule under test, in one line: a value the page marks with
 * `data-personal` is never read into the list, so it can never be drawn. The
 * check is on the list itself (`JSON.stringify(ops)`), the way the Playwright
 * check (`e2e/width-harness/masked-capture.spec.ts`) checks the canvas.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { PERSONAL_DATA_ATTRIBUTE } from "@/lib/diagnostics/redact";

import { snapshotPage } from "./maskedCaptureSnapshot";

/** Pixels each letter is wide in the test layout. */
const PAINT_STEP = 8;
const ZERO = { x: 0, y: 0, w: 0, h: 0 };

type Box = { x: number; y: number; w: number; h: number };
/**
 * Boxes are keyed by id (the body by its tag), not by the element: happy-dom
 * wraps some elements (a select) in a proxy, so `this` inside a stubbed
 * prototype method is not the object the test placed.
 */
const boxes = new Map<string, Box>();
const keyOf = (el: Element | null | undefined) =>
  el ? el.id || el.localName : "";

function domRect(box: Box): DOMRect {
  return {
    x: box.x,
    y: box.y,
    width: box.w,
    height: box.h,
    left: box.x,
    top: box.y,
    right: box.x + box.w,
    bottom: box.y + box.h,
    toJSON: () => ({}),
  } as DOMRect;
}

/** Gives an element a box in the test layout. */
function place(el: Element | null, x: number, y: number, w: number, h: number) {
  if (!el) throw new Error("place: no such element");
  boxes.set(keyOf(el), { x, y, w, h });
  return el;
}

/** Where a text node starts: its parent's left edge plus the text before it. */
function textStart(node: Text): number {
  let before = 0;
  for (let n = node.previousSibling; n; n = n.previousSibling) {
    before += n.textContent?.length ?? 0;
  }
  return (boxes.get(keyOf(node.parentElement)) ?? ZERO).x + before * PAINT_STEP;
}

beforeEach(() => {
  boxes.clear();
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(
    function (this: Element) {
      return domRect(boxes.get(keyOf(this)) ?? ZERO);
    },
  );
  vi.spyOn(Range.prototype, "getBoundingClientRect").mockImplementation(
    function (this: Range) {
      const node = this.startContainer as Text;
      const parent = boxes.get(keyOf(node.parentElement)) ?? ZERO;
      const data = node.data.slice(this.startOffset, this.endOffset);
      // A space the layout collapsed into the one before it has no box.
      if (
        /^\s$/.test(data) &&
        /\s/.test(node.data[this.startOffset - 1] ?? "")
      ) {
        return domRect(ZERO);
      }
      return domRect({
        x: textStart(node) + this.startOffset * PAINT_STEP,
        y: parent.y,
        w: (this.endOffset - this.startOffset) * PAINT_STEP,
        h: 16,
      });
    },
  );
});

afterEach(() => {
  vi.restoreAllMocks();
  document.body.innerHTML = "";
  document.body.removeAttribute("style");
  document.documentElement.removeAttribute("class");
});

function mount(html: string) {
  document.body.innerHTML = html;
  place(document.body, 0, 0, 1024, 768);
}

describe("the page", () => {
  it("is the window's size, with its own background", () => {
    mount("<p>Hello</p>");
    document.body.style.backgroundColor = "rgb(246, 246, 246)";

    const snapshot = snapshotPage();

    expect(snapshot.width).toBe(window.innerWidth);
    expect(snapshot.height).toBe(window.innerHeight);
    expect(snapshot.background).toBe("rgb(246, 246, 246)");
  });

  it("falls back to white, or black in dark mode, when nothing paints a background", () => {
    mount("<p>Hello</p>");
    expect(snapshotPage().background).toBe("#ffffff");

    document.documentElement.classList.add("dark");
    expect(snapshotPage().background).toBe("#000000");
  });

  it("leaves the live page exactly as it was", () => {
    mount(
      `<div id="a" style="background-color:rgb(1,2,3)"><p ${PERSONAL_DATA_ATTRIBUTE}>Somchai Jaidee</p><input value="typed"><img src="x.png" alt="y"></div>`,
    );
    place(document.getElementById("a"), 0, 0, 300, 100);
    const before = document.documentElement.outerHTML;

    snapshotPage();

    expect(document.documentElement.outerHTML).toBe(before);
  });
});
