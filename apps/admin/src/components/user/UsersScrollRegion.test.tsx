// @vitest-environment happy-dom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import UsersScrollRegion from "./UsersScrollRegion";

/**
 * The classic Users table's sideways scroller inside the frame (#5707,
 * #5809 r1 M2 and L2). happy-dom lays nothing out, so the widths are set by
 * hand and the ResizeObserver is a fake whose callback the test runs.
 */

let scrollWidth = 2000;
let clientWidth = 800;

class FakeResizeObserver {
  static instances: FakeResizeObserver[] = [];
  observed: Element[] = [];
  disconnected = false;
  constructor(public callback: ResizeObserverCallback) {
    FakeResizeObserver.instances.push(this);
  }
  observe(el: Element) {
    this.observed.push(el);
  }
  unobserve() {}
  disconnect() {
    this.disconnected = true;
  }
}

beforeEach(() => {
  scrollWidth = 2000;
  clientWidth = 800;
  FakeResizeObserver.instances = [];
  vi.stubGlobal("ResizeObserver", FakeResizeObserver);
  vi.spyOn(HTMLElement.prototype, "scrollWidth", "get").mockImplementation(
    () => scrollWidth,
  );
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockImplementation(
    () => clientWidth,
  );
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function renderRegion() {
  const view = render(
    <UsersScrollRegion label="GoGoCash Users" className="overflow-x-auto">
      <table>
        <tbody>
          <tr>
            <td>
              <button type="button">Edit</button>
            </td>
          </tr>
        </tbody>
      </table>
    </UsersScrollRegion>,
  );
  const frame = view.container.firstElementChild as HTMLDivElement;
  // A settable scrollLeft on this one element, so each key's step is read.
  let left = 0;
  Object.defineProperty(frame, "scrollLeft", {
    configurable: true,
    get: () => left,
    set: (value: number) => {
      left = value;
    },
  });
  return { ...view, frame };
}

/** Runs the ResizeObserver callback, as a resize of the frame would. */
function resize() {
  const observer = FakeResizeObserver.instances.at(-1);
  if (!observer) throw new Error("no ResizeObserver was made");
  act(() => {
    observer.callback([], observer as unknown as ResizeObserver);
  });
}

describe("UsersScrollRegion while the table is wider than its frame", () => {
  it("is a named region and a tab stop", () => {
    renderRegion();
    const region = screen.getByRole("region", {
      name: "GoGoCash Users, scrolls sideways",
    });
    expect(region.getAttribute("tabindex")).toBe("0");
  });

  it.each([
    ["ArrowRight", 0, 40],
    ["ArrowRight", 1180, 1200],
    ["ArrowLeft", 100, 60],
    ["ArrowLeft", 20, 0],
    ["Home", 500, 0],
    ["End", 0, 1200],
  ])(
    "given %s at %i > then scrollLeft is %i and the key is used",
    (key, from, to) => {
      const { frame } = renderRegion();
      frame.scrollLeft = from;

      const notPrevented = fireEvent.keyDown(frame, { key });

      expect(frame.scrollLeft).toBe(to);
      expect(notPrevented).toBe(false);
    },
  );

  it("leaves a key from a control inside the table to that control", () => {
    const { frame } = renderRegion();
    frame.scrollLeft = 100;

    const notPrevented = fireEvent.keyDown(
      screen.getByRole("button", { name: "Edit" }),
      { key: "ArrowRight" },
    );

    expect(frame.scrollLeft).toBe(100);
    expect(notPrevented).toBe(true);
  });

  it.each(["altKey", "ctrlKey", "metaKey", "shiftKey"])(
    "leaves %s with an arrow to the browser",
    (modifier) => {
      const { frame } = renderRegion();
      frame.scrollLeft = 100;

      const notPrevented = fireEvent.keyDown(frame, {
        key: "ArrowLeft",
        [modifier]: true,
      });

      expect(frame.scrollLeft).toBe(100);
      expect(notPrevented).toBe(true);
    },
  );

  it("leaves every other key alone", () => {
    const { frame } = renderRegion();
    frame.scrollLeft = 100;

    const notPrevented = fireEvent.keyDown(frame, { key: "PageDown" });

    expect(frame.scrollLeft).toBe(100);
    expect(notPrevented).toBe(true);
  });
});

describe("UsersScrollRegion while the table fits", () => {
  it("is a plain box: no role, no name and no tab stop", () => {
    clientWidth = 2000;
    const { frame } = renderRegion();

    expect(screen.queryByRole("region")).toBeNull();
    expect(frame.hasAttribute("role")).toBe(false);
    expect(frame.hasAttribute("aria-label")).toBe(false);
    expect(frame.hasAttribute("tabindex")).toBe(false);
  });

  it("treats 1px of overflow as a fit (subpixel rounding) and 2px as a scroll", () => {
    clientWidth = 1999;
    const { frame, unmount } = renderRegion();
    expect(frame.hasAttribute("role")).toBe(false);
    unmount();

    clientWidth = 1998;
    renderRegion();
    expect(
      screen.getByRole("region", { name: "GoGoCash Users, scrolls sideways" }),
    ).toBeTruthy();
  });

  it("does not take the arrow keys", () => {
    clientWidth = 2000;
    const { frame } = renderRegion();

    const notPrevented = fireEvent.keyDown(frame, { key: "ArrowRight" });

    expect(frame.scrollLeft).toBe(0);
    expect(notPrevented).toBe(true);
  });
});

describe("UsersScrollRegion measures again on a resize", () => {
  it("watches the frame and its table, and drops the watch on unmount", () => {
    const { frame, unmount } = renderRegion();
    const observer = FakeResizeObserver.instances.at(-1);

    expect(observer?.observed).toEqual([frame, frame.querySelector("table")]);
    unmount();
    expect(observer?.disconnected).toBe(true);
  });

  it("turns the region on and off as the table stops and starts fitting", () => {
    clientWidth = 2000;
    const { frame } = renderRegion();
    expect(frame.hasAttribute("role")).toBe(false);

    clientWidth = 800;
    resize();
    expect(frame.getAttribute("role")).toBe("region");
    expect(frame.getAttribute("tabindex")).toBe("0");

    clientWidth = 2000;
    resize();
    expect(frame.hasAttribute("role")).toBe(false);
    expect(frame.hasAttribute("aria-label")).toBe(false);
    expect(frame.hasAttribute("tabindex")).toBe(false);
  });
});

describe("UsersScrollRegion keeps focus when the table comes to fit", () => {
  it("stays focusable while it holds focus, then drops the tab stop when focus leaves", () => {
    const { frame } = renderRegion();
    act(() => frame.focus());
    expect(document.activeElement).toBe(frame);

    clientWidth = 2000;
    resize();
    expect(frame.hasAttribute("role")).toBe(false);
    expect(frame.getAttribute("tabindex")).toBe("-1");
    expect(document.activeElement).toBe(frame);

    act(() => screen.getByRole("button", { name: "Edit" }).focus());
    expect(frame.hasAttribute("tabindex")).toBe(false);
  });

  it("does not hold focus for a control inside the table", () => {
    const { frame } = renderRegion();
    act(() => screen.getByRole("button", { name: "Edit" }).focus());

    clientWidth = 2000;
    resize();
    expect(frame.hasAttribute("tabindex")).toBe(false);
  });
});
