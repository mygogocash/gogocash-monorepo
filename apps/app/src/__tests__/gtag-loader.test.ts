import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  ensureGtagLoaded,
  isGtagLoaded,
  _resetGtagLoaderForTesting,
} from "@mobile/analytics/destinations/gtagLoader";

type FakeScript = {
  async: boolean;
  src: string;
  setAttribute: (name: string, value: string) => void;
  getAttribute: (name: string) => string | null;
};

describe("ensureGtagLoaded", () => {
  const appended: FakeScript[] = [];
  let windowStub: {
    dataLayer?: unknown[];
    gtag?: (...args: unknown[]) => void;
  };

  beforeEach(() => {
    _resetGtagLoaderForTesting();
    appended.length = 0;
    windowStub = { dataLayer: undefined, gtag: undefined };

    const createElement = vi.fn((_tag: string) => {
      const attrs: Record<string, string> = {};
      const script: FakeScript = {
        async: false,
        src: "",
        setAttribute: (name, value) => {
          attrs[name] = value;
          if (name === "src") script.src = value;
        },
        getAttribute: (name) => attrs[name] ?? null,
      };
      return script;
    });

    vi.stubGlobal("window", windowStub);
    vi.stubGlobal("document", {
      createElement,
      querySelector: () => null,
      head: {
        appendChild: (node: FakeScript) => {
          appended.push(node);
          return node;
        },
      },
    });
  });

  afterEach(() => {
    _resetGtagLoaderForTesting();
    vi.unstubAllGlobals();
  });

  it("given empty measurement id > then does not inject a script", () => {
    expect(ensureGtagLoaded("")).toBe(false);
    expect(ensureGtagLoaded("   ")).toBe(false);
    expect(appended).toHaveLength(0);
    expect(isGtagLoaded()).toBe(false);
  });

  it("given a measurement id > then injects gtag.js once and configs the property", () => {
    const ok = ensureGtagLoaded("G-TESTPROP");
    expect(ok).toBe(true);
    expect(isGtagLoaded()).toBe(true);
    expect(appended).toHaveLength(1);
    expect(appended[0]?.src).toBe(
      "https://www.googletagmanager.com/gtag/js?id=G-TESTPROP",
    );
    expect(appended[0]?.async).toBe(true);
    expect(typeof windowStub.gtag).toBe("function");
    expect(Array.isArray(windowStub.dataLayer)).toBe(true);

    expect(ensureGtagLoaded("G-TESTPROP")).toBe(true);
    expect(appended).toHaveLength(1);
  });
});
