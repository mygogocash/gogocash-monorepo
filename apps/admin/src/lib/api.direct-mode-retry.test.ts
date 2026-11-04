// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { rewardKeyReleased } from "./rewardGrantCommand";

/**
 * #5475: in direct mode (dormant today, hard-disabled in adminDirectApi.ts), a
 * request that gets a 401 refreshes the access token and is sent once more.
 * When that retry is sent and fails, the caller must see what the RETRY got,
 * never the first 401: a first send releases its Idempotency-Key on a 401
 * (`rewardKeyReleased`), so reporting the stale 401 after a retry that may
 * have reached the server could let the next Give pay twice.
 */

const axiosMock = vi.hoisted(() => ({
  request: vi.fn(),
  isAxiosError: vi.fn(
    (error: unknown) =>
      Boolean(error) &&
      typeof error === "object" &&
      (error as { isAxiosError?: boolean }).isAxiosError === true,
  ),
}));
const session = vi.hoisted(() => ({
  withAccessToken: vi.fn(),
  refreshAccessToken: vi.fn(),
}));
const redirect = vi.hoisted(() => ({
  shouldRedirectToSignInOn401: vi.fn((_input: { status: number }) => false),
}));

vi.mock("axios", () => ({
  default: Object.assign(axiosMock.request, {
    isAxiosError: axiosMock.isAxiosError,
  }),
}));
vi.mock("@/lib/adminDirectApi", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/adminDirectApi")>()),
  isAdminDirectApiEnabled: () => true,
}));
vi.mock("@/lib/adminSession", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/adminSession")>()),
  withAccessToken: session.withAccessToken,
  refreshAccessToken: session.refreshAccessToken,
}));
vi.mock("@/lib/axios/sessionRedirect", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/axios/sessionRedirect")>()),
  shouldRedirectToSignInOn401: redirect.shouldRedirectToSignInOn401,
}));

const KEY = "admin-reward:018f30f2-6bea-7b7e-8df7-1a2b3c4d5e6f";
const BODY = {
  reward_type: "Manual quest grant",
  reward_amount: 75,
  reward_currency: "THB",
  user: "+66812345678",
};

function httpError(status: number, data: Record<string, unknown> = {}) {
  return { isAxiosError: true, response: { status, data } };
}
/** A retry that never got an answer: offline, a timeout, a dropped socket. */
const NO_ANSWER = { isAxiosError: true, request: {} };

async function give() {
  const { apiClient } = await import("./api");
  return apiClient.createConversionReward(BODY, KEY, "admin-1");
}

async function failureOf(run: () => Promise<unknown>) {
  try {
    await run();
  } catch (error) {
    return error as { status?: number; code?: string };
  }
  throw new Error("expected the call to fail");
}

