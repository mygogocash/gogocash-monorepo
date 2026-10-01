import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  registerAnalyticsAdapter,
  unregisterAnalyticsAdapter,
} from "@mobile/analytics/adapters";
import { ApiError } from "@mobile/api/client";
import {
  classifyClientError,
  isExpectedClientException,
} from "@mobile/observability/exceptionIdentity";
import {
  decideExceptionEmit,
  EXCEPTION_DEDUPE_WINDOW_MS,
  EXCEPTION_KEY_CAPACITY,
  EXCEPTION_PER_KEY_SESSION_CAP,
  exceptionIdentityKey,
  resetExceptionTelemetryBudgetForTests,
} from "@mobile/observability/exceptionTelemetryBudget";

/**
 * The exception path had no budget, so one member stuck in a retry loop could
 * emit unbounded `$exception` occurrences. These lock the two properties that
 * make damping safe: an unseen failure is never starved, and nothing is ever
 * dropped without the next emit accounting for it.
 */
describe("exception telemetry budget", () => {
  beforeEach(() => {
    resetExceptionTelemetryBudgetForTests();
  });

  it("given a first occurrence > then always emits", () => {
    expect(decideExceptionEmit({ key: "a", nowMs: 1_000 })).toEqual({
      emit: true,
      suppressedCount: 0,
    });
  });

  it("given a repeat inside the window > then suppresses and reports the count on the next emit", () => {
    decideExceptionEmit({ key: "a", nowMs: 1_000 });

    expect(decideExceptionEmit({ key: "a", nowMs: 2_000 })).toEqual({
      emit: false,
    });
    expect(decideExceptionEmit({ key: "a", nowMs: 3_000 })).toEqual({
      emit: false,
    });

    expect(
      decideExceptionEmit({ key: "a", nowMs: 1_000 + EXCEPTION_DEDUPE_WINDOW_MS }),
    ).toEqual({ emit: true, suppressedCount: 2 });
  });

  it("given one key at its cap > then an unseen key still emits", () => {
    // The load-bearing isolation property: a catalog loader stuck in a refresh
    // loop must not spend the budget a first-ever withdraw defect needs.
    let now = 0;
    for (let i = 0; i < EXCEPTION_PER_KEY_SESSION_CAP + 5; i += 1) {
      now += EXCEPTION_DEDUPE_WINDOW_MS;
      decideExceptionEmit({ key: "noisy-loop", nowMs: now });
    }

    expect(decideExceptionEmit({ key: "noisy-loop", nowMs: now + 1e6 })).toEqual({
      emit: false,
    });
    expect(decideExceptionEmit({ key: "withdraw-defect", nowMs: now })).toEqual({
      emit: true,
      suppressedCount: 0,
    });
  });

  it("given the per-key cap > then it stays above the blast-radius alert threshold", () => {
    // The alert manifest fires `error_blast_radius_occurrences` at >= 10/day.
    // If the cap ever drops below that, damping would silence the alert.
    expect(EXCEPTION_PER_KEY_SESSION_CAP).toBeGreaterThan(10);
  });

  it("given the key map is full > then an unseen key still emits (fails open)", () => {
    for (let i = 0; i < EXCEPTION_KEY_CAPACITY; i += 1) {
      decideExceptionEmit({ key: `key-${i}`, nowMs: 1_000 });
    }

    expect(decideExceptionEmit({ key: "overflow", nowMs: 1_000 })).toEqual({
      emit: true,
      suppressedCount: 0,
    });
  });

  it("given unsafe context tokens > then they are dropped rather than interpolated", () => {
    const error = new Error("boom");
    error.name = "ApiError";

    const key = exceptionIdentityKey(
      error,
      {
        $exception_fingerprint: "has spaces and 'quotes'",
        feature: "9leading-digit",
        step: "send",
        code: "NETWORK_ERROR",
        status: 0,
      },
      "withdraw",
    );

    expect(key).not.toContain("has spaces");
    expect(key).not.toContain("9leading-digit");
    expect(key).toBe("ApiError||send|withdraw|0|NETWORK_ERROR|");
  });

  it("given an unsafe scope > then it is dropped from the key", () => {
    const key = exceptionIdentityKey(new Error("boom"), {
      scope: "checkout for somchai@example.com",
    });

    expect(key).not.toContain("somchai");
    expect(key).toBe("Error||||||");
  });

  it("given two different failures > then each keeps its own budget", () => {
    decideExceptionEmit({ key: "a", nowMs: 1_000 });

    expect(decideExceptionEmit({ key: "b", nowMs: 1_000 })).toEqual({
      emit: true,
      suppressedCount: 0,
    });
  });
});

