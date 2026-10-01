import type { MintFallbackReason } from "@mobile/api/affiliateDeeplink";

/**
 * What kind of mint failure the member is looking at.
 *
 * The overlay used to pick its wording from whether an `onRetry` callback had
 * been passed, which made the copy a side effect of a decision taken three
 * files away. A hard failure that happened to be classed retryable therefore
 * rendered as "did not activate in time — trying again usually works", above a
 * button that could never succeed.
 *
 * Naming the kind separates the two questions the UI actually has: what do we
 * tell the member, and may they retry.
 *
 * `consent` is the third answer to the first question (#1398). A 428 consent
 * gate is not retryable — that verdict from #1359 stands — but it is also not
 * unrecoverable: the member can clear it right now by accepting the current
 * Terms. Collapsing it into `unrecoverable` told them to give up on a wall they
 * hold the key to.
 *
 * `maintenance` (#3041) is the API refusing writes during a maintenance
 * window. Retryable, but not a provider blip: the member is owed "back in a few
 * minutes", and on a 503 it must never fall into the `unrecoverable` fence.
 */
export type MintFailureKind =
  | "transient"
  | "provider"
  | "unrecoverable"
  | "consent"
  | "quota"
  | "maintenance";

/**
 * A 503 from the mint is not a transient server error.
 *
 * It is returned when a reservation is stuck in `provider_started` with an
 * expired lease. `markProviderStarted` unsets the TTL, nothing in the state
 * machine reclaims that status, and the only remedy — the reconciliation
 * script — refuses to run outside dev/staging. So it is permanent for that
 * member × offer until an operator intervenes: the one status that must never
 * be advertised as retryable.
 */
const UNRECOVERABLE_SERVER_STATUS = 503;

/**
 * Deterministic for this member and offer: retrying reproduces them exactly.
 */
const UNRECOVERABLE_REASONS: ReadonlySet<MintFallbackReason> =
  new Set<MintFallbackReason>([
    "missing_auth",
    "missing_ids",
    "unauthorized",
    "invalid_url",
    "http_error",
  ]);

export function mintFailureKind(
  reason: MintFallbackReason,
  status?: number,
): MintFailureKind {
  // #1398 — `terms_required` moved out of UNRECOVERABLE_REASONS above, but its
  // CLASSIFICATION did not move: #1359 established that a 428 consent gate
  // reproduces identically on retry, and `isRetryableMintFailure` still answers
  // false for it. Only the copy channel changed. The member is not stuck — they
  // clear this by accepting the current Terms — so the wall must say that
  // instead of "try again later", which is why it needs a kind of its own.
  if (reason === "terms_required") return "consent";
  if (UNRECOVERABLE_REASONS.has(reason)) return "unrecoverable";
  // #1817 — the offer itself cannot be activated (API 422,
  // PROVIDER_PROGRAM_UNAVAILABLE: disabled, or no reviewed merchant domains).
  // Classified before the transport reasons because it is a property of the
  // OFFER, not of this attempt: no number of retries changes it, so it must never
  // reach the retryable allowlist. Deliberately narrow — widening `unrecoverable`
  // to cover transport failures would trade a false "try again" for a false "give
  // up", abandoning mints that would have succeeded.
  if (reason === "offer_unavailable") return "unrecoverable";
  // #2254 — the API refused this exact (campaign, destination) pair because the
  // product deeplink is not proven to survive the affiliate hop
  // (`UNVERIFIED_PRODUCT_DEEPLINK_CAMPAIGNS`). Like `offer_unavailable` above it
  // is a property of the campaign, not of this attempt, so it must be classified
  // here rather than falling through to the `provider` default — that default is
  // retryable, and a retry cannot change a static allowlist.
  if (reason === "destination_mismatch") return "unrecoverable";
  // #2258 — monthly Involve generate cap, not a transient outage. "Try again"
  // is false; shops already minted still work.
  if (reason === "quota_rationed") return "quota";
  // #3041 — whatever 5xx carried it (the mint family answers 504, other writes
  // 503). The status is deliberately ignored: a maintenance 503 is not the
  // reservation fence below.
  if (reason === "maintenance") return "maintenance";
  if (reason === "timeout" || reason === "network_error") return "transient";
  if (reason === "server_error") {
    return status === UNRECOVERABLE_SERVER_STATUS
      ? "unrecoverable"
      : "provider";
  }
  // `rate_limited` — self-heals inside the guard's window.
  return "provider";
}

/**
 * The kinds a retry can actually help — a POSITIVE allowlist, deliberately.
 *
 * This used to read `!== "unrecoverable"`. Adding `consent` (#1398) to the union
 * under that shape would have silently flipped
 * `isRetryableMintFailure("terms_required")` to true and re-offered the retry
 * button #1359 removed, because the negation only ever knew about one kind. A
 * set makes every kind added from here on non-retryable until someone opts it in
 * on purpose.
 */
const RETRYABLE_KINDS: ReadonlySet<MintFailureKind> = new Set<MintFailureKind>([
  "transient",
  "provider",
  // #3041 — opted in on purpose: a maintenance window ends in minutes.
  "maintenance",
]);

/** Whether to offer a retry at all. */
export function isRetryableMintFailure(
  reason: MintFallbackReason,
  status?: number,
): boolean {
  return RETRYABLE_KINDS.has(mintFailureKind(reason, status));
}

/**
 * The same verdict for a kind already classified — so the screen's overlay
 * mounts ask this instead of hand-writing the kind comparison at each call
 * site. Two copies of `!== "unrecoverable"` is how those sites drift apart.
 */
export function isRetryableMintFailureKind(
  kind: MintFailureKind | null,
): boolean {
  return kind !== null && RETRYABLE_KINDS.has(kind);
}
