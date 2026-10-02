import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ApiError } from "@mobile/api/client";
import { playIntegrityErrorMessages } from "@mobile/i18n/toastMessages";
import {
  getPlayIntegrityHeaders,
  isPlayIntegrityRefusal,
  maybeShowPlayIntegrityRemediation,
  playIntegrityChallengePost,
  playIntegrityErrorCopy,
  type PlayIntegrityChallengePost,
  type PlayIntegrityDeps,
} from "@mobile/withdraw/playIntegrity";
import type { WithdrawBaseClient } from "@mobile/withdraw/api";
import type {
  PlayIntegrityModule,
  PlayIntegrityTokenResult,
} from "../../modules/play-integrity";

// #2995: the real callers never pass updateChannel, so the default reader is
// what keeps a dApp Store APK off Play Integrity. It is mocked so a case can
// claim a channel; the default (undefined) keeps every other case in this file
// on today's behaviour.
const nativeChannel = vi.hoisted(() => ({
  current: undefined as string | undefined,
}));
vi.mock("@mobile/config/distributionChannel", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@mobile/config/distributionChannel")>();
  return { ...actual, readNativeUpdateChannel: () => nativeChannel.current };
});

// Obviously fake values. Real tokens and nonces never belong in fixtures.
const FAKE_NONCE = "FAKEnonceFAKEnonceFAKEnonceFAKEnonceFAKEnon";
const FAKE_TOKEN = "fake.integrity.token.for.tests";

type NativeFake = PlayIntegrityModule & {
  requestToken: ReturnType<typeof vi.fn>;
  showDialog: ReturnType<typeof vi.fn>;
};

function nativeReturning(...results: PlayIntegrityTokenResult[]): NativeFake {
  const requestToken = vi.fn();
  for (const result of results) {
    requestToken.mockResolvedValueOnce(result);
  }
  return {
    requestToken,
    showDialog: vi.fn(async () => 3),
  } as NativeFake;
}

function challengePost(
  response: unknown = { enabled: true, expires_at: "2026-09-26T00:05:00.000Z", nonce: FAKE_NONCE },
) {
  return vi.fn<PlayIntegrityChallengePost>(async () => response);
}

function androidDeps(
  native: PlayIntegrityModule | null,
  extra: Partial<PlayIntegrityDeps> = {},
): PlayIntegrityDeps & { reportFailure: ReturnType<typeof vi.fn> } {
  return {
    loadNativeModule: () => native,
    platformOS: "android",
    reportFailure: vi.fn(),
    retryDelayMs: 0,
    ...extra,
  } as PlayIntegrityDeps & { reportFailure: ReturnType<typeof vi.fn> };
}

function expectNoSecretsReported(reportFailure: ReturnType<typeof vi.fn>) {
  const serialized = JSON.stringify(
    reportFailure.mock.calls.map(([error, context]) => [
      (error as Error).message,
      context,
    ]),
  );
  expect(serialized).not.toContain(FAKE_NONCE);
  expect(serialized).not.toContain(FAKE_TOKEN);
}

