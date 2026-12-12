// @vitest-environment happy-dom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import FrameSectionMenu from "./FrameSectionMenu";
import type { FrameNavSection } from "./frameNav";

afterEach(() => {
  cleanup();
  vi.unstubAllEnvs();
});

const SECTION: FrameNavSection = {
  key: "money",
  label: "Money",
  icon: "wallet",
  groups: [
    {
      title: "Money out",
      items: [
        { label: "Withdraw requests", path: "/withdraw", icon: "wallet" },
        { label: "Give rewards", path: "/reward", icon: "coins" },
      ],
    },
  ],
};

function classesOf(name: string): string[] {
  return screen.getByRole("link", { name }).className.split(/\s+/);
}

/**
 * The Loopo look (`loopo` piece) draws the open page's item as Loopo's sidebar
 * does: a white card with the card shadow and an ink label. Without the piece
 * the item keeps the kit's soft green, so production is unchanged.
 */
describe("FrameSectionMenu > the open page's item", () => {
  it("given production's mix > then it keeps the soft green", () => {
    vi.stubEnv(
      "NEXT_PUBLIC_ADMIN_DESIGN_MIX",
      "frame,auth,errors,account,admin-users",
    );
    render(<FrameSectionMenu section={SECTION} currentPath="/withdraw" />);

    expect(classesOf("Withdraw requests")).toEqual(
      expect.arrayContaining(["bg-ggc-accent-soft", "text-ggc-accent-strong"]),
    );
    expect(classesOf("Withdraw requests")).not.toContain("shadow-ggc-selected");
  });

  it("given frame and loopo > then it is a white card with the card shadow", () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "frame,loopo");
    render(<FrameSectionMenu section={SECTION} currentPath="/withdraw" />);

    const open = classesOf("Withdraw requests");
    expect(open).toEqual(
      expect.arrayContaining([
        "bg-ggc-surface",
        "text-ggc-ink",
        "shadow-ggc-selected",
      ]),
    );
    expect(open).not.toContain("bg-ggc-accent-soft");
    expect(
      screen.getByRole("link", { name: "Withdraw requests" }),
    ).toHaveAttribute("aria-current", "page");
  });

  it("given frame and loopo > then the other items keep the plain look", () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "frame,loopo");
    render(<FrameSectionMenu section={SECTION} currentPath="/withdraw" />);

    const other = classesOf("Give rewards");
    expect(other).toEqual(
      expect.arrayContaining(["text-ggc-ink", "hover:bg-ggc-line"]),
    );
    expect(other).not.toContain("shadow-ggc-selected");
  });
});
