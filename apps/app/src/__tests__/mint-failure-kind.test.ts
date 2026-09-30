import { describe, expect, it } from "vitest";

import type { MintFallbackReason } from "@mobile/api/affiliateDeeplink";
import { translateCopy } from "@mobile/i18n/messages";
import { toastErrorMessages } from "@mobile/i18n/toastMessages";
import {
  isRetryableMintFailure,
  isRetryableMintFailureKind,
  mintFailureKind,
} from "@mobile/features/mintFailureKind";

const ALL_REASONS: readonly MintFallbackReason[] = [
  "missing_auth",
  "missing_ids",
  "unauthorized",
  "terms_required",
  "rate_limited",
  "destination_mismatch",
  "server_error",
  "offer_unavailable",
  "quota_rationed",
  "http_error",
  "timeout",
  "network_error",
  "invalid_url",
  "maintenance",
];

describe("mintFailureKind", () => {
  it("classifies a client-side give-up as transient", () => {
    expect(mintFailureKind("timeout")).toBe("transient");
    expect(mintFailureKind("network_error")).toBe("transient");
  });

  it.each([500, 502])(
    "treats a %s from the mint as a provider problem worth retrying",
    (status) => {
      expect(mintFailureKind("server_error", status)).toBe("provider");
      expect(isRetryableMintFailure("server_error", status)).toBe(true);
    },
  );

  /*
   * The defect this whole module exists for. A 503 is the `provider_started`
   * reservation fence: the TTL is unset, nothing reclaims the status, and the
   * reconciliation script refuses to run in production. Advertising a retry
   * hands the member a button that cannot work while their cashback expires.
   */
  it("treats a 503 as unrecoverable, not as a retryable server error", () => {
    expect(mintFailureKind("server_error", 503)).toBe("unrecoverable");
    expect(isRetryableMintFailure("server_error", 503)).toBe(false);
  });

  it("keeps a status-less server_error retryable, since it is not the fence", () => {
    expect(mintFailureKind("server_error")).toBe("provider");
  });

  it("classifies a rate limit as a provider problem that self-heals", () => {
    expect(mintFailureKind("rate_limited")).toBe("provider");
    expect(isRetryableMintFailure("rate_limited")).toBe(true);
  });

  // #1359 — these reproduce identically until something outside the retry
  // changes, so a retry button can only ever fail. They must land in the
  // unrecoverable set rather than falling through to the trailing `provider`
  // branch, which would advertise a retry that cannot work.
  //
  // #1398 — `terms_required` was in this list and is no longer. The old
  // expectation was wrong about the KIND, not about retryability: a consent gate
  // is cleared by the member accepting the Terms, so calling it "unrecoverable"
  // routed it to copy that told them to give up. It now has its own kind, and
  // its retryability is re-pinned unchanged in the dedicated case below.
  it.each([
    "missing_auth",
    "missing_ids",
    "unauthorized",
    "invalid_url",
    "http_error",
  ] as const)(
    "never offers a retry for %s, which reproduces identically",
    (reason) => {
      expect(mintFailureKind(reason)).toBe("unrecoverable");
      expect(isRetryableMintFailure(reason)).toBe(false);
    },
  );

  /*
   * #1398. The member is NOT stuck: accepting the current Terms clears the 428
   * on the spot. Classing it `unrecoverable` sent it to "Stay on GoGoCash and
   * try again later" — false, and the reason ~8 members were soft-locked out of
   * click-outs after the 2026-08-02 legal transition.
   *
   * The second assertion is the #1359 tripwire and the point of the whole test.
   * `isRetryableMintFailure` reads a positive allowlist precisely so adding this
   * kind could not silently re-enable the retry button; if this ever goes true,
   * the change has reverted #1359 no matter what else it fixed.
   */
  it("classifies a 428 consent gate as consent, still not retryable (#1398)", () => {
    expect(mintFailureKind("terms_required")).toBe("consent");
    expect(isRetryableMintFailure("terms_required")).toBe(false);
    expect(mintFailureKind("terms_required", 428)).toBe("consent");
    expect(isRetryableMintFailure("terms_required", 428)).toBe(false);
  });

  it("answers retryability for an already-classified kind from the same set", () => {
    expect(isRetryableMintFailureKind("transient")).toBe(true);
    expect(isRetryableMintFailureKind("provider")).toBe(true);
    expect(isRetryableMintFailureKind("consent")).toBe(false);
    expect(isRetryableMintFailureKind("unrecoverable")).toBe(false);
    expect(isRetryableMintFailureKind("quota")).toBe(false);
    // The screen holds `MintFailureKind | null` before any failure classifies.
    expect(isRetryableMintFailureKind(null)).toBe(false);
  });

  // A reason added to the union without a rule here would silently fall into
  // whatever the last branch returns.
  it("returns a known kind for every reason in the union", () => {
    for (const reason of ALL_REASONS) {
      expect([
        "transient",
        "provider",
        "unrecoverable",
        "consent",
        "quota",
        "maintenance",
      ]).toContain(mintFailureKind(reason));
    }
  });

  it("does not let a status change the kind for a deterministic reason", () => {
    expect(mintFailureKind("unauthorized", 503)).toBe("unrecoverable");
    expect(mintFailureKind("invalid_url", 500)).toBe("unrecoverable");
  });

  /*
   * #1817 — a disabled offer must never offer a retry.
   *
   * Before this, a provider 422 fell through to `http_error`, classified
   * `provider`, and `provider` is in the retryable allowlist. The member was told
   * "did not activate in time — trying again usually works" above a button that
   * could never succeed, for an offer that was disabled. Reported on #1525 as a
   * TikTok Shop failure; it affected every brand whose offer was disabled.
   */
  it("classifies offer_unavailable as unrecoverable and never retryable", () => {
    expect(mintFailureKind("offer_unavailable")).toBe("unrecoverable");
    expect(isRetryableMintFailure("offer_unavailable")).toBe(false);
    expect(isRetryableMintFailureKind("unrecoverable")).toBe(false);
  });

  it("keeps offer_unavailable unrecoverable whatever status accompanies it", () => {
    // The reason is a property of the offer, not of this attempt, so no status
    // may soften it back into a retry.
    expect(mintFailureKind("offer_unavailable", 422)).toBe("unrecoverable");
    expect(mintFailureKind("offer_unavailable", 503)).toBe("unrecoverable");
  });

  it("still retries genuine transport failures", () => {
    // The guard against over-correcting: a false "give up" abandons a mint that
    // would have worked, which is the more expensive error.
    //
    // `http_error` is NOT in this list — it is already in UNRECOVERABLE_REASONS.
    // #1817 was filed believing 422 fell through to a retryable `provider`; it
    // did not, so splitting `offer_unavailable` out buys naming and telemetry,
    // not a behaviour fix. This assertion is what caught that.
    expect(isRetryableMintFailure("timeout")).toBe(true);
    expect(isRetryableMintFailure("network_error")).toBe(true);
    expect(isRetryableMintFailure("http_error")).toBe(false);
  });
});

