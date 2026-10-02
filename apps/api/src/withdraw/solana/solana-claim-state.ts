/**
 * The Solana claim-state machine (contract v0 §8): the six states of §8.1,
 * the transitions T1 to T15 of §8.2 with their row-level conditions and the
 * hold/review-reason effects of the §8.2 notes, and the §8.3 display and
 * ledger mapping.
 *
 * Pure. Callers do the chain reads and the release proof first, then pass the
 * facts they observed; the returned transition is what their compare-and-set
 * (`{_id, solana_claim_state: from, ...}`) may write. A pair that is not in
 * §8.2 is refused: per the contract it is a bug, never a silent no-op.
 * Terminal states (`finalized`, `released`) have no exits.
 *
 * Not modelled here (owned by the loops and the halt-latch module): leases,
 * attempt pushes, `solana_sim_retries`, the attempt-limit bump of T14, the
 * latch and CRITICAL alerts, and the ledger write itself.
 */
export const SOLANA_CLAIM_STATES = [
  'reserved',
  'sending',
  'submitted',
  'needs_review',
  'finalized',
  'released',
] as const;

export type SolanaClaimState = (typeof SOLANA_CLAIM_STATES)[number];

export const SOLANA_HOLD_REASONS = [
  'program_paused',
  'day_cap',
  'vault_low',
  'fee_payer_low',
  'settlements_paused',
  'rpc_error',
  'config_mismatch',
] as const;

export type SolanaHoldReason = (typeof SOLANA_HOLD_REASONS)[number];

export const SOLANA_REVIEW_REASONS = [
  'receipt_mismatch',
  'attempts_exhausted',
  'consent_invalid',
  'account_blocked',
  'allowlist_removed',
  'inconsistent_rpc',
  'simulation_rejected',
  'deployment_mismatch',
] as const;

export type SolanaReviewReason = (typeof SOLANA_REVIEW_REASONS)[number];

export type SolanaUnavailableReason = 'disabled' | 'paused' | 'maintenance';

/**
 * The §9.1 error classes that send a failed attempt to a human (§9.2 "every
 * attempt is dead": `needs_review` and `bug` give T11). The `retry`, `hold`
 * and `config` classes arrive as `holdReason` instead.
 */
type SolanaFailedAttemptReviewClass = 'needs_review' | 'bug';

export interface SolanaClaimRowFacts {
  state: SolanaClaimState | null;
  leaseLive: boolean;
  attemptsUsed: number;
  liveAttempts: number;
  attemptLimit: number;
  receiptSeen: boolean;
  reviewReason: SolanaReviewReason | null;
}

export type SolanaReconcilerEvent =
  | { type: 'lease_expired' }
  | { type: 'receipt_finalized' }
  | {
      type: 'attempts_dead';
      holdReason: SolanaHoldReason | null;
      /** §9.1 class of a failed attempt seen in this read, if it needs a human. */
      failureClass: SolanaFailedAttemptReviewClass | null;
    }
  | { type: 'reconcile_review'; reviewReason: SolanaReviewReason };

export type SolanaClaimEvent =
  | { type: 'intake_committed' }
  | { type: 'lease_acquired'; due: boolean; railOpen: boolean }
  | { type: 'send_held'; holdReason: SolanaHoldReason | null }
  | { type: 'attempt_persisted' }
  | { type: 'receipt_seen' }
  | { type: 'send_review'; reviewReason: SolanaReviewReason }
  | SolanaReconcilerEvent
  | {
      type: 'admin_reverify';
      finding:
        SolanaReconcilerEvent | { type: 'no_change' } | { type: 'rpc_error' };
    }
  | {
      type: 'admin_retry';
      payoutIdAcknowledged: boolean;
      railUnavailable: SolanaUnavailableReason | null;
    }
  | {
      type: 'admin_cancel';
      cluster: 'devnet' | 'mainnet';
      tupleAcknowledged: boolean;
      railUnavailable: SolanaUnavailableReason | null;
      releaseProofPassed: boolean;
    };

export type SolanaClaimTransitionId =
  | 'T1'
  | 'T2'
  | 'T3'
  | 'T4'
  | 'T5'
  | 'T6'
  | 'T7'
  | 'T8'
  | 'T9'
  | 'T10'
  | 'T11'
  | 'T12'
  | 'T13'
  | 'T14'
  | 'T15';

export interface SolanaClaimTransition {
  ok: true;
  id: SolanaClaimTransitionId;
  from: SolanaClaimState | null;
  to: SolanaClaimState;
  changed: boolean;
  holdReason: SolanaHoldReason | 'unset' | 'keep';
  reviewReason: SolanaReviewReason | 'unset' | 'keep';
}

