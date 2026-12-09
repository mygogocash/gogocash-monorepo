// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

/**
 * The route is a Server Component: a static import of the redesigned page
 * puts it on the classic page's first load with the piece off, which tipped
 * the Perf budgets admin median over its budget (#7483). Only a dynamic
 * `import()` keeps it off.
 */
const lazy = readFileSync(join(__dirname, "CouponInsightLazy.tsx"), "utf8");
const route = readFileSync(
  join(
    __dirname,
    "../../app/(admin)/(others-pages)/coupon/[couponId]/insight/page.tsx",
  ),
  "utf8",
);

/** Every static specifier: `from "…"`, a bare `import "…"`, `require("…")`. */
function staticImports(source: string): string[] {
  const code = source
    .replace(/\/\*[\s\S]*?\*\//g, " ")
    .replace(/(^|[\s;{}(),])\/\/.*$/gm, "$1");
  return [
    ...code.matchAll(/\bfrom\s*["']([^"']+)["']/g),
    ...code.matchAll(/\bimport\s*["']([^"']+)["']/g),
    ...code.matchAll(/\brequire\s*\(\s*["']([^"']+)["']\s*\)/g),
  ].map((match) => match[1]);
}

afterEach(() => {
  cleanup();
  vi.doUnmock("./CouponInsightPage");
  vi.resetModules();
});

describe("Coupon insight: its own chunk (#7483)", () => {
  it("the route reaches the redesigned page only through the lazy wrapper", () => {
    const fromRoute = staticImports(route).filter((s) =>
      s.includes("coupon-insight"),
    );
    expect(fromRoute).toEqual(["@/redesign/coupon-insight/CouponInsightLazy"]);
  });

  it("the wrapper imports nothing from the page or the kit statically", () => {
    expect(staticImports(lazy)).toEqual(["next/dynamic", "react"]);
    expect(lazy).toMatch(
      /dynamic\(\s*\(\) => import\("\.\/CouponInsightPage"\)/,
    );
  });

  it("while the chunk loads > says so, never a blank page", async () => {
    vi.doMock("./CouponInsightPage", () => new Promise(() => {}));
    const { default: Lazy } = await import("./CouponInsightLazy");
    render(<Lazy couponId="cp1" />);
    expect((await screen.findByRole("status")).textContent).toBe(
      "Loading coupon insight…",
    );
  });

  it("given a chunk that fails to load > says so, with a reload", async () => {
    vi.doMock("./CouponInsightPage", () => {
      throw new Error("Failed to fetch dynamically imported module");
    });
    const { default: Lazy } = await import("./CouponInsightLazy");
    const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      render(<Lazy couponId="cp1" />);
      const alert = await screen.findByRole("alert");
      expect(alert.textContent).toMatch(
        /Could not load the coupon insight page\. Reload to try again\./,
      );
      expect(screen.getByRole("button", { name: "Reload" })).toBeTruthy();
    } finally {
      quiet.mockRestore();
    }
  });

  it("given a part that throws inside the boundary (the app's lazy load) > the same words", async () => {
    const { ChunkFailure } = await import("./CouponInsightLazy");
    function Broken(): never {
      throw new Error("Loading chunk 123 failed");
    }
    const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      render(
        <ChunkFailure>
          <Broken />
        </ChunkFailure>,
      );
      expect(screen.getByRole("alert").textContent).toMatch(
        /Could not load the coupon insight page\. Reload to try again\./,
      );
    } finally {
      quiet.mockRestore();
    }
  });

  it("given the page throws once loaded (the app's lazy load throws to the boundary) > the default export says so, with a reload", async () => {
    // The app router's `next/dynamic` throws a failed chunk to the nearest
    // boundary instead of handing it to `loading`: only the default export's
    // `<ChunkFailure>` can catch it (#7483 review round 3).
    vi.doMock("./CouponInsightPage", () => ({
      default: function Broken(): never {
        throw new Error("Loading chunk 123 failed");
      },
    }));
    const { default: Lazy } = await import("./CouponInsightLazy");
    const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      render(<Lazy couponId="cp1" />);
      const alert = await screen.findByRole("alert");
      expect(alert.textContent).toMatch(
        /Could not load the coupon insight page\. Reload to try again\./,
      );
      expect(screen.getByRole("button", { name: "Reload" })).toBeTruthy();
    } finally {
      quiet.mockRestore();
    }
  });

  it("given the chunk loads > draws the page with its coupon id", async () => {
    vi.doMock("./CouponInsightPage", () => ({
      default: ({ couponId }: { couponId: string }) => (
        <h1>Coupon insight {couponId}</h1>
      ),
    }));
    const { default: Lazy } = await import("./CouponInsightLazy");
    render(<Lazy couponId="cp9" />);
    expect(
      await screen.findByRole("heading", { name: "Coupon insight cp9" }),
    ).toBeTruthy();
  });
});
