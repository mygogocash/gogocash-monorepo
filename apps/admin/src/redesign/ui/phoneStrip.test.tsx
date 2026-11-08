// @vitest-environment happy-dom
/**
 * The phone strip (#5707, review round 1 of PR #5808, M1, M2 and L2): which
 * ends of a sideways strip hide more, how a control is scrolled clear of the
 * fades, and that the strip is measured again when it or a control resizes.
 * happy-dom draws no layout, so sizes and boxes are set by hand.
 */
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  focusedByKeyboard,
  revealInStrip,
  STRIP_FADE_PX,
  stripEdges,
  useStripEdges,
} from "./phoneStrip";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function rect(left: number, width: number): DOMRect {
  return {
    left,
    right: left + width,
    x: left,
    width,
    top: 0,
    y: 0,
    bottom: 30,
    height: 30,
    toJSON: () => ({}),
  } as DOMRect;
}

/** A strip 100px wide at x = 0 over `content` px, scrolled to `scrollLeft`. */
function strip(content: number, scrollLeft = 0): HTMLElement {
  const el = document.createElement("div");
  Object.defineProperty(el, "clientWidth", { value: 100 });
  Object.defineProperty(el, "scrollWidth", { value: content });
  el.scrollLeft = scrollLeft;
  let left = scrollLeft;
  Object.defineProperty(el, "scrollLeft", {
    get: () => left,
    set: (value: number) => {
      left = value;
    },
  });
  el.getBoundingClientRect = () => rect(0, 100);
  return el;
}

/** A control at `start` px into the strip's content, `width` px wide. */
function item(host: HTMLElement, start: number, width: number): HTMLElement {
  const el = document.createElement("button");
  el.getBoundingClientRect = () => rect(start - host.scrollLeft, width);
  return el;
}

describe("stripEdges", () => {
  it("is none while the content fits, 1px of rounding included", () => {
    expect(stripEdges(strip(100))).toBe("none");
    expect(stripEdges(strip(101))).toBe("none");
  });

  it("is end at the start, both in between and start at the end of a strip that scrolls", () => {
    expect(stripEdges(strip(300, 0))).toBe("end");
    expect(stripEdges(strip(300, 1))).toBe("both");
    expect(stripEdges(strip(300, 199))).toBe("both");
    expect(stripEdges(strip(300, 200))).toBe("start");
    // A fractional scroll short of the end still counts as the end.
    expect(stripEdges(strip(300, 199.5))).toBe("start");
  });
});

describe("revealInStrip", () => {
  it("scrolls a control under the end fade forward until it ends one fade before the edge", () => {
    const host = strip(300, 0);
    const control = item(host, 90, 40);
    revealInStrip(host, control);
    expect(host.scrollLeft).toBe(130 - (100 - STRIP_FADE_PX));
    expect(control.getBoundingClientRect().right).toBe(100 - STRIP_FADE_PX);
  });

  it("scrolls a control under the start fade back until it starts one fade after the edge", () => {
    const host = strip(300, 150);
    const control = item(host, 160, 40);
    revealInStrip(host, control);
    expect(host.scrollLeft).toBe(160 - STRIP_FADE_PX);
    expect(control.getBoundingClientRect().left).toBe(STRIP_FADE_PX);
  });

  it("scrolls a control that ends inside the end fade, though still on the strip, until it clears the fade", () => {
    // It shows whole from 70 to 95, but its last 15px sit under the fade
    // that runs from 80 to the edge at 100 (review round 2, L1).
    const host = strip(300, 0);
    const control = item(host, 70, 25);
    revealInStrip(host, control);
    expect(host.scrollLeft).toBe(15);
    expect(control.getBoundingClientRect().right).toBe(100 - STRIP_FADE_PX);
  });

  it("scrolls a control that starts inside the start fade, though still on the strip, until it clears the fade", () => {
    // Scrolled 50: it shows whole from 5 to 30, its first 15px under the
    // fade that runs from the edge at 0 to 20.
    const host = strip(300, 50);
    const control = item(host, 55, 25);
    revealInStrip(host, control);
    expect(host.scrollLeft).toBe(35);
    expect(control.getBoundingClientRect().left).toBe(STRIP_FADE_PX);
  });

  it("leaves a control already clear of both fades where it is", () => {
    // It shows from 30 to 70, between the fades at 20 and 80.
    const host = strip(300, 50);
    revealInStrip(host, item(host, 80, 40));
    expect(host.scrollLeft).toBe(50);
  });

  it("stops at either end of the strip", () => {
    const first = strip(300, 30);
    revealInStrip(first, item(first, 3, 40));
    expect(first.scrollLeft).toBe(0);
    const last = strip(300, 150);
    revealInStrip(last, item(last, 255, 42));
    expect(last.scrollLeft).toBe(200);
  });

  it("moves nothing while the strip fits", () => {
    const host = strip(100, 0);
    revealInStrip(host, item(host, 90, 40));
    expect(host.scrollLeft).toBe(0);
  });
});

describe("focusedByKeyboard", () => {
  function control(matches: (selector: string) => boolean): Element {
    const el = document.createElement("button");
    Object.defineProperty(el, "matches", { value: matches });
    return el;
  }

  it("is yes only when the control matches :focus-visible, as keyboard focus does", () => {
    const asked: string[] = [];
    expect(
      focusedByKeyboard(
        control((selector) => {
          asked.push(selector);
          return true;
        }),
      ),
    ).toBe(true);
    expect(asked).toEqual([":focus-visible"]);
    // A press focuses without :focus-visible.
    expect(focusedByKeyboard(control(() => false))).toBe(false);
  });

  it("is no in a browser that cannot read :focus-visible, so a press never scrolls", () => {
    expect(
      focusedByKeyboard(
        control(() => {
          throw new SyntaxError("unknown pseudo-class");
        }),
      ),
    ).toBe(false);
  });
});

function Strip() {
  const { stripRef, measure, edges } = useStripEdges<HTMLDivElement>();
  return (
    <div
      ref={stripRef}
      data-testid="strip"
      data-edges={edges}
      onScroll={measure}
    >
      <button type="button">One</button>
      <button type="button">Two</button>
    </div>
  );
}

describe("useStripEdges", () => {
  it("watches the strip and each control, and reads the edges again on a resize", () => {
    const observed: Element[] = [];
    let resized: (() => void) | null = null;
    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor(callback: () => void) {
          resized = callback;
        }
        observe(target: Element) {
          observed.push(target);
        }
        disconnect() {}
        unobserve() {}
      },
    );
    render(<Strip />);
    const el = screen.getByTestId("strip");
    expect(el).toHaveAttribute("data-edges", "none");
    expect(observed).toEqual([el, ...Array.from(el.children)]);

    // The column narrows: the two controls no longer fit.
    Object.defineProperty(el, "clientWidth", {
      configurable: true,
      value: 100,
    });
    Object.defineProperty(el, "scrollWidth", {
      configurable: true,
      value: 180,
    });
    act(() => resized?.());
    expect(el).toHaveAttribute("data-edges", "end");
  });

  it("draws none on the server's first paint and in a browser with no ResizeObserver", () => {
    vi.stubGlobal("ResizeObserver", undefined);
    render(<Strip />);
    expect(screen.getByTestId("strip")).toHaveAttribute("data-edges", "none");
  });
});
