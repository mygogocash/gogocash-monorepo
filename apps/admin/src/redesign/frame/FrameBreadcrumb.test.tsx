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

  // #5705 review round 1, M2: a `shrink-0` last crumb kept its one-line width,
  // so a long record name ran under the search box at 768px and off the bar
  // at 390px. It may shrink, and its words wrap inside the bar.
  it("given a long current page name > then its crumb shrinks and wraps, while the section stays whole", () => {
    const long =
      "Shopee Thailand official flagship store and partner programme";
    render(<FrameBreadcrumb trail={["Brands", long]} />);
    const text = screen.getByText(long);
    const crumb = text.parentElement;
    const classes = (el: Element | null) =>
      (el?.getAttribute("class") ?? "").split(/\s+/);
    expect(classes(crumb)).toContain("min-w-0");
    expect(classes(crumb)).not.toContain("shrink-0");
    expect(classes(text)).toContain("min-w-0");
    expect(classes(text)).toContain("[overflow-wrap:anywhere]");
    expect(classes(text)).not.toContain("truncate");
    expect(classes(screen.getByText("Brands").parentElement)).toContain(
      "shrink-0",
    );
  });

  it("given one crumb > then it is the current page, and it wraps too", () => {
    render(<FrameBreadcrumb trail={["Brands"]} />);
    const text = screen.getByText("Brands");
    expect(text.getAttribute("aria-current")).toBe("page");
    expect(text.parentElement?.getAttribute("class")).toContain("min-w-0");
  });

  it("the last crumb is the current page", () => {
    render(<FrameBreadcrumb trail={trail} />);
    expect(screen.getByText("Charlie Lee").getAttribute("aria-current")).toBe(
      "page",
    );
  });
});
