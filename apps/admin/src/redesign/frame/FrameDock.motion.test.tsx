// @vitest-environment happy-dom
/**
 * #5709 M3: the phone dock's indicator glides on the kit spring (transform
 * only). Until motion has loaded, the current button paints the pill itself.
 * Reduced motion sets the glide's duration to 0, so a change of item snaps.
 */
import {
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { MotionReadyProbe, stubMedia, waitForMotion } from "../testing/motion";
import { PRESS } from "../ui/interactiveMotion";
import MotionRoot from "../ui/MotionRoot";
import FrameDock from "./FrameDock";
import type { FrameNavSection, FrameSectionKey } from "./frameNav";

const home: FrameNavSection = {
  key: "home",
  label: "Home",
  icon: "home",
  groups: [],
};
const money: FrameNavSection = {
  key: "money",
  label: "Money",
  icon: "wallet",
  groups: [],
};

function tree(section: FrameSectionKey) {
  return (
    <MotionRoot>
      <MotionReadyProbe />
      <FrameDock
        primary={[home, money]}
        more={[]}
        currentSection={section}
        openSheet={null}
        hidden={false}
        onOpen={() => {}}
      />
    </MotionRoot>
  );
}

function dock() {
  return within(screen.getByTestId("frame-dock"));
}

function glide(): HTMLElement {
  const pill = screen.getByTestId("frame-dock-indicator");
  const mover = pill.parentElement;
  if (!mover) throw new Error("dock indicator has no glide");
  return mover;
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("FrameDock indicator (#5709 M3)", () => {
  it("given motion has loaded > then one pill carries the accent fill, the current button does not paint a second one, and a press is on the micro utility", async () => {
    render(tree("money"));
    await waitForMotion();

    const pill = screen.getByTestId("frame-dock-indicator");
    expect(pill.className).toContain("bg-ggc-accent-soft");
    expect(pill.getAttribute("data-testid")).toBe("frame-dock-indicator");
    const current = dock()
      .getAllByRole("button")
      .find((button) => button.getAttribute("aria-current") === "page");
    expect(current?.textContent).toBe("Money");
    expect(current?.querySelector("span")?.className).not.toContain(
      "bg-ggc-accent-soft",
    );
    expect(current?.querySelector("span")?.className).toContain(
      "text-ggc-accent-strong",
    );
    const idle = dock().getByRole("button", { name: "Home" });
    expect(idle.querySelector("span")?.className).not.toContain(
      "bg-ggc-accent-soft",
    );
    expect(idle.querySelector("span")?.className).toContain(
      "hover:bg-ggc-line",
    );
    expect(idle.querySelector("span")?.className).toContain(
      "transition-ggc duration-ggc-micro",
    );
    for (const button of dock().getAllByRole("button")) {
      expect(button.className).toContain(PRESS);
    }
    expect(glide().className).toContain("absolute");
    expect(glide().className).not.toMatch(/\b(?:fixed|sticky)\b/);
  });

  it("given the current item changes > then the pill is not already at the new place, and it arrives there on the spring", async () => {
    const view = render(tree("home"));
    await waitForMotion();
    const mover = glide();
    view.rerender(tree("money"));
    expect(mover.style.transform).not.toMatch(/100%/);
    await waitFor(
      () => {
        expect(mover.style.transform).toMatch(/100%/);
      },
      { timeout: 5000 },
    );
  });

  it("given reduced motion > then there is no glide, and the current button paints the pill", async () => {
    stubMedia({ reduced: true });
    const view = render(tree("home"));
    await waitForMotion();
    view.rerender(tree("money"));
    // MotionConfig drops transforms while reduced motion is on, so the glide
    // stays unmounted and the current button paints the pill. No movement.
    expect(screen.queryByTestId("frame-dock-indicator")).toBeNull();
    expect(
      dock().getByRole("button", { name: "Money" }).querySelector("span")
        ?.className,
    ).toContain("bg-ggc-accent-soft");
    expect(
      dock().getByRole("button", { name: "Home" }).querySelector("span")
        ?.className,
    ).not.toContain("bg-ggc-accent-soft");
  });
});