/**
 * #2254 — the server-side backstop for an unverified product destination.
 *
 * `UNVERIFIED_PRODUCT_DEEPLINK_CAMPAIGNS` refuses a Shopee product deeplink
 * with a 422 the client turns into `destination_mismatch`. That reason had no
 * case in the ladder, so it fell through to `provider` — the one bucket that
 * offers a retry. Retrying a refusal keyed on (campaign, destination) cannot
 * ever succeed: it is a property of the campaign, exactly like
 * `offer_unavailable` (#1817).
 */
describe("destination_mismatch (#2254)", () => {
  it("is unrecoverable, not a provider blip", () => {
    expect(mintFailureKind("destination_mismatch")).toBe("unrecoverable");
  });

  it("never offers a retry", () => {
    expect(isRetryableMintFailure("destination_mismatch")).toBe(false);
  });

  it("stays unrecoverable whatever status accompanied it", () => {
    expect(mintFailureKind("destination_mismatch", 422)).toBe("unrecoverable");
    expect(mintFailureKind("destination_mismatch", 503)).toBe("unrecoverable");
  });
});

describe("quota_rationed (#2258)", () => {
  it("is its own kind, never retryable, and not 'try again later'", () => {
    expect(mintFailureKind("quota_rationed")).toBe("quota");
    expect(isRetryableMintFailure("quota_rationed")).toBe(false);
    expect(mintFailureKind("quota_rationed", 422)).toBe("quota");
  });

  it("keeps Thai and Vietnamese for the quota disclosure", () => {
    const english =
      "This month's cashback-link budget for new shops is used up. Shops you already activated still work. Use one of those, or come back next month.";
    expect(translateCopy(english, "th")).not.toBe(english);
    expect(translateCopy(english, "vi")).not.toBe(english);
  });
});

/**
 * #3041 — a maintenance window refuses the mint with 504 (every other write
 * with 503) and the code MAINTENANCE. Before this, a 503 read as the permanent
 * `provider_started` fence: "could not be activated" and a trip back to Home,
 * for a refusal that clears in minutes.
 */
describe("maintenance (#3041)", () => {
  it.each([503, 504])(
    "is its own kind and retryable whatever 5xx carried it (%i)",
    (status) => {
      expect(mintFailureKind("maintenance", status)).toBe("maintenance");
      expect(isRetryableMintFailure("maintenance", status)).toBe(true);
    },
  );

  it("offers the retry from an already-classified kind too", () => {
    expect(isRetryableMintFailureKind("maintenance")).toBe(true);
  });

  it("keeps Thai and Vietnamese for the maintenance disclosure", () => {
    const english = toastErrorMessages.maintenance;
    expect(english).toBe(
      "GoGoCash is having a short maintenance break. Please try again in a few minutes.",
    );
    expect(translateCopy(english, "th")).toBe(
      "GoGoCash กำลังปิดปรับปรุงระบบชั่วคราว กรุณาลองใหม่อีกครั้งในอีกไม่กี่นาที",
    );
    expect(translateCopy(english, "vi")).toBe(
      "GoGoCash đang bảo trì trong thời gian ngắn. Vui lòng thử lại sau vài phút.",
    );
  });
});
