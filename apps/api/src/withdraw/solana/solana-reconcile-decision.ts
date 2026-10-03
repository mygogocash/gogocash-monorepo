import {
  classifyInstructionError,
  classifyProgramErrorCode,
  classifyTransactionError,
  classifyTransactionLevelError,
  type ErrorClassification,
  type InstructionKind,
  type ReceiptCheck,
} from '@gogocash/solana-cashback';

import type { SolanaWithdrawAttempt } from '../schemas/withdraw.schema';
import type { SolanaHoldReason } from './solana-claim-state';
import type { SolanaAttemptOutcomeChange } from './solana-ledger-transitions';
import type { SolanaSignatureStatus } from './solana-send-rpc.client';

/**
 * The reconciler's per-row decision (contract v0 §9.2), pure: the caller has
 * already read, in order, the finalized block height H, the receipt at
 * `finalized` with `minContextSlot` and the signature statuses with history.
 * It returns the attempt outcome moves (only the reconciler writes `dead`,
 * `landed` and `failed`) and the row's next step. A transition here is
 * re-checked by `transitionSolanaClaim` before it is written.
 */

/** The claim transaction's instructions by index (§3.7). */
const CLAIM_INSTRUCTION_KINDS: readonly InstructionKind[] = [
  'compute_budget',
  'compute_budget',
  'create_associated_token_idempotent',
  'claim',
];

/** T5's finalization grace before the reconciler calls the RPC inconsistent. */
const SOLANA_RECEIPT_SEEN_GRACE_MS = 60_000;

const DEAD: ReadonlySet<string> = new Set(['dead', 'failed']);
const TERMINAL: ReadonlySet<string> = new Set(['dead', 'landed', 'failed']);

export interface SolanaReconcileInput {
  readonly attempts: readonly SolanaWithdrawAttempt[];
  readonly receiptSeenAt: Date | undefined;
  /** Finalized block height H (§9.2 step 1). */
  readonly height: bigint;
  /** §3.8 steps 3 to 5 on the finalized receipt read. */
  readonly receipt: ReceiptCheck;
  /**
   * Context slot R of that read: `solana_landed_slot` of a foreign landing,
   * and the bound on which statuses count as evidence against the read.
   */
  readonly receiptSlot: bigint;
  /** `getSignatureStatuses` by attempt signature. */
  readonly statuses: ReadonlyMap<string, SolanaSignatureStatus | null>;
  readonly now: Date;
}

export type SolanaReconcileDecision =
  | {
      readonly kind: 'finalize';
      readonly signature: string | null;
      readonly landedSlot: bigint;
      /** No attempt of ours shows a finalized success: latch + CRITICAL. */
      readonly foreign: boolean;
      readonly outcomes: readonly SolanaAttemptOutcomeChange[];
    }
  | {
      readonly kind: 'review';
      readonly reviewReason: 'receipt_mismatch' | 'inconsistent_rpc';
      readonly outcomes: readonly SolanaAttemptOutcomeChange[];
    }
  | {
      readonly kind: 'attempts_dead';
      readonly holdReason: SolanaHoldReason | null;
      readonly failureClass: 'needs_review' | 'bug' | null;
      /** A landed failure whose class sets the latch (§9.2: bug, config, 6014). */
      readonly latch: ErrorClassification | null;
      readonly outcomes: readonly SolanaAttemptOutcomeChange[];
    }
  | {
      readonly kind: 'live';
      /** Stored wires of the live attempts, to rebroadcast if allowed. */
      readonly wires: readonly string[];
      readonly outcomes: readonly SolanaAttemptOutcomeChange[];
    }
  | {
      readonly kind: 'wait';
      readonly outcomes: readonly SolanaAttemptOutcomeChange[];
    };

/** §9.2 "Attempt outcomes" for one attempt, or null when it does not move. */
function outcomeOf(
  attempt: SolanaWithdrawAttempt,
  status: SolanaSignatureStatus | null | undefined,
  height: bigint,
):
  | (SolanaAttemptOutcomeChange & { classification?: ErrorClassification })
  | null {
  if (TERMINAL.has(attempt.outcome)) return null;
  if (status && status.confirmationStatus === 'finalized') {
    if (status.err === null) return { n: attempt.n, outcome: 'landed' };
    const classification = classifyTransactionError({
      err: status.err,
      instructions: CLAIM_INSTRUCTION_KINDS,
    });
    return {
      n: attempt.n,
      outcome: 'failed',
      errorCode: classification.code ?? null,
      errorName: classification.name ?? null,
      classification,
    };
  }
  if (!status && height > BigInt(attempt.last_valid_block_height)) {
    return { n: attempt.n, outcome: 'dead' };
  }
  return null;
}

/**
 * Which landed failure decides T10 / T11 when several attempts failed: the
 * one that needs the most care. `already_claimed` with no receipt at
 * `finalized` is an inconsistent view (§3.8), handled by the caller.
 */
const CLASS_PRIORITY: readonly ErrorClassification['class'][] = [
  'bug',
  'needs_review',
  'already_claimed',
  'config',
  'hold',
  'retry',
];

