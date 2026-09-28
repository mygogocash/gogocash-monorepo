import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type RejectionTrackingOptions = {
  allRejections?: boolean;
  onUnhandled?: (id: number, rejection: unknown) => void;
  onHandled?: (id: number) => void;
};

/**
 * React Native's own dev tracker (a LogBox warning). Release builds install
 * none, which the "release build" case models by returning undefined.
 */
const rnDefaults = vi.hoisted(() => ({
  current: undefined as RejectionTrackingOptions | undefined,
}));

vi.mock("@mobile/observability/rejectionTrackingDefaults", () => ({
  getDefaultRejectionTrackingOptions: () => rnDefaults.current,
}));

const globals = globalThis as { HermesInternal?: unknown };
const savedHermesInternal = globals.HermesInternal;

/** A minimal Hermes whose rejection tracker records the options it is given. */
function installHermes() {
  const enablePromiseRejectionTracker =
    vi.fn<(options: RejectionTrackingOptions) => void>();
  globals.HermesInternal = {
    hasPromise: () => true,
    enablePromiseRejectionTracker,
  };
  return {
    enablePromiseRejectionTracker,
    options(): RejectionTrackingOptions {
      const options = enablePromiseRejectionTracker.mock.calls.at(-1)?.[0];
      if (!options) {
        throw new Error("rejection tracker was not enabled");
      }
      return options;
    },
  };
}

function devDefaults() {
  const defaults = {
    allRejections: true,
    onUnhandled: vi.fn<(id: number, rejection: unknown) => void>(),
    onHandled: vi.fn<(id: number) => void>(),
  };
  rnDefaults.current = defaults;
  return defaults;
}

/** Fresh module instances per test: the tracker installs once per app run. */
async function loadObservability() {
  const client = await import("@mobile/observability/client");
  const adapters = await import("@mobile/analytics/adapters");
  return { ...client, ...adapters };
}

describe("observability unhandled promise rejections", () => {
  beforeEach(() => {
    vi.resetModules();
    rnDefaults.current = undefined;
  });

  afterEach(() => {
    if (savedHermesInternal === undefined) {
      delete globals.HermesInternal;
    } else {
      globals.HermesInternal = savedHermesInternal;
    }
  });

  it("given an unhandled rejection on Hermes > then PostHog captures it redacted and React Native's dev warning still runs", async () => {
    const hermes = installHermes();
    const defaults = devDefaults();
    const { initObservability, registerAnalyticsAdapter } =
      await loadObservability();
    const captureException = vi.fn();
    registerAnalyticsAdapter({ name: "PH", track: vi.fn(), captureException });

    initObservability();
    const options = hermes.options();
    // Without allRejections, Hermes only tracks ReferenceError/TypeError/RangeError.
    expect(options.allRejections).toBe(true);

    const rejection = new Error("wallet load failed for somchai@example.com");
    options.onUnhandled?.(7, rejection);

    expect(captureException).toHaveBeenCalledTimes(1);
    const [captured, properties] = captureException.mock.calls[0] ?? [];
    expect((captured as Error).message).toBe("wallet load failed for [Filtered]");
    expect(properties).toMatchObject({
      surface: "unhandled_rejection",
      route_group: "unhandled_rejection",
    });
    expect(defaults.onUnhandled).toHaveBeenCalledWith(7, rejection);

    options.onHandled?.(7);
    expect(defaults.onHandled).toHaveBeenCalledWith(7);
  });

  it("given a non-Error rejection > then it is captured as an Error", async () => {
    const hermes = installHermes();
    const { initObservability, registerAnalyticsAdapter } =
      await loadObservability();
    const captureException = vi.fn();
    registerAnalyticsAdapter({ name: "PH", track: vi.fn(), captureException });

    initObservability();
    hermes.options().onUnhandled?.(1, "offline");

    const [captured] = captureException.mock.calls[0] ?? [];
    expect(captured).toBeInstanceOf(Error);
    expect((captured as Error).message).toBe("offline");
  });

  it("given the PostHog adapter throws > then React Native's dev warning still runs", async () => {
    const hermes = installHermes();
    const defaults = devDefaults();
    const { initObservability, registerAnalyticsAdapter } =
      await loadObservability();
    registerAnalyticsAdapter({
      name: "PH",
      track: vi.fn(),
      captureException: () => {
        throw new Error("sdk exploded");
      },
    });

    initObservability();
    const rejection = new Error("boom");

    expect(() => hermes.options().onUnhandled?.(2, rejection)).not.toThrow();
    expect(defaults.onUnhandled).toHaveBeenCalledWith(2, rejection);
  });

  it("given no analytics consent (no PostHog adapter) > then nothing is captured and the dev warning still runs", async () => {
    const hermes = installHermes();
    const defaults = devDefaults();
    const { initObservability } = await loadObservability();

    initObservability();
    const rejection = new Error("no consent");
    hermes.options().onUnhandled?.(3, rejection);

    expect(defaults.onUnhandled).toHaveBeenCalledWith(3, rejection);
  });

  it("given a release build (no React Native dev tracker) > then rejections are still captured", async () => {
    const hermes = installHermes();
    const { initObservability, registerAnalyticsAdapter } =
      await loadObservability();
    const captureException = vi.fn();
    registerAnalyticsAdapter({ name: "PH", track: vi.fn(), captureException });

    initObservability();
    hermes.options().onUnhandled?.(4, new Error("release"));
    hermes.options().onHandled?.(4);

    expect(captureException).toHaveBeenCalledTimes(1);
  });

  it("given observability starts twice > then the tracker is enabled once", async () => {
    const hermes = installHermes();
    const { initObservability } = await loadObservability();

    initObservability();
    initObservability();

    expect(hermes.enablePromiseRejectionTracker).toHaveBeenCalledTimes(1);
  });

  it("given web (no HermesInternal) > then observability starts without a rejection tracker", async () => {
    delete globals.HermesInternal;
    const { initObservability } = await loadObservability();

    expect(() => initObservability()).not.toThrow();
    expect(globals.HermesInternal).toBeUndefined();
  });
});