describe("getPlayIntegrityHeaders", () => {
  it("off Android > sends no headers and never asks the API or the native bridge", async () => {
    const post = challengePost();
    const loadNativeModule = vi.fn(() => nativeReturning());

    for (const platformOS of ["web", "ios"]) {
      await expect(
        getPlayIntegrityHeaders(
          { action: "withdraw.bank_transfer", idempotencyKey: "idem-1", post },
          { loadNativeModule, platformOS, reportFailure: vi.fn() },
        ),
      ).resolves.toEqual({ headers: {} });
    }

    expect(post).not.toHaveBeenCalled();
    expect(loadNativeModule).not.toHaveBeenCalled();
  });

  it("binary without the bridge > sends no headers and skips the challenge", async () => {
    const post = challengePost();

    await expect(
      getPlayIntegrityHeaders(
        { action: "withdraw.method_create", post },
        androidDeps(null),
      ),
    ).resolves.toEqual({ headers: {} });
    expect(post).not.toHaveBeenCalled();
  });

  it("server mode off > the challenge answers enabled:false and no token is requested", async () => {
    const native = nativeReturning();
    const deps = androidDeps(native);

    await expect(
      getPlayIntegrityHeaders(
        { action: "withdraw.bank_transfer", idempotencyKey: "idem-1", post: challengePost({ enabled: false }) },
        deps,
      ),
    ).resolves.toEqual({ headers: {} });
    expect(native.requestToken).not.toHaveBeenCalled();
    expect(deps.reportFailure).not.toHaveBeenCalled();
  });

  it("binds the challenge to the action and Idempotency-Key, and omits the key when there is none", async () => {
    const post = challengePost({ enabled: false });
    const deps = androidDeps(nativeReturning());

    await getPlayIntegrityHeaders(
      { action: "withdraw.bank_transfer", idempotencyKey: "idem-123", post },
      deps,
    );
    await getPlayIntegrityHeaders({ action: "withdraw.payout_details", post }, deps);

    expect(post).toHaveBeenNthCalledWith(
      1,
      "/play-integrity/challenge",
      { action: "withdraw.bank_transfer", idempotency_key: "idem-123" },
      { signal: expect.any(AbortSignal) },
    );
    expect(post).toHaveBeenNthCalledWith(
      2,
      "/play-integrity/challenge",
      { action: "withdraw.payout_details" },
      { signal: expect.any(AbortSignal) },
    );
  });

  it("verified token > returns the token and nonce headers plus the dialog handle", async () => {
    const native = nativeReturning({ ok: true, token: FAKE_TOKEN, handle: "handle-1" });
    const deps = androidDeps(native);

    await expect(
      getPlayIntegrityHeaders(
        { action: "withdraw.bank_transfer", idempotencyKey: "idem-1", post: challengePost() },
        deps,
      ),
    ).resolves.toEqual({
      handle: "handle-1",
      headers: {
        "X-Play-Integrity-Nonce": FAKE_NONCE,
        "X-Play-Integrity-Token": FAKE_TOKEN,
      },
    });
    expect(native.requestToken).toHaveBeenCalledWith(FAKE_NONCE, null);
    expect(deps.reportFailure).not.toHaveBeenCalled();
  });

  it("forwards a digits-only cloud project number and drops anything else", async () => {
    const ok: PlayIntegrityTokenResult = { ok: true, token: FAKE_TOKEN, handle: "h" };
    const native = nativeReturning(ok, ok);
    const deps = androidDeps(native);

    await getPlayIntegrityHeaders(
      {
        action: "withdraw.method_update",
        post: challengePost({ cloud_project_number: "123456789012", enabled: true, nonce: FAKE_NONCE }),
      },
      deps,
    );
    await getPlayIntegrityHeaders(
      {
        action: "withdraw.method_update",
        post: challengePost({ cloud_project_number: "12-34", enabled: true, nonce: FAKE_NONCE }),
      },
      deps,
    );

    expect(native.requestToken).toHaveBeenNthCalledWith(1, FAKE_NONCE, "123456789012");
    expect(native.requestToken).toHaveBeenNthCalledWith(2, FAKE_NONCE, null);
  });

  it.each([-3, -12, -17, -100])(
    "retryable error %i > retries once with the same nonce",
    async (errorCode) => {
      const native = nativeReturning(
        { ok: false, errorCode, remediable: false, handle: "h-1" },
        { ok: true, token: FAKE_TOKEN, handle: "h-2" },
      );

      const result = await getPlayIntegrityHeaders(
        { action: "withdraw.bank_transfer", idempotencyKey: "idem-1", post: challengePost() },
        androidDeps(native),
      );

      expect(native.requestToken).toHaveBeenCalledTimes(2);
      expect(native.requestToken).toHaveBeenNthCalledWith(2, FAKE_NONCE, null);
      expect(result).toEqual({
        handle: "h-2",
        headers: {
          "X-Play-Integrity-Nonce": FAKE_NONCE,
          "X-Play-Integrity-Token": FAKE_TOKEN,
        },
      });
    },
  );

  it("TOO_MANY_REQUESTS (-8) > is not retried and is reported to the API as a numeric code", async () => {
    const native = nativeReturning({ ok: false, errorCode: -8, remediable: false, handle: "h-8" });
    const deps = androidDeps(native);

    await expect(
      getPlayIntegrityHeaders(
        { action: "withdraw.bank_transfer", idempotencyKey: "idem-1", post: challengePost() },
        deps,
      ),
    ).resolves.toEqual({
      handle: "h-8",
      headers: { "X-Play-Integrity-Error": "-8" },
      remediable: false,
    });
    expect(native.requestToken).toHaveBeenCalledTimes(1);
    expect(deps.reportFailure).toHaveBeenCalledWith(expect.any(Error), {
      $exception_fingerprint: "play_integrity:token",
      error_code: -8,
      stage: "token",
      surface: "playIntegrity",
    });
    expectNoSecretsReported(deps.reportFailure);
  });

  it("retryable error twice > gives up after one retry and sends the last code", async () => {
    const native = nativeReturning(
      { ok: false, errorCode: -3, remediable: false, handle: "h-1" },
      { ok: false, errorCode: -12, remediable: true, handle: "h-2" },
    );

    await expect(
      getPlayIntegrityHeaders(
        { action: "withdraw.bank_transfer", idempotencyKey: "idem-1", post: challengePost() },
        androidDeps(native),
      ),
    ).resolves.toEqual({
      handle: "h-2",
      headers: { "X-Play-Integrity-Error": "-12" },
      remediable: true,
    });
    expect(native.requestToken).toHaveBeenCalledTimes(2);
  });

  it("remediable device error > keeps the handle and the remediable flag for a later dialog", async () => {
    const native = nativeReturning({ ok: false, errorCode: -15, remediable: true, handle: "h-15" });

    await expect(
      getPlayIntegrityHeaders(
        { action: "withdraw.method_create", post: challengePost() },
        androidDeps(native),
      ),
    ).resolves.toEqual({
      handle: "h-15",
      headers: { "X-Play-Integrity-Error": "-15" },
      remediable: true,
    });
  });

  it("challenge failure > sends no headers, never throws, and logs only the HTTP status", async () => {
    const native = nativeReturning();
    const deps = androidDeps(native);
    const post = vi.fn<PlayIntegrityChallengePost>(async () => {
      throw new ApiError("Too many requests", 429, "RATE_LIMITED");
    });

    await expect(
      getPlayIntegrityHeaders(
        { action: "withdraw.bank_transfer", idempotencyKey: "idem-1", post },
        deps,
      ),
    ).resolves.toEqual({ headers: {} });
    expect(native.requestToken).not.toHaveBeenCalled();
    expect(deps.reportFailure).toHaveBeenCalledWith(expect.any(Error), {
      $exception_fingerprint: "play_integrity:challenge",
      stage: "challenge",
      status: 429,
      surface: "playIntegrity",
    });
  });

  it("challenge that never reached the API > stays quiet, because the money request reports its own transport failure", async () => {
    const deps = androidDeps(nativeReturning());
    const post = vi.fn<PlayIntegrityChallengePost>(async () => {
      throw new ApiError("Network request failed", 0, "NETWORK_ERROR");
    });

    await expect(
      getPlayIntegrityHeaders(
        { action: "withdraw.bank_transfer", idempotencyKey: "idem-1", post },
        deps,
      ),
    ).resolves.toEqual({ headers: {} });
    expect(deps.reportFailure).not.toHaveBeenCalled();
  });

  it("challenge that never answers > times out, aborts the request, and sends no headers", async () => {
    const native = nativeReturning();
    let seenSignal: AbortSignal | undefined;
    const post = vi.fn<PlayIntegrityChallengePost>((_path, _body, { signal }) => {
      seenSignal = signal;
      return new Promise<unknown>(() => {});
    });
    const deps = androidDeps(native, { challengeTimeoutMs: 5 });

    await expect(
      getPlayIntegrityHeaders({ action: "withdraw.bank_transfer", idempotencyKey: "idem-1", post }, deps),
    ).resolves.toEqual({ headers: {} });
    expect(seenSignal?.aborted).toBe(true);
    expect(native.requestToken).not.toHaveBeenCalled();
    expect(deps.reportFailure).toHaveBeenCalledWith(
      expect.any(Error),
      expect.objectContaining({ stage: "challenge_timeout" }),
    );
  });

  it("malformed challenge > never hands an unexpected nonce to the native bridge", async () => {
    const native = nativeReturning();

    for (const response of [
      { enabled: true },
      { enabled: true, nonce: "has spaces and is not base64url!!" },
      { enabled: true, nonce: "short" },
      { enabled: "true", nonce: FAKE_NONCE },
      null,
      "enabled",
    ]) {
      await expect(
        getPlayIntegrityHeaders(
          { action: "withdraw.bank_transfer", idempotencyKey: "idem-1", post: challengePost(response) },
          androidDeps(native),
        ),
      ).resolves.toEqual({ headers: {} });
    }
    expect(native.requestToken).not.toHaveBeenCalled();
  });

  it("native bridge throws or times out > sends no headers and never throws", async () => {
    const throwing = {
      requestToken: vi.fn(async () => {
        throw new Error("bridge exploded");
      }),
      showDialog: vi.fn(),
    } as unknown as PlayIntegrityModule;
    const hanging = {
      requestToken: vi.fn(() => new Promise<PlayIntegrityTokenResult>(() => {})),
      showDialog: vi.fn(),
    } as unknown as PlayIntegrityModule;
    const throwingDeps = androidDeps(throwing);
    const hangingDeps = androidDeps(hanging, { tokenTimeoutMs: 5 });

    await expect(
      getPlayIntegrityHeaders(
        { action: "withdraw.bank_transfer", idempotencyKey: "idem-1", post: challengePost() },
        throwingDeps,
      ),
    ).resolves.toEqual({ headers: {} });
    await expect(
      getPlayIntegrityHeaders(
        { action: "withdraw.bank_transfer", idempotencyKey: "idem-1", post: challengePost() },
        hangingDeps,
      ),
    ).resolves.toEqual({ headers: {} });
    expect(hangingDeps.reportFailure).toHaveBeenCalledWith(
      expect.any(Error),
      expect.objectContaining({ stage: "token_timeout" }),
    );
    expectNoSecretsReported(throwingDeps.reportFailure);
  });

  it("malformed native result > sends no headers", async () => {
    const native = {
      requestToken: vi.fn(async () => ({ ok: true, token: "", handle: "h" })),
      showDialog: vi.fn(),
    } as unknown as PlayIntegrityModule;

    await expect(
      getPlayIntegrityHeaders(
        { action: "withdraw.bank_transfer", idempotencyKey: "idem-1", post: challengePost() },
        androidDeps(native),
      ),
    ).resolves.toEqual({ headers: {} });
  });

  it("token too large for the API's header budget > is not attached", async () => {
    const native = nativeReturning({ ok: true, token: "x".repeat(12_001), handle: "h" });
    const deps = androidDeps(native);

    await expect(
      getPlayIntegrityHeaders(
        { action: "withdraw.bank_transfer", idempotencyKey: "idem-1", post: challengePost() },
        deps,
      ),
    ).resolves.toEqual({ headers: {} });
    expect(deps.reportFailure).toHaveBeenCalledWith(expect.any(Error), {
      $exception_fingerprint: "play_integrity:token_oversize",
      length: 12_001,
      stage: "token_oversize",
      surface: "playIntegrity",
    });
  });

  it("a throwing failure reporter > still never throws", async () => {
    const reportFailure = vi.fn(() => {
      throw new Error("telemetry down");
    });
    const deps = androidDeps(nativeReturning(), { reportFailure });

    await expect(
      getPlayIntegrityHeaders(
        {
          action: "withdraw.bank_transfer",
          idempotencyKey: "idem-1",
          post: vi.fn(async () => {
            throw new ApiError("Internal Server Error", 500);
          }),
        },
        deps,
      ),
    ).resolves.toEqual({ headers: {} });
    expect(reportFailure).toHaveBeenCalledOnce();
  });
});

