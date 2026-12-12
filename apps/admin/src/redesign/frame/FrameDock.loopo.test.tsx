// @vitest-environment happy-dom
/**
 * The phone dock in the Loopo look (`loopo` piece): the open section's pill
 * takes Loopo's grey selected fill with the icon in GoGoCash green, both
 * while the pill glides and while the current button paints it itself.
 * Without the piece the dock keeps the kit's soft green.
 */
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { MotionReadyProbe, waitForMotion } from "../testing/motion";
import MotionRoot from "../ui/MotionRoot";
import FrameDock from "./FrameDock";
import type { FrameNavSection } from "./frameNav";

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

function tree() {
  return (
    <MotionRoot>
      <MotionReadyProbe />
      <FrameDock
        primary={[home, money]}
        more={[]}
        currentSection="money"
        openSheet={null}
        hidden={false}
        onOpen={() => {}}
      />
    </MotionRoot>
  );
}

function currentIcon(): string {
  const current = within(screen.getByTestId("frame-dock"))
    .getAllByRole("button")
    .find((button) => button.getAttribute("aria-current") === "page");
  return current?.querySelector("span")?.className ?? "";
}

afterEach(() => {
  cleanup();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("FrameDock > the Loopo look", () => {
  it("given frame and loopo > then the gliding pill is Loopo's grey and the icon green", async () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "frame,loopo");
    render(tree());
    await waitForMotion();

    const pill = screen.getByTestId("frame-dock-indicator");
    expect(pill.className).toContain("bg-ggc-line");
    expect(pill.className).not.toContain("bg-ggc-accent-soft");
    expect(currentIcon()).toContain("text-ggc-accent");
    expect(currentIcon()).not.toContain("text-ggc-accent-strong");
  });

  it("given production's mix > then the gliding pill keeps the soft green", async () => {
    vi.stubEnv(
      "NEXT_PUBLIC_ADMIN_DESIGN_MIX",
      "frame,auth,errors,account,admin-users",
    );
    render(tree());
    await waitForMotion();

    const pill = screen.getByTestId("frame-dock-indicator");
    expect(pill.className).toContain("bg-ggc-accent-soft");
    expect(currentIcon()).toContain("text-ggc-accent-strong");
  });
});
