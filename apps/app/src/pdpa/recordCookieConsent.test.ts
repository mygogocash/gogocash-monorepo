import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  RECORD_COOKIE_CONSENT_TIMEOUT_MS,
  recordCookieConsent,
} from "./api";

/*
 * The PDPA audit POST behind the native consent alert, the web banner and the
 * Privacy Center. Its answer decides whether a consent choice counts (F13), so
 * it must always answer: React Native's Android networking has no default
 * timeout, and a POST that never settles used to leave the alert in "saving"
 * for the whole session with the member's choice silently in limbo.
 */

const payload = {
  consentId: "install-1",
  method: "IN_APP_ONBOARDING",
  purposes: [{ purposeCode: "ANALYTICS_TRACKING", granted: true }],
  policyVersion: 1,
};

const fetchMock = vi.fn();

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("recordCookieConsent", () => {
  it("a confirmed write answers true and cancels its timer", async () => {
    fetchMock.mockResolvedValue(new Response("{}", { status: 201 }));

    await expect(recordCookieConsent("https://api.test/", payload)).resolves.toBe(true);
    expect(fetchMock).toHaveBeenCalledWith(
      "https://api.test/pdpa/consent",
      expect.objectContaining({
        method: "POST",
        headers: { "Content-Type": "application/json" },
        signal: expect.any(AbortSignal),
      }),
    );
    expect(vi.getTimerCount()).toBe(0);
  });

  it("a server refusal or a transport error answers false", async () => {
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 503 }));
    await expect(recordCookieConsent("https://api.test", payload)).resolves.toBe(false);

    fetchMock.mockRejectedValueOnce(new TypeError("Network request failed"));
    await expect(recordCookieConsent("https://api.test", payload)).resolves.toBe(false);
  });

  it("a POST that never answers is aborted and reported as not persisted after the timeout", async () => {
    let signal: AbortSignal | undefined;
    fetchMock.mockImplementation(
      (_url: string, init: RequestInit) =>
        new Promise((_resolve, reject) => {
          signal = init.signal ?? undefined;
          signal?.addEventListener("abort", () =>
            reject(new DOMException("Aborted", "AbortError")),
          );
        }),
    );

    let settled: boolean | undefined;
    void recordCookieConsent("https://api.test", payload).then((value) => {
      settled = value;
    });

    await vi.advanceTimersByTimeAsync(RECORD_COOKIE_CONSENT_TIMEOUT_MS - 1);
    expect(settled).toBeUndefined();
    expect(signal?.aborted).toBe(false);

    await vi.advanceTimersByTimeAsync(1);
    expect(settled).toBe(false);
    expect(signal?.aborted).toBe(true);
  });

  it("a transport that ignores the abort still answers false at the timeout", async () => {
    fetchMock.mockImplementation(() => new Promise(() => undefined));

    const result = recordCookieConsent("https://api.test", payload, { timeoutMs: 50 });
    await vi.advanceTimersByTimeAsync(50);
    await expect(result).resolves.toBe(false);
  });

  it("the bound is short enough for a member waiting on a closed alert", () => {
    expect(RECORD_COOKIE_CONSENT_TIMEOUT_MS).toBeGreaterThanOrEqual(5_000);
    expect(RECORD_COOKIE_CONSENT_TIMEOUT_MS).toBeLessThanOrEqual(15_000);
  });

  it("no API base never sends", async () => {
    await expect(recordCookieConsent("", payload)).resolves.toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
