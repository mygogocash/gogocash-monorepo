import { describe, expect, it } from "vitest";

import type { MintFallbackReason } from "@mobile/api/affiliateDeeplink";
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
  "server_error",
  "http_error",
  "timeout",
  "network_error",
  "invalid_url",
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
    // The screen holds `MintFailureKind | null` before any failure classifies.
    expect(isRetryableMintFailureKind(null)).toBe(false);
  });

  // A reason added to the union without a rule here would silently fall into
  // whatever the last branch returns.
  it("returns a known kind for every reason in the union", () => {
    for (const reason of ALL_REASONS) {
      expect(["transient", "provider", "unrecoverable", "consent"]).toContain(
        mintFailureKind(reason),
      );
    }
  });

  it("does not let a status change the kind for a deterministic reason", () => {
    expect(mintFailureKind("unauthorized", 503)).toBe("unrecoverable");
    expect(mintFailureKind("invalid_url", 500)).toBe("unrecoverable");
  });
});