export type SolanaClaimRefusalReason =
  | 'invalid_from_state'
  | 'lease_live'
  | 'lease_not_live'
  | 'not_due'
  | 'rail_closed'
  | 'reason_not_allowed'
  | 'no_attempts'
  | 'attempt_live'
  | 'receipt_seen'
  | 'review_reason_not_retryable'
  | 'ack_mismatch'
  | 'rail_unavailable'
  | 'outcome_unknown'
  | 'release_not_provable';

export interface SolanaClaimRefusal {
  ok: false;
  reason: SolanaClaimRefusalReason;
  unavailableReason?: SolanaUnavailableReason;
  failedConditions?: readonly ['mainnet_release_disabled'];
}

const TERMINAL_STATES: ReadonlySet<SolanaClaimState> = new Set([
  'finalized',
  'released',
]);

/** T6: send-time checks that need a human (§8.2, §9.1). */
const SENDER_REVIEW_REASONS: ReadonlySet<SolanaReviewReason> = new Set([
  'account_blocked',
  'allowlist_removed',
  'consent_invalid',
  'attempts_exhausted',
  'simulation_rejected',
  'deployment_mismatch',
]);

/**
 * T11 causes the reconciler reports directly. `attempts_exhausted` is not
 * here: `attempts_dead` derives it from the row's attempt count.
 */
const RECONCILER_REVIEW_REASONS: ReadonlySet<SolanaReviewReason> = new Set([
  'receipt_mismatch',
  'inconsistent_rpc',
  'deployment_mismatch',
]);

/**
 * T11 from a failed attempt classed `needs_review` or `bug` (§9.2). Neither
 * §8.2 nor §9.2 names the review reason; this follows the §9.1 sender table,
 * which gives `simulation_rejected` for the same two classes. Change it here
 * once the contract names one (reported as a contract gap).
 */
const FAILED_ATTEMPT_REVIEW_REASON: Record<
  SolanaFailedAttemptReviewClass,
  SolanaReviewReason
> = {
  needs_review: 'simulation_rejected',
  bug: 'simulation_rejected',
};

/** T14 / D-S4: these need investigation, not a resend. */
const NON_RETRYABLE_REVIEW_REASONS: ReadonlySet<SolanaReviewReason> = new Set([
  'receipt_mismatch',
  'consent_invalid',
  'inconsistent_rpc',
  'deployment_mismatch',
]);

/**
 * T14 allowlist: every §6.7 review reason not listed above. A missing or
 * unknown stored reason was written outside this machine (§8.2 notes: every
 * move into `needs_review` sets one), so retry fails closed on it.
 */
const RETRYABLE_REVIEW_REASONS: ReadonlySet<string> = new Set(
  SOLANA_REVIEW_REASONS.filter(
    (reason) => !NON_RETRYABLE_REVIEW_REASONS.has(reason),
  ),
);

const HOLD_REASONS: ReadonlySet<string> = new Set(SOLANA_HOLD_REASONS);

type Result = SolanaClaimTransition | SolanaClaimRefusal;

function refuse(
  reason: SolanaClaimRefusalReason,
  extra: Omit<SolanaClaimRefusal, 'ok' | 'reason'> = {},
): SolanaClaimRefusal {
  return { ok: false, reason, ...extra };
}

function move(
  id: SolanaClaimTransitionId,
  from: SolanaClaimState | null,
  to: SolanaClaimState,
  holdReason: SolanaClaimTransition['holdReason'],
  reviewReason: SolanaClaimTransition['reviewReason'],
): SolanaClaimTransition {
  return { ok: true, id, from, to, changed: true, holdReason, reviewReason };
}

function unchanged(from: SolanaClaimState): SolanaClaimTransition {
  return {
    ok: true,
    id: 'T13',
    from,
    to: from,
    changed: false,
    holdReason: 'keep',
    reviewReason: 'keep',
  };
}

/** Every transition out of `needs_review` unsets the review reason. */
function reviewOnExit(
  from: SolanaClaimState,
): SolanaClaimTransition['reviewReason'] {
  return from === 'needs_review' ? 'unset' : 'keep';
}

