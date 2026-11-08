// @vitest-environment happy-dom
/**
 * One reading of "a phone window" for the frame (#5707 review round 1 L6):
 * under Tailwind's `sm`, 640px. The top bar and the account menu used to keep
 * a copy each, with opposite answers when `matchMedia` is missing; each caller
 * now names its own answer for that case.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

import { PHONE_QUERY, isPhoneWindow } from "./phoneWindow";

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("isPhoneWindow", () => {
  it("given matchMedia > then it asks for a window under 640px, the bar's one-row width", () => {
    expect(PHONE_QUERY).toBe("(max-width: 639px)");
    const asked: string[] = [];
    vi.stubGlobal("matchMedia", (query: string) => {
      asked.push(query);
      return { matches: true };
    });
    expect(isPhoneWindow(false)).toBe(true);
    expect(asked).toEqual([PHONE_QUERY]);
  });

  it.each([true, false])(
    "given matchMedia that says not a phone > then false, whatever the fallback (%s)",
    (fallback) => {
      vi.stubGlobal("matchMedia", () => ({ matches: false }));
      expect(isPhoneWindow(fallback)).toBe(false);
    },
  );

  it.each([true, false])(
    "given no matchMedia > then the caller's own fallback (%s)",
    (fallback) => {
      vi.stubGlobal("matchMedia", undefined);
      expect(isPhoneWindow(fallback)).toBe(fallback);
    },
  );
});
