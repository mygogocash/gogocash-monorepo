// @vitest-environment happy-dom
/**
 * The sticky save bars clear the focused field and, on phones, the dock
 * (#5705 P1-6, WCAG 2.4.11 Focus Not Obscured). While a bar shows, the
 * window's root carries `--admin-bar-clearance` (the dock, the bar, its 16px
 * offset and a 16px gap) and globals.css turns it into `scroll-padding-bottom`,
 * so a field that takes focus scrolls clear of the bar. The frame hides the
 * dock while a save bar shows; Create brand's bar, which shows for the whole
 * flow, leaves the dock in place (review r1 L4).
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { act, cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import CreateBar from "../create-brand/CreateBar";
import UnsavedBar from "./UnsavedBar";
import { useStickyBarHidesDock } from "./stickyBar";

const CLEARANCE = "--admin-bar-clearance";
const root = () => document.documentElement;

function rect(height: number): DOMRect {
  return {
    height,
    width: 300,
    top: 0,
    left: 0,
    right: 300,
    bottom: height,
    x: 0,
    y: 0,
    toJSON: () => ({}),
  };
}

beforeEach(() => {
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(
    rect(60),
  );
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function Probe() {
  return <p>{useStickyBarHidesDock() ? "dock hidden" : "dock shown"}</p>;
}

function Page({ changes }: { changes: number }) {
  return (
    <>
      <Probe />
      <UnsavedBar
        changes={changes}
        saveWhat="top brands"
        country="Thailand"
        onSave={() => {}}
        onDiscard={() => {}}
      />
    </>
  );
}

function createBar() {
  return (
    <CreateBar
      title="Next"
      line="Add a name"
      action="Continue"
      disabled={false}
      busy={false}
      onAction={() => {}}
      onCancel={() => {}}
    />
  );
}

describe("sticky bar clearance (#5705 P1-6)", () => {
  it("given an UnsavedBar with changes > then the root's clearance is the dock, the bar's 60px, its 16px offset and a 16px gap", () => {
    render(<Page changes={2} />);
    expect(root().style.getPropertyValue(CLEARANCE)).toBe(
      "calc(var(--admin-dock-height, 0px) + 92px)",
    );
    expect(screen.getByText("dock hidden")).toBeTruthy();
  });

  it("given the changes go away or the bar unmounts > then the clearance is removed and nothing shows a bar", () => {
    const { rerender, unmount } = render(<Page changes={1} />);
    rerender(<Page changes={0} />);
    expect(root().style.getPropertyValue(CLEARANCE)).toBe("");
    expect(screen.getByText("dock shown")).toBeTruthy();
    rerender(<Page changes={1} />);
    expect(root().style.getPropertyValue(CLEARANCE)).not.toBe("");
    unmount();
    expect(root().style.getPropertyValue(CLEARANCE)).toBe("");
  });

  it("given Create brand's bar > then it sets the same clearance but leaves the dock in place, as it shows for the whole flow (review r1 L4)", () => {
    const { unmount } = render(
      <>
        <Probe />
        {createBar()}
      </>,
    );
    expect(root().style.getPropertyValue(CLEARANCE)).toBe(
      "calc(var(--admin-dock-height, 0px) + 92px)",
    );
    expect(screen.getByText("dock shown")).toBeTruthy();
    unmount();
    expect(root().style.getPropertyValue(CLEARANCE)).toBe("");
  });

  it("given Create brand's bar and a save bar at once > then the save bar still hides the dock, and the dock comes back when it goes", () => {
    const { rerender } = render(
      <>
        <Probe />
        {createBar()}
        <UnsavedBar
          changes={1}
          saveWhat="a"
          onSave={() => {}}
          onDiscard={() => {}}
        />
      </>,
    );
    expect(screen.getByText("dock hidden")).toBeTruthy();
    rerender(
      <>
        <Probe />
        {createBar()}
        <UnsavedBar
          changes={0}
          saveWhat="a"
          onSave={() => {}}
          onDiscard={() => {}}
        />
      </>,
    );
    expect(screen.getByText("dock shown")).toBeTruthy();
    expect(root().style.getPropertyValue(CLEARANCE)).toContain("92px");
  });

  it("given the bar's height changes (a wrapped line, a zoom) > then the clearance follows it, and the observer stops when the bar goes (review r1 L1)", () => {
    const callbacks: Array<() => void> = [];
    const disconnect = vi.fn();
    // Only an observed bar reports a new size, as in a browser.
    class FakeResizeObserver {
      callback: () => void;
      constructor(callback: () => void) {
        this.callback = callback;
      }
      observe() {
        callbacks.push(this.callback);
      }
      unobserve() {}
      disconnect = disconnect;
    }
    vi.stubGlobal("ResizeObserver", FakeResizeObserver);
    const { unmount } = render(<Page changes={1} />);
    expect(root().style.getPropertyValue(CLEARANCE)).toContain("92px");
    expect(callbacks).toHaveLength(1);

    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(
      rect(120),
    );
    act(() => callbacks[0]());
    expect(root().style.getPropertyValue(CLEARANCE)).toBe(
      "calc(var(--admin-dock-height, 0px) + 152px)",
    );
    unmount();
    expect(disconnect).toHaveBeenCalledTimes(1);
    expect(root().style.getPropertyValue(CLEARANCE)).toBe("");
  });

  it("given two bars at once > then the taller one sets the clearance and the root is clean after both leave", () => {
    const heights = [40, 80];
    let call = 0;
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(
      () => rect(heights[call++ % 2]),
    );
    const { unmount } = render(
      <>
        <UnsavedBar
          changes={1}
          saveWhat="a"
          onSave={() => {}}
          onDiscard={() => {}}
        />
        <UnsavedBar
          changes={1}
          saveWhat="b"
          onSave={() => {}}
          onDiscard={() => {}}
        />
      </>,
    );
    expect(root().style.getPropertyValue(CLEARANCE)).toContain("112px");
    unmount();
    expect(root().style.getPropertyValue(CLEARANCE)).toBe("");
  });

  it("given the stylesheet > then the root's scroll-padding-bottom reads the clearance", () => {
    const css = readFileSync(
      resolve(process.cwd(), "src/app/globals.css"),
      "utf8",
    );
    expect(css).toMatch(
      /html\s*\{[^}]*scroll-padding-bottom:\s*var\(--admin-bar-clearance,\s*0px\)/,
    );
  });
});

describe("the bars on a phone (#5705 P1-6)", () => {
  it("given the UnsavedBar > then below 768px it is one row: no wrap, and the save shows only 'Save' while its full name stays for screen readers", async () => {
    const user = userEvent.setup();
    const onSave = vi.fn();
    render(
      <UnsavedBar
        changes={3}
        saveWhat="top brands"
        country="Thailand"
        onSave={onSave}
        onDiscard={() => {}}
      />,
    );
    const bar = screen.getByRole("region", { name: "Unsaved changes" });
    expect(bar.className).toContain("max-md:flex-nowrap");
    const save = screen.getByRole("button", {
      name: "Save top brands for Thailand",
    });
    expect(save.querySelector(".max-md\\:sr-only")?.textContent).toBe(
      " top brands for Thailand",
    );
    await user.click(save);
    expect(onSave).toHaveBeenCalledTimes(1);
  });

  it("given Create brand's bar with a long action and the reason it is off > then below 768px the title and line keep a whole row and never cut, and the action is never wider than the bar, with an ellipsis past that while its name stays whole (review r1 M2)", () => {
    const longAction =
      "Add to Shopee Thailand Official Store and Marketplace Partner Brand";
    const onAction = vi.fn();
    render(
      <CreateBar
        title="Type the brand name to create"
        line="Creates the brand in Thailand. A Super Admin adds its link later."
        action={longAction}
        disabled
        busy={false}
        onAction={onAction}
        onCancel={() => {}}
      />,
    );
    const bar = screen.getByRole("region", { name: "Next step" });
    // The bar wraps on every width: the words take the first row on a phone.
    expect(bar.className).not.toContain("flex-nowrap");
    expect(bar.className).toContain("flex-wrap");
    const title = screen.getByText("Type the brand name to create");
    const line = screen.getByText(/^Creates the brand in Thailand\./);
    expect(title.className).not.toContain("truncate");
    expect(line.className).not.toContain("truncate");
    expect(title.parentElement?.className).toContain("max-md:basis-full");

    const action = screen.getByRole("button", { name: longAction });
    expect(action).toBeDisabled();
    expect(action).toHaveAttribute("title", longAction);
    // The bar wraps, so a long action takes its own row; max-w-full keeps it
    // inside the bar and the label span cuts what is still too long.
    expect(action.className.split(" ")).toContain("max-w-full");
    const label = action.querySelector(".truncate");
    expect(label?.textContent).toBe(longAction);
  });

  it("given Create brand's bar while it saves > then the action reads Saving… and its tooltip says so too", () => {
    render(
      <CreateBar
        title="Ready to create"
        line="Creates Klook in Thailand."
        action="Create brand"
        disabled={false}
        busy
        onAction={() => {}}
        onCancel={() => {}}
      />,
    );
    const action = screen.getByRole("button", { name: "Saving…" });
    expect(action).toBeDisabled();
    expect(action).toHaveAttribute("title", "Saving…");
  });
});
