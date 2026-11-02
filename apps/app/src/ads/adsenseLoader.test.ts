import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  ADSENSE_CLIENT_ID,
  ADSENSE_IDLE_CAP_MS,
  ADSENSE_SCRIPT_SRC,
  injectAdSenseScript,
  loadAdSenseAfterLaunch,
  shouldLoadAdSense,
  type AdSenseHost,
} from "./adsenseLoader";

const mobileRoot = join(dirname(fileURLToPath(import.meta.url)), "../..");

type FakeScript = { async?: boolean; crossOrigin?: string; src?: string };

function fakeHost(options: { readyState: DocumentReadyState; idle: boolean }) {
  const appended: FakeScript[] = [];
  const loadListeners = new Set<() => void>();
  const idleCallbacks = new Map<number, () => void>();
  let nextIdle = 1;
  const host: AdSenseHost = {
    addEventListener: (_type, listener) => void loadListeners.add(listener),
    cancelIdleCallback: (handle) => void idleCallbacks.delete(handle),
    clearTimeout: (handle) => clearTimeout(handle),
    document: {
      createElement: () => ({}) as unknown as HTMLScriptElement,
      head: {
        appendChild: (node: FakeScript) => {
          appended.push(node);
          return node;
        },
      } as unknown as HTMLHeadElement,
      querySelector: ((selector: string) =>
        appended.find((script) => selector === `script[src="${script.src}"]`) ??
        null) as Document["querySelector"],
      readyState: options.readyState,
    },
    removeEventListener: (_type, listener) => void loadListeners.delete(listener),
    setTimeout: (run, ms) => setTimeout(run, ms),
    ...(options.idle
      ? {
          requestIdleCallback: (run: () => void) => {
            const handle = nextIdle++;
            idleCallbacks.set(handle, run);
            return handle;
          },
        }
      : {}),
  };
  return {
    appended,
    fireLoad: () => [...loadListeners].forEach((listener) => listener()),
    host,
    runIdle: () => {
      const pending = [...idleCallbacks.values()];
      idleCallbacks.clear();
      pending.forEach((run) => run());
    },
  };
}

describe("AdSense loader", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("injectAdSenseScript > given a page without it > then it adds one async anonymous script, once", () => {
    const { appended, host } = fakeHost({ readyState: "complete", idle: true });
    expect(injectAdSenseScript(host.document)).toBe(true);
    expect(injectAdSenseScript(host.document)).toBe(false);
    expect(appended).toEqual([
      { async: true, crossOrigin: "anonymous", src: ADSENSE_SCRIPT_SRC },
    ]);
  });

  it("loadAdSenseAfterLaunch > given the page still loading > then nothing starts until load, then idle", () => {
    const page = fakeHost({ readyState: "interactive", idle: true });
    loadAdSenseAfterLaunch(page.host);
    page.runIdle();
    expect(page.appended).toHaveLength(0);
    page.fireLoad();
    expect(page.appended).toHaveLength(0);
    page.runIdle();
    expect(page.appended.map((script) => script.src)).toEqual([ADSENSE_SCRIPT_SRC]);
  });

  it("loadAdSenseAfterLaunch > given a main thread that never idles > then the cap starts it anyway", () => {
    const page = fakeHost({ readyState: "complete", idle: true });
    loadAdSenseAfterLaunch(page.host);
    vi.advanceTimersByTime(ADSENSE_IDLE_CAP_MS - 1);
    expect(page.appended).toHaveLength(0);
    vi.advanceTimersByTime(1);
    expect(page.appended).toHaveLength(1);
    page.runIdle();
    expect(page.appended).toHaveLength(1);
  });

  it("loadAdSenseAfterLaunch > given no idle callback (Safari) > then it starts on the next task", () => {
    const page = fakeHost({ readyState: "complete", idle: false });
    loadAdSenseAfterLaunch(page.host);
    expect(page.appended).toHaveLength(0);
    vi.advanceTimersByTime(0);
    expect(page.appended).toHaveLength(1);
  });

  it("loadAdSenseAfterLaunch > given a cancel before the start > then nothing is injected", () => {
    const loading = fakeHost({ readyState: "loading", idle: true });
    loadAdSenseAfterLaunch(loading.host)();
    loading.fireLoad();
    loading.runIdle();
    vi.advanceTimersByTime(ADSENSE_IDLE_CAP_MS);
    expect(loading.appended).toHaveLength(0);

    const idle = fakeHost({ readyState: "complete", idle: true });
    loadAdSenseAfterLaunch(idle.host)();
    idle.runIdle();
    vi.advanceTimersByTime(ADSENSE_IDLE_CAP_MS);
    expect(idle.appended).toHaveLength(0);
  });

  it("index.html > given first load > then it verifies the publisher without loading the script", () => {
    const html = readFileSync(join(mobileRoot, "public/index.html"), "utf8");
    expect(html).not.toContain("adsbygoogle.js");
    expect(html).toContain(
      `<meta name="google-adsense-account" content="${ADSENSE_CLIENT_ID}" />`,
    );
    const adsTxt = readFileSync(join(mobileRoot, "public/ads.txt"), "utf8");
    expect(adsTxt).toContain(`google.com, ${ADSENSE_CLIENT_ID.replace(/^ca-/, "")}, DIRECT`);
  });

  it("AppProviders > given marketing consent on web once the app is ready > then it starts the loader (#5106)", () => {
    const providers = readFileSync(join(mobileRoot, "src/providers/AppProviders.tsx"), "utf8");
    expect(providers).toMatch(
      /if \(\s*!shouldLoadAdSense\(\{\s*platformOS: Platform\.OS,\s*appReady,\s*marketingConsent: consent\.marketing_analytics,\s*\}\)\s*\)\s*return;\s*return loadAdSenseAfterLaunch\(window\);\s*\}, \[appReady, consent\.marketing_analytics\]\);/,
    );
    // The old ungated start must be gone, and the gated effect is the only start.
    expect(providers).not.toMatch(/if \(Platform\.OS !== "web" \|\| !appReady\) return;\s*return loadAdSenseAfterLaunch/);
    expect(providers.match(/loadAdSenseAfterLaunch\(/g)).toHaveLength(1);
  });

  it.each([
    [{ platformOS: "web", appReady: true, marketingConsent: true }, true],
    [{ platformOS: "web", appReady: true, marketingConsent: false }, false],
    [{ platformOS: "web", appReady: false, marketingConsent: true }, false],
    [{ platformOS: "ios", appReady: true, marketingConsent: true }, false],
    [{ platformOS: "android", appReady: true, marketingConsent: true }, false],
  ])("shouldLoadAdSense > given %o > then %s (#5106)", (input, expected) => {
    expect(shouldLoadAdSense(input)).toBe(expected);
  });
});
