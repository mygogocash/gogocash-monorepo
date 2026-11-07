// @vitest-environment happy-dom
/**
 * The phone dock hides while the on-screen keyboard is open (#5707). The
 * keyboard counts as open while a control that takes typing has focus and the
 * visible viewport has shrunk by more than a browser toolbar moves.
 */
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { useOnScreenKeyboard } from "./useOnScreenKeyboard";

/** A visual viewport the test can shrink, as a keyboard or a toolbar does. */
class FakeViewport extends EventTarget {
  height = 800;
  scale = 1;
  shrinkTo(height: number, scale = 1) {
    this.height = height;
    this.scale = scale;
    this.dispatchEvent(new Event("resize"));
  }
}

let viewport: FakeViewport | undefined;

function Probe() {
  const open = useOnScreenKeyboard();
  return (
    <>
      <p data-testid="keyboard">{open ? "open" : "closed"}</p>
      <input aria-label="Reason" />
      <input aria-label="Read only" readOnly />
      <input aria-label="Agree" type="checkbox" />
      <textarea aria-label="Note" />
      <textarea aria-label="Read-only note" readOnly />
      <div
        aria-label="Rich text"
        contentEditable
        suppressContentEditableWarning
      >
        x
      </div>
      <select aria-label="Market">
        <option>TH</option>
      </select>
      <button type="button">Save</button>
    </>
  );
}

const state = () => screen.getByTestId("keyboard").textContent;

function focusOn(name: string) {
  const target =
    name === "Save"
      ? screen.getByRole("button", { name })
      : screen.getByLabelText(name);
  act(() => {
    target.focus();
  });
}

beforeEach(() => {
  viewport = new FakeViewport();
  Object.defineProperty(window, "visualViewport", {
    configurable: true,
    get: () => viewport,
  });
});

afterEach(() => {
  cleanup();
  Reflect.deleteProperty(window, "visualViewport");
});

describe("useOnScreenKeyboard", () => {
  it("given a text field focused and the viewport shrunk by a keyboard > then open, and closed again once the keyboard goes", () => {
    render(<Probe />);
    expect(state()).toBe("closed");

    focusOn("Reason");
    // Focus alone is not the keyboard: it has not slid up yet.
    expect(state()).toBe("closed");
    act(() => viewport?.shrinkTo(460));
    expect(state()).toBe("open");

    // Android's Back closes the keyboard and leaves the field focused.
    act(() => viewport?.shrinkTo(800));
    expect(state()).toBe("closed");
  });

  it("given the field loses focus > then closed, even before the viewport grows back", () => {
    render(<Probe />);
    focusOn("Reason");
    act(() => viewport?.shrinkTo(460));
    expect(state()).toBe("open");

    focusOn("Save");
    expect(state()).toBe("closed");
  });

  it("given the field blurred to the page (iOS Done, a tap outside) > then closed at once, with no control taking focus", () => {
    render(<Probe />);
    focusOn("Reason");
    act(() => viewport?.shrinkTo(460));
    expect(state()).toBe("open");

    act(() => {
      (screen.getByLabelText("Reason") as HTMLElement).blur();
    });
    expect(document.activeElement).toBe(document.body);
    expect(state()).toBe("closed");
  });

  it("given a textarea or an editing host > then the keyboard opens for them too", () => {
    render(<Probe />);
    focusOn("Note");
    act(() => viewport?.shrinkTo(460));
    expect(state()).toBe("open");

    focusOn("Rich text");
    expect(state()).toBe("open");
  });

  it("given a read-only field, a tick box or a picker > then no keyboard, whatever the viewport does", () => {
    render(<Probe />);
    for (const name of ["Read only", "Read-only note", "Agree", "Market"]) {
      focusOn(name);
      act(() => viewport?.shrinkTo(460));
      expect(state()).toBe("closed");
      act(() => viewport?.shrinkTo(800));
    }
  });

  it("given the keyboard closed with Android's Back and the phone turned, the field still focused > then not a keyboard: each width keeps its own tallest (review L3, mutant B)", () => {
    const original = Object.getOwnPropertyDescriptor(window, "innerWidth");
    const widthIs = (value: number) =>
      Object.defineProperty(window, "innerWidth", {
        configurable: true,
        value,
      });
    try {
      widthIs(390);
      render(<Probe />);
      focusOn("Reason");
      // Portrait, keyboard down: 800px tall.
      act(() => viewport?.shrinkTo(800));
      expect(state()).toBe("closed");
      // Turned to landscape: wider and 390px tall, no keyboard.
      widthIs(844);
      act(() => viewport?.shrinkTo(390));
      expect(state()).toBe("closed");
      // A keyboard in landscape still counts against landscape's tallest.
      act(() => viewport?.shrinkTo(200));
      expect(state()).toBe("open");
    } finally {
      if (original) Object.defineProperty(window, "innerWidth", original);
      else Reflect.deleteProperty(window, "innerWidth");
    }
  });

  it("given a toolbar that slides (under 150px) or a pinch zoom > then not a keyboard", () => {
    render(<Probe />);
    focusOn("Reason");
    act(() => viewport?.shrinkTo(700));
    expect(state()).toBe("closed");
    // Zoomed in 2x: half the CSS height, the same screen height.
    act(() => viewport?.shrinkTo(400, 2));
    expect(state()).toBe("closed");
  });

  it("given a field typed in on a desktop (the window never shrinks) > then not a keyboard", () => {
    render(<Probe />);
    focusOn("Reason");
    expect(state()).toBe("closed");
  });

  it("given a browser with no visual viewport > then a focused text field alone counts as the keyboard", () => {
    viewport = undefined;
    render(<Probe />);
    focusOn("Reason");
    expect(state()).toBe("open");
    focusOn("Save");
    expect(state()).toBe("closed");
  });
});