// #2995: dApp Store builds are not distributed by Play, so Play Integrity can
// never verify them. They mint no nonce, load no bridge and show no Play
// dialog; the API sees a missing token, today's off/shadow behaviour.
describe("Play Integrity > dApp Store channels", () => {
  const DAPP_STORE = ["production-dappstore", "dappstore-devnet"] as const;

  it.each(DAPP_STORE)("%s > no challenge, no bridge, no diagnostics, no headers", async (updateChannel) => {
    const post = challengePost();
    const loadNativeModule = vi.fn(() =>
      nativeReturning({ ok: true, token: FAKE_TOKEN, handle: "handle-1" }),
    );
    const deps = androidDeps(null, { loadNativeModule, updateChannel });

    await expect(
      getPlayIntegrityHeaders({ action: "withdraw.create", post }, deps),
    ).resolves.toEqual({ headers: {} });
    expect(post).not.toHaveBeenCalled();
    expect(loadNativeModule).not.toHaveBeenCalled();
    expect(deps.reportFailure).not.toHaveBeenCalled();
  });

  it.each(DAPP_STORE)("%s > shows no remediation dialog, even for a remediable refusal", async (updateChannel) => {
    const native = nativeReturning();
    const loadNativeModule = vi.fn(() => native);
    const refusal = new ApiError(
      playIntegrityErrorMessages.deviceNotVerified,
      403,
      "PLAY_INTEGRITY_FAILED",
      undefined,
      undefined,
      { remediation: "GET_INTEGRITY" },
    );

    await expect(
      maybeShowPlayIntegrityRemediation(
        refusal,
        { handle: "handle-1", remediable: true },
        androidDeps(native, { loadNativeModule, updateChannel }),
      ),
    ).resolves.toBe(false);
    expect(loadNativeModule).not.toHaveBeenCalled();
    expect(native.showDialog).not.toHaveBeenCalled();
  });

  it.each(["production", undefined])("channel %s > still requests a token as before", async (updateChannel) => {
    const native = nativeReturning({ ok: true, token: FAKE_TOKEN, handle: "handle-1" });
    const post = challengePost();

    await expect(
      getPlayIntegrityHeaders(
        { action: "withdraw.create", post },
        androidDeps(native, { updateChannel }),
      ),
    ).resolves.toEqual({
      handle: "handle-1",
      headers: {
        "X-Play-Integrity-Nonce": FAKE_NONCE,
        "X-Play-Integrity-Token": FAKE_TOKEN,
      },
    });
    expect(post).toHaveBeenCalledOnce();
  });

  it.each(["production", undefined])("channel %s > still shows the remediation dialog", async (updateChannel) => {
    const native = nativeReturning();
    const refusal = new ApiError(
      playIntegrityErrorMessages.deviceNotVerified,
      403,
      "PLAY_INTEGRITY_FAILED",
      undefined,
      undefined,
      { remediation: "GET_INTEGRITY" },
    );

    await expect(
      maybeShowPlayIntegrityRemediation(
        refusal,
        { handle: "handle-1" },
        androidDeps(native, { updateChannel }),
      ),
    ).resolves.toBe(true);
    expect(native.showDialog).toHaveBeenCalledWith("handle-1", 4);
  });
});

