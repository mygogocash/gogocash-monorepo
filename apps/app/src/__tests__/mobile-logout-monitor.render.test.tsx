import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const clearMobileAppSession = vi.hoisted(() => vi.fn(async () => true));
const trackLogout = vi.hoisted(() => vi.fn());
const routerReplace = vi.hoisted(() => vi.fn());
const queryClear = vi.hoisted(() => vi.fn());
const resetObservabilityIdentity = vi.hoisted(() => vi.fn());
const captureHandledException = vi.hoisted(() => vi.fn());
const toastShow = vi.hoisted(() => vi.fn());
const hapticsMoment = vi.hoisted(() => vi.fn(async (_kind: string) => {}));

vi.mock("expo-router", () => ({
  useRouter: () => ({ replace: routerReplace }),
}));
vi.mock("@tanstack/react-query", () => ({
  useQueryClient: () => ({ clear: queryClear }),
}));
// summarizeTeardownCauses moved into this module (#1444) so all three teardown
// report sites share one flattener. Spread the real module rather than stubbing
// it: the "names the failing providers" assertion below is only worth anything
// if it exercises the actual flattening, not a duplicate written to satisfy it.
vi.mock("@mobile/auth/session", async (importActual) => ({
  ...(await importActual<typeof import("@mobile/auth/session")>()),
  clearMobileAppSession,
  didClearAuthoritativeMobileSession: (error: unknown) =>
    Boolean(
      error &&
        typeof error === "object" &&
        "sessionCleared" in error &&
        error.sessionCleared,
    ),
}));
vi.mock("@mobile/analytics/events", () => ({
  trackLogout,
}));
// The hook names its moment through the real policy table (playHaptic); only
// the engine under it is mocked.
vi.mock("@mobile/lib/haptics", () => ({
  haptics: { moment: hapticsMoment },
}));
vi.mock("@mobile/observability/client", () => ({
  captureHandledException,
  resetObservabilityIdentity,
}));
vi.mock("@mobile/hooks/useToast", () => ({
  useToast: () => ({ show: toastShow }),
}));
vi.mock("@mobile/i18n/useCopy", () => ({
  useCopy: () => (copy: string) => copy,
}));

import { useMobileLogout } from "@mobile/auth/useMobileLogout";

describe("useMobileLogout (render)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("logout > delegates the native GoGoTrack monitor teardown to clearMobileAppSession (F5b DRY funnel)", async () => {
    // F5b — the monitor teardown lives inside clearMobileAppSession so the
    // profile-menu logout link (which calls clearMobileAppSession directly,
    // never through this hook) is also protected. This hook only needs to
    // call the funnel; it must NOT duplicate the teardown itself.
    const { result } = renderHook(() => useMobileLogout());

    await act(async () => {
      await result.current.logout();
    });

    expect(trackLogout).toHaveBeenCalledWith(null, { trigger: "user" });
    expect(clearMobileAppSession).toHaveBeenCalledTimes(1);
    expect(clearMobileAppSession.mock.invocationCallOrder[0]).toBeLessThan(
      trackLogout.mock.invocationCallOrder[0],
    );
    // Signing out is silent by policy (owner, 2026-10-24): leaving is not good news.
    expect(hapticsMoment).not.toHaveBeenCalled();
  });

  it("conditional logout > given a newer token owns the session > leaves that account and UI intact", async () => {
    clearMobileAppSession.mockResolvedValueOnce(false);
    const { result } = renderHook(() => useMobileLogout());

    await act(async () => {
      await result.current.logout({ expectedAccessToken: "backend-user-a" });
    });

    expect(clearMobileAppSession).toHaveBeenCalledWith({
      expectedAccessToken: "backend-user-a",
    });
    expect(queryClear).not.toHaveBeenCalled();
    expect(resetObservabilityIdentity).not.toHaveBeenCalled();
    expect(routerReplace).not.toHaveBeenCalled();
    expect(trackLogout).not.toHaveBeenCalled();
  });

  it("logout > given authoritative session clear fails > then stays put and shows a recoverable error", async () => {
    const failure = new Error("secure store unavailable");
    clearMobileAppSession.mockRejectedValueOnce(failure);
    const { result } = renderHook(() => useMobileLogout());

    await act(async () => {
      await result.current.logout();
    });

    expect(result.current.pending).toBe(false);
    expect(routerReplace).not.toHaveBeenCalled();
    expect(queryClear).not.toHaveBeenCalled();
    expect(resetObservabilityIdentity).not.toHaveBeenCalled();
    expect(trackLogout).not.toHaveBeenCalled();
    expect(hapticsMoment).not.toHaveBeenCalled();
    expect(captureHandledException).toHaveBeenCalledWith(failure, {
      feature: "auth-logout",
      step: "session-clear",
    });
    expect(toastShow).toHaveBeenCalledWith(
      "Could not complete your request. Please try again.",
    );
  });

  it("logout > given token cleared but provider cleanup fails > then leaves protected UI without success telemetry", async () => {
    const failure = Object.assign(
      new AggregateError([], "provider cleanup incomplete"),
      { sessionCleared: true },
    );
    clearMobileAppSession.mockRejectedValueOnce(failure);
    const { result } = renderHook(() => useMobileLogout());

    await act(async () => {
      await result.current.logout();
    });

    expect(routerReplace).toHaveBeenCalledWith("/login");
    expect(queryClear).toHaveBeenCalledTimes(1);
    expect(resetObservabilityIdentity).toHaveBeenCalledTimes(1);
    expect(trackLogout).not.toHaveBeenCalled();
    expect(hapticsMoment).not.toHaveBeenCalled();
    expect(captureHandledException).toHaveBeenCalledWith(failure, {
      feature: "auth-logout",
      step: "session-clear",
    });
    expect(toastShow).toHaveBeenCalledWith(
      "Could not complete your request. Please try again.",
    );
  });

  // clearMobileAppSession tears down four providers (Firebase sign-out, the
  // Firebase id-token cache, the GoGoTrack monitor, LINE/LIFF) and reports
  // failures as an AggregateError. Neither Sentry nor PostHog serialises
  // AggregateError.errors, so production only ever saw the generic parent
  // message — four candidate providers and no way to tell which one broke.
  // Flatten the causes into the telemetry context so it is diagnosable.
  it("logout > given provider cleanup fails > then telemetry names the failing providers", async () => {
    const failure = Object.assign(
      new AggregateError(
        [
          Object.assign(new Error("liff logout timed out"), {
            name: "LineTeardownError",
          }),
          new TypeError("gototrackDetector is not a function"),
        ],
        "provider cleanup incomplete",
      ),
      { sessionCleared: true },
    );
    clearMobileAppSession.mockRejectedValueOnce(failure);
    const { result } = renderHook(() => useMobileLogout());

    await act(async () => {
      await result.current.logout();
    });

    expect(captureHandledException).toHaveBeenCalledWith(
      failure,
      expect.objectContaining({
        feature: "auth-logout",
        step: "session-clear",
        causes: [
          "LineTeardownError: liff logout timed out",
          "TypeError: gototrackDetector is not a function",
        ],
      }),
    );
  });
});
