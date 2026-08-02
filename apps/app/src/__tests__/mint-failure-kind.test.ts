import { describe, expect, it } from "vitest";

import type { MintFallbackReason } from "@mobile/api/affiliateDeeplink";
import {
  isRetryableMintFailure,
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

  // #1359 — `terms_required` (a 428 consent gate) reproduces identically until
  // the member accepts the current Terms, so a retry button can only ever fail.
  // It must land in the unrecoverable set rather than falling through to the
  // trailing `provider` branch, which would advertise a retry that cannot work.
  it.each([
    "missing_auth",
    "missing_ids",
    "unauthorized",
    "terms_required",
    "invalid_url",
    "http_error",
  ] as const)(
    "never offers a retry for %s, which reproduces identically",
    (reason) => {
      expect(mintFailureKind(reason)).toBe("unrecoverable");
      expect(isRetryableMintFailure(reason)).toBe(false);
    },
  );

  // A reason added to the union without a rule here would silently fall into
  // whatever the last branch returns.
  it("returns a known kind for every reason in the union", () => {
    for (const reason of ALL_REASONS) {
      expect(["transient", "provider", "unrecoverable"]).toContain(
        mintFailureKind(reason),
      );
    }
  });

  it("does not let a status change the kind for a deterministic reason", () => {
    expect(mintFailureKind("unauthorized", 503)).toBe("unrecoverable");
    expect(mintFailureKind("invalid_url", 500)).toBe("unrecoverable");
  });
});
