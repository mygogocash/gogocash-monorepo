// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import PageTransition from "./PageTransition";

vi.mock("next/navigation", () => ({ usePathname: () => "/brands" }));

afterEach(() => {
  cleanup();
  vi.unstubAllEnvs();
});

const wrapper = (variant?: "slide" | "fade") =>
  render(
    <PageTransition variant={variant}>
      <p>Brands</p>
    </PageTransition>,
  ).container.firstElementChild as HTMLElement;

const css = readFileSync(resolve(process.cwd(), "src/app/globals.css"), "utf8");

/** The body of the first rule whose selector list is exactly `selector`. */
function ruleBody(source: string, selector: string): string {
  const at = source.indexOf(`${selector} {`);
  expect(at, `${selector} is in globals.css`).toBeGreaterThan(-1);
  return source.slice(at, source.indexOf("}", at));
}

describe("PageTransition", () => {
  it("with motion-extras off > keeps the classic entrance, untouched", () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "frame");
    expect(wrapper().className).toBe("page-transition-enter");
    cleanup();
    expect(wrapper("fade").className).toBe("page-transition-enter-fade");
  });

  it("with motion-extras on > a page arrives on the kit's classes", () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "frame,motion-extras");
    expect(wrapper().className).toBe("page-transition-enter-kit");
    cleanup();
    expect(wrapper("fade").className).toBe("page-transition-enter-fade-kit");
  });

  it("the kit classes run on the glide tokens, never their own numbers", () => {
    for (const selector of [
      ".page-transition-enter-kit",
      ".page-transition-enter-fade-kit",
    ]) {
      const body = ruleBody(css, selector);
      expect(body).toContain("var(--duration-ggc-glide)");
      expect(body).toContain("var(--easing-ggc-glide)");
    }
  });

  it("under reduced motion the kit classes only fade, for the micro duration", () => {
    const at = css.indexOf(
      ".page-transition-enter-kit,\n  .page-transition-enter-fade-kit {",
    );
    expect(at).toBeGreaterThan(-1);
    const media = css.lastIndexOf(
      "@media (prefers-reduced-motion: reduce)",
      at,
    );
    // The rule sits directly inside the reduced-motion block.
    expect(css.slice(media, at)).not.toContain("}");
    const body = css.slice(at, css.indexOf("}", at));
    expect(body).toContain("animation-name: page-enter-fade");
    expect(body).toContain("var(--duration-ggc-micro)");
    expect(body).toContain("linear");
  });
});