// The production call sites (withdraw, payout methods, payout details) pass no
// updateChannel, so these cases leave it out and let the binary's channel decide.
describe("Play Integrity > default native channel reader", () => {
  const DAPP_STORE = ["production-dappstore", "dappstore-devnet"] as const;

  afterEach(() => {
    nativeChannel.current = undefined;
  });

  it.each(DAPP_STORE)("%s binary > no challenge, no bridge, no headers", async (channel) => {
    nativeChannel.current = channel;
    const post = challengePost();
    const loadNativeModule = vi.fn(() =>
      nativeReturning({ ok: true, token: FAKE_TOKEN, handle: "handle-1" }),
    );
    const deps = androidDeps(null, { loadNativeModule });
    expect("updateChannel" in deps).toBe(false);

    await expect(
      getPlayIntegrityHeaders({ action: "withdraw.create", post }, deps),
    ).resolves.toEqual({ headers: {} });
    expect(post).not.toHaveBeenCalled();
    expect(loadNativeModule).not.toHaveBeenCalled();
    expect(deps.reportFailure).not.toHaveBeenCalled();
  });

  it.each(DAPP_STORE)("%s binary > shows no remediation dialog", async (channel) => {
    nativeChannel.current = channel;
    const native = nativeReturning();
    const loadNativeModule = vi.fn(() => native);
    const refusal = new ApiError(
      playIntegrityErrorMessages.deviceNotVerified,
      403,
      "PLAY_INTEGRITY_FAILED",
      undefined,
      undefined,
      { remediation: "GET_INTEGRITY" },
    );

    await expect(
      maybeShowPlayIntegrityRemediation(
        refusal,
        { handle: "handle-1", remediable: true },
        androidDeps(native, { loadNativeModule }),
      ),
    ).resolves.toBe(false);
    expect(loadNativeModule).not.toHaveBeenCalled();
    expect(native.showDialog).not.toHaveBeenCalled();
  });

  it("production binary > still requests a token", async () => {
    nativeChannel.current = "production";
    const native = nativeReturning({ ok: true, token: FAKE_TOKEN, handle: "handle-1" });
    const post = challengePost();

    await expect(
      getPlayIntegrityHeaders(
        { action: "withdraw.create", post },
        androidDeps(native),
      ),
    ).resolves.toEqual({
      handle: "handle-1",
      headers: {
        "X-Play-Integrity-Nonce": FAKE_NONCE,
        "X-Play-Integrity-Token": FAKE_TOKEN,
      },
    });
    expect(post).toHaveBeenCalledOnce();
  });
});

