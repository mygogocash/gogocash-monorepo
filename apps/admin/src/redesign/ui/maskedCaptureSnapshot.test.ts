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
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  PERSONAL_DATA_ATTRIBUTE,
  personalValuePattern,
} from "@/lib/diagnostics/redact";

import IdCopy from "./IdCopy";
import { CaptureError } from "./maskedCaptureError";
import {
  assertNoMarkedValues,
  snapshotPage,
  type DrawOp,
} from "./maskedCaptureSnapshot";

// The real function, except that one test makes it find nothing once, to see
// the last check catch what the cover missed.
vi.mock("@/lib/diagnostics/redact", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/lib/diagnostics/redact")>();
  return {
    ...actual,
    personalValuePattern: vi.fn(actual.personalValuePattern),
  };
});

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

const kinds = (ops: DrawOp[]) => ops.map((op) => op.kind);
const ofKind = <K extends DrawOp["kind"]>(ops: DrawOp[], kind: K) =>
  ops.filter((op): op is Extract<DrawOp, { kind: K }> => op.kind === kind);
/** What each text op draws, letters joined. */
const drawn = (ops: DrawOp[]) =>
  ofKind(ops, "text").map((op) => op.glyphs.map((g) => g.text).join(""));
const everythingDrawn = (ops: DrawOp[]) => drawn(ops).join("\n");
/**
 * Everything a reader of the list could see. A text run is its letters joined:
 * in JSON each letter is its own object, so a word would never match there
 * and "the list holds no Somchai" would pass whatever the list held.
 */
const dump = (ops: DrawOp[]) =>
  [
    ...drawn(ops),
    ...ops.filter((op) => op.kind !== "text").map((op) => JSON.stringify(op)),
  ].join("\n");

/**
 * The real IdCopy, as markup, with `key` as the id span's id so a test can give
 * it a box (review of #6098, M4). If IdCopy's classes change, the span keeps no
 * id, `place` throws, and no lookalike can pass for it.
 */
const idCopy = (id: string, size: "id" | "id-body", key: string) =>
  renderToStaticMarkup(
    createElement(IdCopy, { id, copyLabel: "Copy the ID", size }),
  ).replace('class="font-ggc-mono ', `id="${key}" class="font-ggc-mono `);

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

