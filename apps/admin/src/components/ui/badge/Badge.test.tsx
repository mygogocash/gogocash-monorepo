// @vitest-environment happy-dom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { STATUS_TONE_CLASSES } from "@/redesign/ui/statusTones";

import Badge from "./Badge";

afterEach(() => {
  cleanup();
  vi.unstubAllEnvs();
});

describe("Badge > the classic skin (classic-skin piece)", () => {
  it("given the production mix > then the pill keeps its classic colours", () => {
    vi.stubEnv(
      "NEXT_PUBLIC_ADMIN_DESIGN_MIX",
      "frame,auth,errors,account,admin-users",
    );
    render(<Badge color="success">Paid</Badge>);

    expect(screen.getByText("Paid")).toHaveClass(
      "bg-success-50",
      "text-success-600",
      "rounded-full",
    );
  });

  it.each([
    ["primary", "positive"],
    ["success", "positive"],
    ["error", "danger"],
    ["warning", "warning"],
    ["info", "info"],
    ["light", "neutral"],
    ["dark", "dark"],
  ] as const)(
    "given a %s pill with the skin on > then it is the kit's %s pill",
    (color, tone) => {
      vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "frame,classic-skin");
      render(<Badge color={color}>State</Badge>);

      const pill = screen.getByText("State");
      expect(pill).toHaveClass(
        "rounded-ggc-pill",
        "text-ggc-body",
        ...STATUS_TONE_CLASSES[tone].split(" "),
      );
      // No classic colour is left to fight the kit's in dark mode.
      expect(pill.className).not.toMatch(/(^|\s)dark:/);
    },
  );

  it("given a small pill with the skin on > then it takes the kit's caption size", () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "frame,classic-skin");
    render(
      <Badge color="warning" size="sm">
        Pending
      </Badge>,
    );

    expect(screen.getByText("Pending")).toHaveClass("text-ggc-caption");
  });

  it("given a solid badge on the production mix > then it keeps its classic colours", () => {
    vi.stubEnv(
      "NEXT_PUBLIC_ADMIN_DESIGN_MIX",
      "frame,auth,errors,account,admin-users",
    );
    render(
      <Badge variant="solid" color="error">
        Failed
      </Badge>,
    );

    expect(screen.getByText("Failed")).toHaveClass(
      "bg-error-500",
      "text-white",
      "rounded-full",
    );
  });

  it("given a solid error badge with the skin on > then it is the kit's danger pill, with no white text on the error step", () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "frame,classic-skin");
    render(
      <Badge variant="solid" color="error">
        Failed
      </Badge>,
    );

    const pill = screen.getByText("Failed");
    expect(pill).toHaveClass(
      "rounded-ggc-pill",
      ...STATUS_TONE_CLASSES.danger.split(" "),
    );
    // Under the skin error-500 reads error-400 in dark (globals.css), and
    // white text on that draws 2.06:1.
    expect(pill).not.toHaveClass("bg-error-500");
    expect(pill).not.toHaveClass("text-white");
  });
});