/** The reconciler's moves (T7 to T12), shared with admin reverify (T13). */
function reconcile(
  row: SolanaClaimRowFacts,
  event: SolanaReconcilerEvent,
): Result {
  const from = row.state;
  switch (event.type) {
    case 'lease_expired':
      if (from !== 'sending') return refuse('invalid_from_state');
      if (row.leaseLive) return refuse('lease_live');
      return row.liveAttempts > 0
        ? move('T7', from, 'submitted', 'keep', 'keep')
        : move('T8', from, 'reserved', 'unset', 'keep');

    case 'receipt_finalized':
      if (
        from !== 'reserved' &&
        from !== 'sending' &&
        from !== 'submitted' &&
        from !== 'needs_review'
      ) {
        return refuse('invalid_from_state');
      }
      return move(
        from === 'submitted' ? 'T9' : 'T12',
        from,
        'finalized',
        'unset',
        reviewOnExit(from),
      );

    case 'attempts_dead':
      if (from !== 'submitted') return refuse('invalid_from_state');
      if (row.receiptSeen) return refuse('receipt_seen');
      if (row.attemptsUsed < 1) return refuse('no_attempts');
      if (row.liveAttempts > 0) return refuse('attempt_live');
      if (event.holdReason !== null && !HOLD_REASONS.has(event.holdReason)) {
        return refuse('reason_not_allowed');
      }
      if (event.failureClass !== null) {
        // A review-class failure wins over a hold and over the attempt limit:
        // the program refused this payout, so it is never resent by T10.
        if (
          !Object.prototype.hasOwnProperty.call(
            FAILED_ATTEMPT_REVIEW_REASON,
            event.failureClass,
          )
        ) {
          return refuse('reason_not_allowed');
        }
        return move(
          'T11',
          from,
          'needs_review',
          'keep',
          FAILED_ATTEMPT_REVIEW_REASON[event.failureClass],
        );
      }
      if (row.attemptsUsed >= row.attemptLimit) {
        return move('T11', from, 'needs_review', 'keep', 'attempts_exhausted');
      }
      return move('T10', from, 'reserved', event.holdReason ?? 'unset', 'keep');

    case 'reconcile_review':
      if (from !== 'submitted') return refuse('invalid_from_state');
      if (!RECONCILER_REVIEW_REASONS.has(event.reviewReason)) {
        return refuse('reason_not_allowed');
      }
      return move('T11', from, 'needs_review', 'keep', event.reviewReason);

    default: {
      const unknownEvent: never = event;
      throw new Error(
        `Unknown Solana reconciler event: ${JSON.stringify(unknownEvent)}`,
      );
    }
  }
}

/**
 * Applies one §8.2 event to a row. The admin events refuse only with these
 * reasons, which map to §7.3: `invalid_from_state` (for reverify: a terminal
 * row), `lease_live`, `attempt_live` and `review_reason_not_retryable` are
 * `409 SOLANA_ADMIN_STATE_CONFLICT`; `ack_mismatch` is
 * `409 SOLANA_ADMIN_ACK_MISMATCH`; `rail_unavailable` is
 * `503 SOLANA_RAIL_UNAVAILABLE` with `unavailableReason`; `outcome_unknown`
 * is `503 SOLANA_OUTCOME_UNKNOWN`; `release_not_provable` is
 * `503 SOLANA_RELEASE_NOT_PROVABLE` (with `failedConditions` on mainnet; the
 * release-proof module supplies its own otherwise). `reason_not_allowed` on
 * reverify means the caller built a malformed finding (a bug, never a state
 * the admin can act on).
 */