describe("personal data marked with data-personal", () => {
  it("becomes one opaque block at the element's box, and its words are never read", () => {
    mount(
      `<div id="card"><p id="name" ${PERSONAL_DATA_ATTRIBUTE}>Somchai Jaidee</p><span id="ok">Order paid</span></div>`,
    );
    place(document.getElementById("card"), 0, 0, 400, 100);
    place(document.getElementById("name"), 10, 10, 112, 20);
    place(document.getElementById("ok"), 10, 40, 88, 20);

    const { ops, coveredCount } = snapshotPage();

    expect(ofKind(ops, "block")).toEqual([
      expect.objectContaining({ rect: { x: 10, y: 10, w: 112, h: 20 } }),
    ]);
    expect(coveredCount).toBe(1);
    expect(dump(ops)).not.toMatch(/Somchai|Jaidee/);
    expect(everythingDrawn(ops)).toContain("Order paid");
  });

  it("covers the whole element: nothing inside it is walked, drawn or read", () => {
    mount(
      `<div id="m" ${PERSONAL_DATA_ATTRIBUTE}><span id="in1" style="background-color:rgb(9,9,9)">Inner words</span><img src="x.png"><svg id="icon" width="16" height="16"><path d="M0 0L5 5"/></svg></div>`,
    );
    place(document.getElementById("m"), 5, 5, 200, 40);
    place(document.getElementById("in1"), 5, 5, 88, 16);

    const { ops } = snapshotPage();

    expect(kinds(ops)).toEqual(["block"]);
    expect(dump(ops)).not.toContain("Inner");
  });

  it("covers a marked element that has no box of its own by covering what is inside it", () => {
    mount(
      `<div id="c" ${PERSONAL_DATA_ATTRIBUTE} style="display:contents"><span id="s1">Napat Srisuk</span></div>`,
    );
    place(document.getElementById("s1"), 10, 10, 96, 16);

    const { ops, coveredCount } = snapshotPage();

    expect(dump(ops)).not.toMatch(/Napat|Srisuk/);
    expect(ofKind(ops, "block").length).toBeGreaterThan(0);
    expect(coveredCount).toBeGreaterThan(0);
  });

  it("keeps the block's rounded corners", () => {
    mount(
      `<span id="pill" ${PERSONAL_DATA_ATTRIBUTE} style="border-top-left-radius:12px;border-top-right-radius:12px;border-bottom-right-radius:12px;border-bottom-left-radius:12px">Somchai</span>`,
    );
    place(document.getElementById("pill"), 0, 0, 80, 24);

    const [block] = ofKind(snapshotPage().ops, "block");

    expect(block.radii).toEqual([12, 12, 12, 12]);
  });

  it("covers every IdCopy whole, the real component in both sizes, whatever its id", () => {
    // Review of #6098, F4 and M4: a short id ("shop-7") matches no shape, so
    // IdCopy is covered for what it is, and this renders the real one.
    mount(
      `${idCopy("shop-7", "id", "copy")}${idCopy("napat", "id-body", "copy-body")}`,
    );
    place(document.getElementById("copy"), 8, 8, 48, 16);
    place(document.getElementById("copy-body"), 8, 32, 40, 16);

    const { ops, coveredCount } = snapshotPage();

    expect(ofKind(ops, "block").map((op) => op.rect)).toEqual([
      { x: 8, y: 8, w: 48, h: 16 },
      { x: 8, y: 32, w: 40, h: 16 },
    ]);
    expect(coveredCount).toBe(2);
    expect(dump(ops)).not.toMatch(/shop-7|napat/);
  });

  it("is covered wherever its value shows, not only in the marked element", () => {
    mount(
      `<h1 id="h">Member Somchai Jaidee updated</h1><div id="cell" ${PERSONAL_DATA_ATTRIBUTE}>Somchai Jaidee</div>`,
    );
    place(document.getElementById("h"), 10, 10, 31 * PAINT_STEP, 24);
    place(document.getElementById("cell"), 10, 60, 112, 20);

    const { ops, coveredCount } = snapshotPage();

    // The heading keeps its other words, and a block sits where the name was.
    expect(dump(ops)).not.toMatch(/Somchai|Jaidee/);
    expect(drawn(ops).join("|")).toContain("Member");
    expect(drawn(ops).join("|")).toContain("updated");
    const [headingBlock] = ofKind(ops, "block").filter((b) => b.rect.y === 10);
    expect(headingBlock.rect.x).toBe(10 + "Member ".length * PAINT_STEP);
    expect(headingBlock.rect.w).toBe("Somchai Jaidee".length * PAINT_STEP);
    expect(coveredCount).toBe(2);
  });

  it("is covered when React renders it as several text nodes (first, a space, last)", () => {
    mount(
      `<h1 id="h"></h1><div id="cell" ${PERSONAL_DATA_ATTRIBUTE}>Somchai Jaidee</div>`,
    );
    const heading = document.getElementById("h") as HTMLElement;
    for (const piece of ["Member ", "Somchai", " ", "Jaidee", " updated"]) {
      heading.append(document.createTextNode(piece));
    }
    place(heading, 10, 10, 31 * PAINT_STEP, 24);
    place(document.getElementById("cell"), 10, 60, 112, 20);

    const { ops, coveredCount } = snapshotPage();

    expect(dump(ops)).not.toMatch(/Somchai|Jaidee/);
    expect(drawn(ops).join("|")).toContain("Member");
    expect(drawn(ops).join("|")).toContain("updated");
    // One name is one place, however many text nodes it was in: the bars that
    // cover its pieces are one bar, from the first letter to the last.
    const [bar] = ofKind(ops, "block").filter((b) => b.rect.y === 10);
    expect(bar.rect.x).toBe(10 + "Member ".length * PAINT_STEP);
    expect(bar.rect.w).toBe("Somchai Jaidee".length * PAINT_STEP);
    expect(coveredCount).toBe(2);
  });

  it("is covered across a line break or a double space inside the name", () => {
    mount(
      `<p id="p">Saved Somchai\n   Jaidee today</p><div id="cell" ${PERSONAL_DATA_ATTRIBUTE}>Somchai Jaidee</div>`,
    );
    place(document.getElementById("p"), 0, 0, 40 * PAINT_STEP, 16);
    place(document.getElementById("cell"), 0, 40, 112, 20);

    expect(dump(snapshotPage().ops)).not.toMatch(/Somchai|Jaidee/);
  });

  it("is still found by the last check when the cover misses it", () => {
    mount(
      `<h1 id="h">Member Somchai Jaidee updated</h1><div id="cell" ${PERSONAL_DATA_ATTRIBUTE}>Somchai Jaidee</div>`,
    );
    place(document.getElementById("h"), 10, 10, 31 * PAINT_STEP, 24);
    place(document.getElementById("cell"), 10, 60, 112, 20);
    // The cover finds nothing, as if its matching were broken; the check reads
    // the list on its own and still sees the name.
    vi.mocked(personalValuePattern).mockReturnValueOnce(null);

    let refusal: unknown;
    try {
      snapshotPage();
    } catch (error) {
      refusal = error;
    }

    expect(refusal).toBeInstanceOf(CaptureError);
    expect((refusal as CaptureError).code).toBe("maskFailed");
  });

  it("is found in any case, and only as a whole word", () => {
    mount(
      `<p id="p">SOMCHAI JAIDEE and Annabelle and Anna</p><i ${PERSONAL_DATA_ATTRIBUTE} id="a">Anna</i><b ${PERSONAL_DATA_ATTRIBUTE} id="b">somchai jaidee</b>`,
    );
    place(document.getElementById("p"), 0, 0, 40 * PAINT_STEP, 16);
    place(document.getElementById("a"), 0, 30, 32, 16);
    place(document.getElementById("b"), 0, 60, 112, 16);

    const { ops } = snapshotPage();

    const text = everythingDrawn(ops);
    expect(text).toContain("Annabelle");
    expect(text).not.toMatch(/SOMCHAI|JAIDEE/);
    expect(text).not.toMatch(/\bAnna\b/);
  });

  it("is not covered elsewhere when it is only a role or route word", () => {
    mount(
      `<nav id="n">Admin menu</nav><span ${PERSONAL_DATA_ATTRIBUTE} id="who">Admin</span>`,
    );
    place(document.getElementById("n"), 0, 0, 88, 16);
    place(document.getElementById("who"), 0, 30, 40, 16);

    const { ops } = snapshotPage();

    // The marked element is still blocked; the word in the nav is left alone.
    expect(ofKind(ops, "block")).toHaveLength(1);
    expect(everythingDrawn(ops)).toContain("Admin menu");
  });

  it("is covered when it is a Thai name, letter by letter with its marks", () => {
    mount(
      `<h2 id="t">คุณ สมชาย ใจดี ครับ</h2><div ${PERSONAL_DATA_ATTRIBUTE} id="c">สมชาย ใจดี</div>`,
    );
    place(document.getElementById("t"), 0, 0, 300, 24);
    place(document.getElementById("c"), 0, 40, 100, 20);

    const { ops } = snapshotPage();

    expect(dump(ops)).not.toMatch(/สมชาย|ใจดี/);
    expect(everythingDrawn(ops)).toMatch(/คุณ/);
    expect(everythingDrawn(ops)).toMatch(/ครับ/);
  });

  it("keeps a combining mark with its letter instead of drawing it alone", () => {
    mount(`<p id="t">น้ำ</p>`);
    place(document.getElementById("t"), 0, 0, 40, 20);

    const [text] = ofKind(snapshotPage().ops, "text");

    // น + ้ + ำ is one cluster to a reader.
    expect(text.glyphs.map((glyph) => glyph.text)).toEqual(["น้ำ"]);
  });
});