describe("captureHandledException > damping on the PostHog exception sink", () => {
  beforeEach(() => {
    resetExceptionTelemetryBudgetForTests();
    vi.clearAllMocks();
  });

  afterEach(() => {
    unregisterAnalyticsAdapter("PH");
    vi.restoreAllMocks();
  });

  it("given a repeating failure > then PostHog gets one and the next emit accounts for every suppressed duplicate", async () => {
    // The safety property the whole change rests on: damping must never make a
    // failure invisible. PostHog is the only exception sink, so a suppressed
    // duplicate is recorded nowhere else; the budget counts it and the next
    // emit for the same key carries that count.
    const captureException = vi.fn();
    const { captureHandledException } = await import(
      "@mobile/observability/client"
    );

    registerAnalyticsAdapter({
      name: "PH",
      track: vi.fn(),
      captureException,
    });

    let nowMs = 1_000_000;
    vi.spyOn(Date, "now").mockImplementation(() => nowMs);
    const failure = new ApiError("Network request failed", 0, "NETWORK_ERROR");

    for (let i = 0; i < 5; i += 1) {
      captureHandledException(failure, { feature: "catalog", step: "load" });
    }

    expect(captureException).toHaveBeenCalledTimes(1);
    expect(captureException.mock.calls[0]?.[1]).not.toHaveProperty(
      "suppressed_count",
    );

    nowMs += EXCEPTION_DEDUPE_WINDOW_MS;
    captureHandledException(failure, { feature: "catalog", step: "load" });

    expect(captureException).toHaveBeenCalledTimes(2);
    expect(captureException.mock.calls[1]?.[1]).toMatchObject({
      suppressed_count: 4,
    });
  });

  it("given two distinct failures > then neither hides the other", async () => {
    const captureException = vi.fn();
    const { captureHandledException } = await import(
      "@mobile/observability/client"
    );

    registerAnalyticsAdapter({
      name: "PH",
      track: vi.fn(),
      captureException,
    });

    captureHandledException(new ApiError("a", 0, "NETWORK_ERROR"), {
      feature: "catalog",
      step: "load",
    });
    captureHandledException(new ApiError("b", 500), {
      feature: "withdraw",
      step: "submit",
    });

    expect(captureException).toHaveBeenCalledTimes(2);
  });

  it("given two failures that differ only by scope > then both emit", async () => {
    // Call sites such as CustomerCatalogScreens pass only `{ scope }` with a
    // generic Error. Without the scope in the key, a checkout failure would
    // damp an unrelated banner failure for the rest of the window.
    const captureException = vi.fn();
    const { captureHandledException } = await import(
      "@mobile/observability/client"
    );

    registerAnalyticsAdapter({
      name: "PH",
      track: vi.fn(),
      captureException,
    });

    captureHandledException(new Error("checkout failed"), {
      scope: "commerce.checkout.open",
    });
    captureHandledException(new Error("banner failed"), {
      scope: "commerce.banner.open",
    });

    expect(captureException).toHaveBeenCalledTimes(2);
    expect(captureException.mock.calls.map((call) => call[1]?.scope)).toEqual([
      "commerce.checkout.open",
      "commerce.banner.open",
    ]);
  });
});

