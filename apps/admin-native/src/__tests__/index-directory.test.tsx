// @vitest-environment happy-dom
import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

vi.mock("expo-router", () => ({
  Link: ({ href, children }: { href: string; children: unknown }) => (
    <a href={href}>{children as never}</a>
  ),
}));

import IndexScreen from "../../app/index";
import { SCREEN_REGISTRY } from "@admin/migration/screenRegistry";

describe("the app directory", () => {
  it("links EVERY ported static route", () => {
    // It was a hand-written list of 7 links while 46 routes were ported —
    // written when six screens existed and never grown. Deriving it means
    // porting a screen adds it here with no second place to remember.
    render(<IndexScreen />);
    const linked = new Set(
      screen.getAllByRole("link").map((a) => a.getAttribute("href")),
    );

    const expected = SCREEN_REGISTRY.filter(
      (e) => e.status === "ported" && !e.route.includes("["),
    ).map((e) => e.route);

    expect(expected.length).toBeGreaterThan(40);
    for (const route of expected) {
      expect(linked.has(route), route).toBe(true);
    }
  });

  it("does NOT link an unported route", () => {
    render(<IndexScreen />);
    const linked = new Set(
      screen.getAllByRole("link").map((a) => a.getAttribute("href")),
    );
    for (const entry of SCREEN_REGISTRY.filter((e) => e.status !== "ported")) {
      // A link to an unported screen is a link to a blank page.
      expect(linked.has(entry.route), entry.route).toBe(false);
    }
  });

  it("does not link a dynamic route it cannot fill in", () => {
    render(<IndexScreen />);
    const linked = screen
      .getAllByRole("link")
      .map((a) => a.getAttribute("href"));
    // /withdraw/[id] as an href is a 404, so every dynamic route is listed as
    // text instead. There are several — brands, coupon insight, partners,
    // withdraw — so this counts them rather than expecting one.
    expect(linked.some((href) => href?.includes("["))).toBe(false);
    const dynamic = SCREEN_REGISTRY.filter(
      (e) => e.status === "ported" && e.route.includes("["),
    );
    expect(dynamic.length).toBeGreaterThan(0);
    expect(screen.getAllByText(/needs an id/)).toHaveLength(dynamic.length);
  });

  it("says money-path screens still open the web admin", () => {
    render(<IndexScreen />);
    // Otherwise an operator taps /withdraw, lands on the web admin, and reads
    // it as the native app being broken.
    expect(screen.getByText(/open the web admin/)).toBeTruthy();
  });

  it("annotates exactly the routes the migration gate would send to web", () => {
    render(<IndexScreen />);
    // Derived from resolveScreenTarget, not hand-written: when a parallel-run
    // approval lands, its label disappears with no second place to edit.
    // While approvals are empty that is every ported money-path route.
    const moneyPath = SCREEN_REGISTRY.filter(
      (e) => e.band === "money-path" && e.status === "ported",
    );
    expect(moneyPath.length).toBeGreaterThan(0);
    expect(screen.getAllByText(/opens web admin/)).toHaveLength(
      moneyPath.length,
    );
  });
});