describe("playIntegrityChallengePost", () => {
  it("posts through the shared client with the initiating identity and the abort signal", async () => {
    const post = vi.fn(async () => ({ enabled: false }));
    const client = { post } as unknown as Pick<WithdrawBaseClient, "post">;
    const identity = { accessToken: "backend-user-a", accountId: "user-a" };
    const signal = new AbortController().signal;

    await playIntegrityChallengePost(client, identity)(
      "/play-integrity/challenge",
      { action: "withdraw.bank_transfer", idempotency_key: "idem-1" },
      { signal },
    );

    expect(post).toHaveBeenCalledWith(
      "/play-integrity/challenge",
      { action: "withdraw.bank_transfer", idempotency_key: "idem-1" },
      undefined,
      { expectedSessionIdentity: identity, signal },
    );
  });
});

describe("maybeShowPlayIntegrityRemediation", () => {
  let native: NativeFake;

  beforeEach(() => {
    native = nativeReturning();
  });

  function refusal(remediation?: string) {
    return new ApiError(
      playIntegrityErrorMessages.deviceNotVerified,
      403,
      "PLAY_INTEGRITY_FAILED",
      undefined,
      undefined,
      remediation ? { remediation } : undefined,
    );
  }

  it.each([
    ["GET_LICENSED", 1],
    ["CLOSE_UNKNOWN_ACCESS_RISK", 2],
    ["CLOSE_ALL_ACCESS_RISK", 3],
    ["GET_INTEGRITY", 4],
    ["GET_STRONG_INTEGRITY", 5],
  ])("server remediation %s > shows dialog type %i for the stored handle", async (remediation, typeCode) => {
    await expect(
      maybeShowPlayIntegrityRemediation(
        refusal(remediation),
        { handle: "handle-1" },
        androidDeps(native),
      ),
    ).resolves.toBe(true);
    expect(native.showDialog).toHaveBeenCalledWith("handle-1", typeCode);
  });

  it("dialog cancelled by the member > still counts as shown", async () => {
    native.showDialog.mockResolvedValueOnce(2);

    await expect(
      maybeShowPlayIntegrityRemediation(refusal("GET_INTEGRITY"), { handle: "h" }, androidDeps(native)),
    ).resolves.toBe(true);
  });

  it.each([-1, 0, 1])("dialog outcome %i > reports that no dialog was shown", async (outcome) => {
    native.showDialog.mockResolvedValueOnce(outcome);

    await expect(
      maybeShowPlayIntegrityRemediation(refusal("GET_INTEGRITY"), { handle: "h" }, androidDeps(native)),
    ).resolves.toBe(false);
  });

  it("refusal without a known remediation > shows nothing", async () => {
    for (const remediation of [undefined, "CONSTRUCTOR", "TO_STRING", "GET_EVERYTHING"]) {
      await expect(
        maybeShowPlayIntegrityRemediation(refusal(remediation), { handle: "h" }, androidDeps(native)),
      ).resolves.toBe(false);
    }
    expect(native.showDialog).not.toHaveBeenCalled();
  });

  it("token required after a remediable native error > offers GET_INTEGRITY", async () => {
    const required = new ApiError(
      playIntegrityErrorMessages.deviceNotVerified,
      403,
      "PLAY_INTEGRITY_REQUIRED",
    );

    await expect(
      maybeShowPlayIntegrityRemediation(
        required,
        { handle: "h-err", remediable: true },
        androidDeps(native),
      ),
    ).resolves.toBe(true);
    expect(native.showDialog).toHaveBeenCalledWith("h-err", 4);

    native.showDialog.mockClear();
    await expect(
      maybeShowPlayIntegrityRemediation(
        required,
        { handle: "h-err", remediable: false },
        androidDeps(native),
      ),
    ).resolves.toBe(false);
    expect(native.showDialog).not.toHaveBeenCalled();
  });

  it("no handle, another error, off Android, or no bridge > shows nothing", async () => {
    const cases: Array<[unknown, { handle?: string } | undefined, PlayIntegrityDeps]> = [
      [refusal("GET_INTEGRITY"), undefined, androidDeps(native)],
      [refusal("GET_INTEGRITY"), {}, androidDeps(native)],
      [new ApiError("Insufficient available balance.", 400), { handle: "h" }, androidDeps(native)],
      [new Error("PLAY_INTEGRITY_FAILED"), { handle: "h" }, androidDeps(native)],
      [
        new ApiError("refused", 409, "PLAY_INTEGRITY_FAILED", undefined, undefined, {
          remediation: "GET_INTEGRITY",
        }),
        { handle: "h" },
        androidDeps(native),
      ],
      [refusal("GET_INTEGRITY"), { handle: "h" }, { ...androidDeps(native), platformOS: "web" }],
      [refusal("GET_INTEGRITY"), { handle: "h" }, androidDeps(null)],
    ];

    for (const [error, integrity, deps] of cases) {
      await expect(maybeShowPlayIntegrityRemediation(error, integrity, deps)).resolves.toBe(false);
    }
    expect(native.showDialog).not.toHaveBeenCalled();
  });

  it("native dialog throws or never settles > resolves false instead of throwing", async () => {
    native.showDialog.mockRejectedValueOnce(new Error("no activity"));
    await expect(
      maybeShowPlayIntegrityRemediation(refusal("GET_INTEGRITY"), { handle: "h" }, androidDeps(native)),
    ).resolves.toBe(false);

    native.showDialog.mockImplementationOnce(() => new Promise<number>(() => {}));
    await expect(
      maybeShowPlayIntegrityRemediation(
        refusal("GET_INTEGRITY"),
        { handle: "h" },
        androidDeps(native, { dialogTimeoutMs: 5 }),
      ),
    ).resolves.toBe(false);
  });
});

