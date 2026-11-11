// @vitest-environment happy-dom
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

/**
 * The REAL posthog-js (no stub) with the web app's own init options, for Core
 * Web Vitals.
 *
 * posthog-js starts its four web-vitals observers (LCP, CLS, FCP, INP) only when
 * `capture_performance.web_vitals` is true or the PostHog project's remote switch
 * says so, and the project's switch never reaches this test. So the observers
 * starting here is what the app's own `capture_performance: { web_vitals: true }`
 * buys. The web-vitals library itself is a lazy script; its callbacks are seeded
 * on `__PosthogExtensions__`, where posthog-js looks before it loads the script,
 * and the test then feeds each observer one metric.
 *
 * The page lands with sign-in codes in the query and the fragment. Every value
 * is a QX...QX marker, so one pattern finds any survivor.
 */
const TOKEN = "phc_test_web_vitals";
const LANDING =
  "/auth/callback?code=QXcodeQX&state=QXstateQX&keep=1#tgWebAppData=QXhashQX";
const SURVIVOR = /QX[a-z]+QX/;

type Metric = Record<string, unknown>;
type MetricName = "LCP" | "CLS" | "FCP" | "INP";
const observers: Partial<Record<MetricName, (metric: Metric) => void>> = {};

let posthog: typeof import("posthog-js").default;
let createPostHogClient: typeof import("@mobile/analytics/createPostHogClient.web").createPostHogClient;
const captured: Array<{ event: string; properties: Record<string, any> }> = [];

/** happy-dom under Node 25+ reports no window.localStorage; posthog-js needs one to keep consent. */
function installLocalStorage(): void {
  const store = new Map<string, string>();
  Object.defineProperty(window, "localStorage", {
    configurable: true,
    value: {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => {
        store.set(key, String(value));
      },
      removeItem: (key: string) => {
        store.delete(key);
      },
      clear: () => store.clear(),
      key: (index: number) => [...store.keys()][index] ?? null,
      get length() {
        return store.size;
      },
    },
  });
}

function observe(name: MetricName) {
  return (handler: (metric: Metric) => void): void => {
    observers[name] = handler;
  };
}

/** A metric the way the web-vitals library hands it over, entries and all. */
function metric(name: MetricName, extra: Metric = {}): Metric {
  return {
    name,
    value: name === "CLS" ? 0.02 : 900,
    rating: "good",
    delta: 12,
    id: `v6-1700000000000-${name}`,
    navigationType: "navigate",
    entries: [{}],
    ...extra,
  };
}

function reportAllFour(): void {
  const origin = window.location.origin;
  observers.LCP?.(
    metric("LCP", {
      value: 1850,
      navigationURL: `${origin}${LANDING}`,
      attribution: {
        url: "https://cdn.gogocash.co/brand.png?token=QXattrtokenQX&w=64#QXfragQX",
        target: "div#hero > img.logo",
        timeToFirstByte: 120,
        resourceLoadDelay: 8,
        resourceLoadDuration: 31,
        elementRenderDelay: 40,
      },
    }),
  );
  observers.INP?.(
    metric("INP", {
      value: 96,
      navigationURL: `${origin}${LANDING}`,
      attribution: {
        interactionTarget: "button#cta",
        interactionType: "pointer",
      },
    }),
  );
  observers.CLS?.(metric("CLS"));
  // The fourth allowed metric completes the buffer, and the event is captured.
  observers.FCP?.(metric("FCP", { value: 640 }));
}