describe("apiClient direct mode: a request retried after a 401 reports the retry's outcome (#5475)", () => {
  beforeEach(() => {
    vi.resetModules();
    process.env.NEXT_PUBLIC_API_URL = "https://api.gogocash.co";
    session.withAccessToken.mockResolvedValue({
      Authorization: "Bearer expired",
    });
    session.refreshAccessToken.mockResolvedValue("renewed");
  });

  afterEach(() => {
    delete process.env.NEXT_PUBLIC_API_URL;
    vi.clearAllMocks();
  });

  it("a retry that gets no answer fails as unknown (status 0), so the key is kept, never the first 401", async () => {
    axiosMock.request
      .mockRejectedValueOnce(httpError(401))
      .mockRejectedValueOnce(NO_ANSWER);

    const failure = await failureOf(give);

    expect(axiosMock.request).toHaveBeenCalledTimes(2);
    expect(failure.status).toBe(0);
    expect(rewardKeyReleased(failure, false)).toBe(false);
  });

  it("the retry carries the same Idempotency-Key and the renewed token", async () => {
    axiosMock.request
      .mockRejectedValueOnce(httpError(401))
      .mockRejectedValueOnce(NO_ANSWER);

    await failureOf(give);

    const retry = axiosMock.request.mock.calls[1]![0] as {
      method: string;
      headers: Record<string, string>;
    };
    expect(retry.method).toBe("POST");
    expect(retry.headers["Idempotency-Key"]).toBe(KEY);
    expect(retry.headers.Authorization).toBe("Bearer renewed");
  });

  it("a retry the server refuses reports that refusal in its own words and status", async () => {
    axiosMock.request
      .mockRejectedValueOnce(httpError(401))
      .mockRejectedValueOnce(
        httpError(409, {
          message: "This reward is already being given.",
          code: "IDEMPOTENCY_IN_PROGRESS",
        }),
      );

    const failure = await failureOf(give);

    expect(failure.status).toBe(409);
    expect(failure.code).toBe("IDEMPOTENCY_IN_PROGRESS");
    expect((failure as unknown as Error).message).toBe(
      "This reward is already being given.",
    );
    expect(rewardKeyReleased(failure, false)).toBe(false);
  });

  it("a retry refused 401 again is still a 401: the refreshed session was refused before the route read the key", async () => {
    axiosMock.request
      .mockRejectedValueOnce(httpError(401))
      .mockRejectedValueOnce(httpError(401));

    const failure = await failureOf(give);

    expect(failure.status).toBe(401);
  });

  it("when the refresh gives no token, nothing is resent and the first 401 stands", async () => {
    session.refreshAccessToken.mockResolvedValue(null);
    axiosMock.request.mockRejectedValueOnce(httpError(401));

    const failure = await failureOf(give);

    expect(axiosMock.request).toHaveBeenCalledTimes(1);
    expect(failure.status).toBe(401);
  });

  // Review round 1 (Low): the remaining paths through the catch block.
  it("when the refresh itself throws, nothing is resent and the first 401 stands", async () => {
    session.refreshAccessToken.mockRejectedValue(new Error("lock failed"));
    axiosMock.request.mockRejectedValueOnce(httpError(401));

    const failure = await failureOf(give);

    expect(axiosMock.request).toHaveBeenCalledTimes(1);
    expect(failure.status).toBe(401);
  });

  it("a retry that throws something that is not an axios error fails as unknown, so the key is kept", async () => {
    axiosMock.request
      .mockRejectedValueOnce(httpError(401))
      .mockRejectedValueOnce(new TypeError("Failed to fetch"));

    const failure = await failureOf(give);

    expect(failure.status).toBe(0);
    expect(rewardKeyReleased(failure, false)).toBe(false);
  });

  it("the sign-in redirect is judged on the retry's answer, never on the stale 401", async () => {
    axiosMock.request
      .mockRejectedValueOnce(httpError(401))
      .mockRejectedValueOnce(
        httpError(409, { code: "IDEMPOTENCY_IN_PROGRESS" }),
      );

    await failureOf(give);

    const statuses = redirect.shouldRedirectToSignInOn401.mock.calls.map(
      (call) => call[0].status,
    );
    expect(statuses).toEqual([409]);

    redirect.shouldRedirectToSignInOn401.mockClear();
    axiosMock.request
      .mockRejectedValueOnce(httpError(401))
      .mockRejectedValueOnce(NO_ANSWER);
    await failureOf(give);
    // No answer: no response to judge, so no redirect is asked for.
    expect(redirect.shouldRedirectToSignInOn401).not.toHaveBeenCalled();
  });

  it("a GET retried after a 401 still returns the retry's data", async () => {
    axiosMock.request
      .mockRejectedValueOnce(httpError(401))
      .mockResolvedValueOnce({ data: { ok: true } });
    const { apiClient } = await import("./api");

    const request = (
      apiClient as unknown as {
        request: (endpoint: string, options?: RequestInit) => Promise<unknown>;
      }
    ).request.bind(apiClient);

    await expect(request("/admin/ping", { method: "GET" })).resolves.toEqual({
      ok: true,
    });
    expect(axiosMock.request).toHaveBeenCalledTimes(2);
  });
});
