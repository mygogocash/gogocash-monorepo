// @vitest-environment happy-dom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import CopyButton from "./CopyButton";

/** The kit's focus ring: a 2px accent outline, 2px off the box. Spelled out,
 * not read from SKIN_FOCUS, so a class dropped from it turns these red
 * (CodeRabbit on #8909). */
const KIT_FOCUS = [
  "focus-visible:outline-solid",
  "focus-visible:outline-2",
  "focus-visible:outline-offset-2",
  "focus-visible:outline-ggc-focus",
];

afterEach(() => {
  cleanup();
  vi.unstubAllEnvs();
});

describe("CopyButton > the classic skin (classic-skin piece)", () => {
  it("given the production mix > then the copy button keeps its classic look", () => {
    vi.stubEnv(
      "NEXT_PUBLIC_ADMIN_DESIGN_MIX",
      "frame,auth,errors,account,admin-users",
    );
    render(<CopyButton value="u1" title="Copy user ID" />);

    const button = screen.getByRole("button", { name: "Copy user ID" });
    expect(button).toHaveClass("ml-1.5", "p-0.5", "text-gray-400");
    expect(button).not.toHaveAttribute("aria-label");
  });

  it("given the skin on > then the icon is a 24px target, 44px below 768px, in the kit's look", () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "frame,classic-skin");
    render(<CopyButton value="u1" title="Copy user ID" />);

    const button = screen.getByRole("button", { name: "Copy user ID" });
    // The -4px margins keep a 16px text line, as the kit's table-size copy.
    expect(button).toHaveClass("h-6", "w-6", "-my-1", "max-md:my-0");
    expect(button).toHaveClass("max-md:min-h-11", "max-md:min-w-11");
    // 2px after the value, as the kit's IdCopy: the box's own padding is the
    // gap, so a long value keeps its copy button on the same line.
    expect(button).toHaveClass("ml-0.5", "text-ggc-ink-muted", ...KIT_FOCUS);
    expect(button).not.toHaveClass("ml-1.5", "p-0.5", "text-gray-400");
    expect(button).toHaveAttribute("aria-label", "Copy user ID");
  });

  it("given the skin on and no title > then the icon button is named 'Copy to clipboard'", () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "frame,classic-skin");
    render(<CopyButton value="u1" />);

    expect(
      screen.getByRole("button", { name: "Copy to clipboard" }),
    ).toHaveAttribute("aria-label", "Copy to clipboard");
  });

  it("given the skin on and a visible label > then the words name it and it is 24px tall", () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "frame,classic-skin");
    render(<CopyButton value="Alice Smith" label="Copy full name" />);

    const button = screen.getByRole("button", { name: "Copy full name" });
    expect(button).not.toHaveAttribute("aria-label");
    expect(button).toHaveClass("min-h-6", "max-md:min-h-11");
    expect(button).not.toHaveClass("py-0.5", "text-gray-400");
  });
});