export function transitionSolanaClaim(
  row: SolanaClaimRowFacts,
  event: SolanaClaimEvent,
): Result {
  const from = row.state;
  switch (event.type) {
    case 'intake_committed':
      if (from !== null) return refuse('invalid_from_state');
      return move('T1', null, 'reserved', 'unset', 'unset');

    case 'lease_acquired':
      if (from !== 'reserved') return refuse('invalid_from_state');
      if (row.leaseLive) return refuse('lease_live');
      if (!event.due) return refuse('not_due');
      if (!event.railOpen) return refuse('rail_closed');
      return move('T2', from, 'sending', 'keep', 'keep');

    case 'send_held':
      if (from !== 'sending') return refuse('invalid_from_state');
      if (event.holdReason !== null && !HOLD_REASONS.has(event.holdReason)) {
        return refuse('reason_not_allowed');
      }
      return move('T3', from, 'reserved', event.holdReason ?? 'unset', 'keep');

    case 'attempt_persisted':
      if (from !== 'sending') return refuse('invalid_from_state');
      if (!row.leaseLive) return refuse('lease_not_live');
      return move('T4', from, 'submitted', 'keep', 'keep');

    case 'receipt_seen':
      if (from !== 'sending') return refuse('invalid_from_state');
      return move('T5', from, 'submitted', 'keep', 'keep');

    case 'send_review':
      if (from !== 'sending') return refuse('invalid_from_state');
      if (!SENDER_REVIEW_REASONS.has(event.reviewReason)) {
        return refuse('reason_not_allowed');
      }
      return move('T6', from, 'needs_review', 'keep', event.reviewReason);

    case 'lease_expired':
    case 'receipt_finalized':
    case 'attempts_dead':
    case 'reconcile_review':
      return reconcile(row, event);

    case 'admin_reverify': {
      if (from === null || TERMINAL_STATES.has(from)) {
        return refuse('invalid_from_state');
      }
      if (row.leaseLive) return refuse('lease_live');
      const { finding } = event;
      if (finding.type === 'rpc_error') return refuse('outcome_unknown');
      if (finding.type === 'no_change') return unchanged(from);
      // Reverify never moves a row out of needs_review except to finalized.
      if (from === 'needs_review' && finding.type !== 'receipt_finalized') {
        return unchanged(from);
      }
      const result = reconcile(row, finding);
      // §7.3 keeps 409 for a live lease or a terminal row. When the reconciler's
      // conditions for this finding do not hold, its read path changes nothing,
      // and so does reverify. A malformed finding is still refused.
      if (result.ok === false) {
        return result.reason === 'reason_not_allowed'
          ? result
          : unchanged(from);
      }
      // T7 (back to submitted) is the reconciler's alone; not a T13 target.
      if (result.to === 'submitted') return unchanged(from);
      return { ...result, id: 'T13' };
    }

    case 'admin_retry':
      if (from !== 'needs_review') return refuse('invalid_from_state');
      if (row.leaseLive) return refuse('lease_live');
      if (row.liveAttempts > 0) return refuse('attempt_live');
      if (
        row.reviewReason === null ||
        !RETRYABLE_REVIEW_REASONS.has(row.reviewReason)
      ) {
        return refuse('review_reason_not_retryable');
      }
      if (!event.payoutIdAcknowledged) return refuse('ack_mismatch');
      if (event.railUnavailable !== null) {
        return refuse('rail_unavailable', {
          unavailableReason: event.railUnavailable,
        });
      }
      return move('T14', from, 'reserved', 'unset', 'unset');

    case 'admin_cancel':
      // v0: the release proof exists on devnet only (§9.5, SEC-4).
      if (event.cluster !== 'devnet') {
        return refuse('release_not_provable', {
          failedConditions: ['mainnet_release_disabled'],
        });
      }
      if (
        from !== 'reserved' &&
        from !== 'needs_review' &&
        from !== 'submitted'
      ) {
        return refuse('invalid_from_state');
      }
      if (row.leaseLive) return refuse('lease_live');
      if (from === 'submitted' && row.liveAttempts > 0) {
        return refuse('attempt_live');
      }
      if (!event.tupleAcknowledged) return refuse('ack_mismatch');
      if (event.railUnavailable !== null) {
        return refuse('rail_unavailable', {
          unavailableReason: event.railUnavailable,
        });
      }
      if (!event.releaseProofPassed) return refuse('release_not_provable');
      return move('T15', from, 'released', 'unset', reviewOnExit(from));

    default: {
      const unknownEvent: never = event;
      throw new Error(
        `Unknown Solana claim event: ${JSON.stringify(unknownEvent)}`,
      );
    }
  }
}

export type SolanaClaimDisplayState = 'processing' | 'paid' | 'cancelled';

const STATE_VIEW: Record<
  SolanaClaimState,
  {
    display_state: SolanaClaimDisplayState;
    ledger_status: 'pending' | 'paid' | 'rejected';
    terminal: boolean;
  }
> = {
  reserved: {
    display_state: 'processing',
    ledger_status: 'pending',
    terminal: false,
  },
  sending: {
    display_state: 'processing',
    ledger_status: 'pending',
    terminal: false,
  },
  submitted: {
    display_state: 'processing',
    ledger_status: 'pending',
    terminal: false,
  },
  needs_review: {
    display_state: 'processing',
    ledger_status: 'pending',
    terminal: false,
  },
  finalized: { display_state: 'paid', ledger_status: 'paid', terminal: true },
  released: {
    display_state: 'cancelled',
    ledger_status: 'rejected',
    terminal: true,
  },
};

/**
 * §8.3: the member-facing `display_state` (computed on read, never stored),
 * the ledger `status` the row carries in that state, and whether the state is
 * terminal (`solana_slot_active` is unset exactly then).
 */
export function viewSolanaClaimState(state: SolanaClaimState): {
  display_state: SolanaClaimDisplayState;
  ledger_status: 'pending' | 'paid' | 'rejected';
  terminal: boolean;
} {
  const view = Object.prototype.hasOwnProperty.call(STATE_VIEW, state)
    ? STATE_VIEW[state]
    : undefined;
  if (!view) {
    throw new Error(`Unknown Solana claim state: ${String(state)}`);
  }
  return { ...view };
}
