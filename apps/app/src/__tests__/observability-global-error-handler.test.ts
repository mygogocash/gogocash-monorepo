import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type Handler = (error: unknown, isFatal?: boolean) => void;

const globals = globalThis as { ErrorUtils?: unknown };
const savedErrorUtils = globals.ErrorUtils;

/** A minimal React Native `ErrorUtils` whose default handler is a spy. */
function installErrorUtils() {
  const base = vi.fn<Handler>();
  let current: Handler | null = base;
  globals.ErrorUtils = {
    getGlobalHandler: () => current,
    setGlobalHandler: (next: Handler) => {
      current = next;
    },
  };
  return {
    base,
    raise(error: unknown, isFatal: boolean) {
      current?.(error, isFatal);
    },
  };
}

/**
 * Fresh module instances per test: the reporter installs once per app run, so
 * each case needs its own copy of the observability client and adapter map.
 */
async function loadObservability() {
  const client = await import("@mobile/observability/client");
  const adapters = await import("@mobile/analytics/adapters");
  return { ...client, ...adapters };
}

describe("observability global error handler", () => {
  beforeEach(() => {
    vi.resetModules();
  });

  afterEach(() => {
    if (savedErrorUtils === undefined) {
      delete globals.ErrorUtils;
    } else {
      globals.ErrorUtils = savedErrorUtils;
    }
  });

  it("given a fatal uncaught error > then PostHog captures it once and the previous handler still runs", async () => {
    const errors = installErrorUtils();
    const { initObservability, registerAnalyticsAdapter } =
      await loadObservability();
    const captureException = vi.fn();
    registerAnalyticsAdapter({ name: "PH", track: vi.fn(), captureException });

    initObservability();
    const error = new Error("render failed for somchai@example.com");
    errors.raise(error, true);

    expect(captureException).toHaveBeenCalledTimes(1);
    const [captured, properties] = captureException.mock.calls[0] ?? [];
    expect((captured as Error).message).toBe("render failed for [Filtered]");
    expect(properties).toMatchObject({
      surface: "global_error_handler",
      route_group: "global_error_handler",
      is_fatal: true,
    });
    expect(errors.base).toHaveBeenCalledTimes(1);
    expect(errors.base).toHaveBeenCalledWith(error, true);
  });

  it("given an error raised while reporting > then it is passed on but not reported again", async () => {
    const errors = installErrorUtils();
    const { initObservability, registerAnalyticsAdapter } =
      await loadObservability();
    const inner = new Error("inner");
    const captureException = vi.fn(() => {
      errors.raise(inner, false);
    });
    registerAnalyticsAdapter({ name: "PH", track: vi.fn(), captureException });

    initObservability();
    const outer = new Error("outer");
    errors.raise(outer, false);

    expect(captureException).toHaveBeenCalledTimes(1);
    expect(errors.base.mock.calls).toEqual([
      [inner, false],
      [outer, false],
    ]);
  });

  it("given observability starts twice > then each uncaught error is reported once", async () => {
    const errors = installErrorUtils();
    const { initObservability, registerAnalyticsAdapter } =
      await loadObservability();
    const captureException = vi.fn();
    registerAnalyticsAdapter({ name: "PH", track: vi.fn(), captureException });

    initObservability();
    initObservability();
    errors.raise(new Error("once"), false);

    expect(captureException).toHaveBeenCalledTimes(1);
    expect(errors.base).toHaveBeenCalledTimes(1);
  });

  it("given no analytics consent (no PostHog adapter) > then nothing is captured and the previous handler still runs", async () => {
    const errors = installErrorUtils();
    const { initObservability } = await loadObservability();

    initObservability();
    const error = new Error("no consent");
    errors.raise(error, true);

    expect(errors.base).toHaveBeenCalledWith(error, true);
  });

  it("given web (no ErrorUtils) > then observability starts without a global handler", async () => {
    delete globals.ErrorUtils;
    const { initObservability } = await loadObservability();

    expect(() => initObservability()).not.toThrow();
    expect(globals.ErrorUtils).toBeUndefined();
  });
});
