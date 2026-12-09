// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { act, cleanup, render } from "@testing-library/react";
import { StrictMode, useInsertionEffect } from "react";
import { renderToString } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { RISE_CLASS, resetRiseOnce, riseDelayMs } from "./riseOnce";
import SummaryFrames from "./SummaryFrames";

beforeEach(() => {
  window.history.replaceState(null, "", "/missing");
  resetRiseOnce();
});

afterEach(() => {
  cleanup();
  vi.unstubAllEnvs();
});

const totals = [
  { label: "Open claims", value: "32", unit: "claims" },
  { label: "Closed", value: "18", unit: "claims" },
];
const types = Array.from({ length: 7 }, (_, i) => ({
  key: `t${i}`,
  label: `Type ${i}`,
  color: "blue" as const,
  value: "1",
  unit: "claim",
  title: `Show type ${i}`,
  pressedTitle: "Show all",
}));

function frames(container: HTMLElement): HTMLElement[] {
  return [
    ...container.querySelectorAll<HTMLElement>("[class*='rounded-ggc-2xl']"),
  ];
}

/** Next moves the URL in an insertion effect, after the new page renders. */
function MoveUrl({ to }: { to: string }) {
  useInsertionEffect(() => {
    window.history.replaceState(null, "", to);
  }, [to]);
  return null;
}

/** Navigate to `to`: the page renders while the URL still shows the last one. */
const visit = (to: string) =>
  render(
    <>
      <MoveUrl to={to} />
      <SummaryFrames totals={totals} />
    </>,
  ).container;

const draw = () =>
  render(<SummaryFrames totals={totals} types={types} onToggle={() => {}} />)
    .container;

describe("summary frames rise in once", () => {
  it("with motion-extras off > no frame moves", () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "frame");
    for (const frame of frames(draw())) {
      expect(frame.className).not.toContain(RISE_CLASS);
      expect(frame.style.animationDelay).toBe("");
    }
  });

  it("with motion-extras on > the frames rise in a wave capped at 6 steps", () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "frame,motion-extras");
    const all = frames(draw());
    expect(all).toHaveLength(9);
    expect(all.every((f) => f.className.includes(RISE_CLASS))).toBe(true);
    expect(all.map((f) => f.style.animationDelay)).toEqual([
      "0ms",
      "30ms",
      "60ms",
      "90ms",
      "120ms",
      "150ms",
      "150ms",
      "150ms",
      "150ms",
    ]);
  });

  it("with motion-extras on > frames that answer an action (still) never rise", () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "frame,motion-extras");
    const all = frames(
      render(
        <SummaryFrames
          totals={totals}
          types={types}
          onToggle={() => {}}
          still
        />,
      ).container,
    );
    expect(all).toHaveLength(9);
    for (const frame of all) {
      expect(frame.className).not.toContain(RISE_CLASS);
      expect(frame.style.animationDelay).toBe("");
    }
  });

  it("plays once per page in a visit: back on the page, the frames stay still", () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "frame,motion-extras");
    expect(frames(draw())[0].className).toContain(RISE_CLASS);
    cleanup();
    expect(frames(draw())[0].className).not.toContain(RISE_CLASS);
    cleanup();
    window.history.replaceState(null, "", "/withdraw");
    expect(frames(draw())[0].className).toContain(RISE_CLASS);
  });

  it("back on a page through one without frames, the frames stay still", () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "frame,motion-extras");
    expect(frames(visit("/fee"))[0].className).toContain(RISE_CLASS);
    cleanup();
    // The roles page draws no frames, so it never counts as played.
    window.history.replaceState(null, "", "/roles");
    expect(frames(visit("/fee"))[0].className).not.toContain(RISE_CLASS);
  });

  it("a first visit rises even when the page before it already played", () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "frame,motion-extras");
    expect(frames(visit("/fee"))[0].className).toContain(RISE_CLASS);
    cleanup();
    expect(frames(visit("/withdraw"))[0].className).toContain(RISE_CLASS);
  });

  it("still rises under Strict Mode, which runs the effects twice on mount", () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "frame,motion-extras");
    const { container } = render(
      <StrictMode>
        <SummaryFrames totals={totals} />
      </StrictMode>,
    );
    expect(frames(container).map((f) => f.style.animationDelay)).toEqual([
      "0ms",
      "30ms",
    ]);
  });

  it("two groups on one page rise as one wave, the second after the first", () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "frame,motion-extras");
    const { container } = render(
      <>
        <SummaryFrames totals={totals} />
        <SummaryFrames totals={totals} />
      </>,
    );
    expect(frames(container).map((f) => f.style.animationDelay)).toEqual([
      "0ms",
      "30ms",
      "60ms",
      "90ms",
    ]);
  });

  it("frames already drawn by the server stay still as the page hydrates", async () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "frame,motion-extras");
    const ui = <SummaryFrames totals={totals} />;
    const host = document.createElement("div");
    host.innerHTML = renderToString(ui);
    document.body.appendChild(host);
    await act(async () => {
      render(ui, { container: host, hydrate: true });
    });
    for (const frame of frames(host)) {
      expect(frame.className).not.toContain(RISE_CLASS);
    }
    cleanup();
    host.remove();
    // The page counts as shown: back on it, the frames stay still too.
    expect(frames(draw())[0].className).not.toContain(RISE_CLASS);
  });

  it("caps the wait so a long row never keeps anyone waiting", () => {
    expect(riseDelayMs(0)).toBe(0);
    expect(riseDelayMs(5)).toBe(150);
    expect(riseDelayMs(40)).toBe(150);
  });

  it("draws on the glide tokens, and not at all under reduced motion", () => {
    const css = readFileSync(
      resolve(process.cwd(), "src/app/globals.css"),
      "utf8",
    );
    const at = css.indexOf(".ggc-rise-in {");
    expect(css.slice(at, css.indexOf("}", at))).toContain(
      "var(--duration-ggc-glide) var(--easing-ggc-glide)",
    );
    const reduced = css.indexOf(".ggc-rise-in {", at + 1);
    const media = css.lastIndexOf(
      "@media (prefers-reduced-motion: reduce)",
      reduced,
    );
    expect(css.slice(media, reduced)).not.toContain("}");
    expect(css.slice(reduced, css.indexOf("}", reduced))).toContain(
      "animation: none",
    );
  });
});