export function decideSolanaReconcile(
  input: SolanaReconcileInput,
): SolanaReconcileDecision {
  const moves = input.attempts.map((attempt) => ({
    attempt,
    move: outcomeOf(
      attempt,
      input.statuses.get(attempt.signature),
      input.height,
    ),
  }));
  const outcomes: SolanaAttemptOutcomeChange[] = moves
    .filter((entry) => entry.move !== null)
    .map(({ move }) => ({
      n: move!.n,
      outcome: move!.outcome,
      ...(move!.errorCode === undefined ? {} : { errorCode: move!.errorCode }),
      ...(move!.errorName === undefined ? {} : { errorName: move!.errorName }),
    }));
  const effective = moves.map(({ attempt, move }) => ({
    attempt,
    outcome: move?.outcome ?? attempt.outcome,
    classification: move?.classification,
  }));
  const succeeded = (finalizedOnly: boolean) =>
    effective
      .map(({ attempt }) => ({
        attempt,
        status: input.statuses.get(attempt.signature),
      }))
      .find(
        ({ status }) =>
          status !== null &&
          status !== undefined &&
          status.err === null &&
          (!finalizedOnly || status.confirmationStatus === 'finalized'),
      );
  const landed = succeeded(true);

  if (input.receipt.outcome === 'match') {
    if (landed) {
      return {
        kind: 'finalize',
        signature: landed.attempt.signature,
        landedSlot: landed.status!.slot,
        foreign: false,
        outcomes,
      };
    }
    // The status read came after the receipt read, possibly from a node that
    // has our landing only at `processed` or `confirmed` so far. That is not
    // a foreign landing: wait a tick instead of latching the rail.
    if (succeeded(false)) return { kind: 'wait', outcomes };
    return {
      kind: 'finalize',
      signature: null,
      landedSlot: input.receiptSlot,
      foreign: true,
      outcomes,
    };
  }
  if (input.receipt.outcome === 'mismatch') {
    return { kind: 'review', reviewReason: 'receipt_mismatch', outcomes };
  }

  // No receipt at finalized slot R.
  if (landed) {
    // A landing after R is a race between the two reads, not an
    // inconsistency: the next tick's receipt read will see it.
    return landed.status!.slot <= input.receiptSlot
      ? { kind: 'review', reviewReason: 'inconsistent_rpc', outcomes }
      : { kind: 'wait', outcomes };
  }
  if (input.receiptSeenAt) {
    return input.now.getTime() - input.receiptSeenAt.getTime() <=
      SOLANA_RECEIPT_SEEN_GRACE_MS
      ? { kind: 'wait', outcomes }
      : { kind: 'review', reviewReason: 'inconsistent_rpc', outcomes };
  }
  if (
    effective.length > 0 &&
    effective.every(({ outcome }) => DEAD.has(outcome))
  ) {
    const failures = effective
      .map(
        ({ classification, attempt }) =>
          classification ?? classifyStored(attempt),
      )
      .filter((value): value is ErrorClassification => value !== null);
    const decisive = CLASS_PRIORITY.map((cls) =>
      failures.find((failure) => failure.class === cls),
    ).find((failure) => failure !== undefined);
    if (decisive?.class === 'already_claimed') {
      return { kind: 'review', reviewReason: 'inconsistent_rpc', outcomes };
    }
    return {
      kind: 'attempts_dead',
      holdReason:
        decisive?.class === 'config'
          ? 'config_mismatch'
          : decisive?.class === 'hold'
            ? (decisive.holdReason ?? 'vault_low')
            : null,
      failureClass:
        decisive?.class === 'bug' || decisive?.class === 'needs_review'
          ? decisive.class
          : null,
      latch: decisive?.haltLatch ? decisive : null,
      outcomes,
    };
  }
  const wires = effective
    .filter(
      ({ attempt, outcome }) =>
        !TERMINAL.has(outcome) &&
        input.height <= BigInt(attempt.last_valid_block_height),
    )
    .map(({ attempt }) => attempt.wire_base64);
  if (wires.length > 0) return { kind: 'live', wires, outcomes };
  return { kind: 'wait', outcomes };
}

/**
 * An attempt marked `failed` on an earlier tick, re-classified from what was
 * stored. The failing instruction index is not stored, so the names that
 * depend on it (§3.7) are matched first; other numbers are program or Anchor
 * codes; other names are transaction-level errors (§9.1).
 */
function classifyStored(
  attempt: SolanaWithdrawAttempt,
): ErrorClassification | null {
  if (attempt.outcome !== 'failed') return null;
  const name = attempt.error_name ?? undefined;
  const code = attempt.error_code ?? undefined;
  switch (name) {
    case 'InvalidOwner':
      return classifyInstructionError({
        instruction: 'create_associated_token_idempotent',
        error: { custom: 0 },
      });
    case 'IllegalOwner':
      return classifyInstructionError({
        instruction: 'create_associated_token_idempotent',
        error: { name },
      });
    case 'ResultWithNegativeLamports':
      return classifyInstructionError({
        instruction: 'claim',
        error: { custom: 1 },
        logs: ['insufficient lamports'],
      });
    case 'AccountAlreadyInUse':
      return classifyInstructionError({
        instruction: 'claim',
        error: { custom: 0 },
      });
    default:
      break;
  }
  if (typeof code === 'number' && code >= 100)
    return classifyProgramErrorCode(code);
  return classifyTransactionLevelError(
    typeof name === 'string' ? name : 'Unknown',
  );
}
