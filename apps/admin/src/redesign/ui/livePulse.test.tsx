// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import StatusPill, { LIVE_PULSE } from "./StatusPill";

afterEach(() => {
  cleanup();
  vi.unstubAllEnvs();
});

const ring = (container: HTMLElement) =>
  container.querySelector(`.${LIVE_PULSE}`);

describe("the Live pulse (the owner's review, item D)", () => {
  it("with motion-extras off > a Live pill is drawn exactly as before", () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "frame");
    const { container } = render(<StatusPill status="Live" />);
    expect(ring(container)).toBeNull();
    expect(container.querySelector('[aria-hidden="true"]')).toBeNull();
    expect(container.textContent).toBe("Live");
  });

  it.each(["Live", "Running", "Showing"] as const)(
    "with motion-extras on > %s gets a dot with a pulsing ring, hidden from screen readers",
    (status) => {
      vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "frame,motion-extras");
      const { container } = render(<StatusPill status={status} />);
      expect(ring(container)).not.toBeNull();
      expect(ring(container)?.closest('[aria-hidden="true"]')).not.toBeNull();
      expect(container.textContent).toBe(status);
    },
  );

  it.each(["Scheduled", "Paused", "Ended"] as const)(
    "with motion-extras on > %s does not pulse",
    (status) => {
      vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "frame,motion-extras");
      expect(ring(render(<StatusPill status={status} />).container)).toBeNull();
    },
  );

  it("with motion-extras on > a free-text pill never pulses, whatever its words", () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "frame,motion-extras");
    const { container } = render(<StatusPill label="Live" tone="positive" />);
    expect(ring(container)).toBeNull();
  });

  it("pulses on the app's 1.6 s ring, transform and opacity only, and is gone under reduced motion", () => {
    const css = readFileSync(
      resolve(process.cwd(), "src/app/globals.css"),
      "utf8",
    );
    const framesAt = css.indexOf(`@keyframes ${LIVE_PULSE} {`);
    expect(framesAt).toBeGreaterThan(-1);
    const frames = css.slice(framesAt, css.indexOf(`.${LIVE_PULSE} {`));
    expect(frames).toMatch(/from \{[^}]*opacity: 0\.55;[^}]*scale\(1\)/);
    expect(frames).toMatch(/to \{[^}]*opacity: 0;[^}]*scale\(2\.6\)/);
    expect(frames).not.toMatch(/width|height|top|left|margin|padding|shadow/);
    const at = css.indexOf(`.${LIVE_PULSE} {`);
    const rule = css.slice(at, css.indexOf("}", at));
    expect(rule).toContain(`animation: ${LIVE_PULSE} `);
    // 8 x the 200 ms small duration: the app's 1,600 ms ring, on a kit token.
    expect(rule).toContain("calc(var(--duration-ggc-small) * 8)");
    // Three rings, 4.8 s, then still: never motion on its own past 5 s
    // (WCAG 2.2.2), and the last ring stays gone.
    expect(rule).toContain(" 3 forwards");
    expect(rule).not.toContain("infinite");
    const reduced = css.indexOf(`.${LIVE_PULSE} {`, at + 1);
    const media = css.lastIndexOf(
      "@media (prefers-reduced-motion: reduce)",
      reduced,
    );
    expect(css.slice(media, reduced)).not.toContain("}");
    const body = css.slice(reduced, css.indexOf("}", reduced));
    expect(body).toContain("display: none");
    expect(body).toContain("animation: none");
  });
});
