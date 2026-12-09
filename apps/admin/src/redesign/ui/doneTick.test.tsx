// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { TICK_POP } from "./interactiveMotion";
import Toast from "./Toast";
import ToastStack, { pushToast, type StackToast } from "./ToastStack";

afterEach(() => {
  cleanup();
  vi.unstubAllEnvs();
});

/** The green tick of the "it worked" message on the page. */
const tick = () =>
  document.body.querySelector<SVGElement>("svg.text-ggc-accent");

describe("the done tick (the owner's review, item C)", () => {
  it("with motion-extras off > the toast's tick is drawn still", () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "frame");
    render(<Toast message={{ title: "Saved" }} onClose={() => {}} />);
    expect(tick()?.getAttribute("class")).not.toContain(TICK_POP);
  });

  it("with motion-extras on > the toast's tick pops, and pops again for the next message", () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "frame,motion-extras");
    const { rerender } = render(
      <Toast message={{ title: "Saved" }} onClose={() => {}} />,
    );
    const first = tick();
    expect(first?.getAttribute("class")).toContain(TICK_POP);
    rerender(<Toast message={{ title: "Saved" }} onClose={() => {}} />);
    const second = tick();
    expect(second?.getAttribute("class")).toContain(TICK_POP);
    // A new node, so the animation plays again.
    expect(second).not.toBe(first);
  });

  it("with motion-extras on > a stacked info toast's tick pops; off, it does not", () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "frame,motion-extras");
    const toasts = [{ id: "a", tone: "info" as const, title: "Export ready" }];
    render(<ToastStack toasts={toasts} onDismiss={() => {}} />);
    expect(tick()?.getAttribute("class")).toContain(TICK_POP);
    cleanup();
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "frame");
    render(<ToastStack toasts={toasts} onDismiss={() => {}} />);
    expect(tick()?.getAttribute("class")).not.toContain(TICK_POP);
  });

  it("with motion-extras on > an info toast replaced under the same id pops its tick again", () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "frame,motion-extras");
    const first: StackToast[] = [
      { id: "a", tone: "info", title: "Export ready" },
    ];
    const { rerender } = render(
      <ToastStack toasts={first} onDismiss={() => {}} />,
    );
    const before = tick();
    expect(before?.getAttribute("class")).toContain(TICK_POP);
    const again = pushToast(first, {
      id: "a",
      tone: "info",
      title: "Second export ready",
    });
    rerender(<ToastStack toasts={again} onDismiss={() => {}} />);
    const after = tick();
    expect(after?.getAttribute("class")).toContain(TICK_POP);
    // A new node, so the animation plays again for the new message.
    expect(after).not.toBe(before);
  });

  it("pops on the kit's spring after the micro wait, and not at all under reduced motion", () => {
    const css = readFileSync(
      resolve(process.cwd(), "src/app/globals.css"),
      "utf8",
    );
    const frames = css.indexOf(`@keyframes ${TICK_POP} {`);
    expect(frames).toBeGreaterThan(-1);
    const fromAt = css.indexOf("from {", frames);
    const from = css.slice(fromAt, css.indexOf("}", fromAt));
    expect(from).toContain("opacity: 0");
    expect(from).toContain("scale(0.6)");
    const toAt = css.indexOf("to {", fromAt);
    const to = css.slice(toAt, css.indexOf("}", toAt));
    expect(to).toContain("opacity: 1");
    expect(to).toContain("transform: none");
    const at = css.indexOf(`.${TICK_POP} {`);
    const rule = css.slice(at, css.indexOf("}", at));
    expect(rule).toContain(`animation: ${TICK_POP} `);
    expect(rule).toContain("var(--duration-ggc-medium)");
    expect(rule).toContain("var(--easing-ggc-spring)");
    expect(rule).toContain("var(--duration-ggc-micro)");
    const reduced = css.indexOf(`.${TICK_POP} {`, at + 1);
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