describe("what a field holds", () => {
  it("never reaches the list: a typed value is hidden, a placeholder is drawn when there is none", () => {
    mount(
      `<input id="filled" value="somchai@example.com" placeholder="Search members"><input id="empty" placeholder="Search members">`,
    );
    place(document.getElementById("filled"), 10, 10, 200, 32);
    place(document.getElementById("empty"), 10, 60, 200, 32);

    const { ops } = snapshotPage();

    expect(dump(ops)).not.toContain("somchai");
    const text = drawn(ops);
    expect(text.filter((t) => t === "Search members")).toHaveLength(1);
    // The filled field says it holds something, without saying what.
    expect(text.some((t) => /^[•]+$/.test(t))).toBe(true);
  });

  it("hides a textarea's text, which is its value", () => {
    mount(`<textarea id="t">Napat Srisuk, 0812345678</textarea>`);
    place(document.getElementById("t"), 10, 10, 300, 80);

    const { ops } = snapshotPage();

    expect(dump(ops)).not.toMatch(/Napat|0812345678/);
  });

  it("draws a select's chosen option and none of the others", () => {
    mount(
      `<select id="s"><option>Thailand</option><option selected>Vietnam</option><option>Singapore</option></select>`,
    );
    place(document.getElementById("s"), 10, 10, 160, 32);

    const { ops } = snapshotPage();

    expect(everythingDrawn(ops)).toContain("Vietnam");
    expect(dump(ops)).not.toMatch(/Thailand|Singapore/);
  });

  it("covers a chosen option that is a marked value", () => {
    mount(
      `<select id="s"><option selected>Somchai Jaidee</option></select><div ${PERSONAL_DATA_ATTRIBUTE}>Somchai Jaidee</div>`,
    );
    place(document.getElementById("s"), 10, 10, 160, 32);

    expect(dump(snapshotPage().ops)).not.toContain("Somchai");
  });

  it("still covers the name in text that follows a chosen option holding it", () => {
    // Review of #6098, H2. The chosen option is judged with the shared global
    // pattern's test(), which leaves its lastIndex past 0. The heading after it
    // is searched with matchAll, which starts at that lastIndex: it skipped the
    // name, and the last check reads each text node alone, so "Somchai" and
    // "Jaidee" in three React text nodes were drawn.
    mount(
      `<select id="s"><option selected>Somchai Jaidee</option></select><h1 id="h"></h1><div id="cell" ${PERSONAL_DATA_ATTRIBUTE}>Somchai Jaidee</div>`,
    );
    const heading = document.getElementById("h") as HTMLElement;
    for (const piece of ["Somchai", " ", "Jaidee", " updated"]) {
      heading.append(document.createTextNode(piece));
    }
    place(document.getElementById("s"), 10, 10, 160, 32);
    place(heading, 10, 60, 24 * PAINT_STEP, 24);
    place(document.getElementById("cell"), 10, 100, 112, 20);

    const { ops } = snapshotPage();

    expect(dump(ops)).not.toMatch(/Somchai|Jaidee/);
    expect(drawn(ops).join("|")).toContain("updated");
  });

  it("marks a checked box with a tick and a checked radio with a dot, and an unchecked one with nothing", () => {
    mount(
      `<input id="on" type="checkbox" checked><input id="off" type="checkbox"><input id="pick" type="radio" checked><input id="skip" type="radio">`,
    );
    place(document.getElementById("on"), 10, 10, 16, 16);
    place(document.getElementById("off"), 40, 10, 16, 16);
    place(document.getElementById("pick"), 70, 10, 16, 16);
    place(document.getElementById("skip"), 100, 10, 16, 16);

    const { ops } = snapshotPage();

    expect(ofKind(ops, "mark")).toEqual([
      expect.objectContaining({
        shape: "tick",
        rect: { x: 10, y: 10, w: 16, h: 16 },
      }),
      expect.objectContaining({
        shape: "dot",
        rect: { x: 70, y: 10, w: 16, h: 16 },
      }),
    ]);
    // A mark is a shape, not a letter: no font has to hold a tick glyph.
    expect(drawn(ops)).toEqual([]);
  });
});