describe("playIntegrityErrorCopy", () => {
  it("maps the refusal codes onto the device copy, by code and status", () => {
    expect(
      playIntegrityErrorCopy(new ApiError("anything", 403, "PLAY_INTEGRITY_FAILED")),
    ).toBe(playIntegrityErrorMessages.deviceNotVerified);
    expect(
      playIntegrityErrorCopy(new ApiError("anything", 403, "PLAY_INTEGRITY_REQUIRED")),
    ).toBe(playIntegrityErrorMessages.deviceNotVerified);
    expect(
      playIntegrityErrorCopy(new ApiError("anything", 503, "PLAY_INTEGRITY_UNAVAILABLE")),
    ).toBe(playIntegrityErrorMessages.verificationUnavailable);
  });

  it("leaves every other failure to the caller's own copy", () => {
    expect(playIntegrityErrorCopy(new ApiError("x", 500, "PLAY_INTEGRITY_FAILED"))).toBeNull();
    expect(playIntegrityErrorCopy(new ApiError("x", 403, "FORBIDDEN"))).toBeNull();
    expect(playIntegrityErrorCopy(new Error("PLAY_INTEGRITY_FAILED"))).toBeNull();
    expect(playIntegrityErrorCopy(null)).toBeNull();
  });

  it("isPlayIntegrityRefusal > is true only for the 403 device refusals", () => {
    expect(isPlayIntegrityRefusal(new ApiError("x", 403, "PLAY_INTEGRITY_FAILED"))).toBe(true);
    expect(isPlayIntegrityRefusal(new ApiError("x", 403, "PLAY_INTEGRITY_REQUIRED"))).toBe(true);
    expect(isPlayIntegrityRefusal(new ApiError("x", 503, "PLAY_INTEGRITY_UNAVAILABLE"))).toBe(false);
    expect(isPlayIntegrityRefusal(new Error("x"))).toBe(false);
  });
});
