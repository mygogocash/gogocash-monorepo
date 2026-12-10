// @vitest-environment happy-dom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { SKIN_BUTTON, SKIN_FOCUS } from "@/redesign/classicSkin";

import Button from "./Button";

afterEach(() => {
  cleanup();
  vi.unstubAllEnvs();
});

describe("Button > the classic skin (classic-skin piece)", () => {
  it("given the production mix > then the button keeps its classic look", () => {
    vi.stubEnv(
      "NEXT_PUBLIC_ADMIN_DESIGN_MIX",
      "frame,auth,errors,account,admin-users",
    );
    render(<Button>Save</Button>);

    const button = screen.getByRole("button", { name: "Save" });
    expect(button).toHaveClass("bg-brand-500", "hover:bg-brand-600");
    expect(button).not.toHaveClass("focus-visible:outline-ggc-focus");
  });

  it.each(["primary", "outline"] as const)(
    "given a %s button with the skin on > then it is the kit's, with its focus ring",
    (variant) => {
      vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "frame,classic-skin");
      render(<Button variant={variant}>Save</Button>);

      const button = screen.getByRole("button", { name: "Save" });
      expect(button).toHaveClass(
        ...SKIN_BUTTON[variant].split(" "),
        ...SKIN_FOCUS.split(" "),
      );
      expect(button).not.toHaveClass("bg-brand-500", "ring-gray-300");
      // The phone-sized target stays: 44px, 36px from 1024px.
      expect(button).toHaveClass("h-11", "lg:h-9");
    },
  );
});
