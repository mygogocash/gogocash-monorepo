// @vitest-environment happy-dom
/**
 * The sticky save bars clear the focused field and, on phones, the dock
 * (#5705 P1-6, WCAG 2.4.11 Focus Not Obscured). While a bar shows, the
 * window's root carries `--admin-bar-clearance` (the dock, the bar, its 16px
 * offset and a 16px gap) and globals.css turns it into `scroll-padding-bottom`,
 * so a field that takes focus scrolls clear of the bar. The frame hides the
 * dock while any bar shows.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import CreateBar from "../create-brand/CreateBar";
import UnsavedBar from "./UnsavedBar";
import { useStickyBarShowing } from "./stickyBar";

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
});

function Probe() {
  return <p>{useStickyBarShowing() ? "bar showing" : "no bar"}</p>;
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
    expect(screen.getByText("bar showing")).toBeTruthy();
  });

  it("given the changes go away or the bar unmounts > then the clearance is removed and nothing shows a bar", () => {
    const { rerender, unmount } = render(<Page changes={1} />);
    rerender(<Page changes={0} />);
    expect(root().style.getPropertyValue(CLEARANCE)).toBe("");
    expect(screen.getByText("no bar")).toBeTruthy();
    rerender(<Page changes={1} />);
    expect(root().style.getPropertyValue(CLEARANCE)).not.toBe("");
    unmount();
    expect(root().style.getPropertyValue(CLEARANCE)).toBe("");
  });

  it("given Create brand's bar > then it sets the same clearance", () => {
    render(createBar());
    expect(root().style.getPropertyValue(CLEARANCE)).toContain("92px");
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

  it("given Create brand's bar > then below 768px it is one row too", () => {
    render(createBar());
    expect(
      screen.getByRole("region", { name: "Next step" }).className,
    ).toContain("max-md:flex-nowrap");
  });
});