describe("pictures and everything that is not text", () => {
  it.each([
    [
      "an img",
      `<img id="m" src="data:image/png;base64,AAAA" alt="Somchai's photo">`,
    ],
    ["a canvas", `<canvas id="m" aria-label="Somchai"></canvas>`],
    ["a video", `<video id="m" src="https://media.example/v.mp4"></video>`],
    [
      "an iframe",
      `<iframe id="m" src="https://example.test/page" title="Somchai"></iframe>`,
    ],
    [
      "a picture",
      `<picture id="m"><source srcset="a.webp"><img src="a.png" alt="Somchai"></picture>`,
    ],
    ["an object", `<object id="m" data="https://example.test/x.pdf"></object>`],
  ])("%s is left out and only its box is drawn", (_name, html) => {
    mount(`<div>${html}</div>`);
    place(document.getElementById("m"), 20, 20, 120, 80);

    const { ops } = snapshotPage();

    expect(ofKind(ops, "media")).toEqual([
      expect.objectContaining({ rect: { x: 20, y: 20, w: 120, h: 80 } }),
    ]);
    expect(dump(ops)).not.toMatch(
      /Somchai|data:image|example\.test|example\/v|a\.png|a\.webp/,
    );
  });

  it("never draws a background image, whatever it holds", () => {
    mount(
      `<div id="b" style="background-color:rgb(5,5,5);background-image:url(data:image/png;base64,AAAA)"></div>`,
    );
    place(document.getElementById("b"), 0, 0, 100, 100);

    const { ops } = snapshotPage();

    expect(dump(ops)).not.toMatch(/url\(|data:image/);
    expect(ofKind(ops, "fill")).toHaveLength(1);
  });

  it("draws an inline icon from a cleaned copy of its markup", () => {
    mount(`<button id="btn"></button>`);
    // Built with the DOM, not parsed: happy-dom's HTML parser drops what
    // follows a <script> inside an <svg>, and the point is what is left after.
    const NS = "http://www.w3.org/2000/svg";
    const icon = document.createElementNS(NS, "svg");
    icon.id = "icon";
    icon.setAttribute("width", "16");
    icon.setAttribute("height", "16");
    icon.setAttribute("viewBox", "0 0 24 24");
    icon.setAttribute("stroke", "currentColor");
    icon.setAttribute("onclick", "alert(1)");
    icon.style.color = "rgb(40, 50, 60)";
    const script = document.createElementNS(NS, "script");
    script.textContent = "alert(1)";
    const image = document.createElementNS(NS, "image");
    image.setAttribute("href", "https://example.test/p.png");
    const path = document.createElementNS(NS, "path");
    path.setAttribute("d", "M0 0L5 5");
    path.setAttribute("onmouseover", "alert(2)");
    icon.append(script, image, path);
    document.getElementById("btn")!.append(icon);
    place(document.getElementById("btn"), 0, 0, 40, 32);
    place(icon, 8, 8, 16, 16);

    const [svg] = ofKind(snapshotPage().ops, "svg");

    expect(svg.rect).toEqual({ x: 8, y: 8, w: 16, h: 16 });
    expect(svg.markup).toContain("<path");
    expect(svg.markup).toContain('d="M0 0L5 5"');
    expect(svg.markup).toContain('xmlns="http://www.w3.org/2000/svg"');
    expect(svg.markup).toContain("color:rgb(40, 50, 60)");
    expect(svg.markup).not.toMatch(
      /script|onclick|onmouseover|<image|example\.test/,
    );
  });

  it("covers an inline graphic that holds text or a marked part, since it cannot be read safely", () => {
    mount(
      `<svg id="chart" width="100" height="40"><text x="0" y="10">Somchai Jaidee</text></svg><svg id="mark" width="50" height="20"><g ${PERSONAL_DATA_ATTRIBUTE}><rect width="5" height="5"/></g></svg>`,
    );
    place(document.getElementById("chart"), 0, 0, 100, 40);
    place(document.getElementById("mark"), 0, 60, 50, 20);

    const { ops } = snapshotPage();

    expect(ofKind(ops, "svg")).toHaveLength(0);
    expect(ofKind(ops, "block")).toHaveLength(2);
    expect(dump(ops)).not.toContain("Somchai");
  });
});

describe("what is drawn, and in what order", () => {
  it("draws a box's fill, border and rounded corners", () => {
    mount(
      `<div id="card" style="background-color:rgb(255,255,255);border-top-width:1px;border-top-style:solid;border-top-color:rgb(233,236,235);border-right-width:1px;border-right-style:solid;border-right-color:rgb(233,236,235);border-bottom-width:1px;border-bottom-style:solid;border-bottom-color:rgb(233,236,235);border-left-width:1px;border-left-style:solid;border-left-color:rgb(233,236,235);border-top-left-radius:8px;border-top-right-radius:8px;border-bottom-right-radius:8px;border-bottom-left-radius:8px"></div>`,
    );
    place(document.getElementById("card"), 10, 10, 200, 100);

    const { ops } = snapshotPage();

    expect(ofKind(ops, "fill")).toEqual([
      expect.objectContaining({
        rect: { x: 10, y: 10, w: 200, h: 100 },
        color: "rgb(255, 255, 255)",
        radii: [8, 8, 8, 8],
      }),
    ]);
    const [stroke] = ofKind(ops, "stroke");
    expect(stroke.rect).toEqual({ x: 10, y: 10, w: 200, h: 100 });
    expect(stroke.sides.map((side) => side.width)).toEqual([1, 1, 1, 1]);
    expect(stroke.sides[0].color).toBe("rgb(233, 236, 235)");
  });

  it("draws no fill for a transparent box and none for a box with no size", () => {
    mount(
      `<div id="a" style="background-color:rgba(0,0,0,0)"></div><div id="b" style="background-color:rgb(1,1,1)"></div>`,
    );
    place(document.getElementById("a"), 0, 0, 50, 50);

    expect(ofKind(snapshotPage().ops, "fill")).toHaveLength(0);
  });

  it("skips what is not shown: display none, opacity 0, a tag that never paints", () => {
    mount(
      `<p id="a" style="display:none">Hidden one</p><p id="b" style="opacity:0">Hidden two</p><script>var secret = "x";</script><style>.x{color:red}</style><template><p>Hidden three</p></template><noscript>Hidden four</noscript><p id="ok">Shown</p>`,
    );
    for (const id of ["a", "b", "ok"]) {
      place(document.getElementById(id), 0, 0, 80, 16);
    }

    const text = dump(snapshotPage().ops);

    expect(text).toContain("Shown");
    expect(text).not.toMatch(/Hidden|secret/);
  });

  it("never paints a script or a style, even one a page forces to show", () => {
    mount(
      `<script id="a" style="display:block">var secret = "x";</script><style id="b" style="display:block">.x{content:"leak"}</style><p id="ok">Shown</p>`,
    );
    for (const id of ["a", "b", "ok"]) {
      place(document.getElementById(id), 0, 0, 80, 16);
    }

    const text = dump(snapshotPage().ops);

    expect(text).toContain("Shown");
    expect(text).not.toMatch(/secret|leak/);
  });

  it("draws no text for an element with visibility hidden", () => {
    mount(`<p id="a" style="visibility:hidden">Not visible</p>`);
    place(document.getElementById("a"), 0, 0, 88, 16);

    expect(dump(snapshotPage().ops)).not.toContain("Not visible");
  });

  it("multiplies opacity down the tree", () => {
    mount(
      `<div id="a" style="opacity:0.5"><p id="b" style="opacity:0.5">Dim</p></div>`,
    );
    place(document.getElementById("a"), 0, 0, 100, 30);
    place(document.getElementById("b"), 0, 0, 24, 16);

    const [text] = ofKind(snapshotPage().ops, "text");

    expect(text.alpha).toBeCloseTo(0.25, 5);
  });

  it("puts positioned boxes over the flow by z-index, and behind it when negative", () => {
    mount(
      `<div id="root"><p id="under" style="position:relative;z-index:-1">Under</p><p id="flow">Flow</p><p id="top" style="position:absolute;z-index:5">Top</p><p id="mid" style="position:absolute;z-index:2">Mid</p></div>`,
    );
    for (const id of ["root", "under", "flow", "top", "mid"]) {
      place(document.getElementById(id), 0, 0, 80, 16);
    }

    expect(drawn(snapshotPage().ops)).toEqual(["Under", "Flow", "Mid", "Top"]);
  });

  it("clips what a box with hidden overflow holds, and ends the clip after it", () => {
    mount(
      `<div id="c" style="overflow:hidden;border-top-left-radius:6px;border-top-right-radius:6px;border-bottom-right-radius:6px;border-bottom-left-radius:6px"><p id="in">Inside</p></div><p id="out">Outside</p>`,
    );
    place(document.getElementById("c"), 10, 10, 100, 50);
    place(document.getElementById("in"), 10, 10, 48, 16);
    place(document.getElementById("out"), 10, 100, 56, 16);

    const { ops } = snapshotPage();

    expect(kinds(ops)).toEqual(["clip", "text", "unclip", "text"]);
    expect(ofKind(ops, "clip")[0].rect).toEqual({
      x: 10,
      y: 10,
      w: 100,
      h: 50,
    });
  });

  it("leaves out a box that is wholly outside the window, with everything in it", () => {
    mount(
      `<ul id="list"><li id="a">Row one</li></ul><section id="below"><p id="deep">Row far below</p></section>`,
    );
    place(document.getElementById("list"), 0, 0, 200, 40);
    place(document.getElementById("a"), 0, 0, 56, 16);
    place(document.getElementById("below"), 0, 5000, 200, 40);
    place(document.getElementById("deep"), 0, 5000, 104, 16);

    const text = dump(snapshotPage().ops);

    expect(text).toContain("Row one");
    expect(text).not.toContain("far below");
  });

  it("still draws a fixed box that sits in the window inside a parent that does not", () => {
    mount(
      `<section id="below"><div id="toast" style="position:fixed"><p id="t">Saved</p></div></section>`,
    );
    place(document.getElementById("below"), 0, 5000, 200, 40);
    place(document.getElementById("toast"), 20, 700, 200, 40);
    place(document.getElementById("t"), 20, 700, 40, 16);

    expect(everythingDrawn(snapshotPage().ops)).toContain("Saved");
  });

  it("draws a letter at the box its own letter has, and skips one the layout gave none", () => {
    mount(`<p id="p">Hi   there</p>`);
    place(document.getElementById("p"), 40, 20, 96, 16);

    const [text] = ofKind(snapshotPage().ops, "text");

    // The three spaces collapsed to one, which is drawn; the other two have no box.
    expect(text.glyphs.map((glyph) => glyph.text).join("")).toBe("Hi there");
    expect(text.glyphs[0]).toMatchObject({
      text: "H",
      x: 40,
      top: 20,
      height: 16,
    });
    expect(text.glyphs[1].x).toBe(48);
  });

  it("draws text in the case the page shows", () => {
    mount(`<p id="p" style="text-transform:uppercase">Paid out</p>`);
    place(document.getElementById("p"), 0, 0, 64, 16);

    expect(everythingDrawn(snapshotPage().ops)).toBe("PAID OUT");
  });

  it("describes the font and colour the page shows, so the canvas draws what the page does", () => {
    mount(
      `<p id="p" style="font-size:15px;font-weight:700;font-style:italic;font-family:Inter, sans-serif;color:rgb(34,48,43)">Bold</p>`,
    );
    place(document.getElementById("p"), 0, 0, 32, 16);

    const [text] = ofKind(snapshotPage().ops, "text");

    expect(text.font).toBe("italic 700 15px Inter, sans-serif");
    expect(text.color).toBe("rgb(34, 48, 43)");
  });
});

describe("limits", () => {
  it("refuses a page with more elements than it will read, in plain words", () => {
    mount(
      `<div>${Array.from({ length: 60 }, (_, i) => `<p id="p${i}">Row</p>`).join("")}</div>`,
    );

    let refusal: unknown;
    try {
      snapshotPage({ maxElements: 20 });
    } catch (error) {
      refusal = error;
    }

    expect(refusal).toBeInstanceOf(CaptureError);
    expect((refusal as CaptureError).code).toBe("pageTooLarge");
    expect((refusal as CaptureError).message).toMatch(/too large to capture/);
  });
});

describe("limits and the window", () => {
  const rows = (top: number) => {
    mount(
      `<section id="s">${Array.from({ length: 60 }, (_, i) => `<p id="r${i}">Row ${i}</p>`).join("")}</section>`,
    );
    place(document.getElementById("s"), 0, top, 200, 60 * 16);
    for (let i = 0; i < 60; i += 1) {
      place(document.getElementById(`r${i}`), 0, top + i * 16, 56, 16);
    }
  };

  it("does not count what is wholly outside the window against the page's size", () => {
    rows(5000);

    const { ops } = snapshotPage({ maxElements: 20 });

    expect(drawn(ops)).toEqual([]);
  });

  it("does count the same rows once they are in the window", () => {
    rows(0);

    expect(() => snapshotPage({ maxElements: 20 })).toThrow(CaptureError);
  });
});

describe("assertNoMarkedValues: the list is checked once more before it is drawn", () => {
  const text = (value: string): DrawOp => ({
    kind: "text",
    font: "16px Inter",
    color: "rgb(0, 0, 0)",
    alpha: 1,
    letterSpacing: "normal",
    baseline: "ascent",
    glyphs: [...value].map((letter, i) => ({
      text: letter,
      x: i * 8,
      top: 0,
      height: 16,
    })),
  });

  it("passes a list with none of the marked values", () => {
    expect(() =>
      assertNoMarkedValues([text("Order paid")], ["Somchai Jaidee"]),
    ).not.toThrow();
  });

  it("refuses a list in which a marked value is drawn, in any case, across letters", () => {
    for (const drawnText of [
      "Somchai Jaidee",
      "SOMCHAI JAIDEE saved",
      "x somchai jaidee",
    ]) {
      let refusal: unknown;
      try {
        assertNoMarkedValues([text(drawnText)], ["Somchai Jaidee"]);
      } catch (error) {
        refusal = error;
      }
      expect(refusal).toBeInstanceOf(CaptureError);
      expect((refusal as CaptureError).code).toBe("maskFailed");
      // It names no value.
      expect((refusal as CaptureError).message).not.toMatch(/Somchai/i);
    }
  });

  it("covers an unmarked email, phone and member id, and leaves ordinary text", () => {
    mount(
      `<p id="mail">Write to ops@gogocash.co today</p>
       <p id="phone">Call 081-234-5678 or +1 415 555 0134 now</p>
       <p id="member">Member 66f1c2a9e4b07d3a1c5e8f20 user 0b1f4d1e-6f0a-4a63-9a48-3f1d2c9a7b10</p>
       <p id="order">Order 1234567890120001 ref AGD-90031275</p>
       <input id="hint" placeholder="ops@shop.example">
       <select id="chosen"><option selected>0812345678</option></select>
       <svg id="icon" width="16" height="16"><circle title="lee@gogocash.co" cx="1" cy="1" r="1"/></svg>
       <p id="plain">Shopee paid ฿1,250.00 on 11 Nov 2026 (2026-11-11).</p>`,
    );
    for (const id of [
      "mail",
      "phone",
      "member",
      "order",
      "hint",
      "chosen",
      "icon",
      "plain",
    ]) {
      place(document.getElementById(id), 8, 8, 640, 24);
    }

    const { ops } = snapshotPage();
    const visible = dump(ops);

    expect(visible).not.toMatch(
      /ops@gogocash\.co|ops@shop\.example|lee@gogocash\.co/,
    );
    expect(visible).not.toMatch(/081-234-5678|0812345678|\+1 415 555 0134/);
    expect(visible).not.toMatch(
      /66f1c2a9e4b07d3a1c5e8f20|0b1f4d1e-6f0a-4a63-9a48-3f1d2c9a7b10|1234567890120001|AGD-90031275/,
    );
    expect(everythingDrawn(ops)).toContain("Write to");
    expect(everythingDrawn(ops)).toContain("today");
    expect(everythingDrawn(ops)).toContain("Shopee");
    expect(everythingDrawn(ops)).toContain("฿1,250.00");
    expect(everythingDrawn(ops)).toContain("11 Nov 2026");
    expect(everythingDrawn(ops)).toContain("2026-11-11");
    expect(ofKind(ops, "block").length).toBeGreaterThan(0);
  });

  it("looks in a svg's markup and a glyph run alike, and passes when nothing is marked", () => {
    expect(() =>
      assertNoMarkedValues(
        [
          {
            kind: "svg",
            rect: { x: 0, y: 0, w: 1, h: 1 },
            markup: "<svg><title>Somchai Jaidee</title></svg>",
            alpha: 1,
          },
        ],
        ["Somchai Jaidee"],
      ),
    ).toThrow(CaptureError);
    expect(() => assertNoMarkedValues([text("Anything")], [])).not.toThrow();
  });
});
