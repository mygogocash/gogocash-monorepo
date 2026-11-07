// @vitest-environment happy-dom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn() }),
}));
vi.mock("next-auth/react", () => ({
  useSession: () => ({ data: null }),
  signOut: vi.fn(),
}));

import { FrameBreadcrumb } from "./FrameTopBar";

afterEach(() => {
  cleanup();
});

/**
 * #5705 P2-13: at 768px the bar is tight. The page you are on and the section
 * you came from must stay whole; only the crumbs between them give way, with
 * their full name on hover.
 */
describe("FrameBreadcrumb truncation", () => {
  const trail = ["Members", "Accounts", "GoGoCash users", "Charlie Lee"];

  it("given four crumbs > then only the two middle ones truncate", () => {
    render(<FrameBreadcrumb trail={trail} />);
    const truncates = trail.map((crumb) =>
      screen.getByText(crumb).className.split(/\s+/).includes("truncate"),
    );
    expect(truncates).toEqual([false, true, true, false]);
  });

  it("given a truncated crumb > then its full name is its title", () => {
    render(<FrameBreadcrumb trail={trail} />);
    expect(screen.getByText("Accounts").getAttribute("title")).toBe("Accounts");
    expect(screen.getByText("Members").getAttribute("title")).toBeNull();
  });

  it("given two crumbs > then neither truncates", () => {
    render(<FrameBreadcrumb trail={["Brands", "Acme Coffee"]} />);
    expect(screen.getByText("Brands").className).not.toContain("truncate");
    expect(screen.getByText("Acme Coffee").className).not.toContain("truncate");
  });

  it("the last crumb is the current page", () => {
    render(<FrameBreadcrumb trail={trail} />);
    expect(screen.getByText("Charlie Lee").getAttribute("aria-current")).toBe(
      "page",
    );
  });
});