describe("classifyClientError", () => {
  it("separates the causes that previously shared one PostHog issue", () => {
    expect(classifyClientError(new ApiError("x", 0, "NETWORK_ERROR"))).toBe(
      "network",
    );
    expect(classifyClientError(new ApiError("x", 401))).toBe("unauthorized");
    expect(classifyClientError(new ApiError("x", 403))).toBe("forbidden");
    expect(classifyClientError(new ApiError("x", 428))).toBe("client");
    expect(classifyClientError(new ApiError("x", 429))).toBe("rate_limited");
    expect(classifyClientError(new ApiError("x", 504))).toBe("timeout");
    expect(classifyClientError(new ApiError("x", 0, "SESSION_CHANGED"))).toBe(
      "session",
    );
  });

  it("keeps the status on server classes so a 500 and a 503 stay separate incidents", () => {
    expect(classifyClientError(new ApiError("x", 500))).toBe("server:500");
    expect(classifyClientError(new ApiError("x", 503))).toBe("server:503");
  });

  it("given a non-ApiError > then it is unknown rather than guessed", () => {
    expect(classifyClientError(new Error("boom"))).toBe("unknown");
    expect(classifyClientError(undefined)).toBe("unknown");
  });

  it("given a locked-device keychain rejection > then it is its own class, not unknown", () => {
    expect(
      classifyClientError(
        new Error("KeyChainException: User interaction is not allowed"),
      ),
    ).toBe("keychain_unavailable");
  });

  // #3041 — a maintenance refusal is a planned window, not a 503 incident.
  it("given a maintenance refusal > then it is its own class, whatever 5xx carried it", () => {
    expect(
      classifyClientError(new ApiError("x", 503, "MAINTENANCE", 120)),
    ).toBe("maintenance");
    expect(
      classifyClientError(new ApiError("x", 504, "MAINTENANCE", 120)),
    ).toBe("maintenance");
  });

  it("given the maintenance code outside 5xx > then it is not the maintenance contract", () => {
    expect(classifyClientError(new ApiError("x", 400, "MAINTENANCE"))).toBe(
      "client",
    );
  });
});

describe("isExpectedClientException", () => {
  it("treats transport and session classes as expected", () => {
    expect(
      isExpectedClientException(new ApiError("x", 0, "NETWORK_ERROR")),
    ).toBe(true);
    expect(isExpectedClientException(new ApiError("x", 401))).toBe(true);
    expect(
      isExpectedClientException(new ApiError("x", 0, "SESSION_CHANGED")),
    ).toBe(true);
    expect(isExpectedClientException(new ApiError("x", 504))).toBe(true);
  });

  // #3041 — poll and loader sites (the legal gate, catalog loaders) see this
  // whenever a window refuses their request or the refresh behind it. One
  // issue per member who polled during a planned window has nothing to fix.
  it("treats a maintenance refusal as expected", () => {
    expect(
      isExpectedClientException(new ApiError("x", 503, "MAINTENANCE", 120)),
    ).toBe(true);
  });

  it("treats a locked-device keychain rejection as expected", () => {
    expect(
      isExpectedClientException(
        new Error("KeyChainException: User interaction is not allowed"),
      ),
    ).toBe(true);
  });

  it("keeps server and client defects on the exception path", () => {
    expect(isExpectedClientException(new ApiError("x", 503))).toBe(false);
    expect(isExpectedClientException(new ApiError("x", 403))).toBe(false);
    expect(isExpectedClientException(new ApiError("x", 429))).toBe(false);
    expect(isExpectedClientException(new Error("boom"))).toBe(false);
    // A keychain fault that is NOT the locked-device case is a real defect and
    // stays independently tracked.
    expect(
      isExpectedClientException(new Error("KeyChainException: item corrupt")),
    ).toBe(false);
  });
});