beforeAll(async () => {
  installLocalStorage();
  // happy-dom reports navigator.webdriver as true, and posthog-js treats a
  // webdriver browser as a bot: capture() then returns before before_send runs.
  Object.defineProperty(window.navigator, "webdriver", {
    configurable: true,
    get: () => false,
  });
  window.history.replaceState(null, "", LANDING);
  // No network. posthog-js reads fetch and XMLHttpRequest once, at import.
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response("{}", { status: 200 })),
  );
  vi.stubGlobal("XMLHttpRequest", undefined);
  const happyDOM = (
    window as unknown as {
      happyDOM?: {
        settings: {
          disableJavaScriptFileLoading: boolean;
          disableCSSFileLoading: boolean;
        };
      };
    }
  ).happyDOM;
  if (happyDOM) {
    happyDOM.settings.disableJavaScriptFileLoading = true;
    happyDOM.settings.disableCSSFileLoading = true;
  }
  posthog = (await import("posthog-js")).default;
  // After the import, which sets up __PosthogExtensions__, and before init,
  // which starts the observers.
  const extensions = ((
    window as unknown as Record<string, unknown>
  ).__PosthogExtensions__ ??= {}) as Record<string, unknown>;
  const attributed = {
    onLCP: observe("LCP"),
    onCLS: observe("CLS"),
    onFCP: observe("FCP"),
    onINP: observe("INP"),
  };
  extensions.postHogWebVitalsCallbacksByFlavor = {
    "web-vitals-with-attribution": {
      ...attributed,
      withoutAttribution: attributed,
    },
  };
  ({ createPostHogClient } =
    await import("@mobile/analytics/createPostHogClient.web"));
  // The event queue and the 5 s flush wait on timers: frozen, nothing leaves.
  vi.useFakeTimers();
});

afterAll(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("posthog-js with the web app's options > Core Web Vitals", () => {
  it("PIN: starts no observer, and does not initialise posthog-js, before product_analytics consent", () => {
    createPostHogClient(
      { posthogKey: TOKEN },
      { analyticsConsentGranted: false },
    );

    expect(posthog.__loaded).toBeFalsy();
    expect(Object.keys(observers)).toEqual([]);
  });

  it("starts the LCP, CLS, FCP and INP observers once consent is granted", () => {
    createPostHogClient(
      { posthogKey: TOKEN },
      { analyticsConsentGranted: true },
    );

    expect(posthog.__loaded).toBe(true);
    expect(Object.keys(observers).sort()).toEqual(["CLS", "FCP", "INP", "LCP"]);
  });

  it("sends one $web_vitals event with all four metrics, and no sign-in code or fragment in any URL it carries", () => {
    const origin = window.location.origin;
    const off = posthog.on("eventCaptured", (event) => {
      captured.push(event as (typeof captured)[number]);
    });
    reportAllFour();
    off();

    const vitals = captured.filter((event) => event.event === "$web_vitals");
    expect(vitals).toHaveLength(1);
    const properties = vitals[0].properties;
    expect(properties.$web_vitals_LCP_value).toBe(1850);
    expect(properties.$web_vitals_INP_value).toBe(96);
    expect(properties.$web_vitals_CLS_value).toBe(0.02);
    expect(properties.$web_vitals_FCP_value).toBe(640);

    // The top-level URL, each metric's own copy, the navigation URL and the
    // LCP resource URL: the codes and the fragment are gone from all of them.
    expect(properties.$current_url).toBe(`${origin}/auth/callback?keep=1`);
    expect(properties.$web_vitals_LCP_event.$current_url).toBe(
      `${origin}/auth/callback?keep=1`,
    );
    expect(properties.$web_vitals_LCP_event.navigationURL).toBe(
      `${origin}/auth/callback?keep=1`,
    );
    expect(properties.$web_vitals_LCP_event.attribution.url).toBe(
      "https://cdn.gogocash.co/brand.png?w=64",
    );
    expect(properties.$web_vitals_INP_event.$current_url).toBe(
      `${origin}/auth/callback?keep=1`,
    );
    expect(properties.$web_vitals_CLS_event.$current_url).toBe(
      `${origin}/auth/callback?keep=1`,
    );
    expect(JSON.stringify(vitals[0])).not.toMatch(SURVIVOR);
    // The scrub is URL-shaped: an element selector with a # survives intact.
    expect(properties.$web_vitals_LCP_event.attribution.target).toBe(
      "div#hero > img.logo",
    );
  });

  it("sends no $web_vitals event after consent is withdrawn", () => {
    createPostHogClient(
      { posthogKey: TOKEN },
      { analyticsConsentGranted: false },
    );
    const before = captured.length;
    const off = posthog.on("eventCaptured", (event) => {
      captured.push(event as (typeof captured)[number]);
    });
    reportAllFour();
    off();

    expect(posthog.has_opted_in_capturing()).toBe(false);
    expect(captured.slice(before)).toEqual([]);
  });
});
