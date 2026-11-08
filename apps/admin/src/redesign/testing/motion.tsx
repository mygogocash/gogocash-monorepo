import { screen, waitFor } from "@testing-library/react";
import { hasReducedMotionListener } from "motion/react";
import { expect, vi } from "vitest";

import { useKitMotion } from "../ui/MotionRoot";

/**
 * Test helpers for the kit's motion (#5709 M2). The kit moves only once
 * MotionRoot has loaded motion's features, which it does lazily, so a test
 * renders this probe inside the root and waits for it before it opens
 * anything.
 */
export function MotionReadyProbe() {
  const { ready } = useKitMotion();
  return (
    <span data-testid="motion-ready" hidden>
      {ready ? "ready" : "loading"}
    </span>
  );
}

/** Waits until the probe says the kit's motion has loaded. */
export async function waitForMotion() {
  await waitFor(() =>
    expect(screen.getByTestId("motion-ready").textContent).toBe("ready"),
  );
}

/**
 * The window's media, stubbed: a phone (`wide: false`) or a window from 768px,
 * with or without reduced motion asked for. motion reads its reduced-motion
 * setting once per page, so this has it read again. Restore with
 * `vi.restoreAllMocks()`.
 */
export function stubMedia({ wide = true, reduced = false } = {}) {
  hasReducedMotionListener.current = false;
  return vi.spyOn(window, "matchMedia").mockImplementation(
    (query: string) =>
      ({
        matches: query.includes("prefers-reduced-motion")
          ? reduced
          : query.includes("min-width: 768px")
            ? wide
            : false,
        media: query,
        onchange: null,
        addEventListener: () => {},
        removeEventListener: () => {},
        addListener: () => {},
        removeListener: () => {},
        dispatchEvent: () => false,
      }) as unknown as MediaQueryList,
  );
}
