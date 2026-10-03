import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { Types, type ClientSession } from 'mongoose';

import { AdminActivityService } from 'src/admin/activity/admin-activity.service';
import {
  assertInScope,
  marketCodesOf,
  type AdminCountrySet,
} from 'src/admin/scope/admin-geo-scope';
import { SolanaFlowHeartbeatService } from 'src/ops-alert/solana-flow-heartbeat.service';

import { isWithdrawalSettlementsEnabled } from '../withdraw-gate';
import {
  solanaAdminRailView,
  solanaAdminRowView,
  type SolanaAdminLatchCause,
  type SolanaAdminRailView,
  type SolanaAdminRowView,
} from './solana-admin-views';
import {
  parseSolanaAdminReason,
  type SolanaAdminActor,
} from './solana-allowlist.service';
import { isStrictBase58 } from './solana-base58';
import {
  SOLANA_REVIEW_REASONS,
  transitionSolanaClaim,
  type SolanaClaimRefusal,
  type SolanaReviewReason,
  type SolanaUnavailableReason,
} from './solana-claim-state';
import {
  isSolanaLatchSet,
  SolanaHaltLatchService,
} from './solana-halt-latch.service';
import {
  SolanaLedgerTransitions,
  type SolanaClaimLedger,
  type SolanaClaimRow,
} from './solana-ledger-transitions';
import { isSolanaWithdrawEnabled } from './solana-rail-config';
import {
  SOLANA_RAIL_ENV,
  SOLANA_RAIL_RECHECK_MS,
  SolanaRailStatusService,
} from './solana-rail-status.service';
import { SolanaReconcilerService } from './solana-reconciler.service';
import { solanaRefusal, solanaRailUnavailable } from './solana-refusal';
import { SOLANA_RAIL_CLOCK } from './solana-sender.service';
import {
  SOLANA_VAULT_CONFIG_FIELDS,
  type SolanaVaultConfigValues,
} from './solana-watcher-checks';
import { SolanaWatcherStore } from './solana-watcher-store';

/** Audit actions of contract v0 §7.3. */
export const SOLANA_REVERIFIED_ACTION = 'withdraw.solana_reverified';
export const SOLANA_RETRIED_ACTION = 'withdraw.solana_retried';
export const SOLANA_RAIL_RESUMED_ACTION = 'withdraw.solana_rail_resumed';

const OBJECT_ID_HEX = /^[0-9a-f]{24}$/;
const PAYOUT_ID_HEX = /^[0-9a-f]{64}$/;
const U64_DECIMAL = /^(0|[1-9][0-9]{0,19})$/;
const U64_MAX = 2n ** 64n - 1n;
/** The oldest status snapshot retry trusts, as the gates (two rechecks). */
const SNAPSHOT_MAX_AGE_MS = 2 * SOLANA_RAIL_RECHECK_MS;
const REVIEW_REASONS: ReadonlySet<string> = new Set(SOLANA_REVIEW_REASONS);

const DEAD: ReadonlySet<string> = new Set(['dead', 'failed']);

function parseWithdrawalId(value: unknown): Types.ObjectId {
  if (typeof value !== 'string' || !OBJECT_ID_HEX.test(value)) {
    throw solanaRefusal(
      400,
      'SOLANA_INVALID_ID',
      'The withdrawal id must be 24 lowercase hex characters.',
    );
  }
  return new Types.ObjectId(value);
}

function parseAcknowledgedPayoutId(value: unknown): string {
  if (typeof value !== 'string' || !PAYOUT_ID_HEX.test(value)) {
    throw solanaRefusal(
      400,
      'SOLANA_INVALID_ID',
      'acknowledged_payout_id must be 64 lowercase hex characters.',
    );
  }
  return value;
}

function stateConflict(state: unknown, message: string) {
  return solanaRefusal(409, 'SOLANA_ADMIN_STATE_CONFLICT', message, {
    claim_state: state,
  });
}

function ackMismatch(message: string) {
  return solanaRefusal(409, 'SOLANA_ADMIN_ACK_MISMATCH', message);
}

/** The 409 or 503 of §7.3 for a refused admin transition. */
function adminRefusal(row: SolanaClaimRow, refusal: SolanaClaimRefusal) {
  switch (refusal.reason) {
    case 'ack_mismatch':
      return ackMismatch(
        'acknowledged_payout_id does not equal the stored payout id.',
      );
    case 'rail_unavailable':
      return solanaRailUnavailable(refusal.unavailableReason ?? 'maintenance');
    case 'lease_live':
      return stateConflict(
        row.solana_claim_state,
        'A sender holds this withdrawal right now. Try again after its lease ends.',
      );
    case 'attempt_live':
      return stateConflict(
        row.solana_claim_state,
        'An attempt of this withdrawal is not proven dead yet.',
      );
    case 'review_reason_not_retryable':
      return stateConflict(
        row.solana_claim_state,
        'This review reason needs investigation, not a resend.',
      );
    default:
      return stateConflict(
        row.solana_claim_state,
        'The withdrawal is not in a state this action allows.',
      );
  }
}

const liveAttempts = (row: SolanaClaimRow): number =>
  (row.solana_attempts ?? []).filter((attempt) => !DEAD.has(attempt.outcome))
    .length;

/**
 * The observed vault roles and caps a `vault_config_changed` cause recorded
 * (§9.3 step 1), or null when any value is not well formed: base58 keys and
 * canonical u64 caps, exactly as the watcher stores its expectation.
 */
function observedVaultConfig(
  evidence: Record<string, unknown>,
): { vault: string; expected: SolanaVaultConfigValues } | null {
  const vault = evidence.vault;
  if (!isStrictBase58(vault, 32)) return null;
  const keysOk = (['admin', 'guardian', 'claim_authority'] as const).every(
    (field) => isStrictBase58(evidence[field], 32),
  );
  const capsOk = (['max_per_claim', 'max_per_day'] as const).every((field) => {
    const value = evidence[field];
    return (
      typeof value === 'string' &&
      U64_DECIMAL.test(value) &&
      BigInt(value) <= U64_MAX
    );
  });
  if (!keysOk || !capsOk) return null;
  return {
    vault,
    expected: Object.fromEntries(
      SOLANA_VAULT_CONFIG_FIELDS.map((field) => [field, evidence[field]]),
    ) as SolanaVaultConfigValues,
  };
}

/** The newest `vault_config_changed` cause; a later entry wins a tie. */
function newestVaultConfigCause(
  causes: readonly SolanaAdminLatchCause[],
): SolanaAdminLatchCause | null {
  let newest: SolanaAdminLatchCause | null = null;
  for (const cause of causes) {
    if (cause.reason !== 'vault_config_changed') continue;
    if (!newest || cause.at.getTime() >= newest.at.getTime()) newest = cause;
  }
  return newest;
}

/**
 * #2991 (plan step A7) — the Solana rail's admin row and rail actions
 * (contract v0 §7.3), the subset needed to operate a devnet test:
 *
 * - `view`: the admin row view, scoped to the row owner's market.
 * - `reverify` (T13): the reconciler's read path once for the row; never
 *   sends. `409` for a live lease or a terminal row, `503
 *   SOLANA_OUTCOME_UNKNOWN` on any chain failure with the state unchanged.
 * - `retry` (T14): `needs_review` to `reserved`, due now, with five more
 *   attempts, only when every attempt is dead, the review reason is
 *   retryable and the acknowledged payout id is exact; `503` while the rail
 *   cannot send.
 * - `resume`: clears the halt latch by CAS on the acknowledged version and,
 *   for a cleared `vault_config_changed` cause, replaces the watcher's
 *   `expected_vault_config` with the newest such cause's observed values,
 *   all in one transaction (§7.8).
 * - `rail`: the `GET rail` body.
 *
 * Every mutating action validates its `reason` first, and writes its
 * `appendRequired` audit row in the same transaction as its state change,
 * so a failed audit write aborts the action. Input is validated before any
 * read; the row owner's market is checked before any state check.
 *
 * Not here, deliberately: `cancel` and the §9.5 release proof. It is the
 * one admin path that returns a reservation, so the one that can pay a
 * member twice; it ships in its own reviewed PR.
 */
@Injectable()
export class SolanaAdminActionsService {
  private readonly logger = new Logger(SolanaAdminActionsService.name);
  private readonly clock: () => Date;

  constructor(
    @Inject(SolanaLedgerTransitions)
    private readonly ledger: SolanaClaimLedger,
    private readonly reconciler: SolanaReconcilerService,
    private readonly latch: SolanaHaltLatchService,
    private readonly status: SolanaRailStatusService,
    private readonly watcherStore: SolanaWatcherStore,
    private readonly heartbeat: SolanaFlowHeartbeatService,
    private readonly adminActivity: AdminActivityService,
    @Inject(SOLANA_RAIL_ENV)
    private readonly env: NodeJS.ProcessEnv,
    @Optional() @Inject(SOLANA_RAIL_CLOCK) clock?: () => Date,
  ) {
    this.clock = clock ?? (() => new Date());
  }

  /** `GET withdrawals/:id`. */
  async view(input: {
    readonly id: unknown;
    readonly countrySet: AdminCountrySet;
  }): Promise<SolanaAdminRowView> {
    const row = await this.scopedRow(
      parseWithdrawalId(input.id),
      input.countrySet,
    );
    return solanaAdminRowView(
      row as unknown as Record<string, unknown>,
      this.clock(),
    );
  }

  /** `POST withdrawals/:id/reverify` (T13). */
  async reverify(input: {
    readonly id: unknown;
    readonly reason: unknown;
    readonly actor: SolanaAdminActor;
    readonly countrySet: AdminCountrySet;
  }): Promise<SolanaAdminRowView> {
    const id = parseWithdrawalId(input.id);
    const reason = parseSolanaAdminReason(input.reason);
    const row = await this.scopedRow(id, input.countrySet);
    const withdrawalId = id.toHexString();

    const result = await this.reconciler.reverify(row, (transition, session) =>
      this.adminActivity.appendRequired(
        {
          actor_type: 'admin',
          actor_id: input.actor.id,
          actor_label: input.actor.label,
          action: SOLANA_REVERIFIED_ACTION,
          entity_type: 'withdraw',
          entity_id: withdrawalId,
          summary: transition.changed
            ? `Reverified Solana USDC withdrawal ${withdrawalId.slice(-6)}: ${String(transition.from)} to ${transition.to}.`
            : `Reverified Solana USDC withdrawal ${withdrawalId.slice(-6)}: no change (${transition.to}).`,
          metadata: {
            transition: transition.id,
            from_state: transition.from,
            to_state: transition.to,
            changed: transition.changed,
            reason,
          },
          occurred_at: this.clock(),
        },
        session ?? undefined,
      ),
    );
    switch (result.kind) {
      case 'refused':
        throw adminRefusal(row, { ok: false, reason: result.reason });
      case 'outcome_unknown':
        throw solanaRefusal(
          503,
          'SOLANA_OUTCOME_UNKNOWN',
          'The chain could not be read, so nothing changed. Try again shortly.',
          { withdrawal_id: withdrawalId },
        );
      case 'conflict':
        throw await this.lostRace(id);
      case 'done':
        return this.view({ id: withdrawalId, countrySet: 'all' });
      default: {
        const unknown: never = result;
        throw new Error(`Unknown reverify result: ${JSON.stringify(unknown)}`);
      }
    }
  }

  /** `POST withdrawals/:id/retry` (T14). */
  async retry(input: {
    readonly id: unknown;
    readonly acknowledgedPayoutId: unknown;
    readonly reason: unknown;
    readonly actor: SolanaAdminActor;
    readonly countrySet: AdminCountrySet;
  }): Promise<SolanaAdminRowView> {
    const id = parseWithdrawalId(input.id);
    const reason = parseSolanaAdminReason(input.reason);
    const acknowledged = parseAcknowledgedPayoutId(input.acknowledgedPayoutId);
    const row = await this.scopedRow(id, input.countrySet);
    const withdrawalId = id.toHexString();
    const now = this.clock();
    const storedReason = row.solana_review_reason;
    const reviewReason =
      typeof storedReason === 'string' && REVIEW_REASONS.has(storedReason)
        ? (storedReason as SolanaReviewReason)
        : null;

    const transition = transitionSolanaClaim(
      {
        state: row.solana_claim_state ?? null,
        leaseLive:
          row.solana_lease_until !== undefined && row.solana_lease_until > now,
        attemptsUsed: row.solana_attempts?.length ?? 0,
        liveAttempts: liveAttempts(row),
        attemptLimit: row.solana_attempt_limit ?? 0,
        receiptSeen:
          row.solana_receipt_seen_at !== undefined &&
          row.solana_receipt_seen_at !== null,
        reviewReason,
      },
      {
        type: 'admin_retry',
        // Exact, case-sensitive string equality (§7.3).
        payoutIdAcknowledged: acknowledged === row.solana_payout_id,
        railUnavailable: await this.retryRailUnavailable(),
      },
    );
    if (transition.ok === false) throw adminRefusal(row, transition);

    const attemptLimit = (row.solana_attempt_limit ?? 0) + 5;
    const moved = await this.ledger.runTransaction(async (session) => {
      const applied = await this.ledger.retry({
        id,
        reviewReason: reviewReason as SolanaReviewReason,
        payoutId: acknowledged,
        attemptCount: row.solana_attempts?.length ?? 0,
        now,
        session,
      });
      if (!applied) return false;
      await this.adminActivity.appendRequired(
        {
          actor_type: 'admin',
          actor_id: input.actor.id,
          actor_label: input.actor.label,
          action: SOLANA_RETRIED_ACTION,
          entity_type: 'withdraw',
          entity_id: withdrawalId,
          summary: `Retried Solana USDC withdrawal ${withdrawalId.slice(-6)}: back to reserved with ${attemptLimit} attempts allowed.`,
          metadata: {
            transition: transition.id,
            from_state: transition.from,
            to_state: transition.to,
            review_reason: reviewReason,
            attempt_limit: attemptLimit,
            reason,
          },
          occurred_at: now,
        },
        session,
      );
      return true;
    });
    if (!moved) throw await this.lostRace(id);
    this.logger.log(
      `solana_admin_retried withdrawal=${withdrawalId} attempt_limit=${attemptLimit}`,
    );
    return this.view({ id: withdrawalId, countrySet: 'all' });
  }

  /** `POST rail/resume` (§7.8). Rail-level: the caller checked HQ access. */
  async resume(input: {
    readonly acknowledgedVersion: unknown;
    readonly reason: unknown;
    readonly actor: SolanaAdminActor;
  }): Promise<SolanaAdminRailView> {
    const reason = parseSolanaAdminReason(input.reason);
    const version = input.acknowledgedVersion;
    // Integer equality (§7.3): anything else can never equal the version.
    if (
      typeof version !== 'number' ||
      !Number.isSafeInteger(version) ||
      version < 0
    ) {
      throw ackMismatch('acknowledged_version must equal the latch version.');
    }
    const at = this.clock();

    await this.ledger.runTransaction(async (session) => {
      const current = await this.latch.read(session);
      // The gates' fail-closed rule: a document that does not say
      // `halted: false` pauses the rail, so it can be resumed.
      if (!current || !isSolanaLatchSet(current)) {
        throw solanaRefusal(
          409,
          'SOLANA_LATCH_NOT_SET',
          'The rail is not halted, so there is nothing to resume.',
        );
      }
      if (current.version !== version) {
        throw ackMismatch(
          'A cause was added after you read the latch. Read it again and acknowledge the new version.',
        );
      }
      const cleared = await this.latch.clear({
        acknowledgedVersion: version,
        clearedBy: input.actor.id,
        clearReason: reason,
        at,
        session,
      });
      if (!cleared.cleared) {
        throw ackMismatch(
          'The latch changed while resuming. Read it again and acknowledge the new version.',
        );
      }
      const replaced = await this.acknowledgeVaultConfig(
        cleared.causes,
        session,
      );
      await this.adminActivity.appendRequired(
        {
          actor_type: 'admin',
          actor_id: input.actor.id,
          actor_label: input.actor.label,
          action: SOLANA_RAIL_RESUMED_ACTION,
          entity_type: 'solana_rail',
          entity_id: 'halt',
          summary: `Resumed the Solana USDC rail: cleared ${cleared.causes.length} halt cause(s) at version ${version}.`,
          // Reasons and setters only; the latch keeps the full causes in
          // `last_cleared_causes`.
          metadata: {
            acknowledged_version: version,
            reason,
            cleared_causes: cleared.causes.map((cause) => ({
              reason: cause.reason,
              set_by: cause.set_by,
              at: cause.at.toISOString(),
            })),
            expected_vault_config: replaced,
          },
          occurred_at: at,
        },
        session,
      );
    });
    this.logger.warn(`solana_rail_resumed version=${version}`);
    return this.rail();
  }

  /** `GET rail` (§7.3). Rail-level: the caller checked HQ access. */
  async rail(): Promise<SolanaAdminRailView> {
    const now = this.clock();
    const snapshot =
      await this.status.ensureFreshForObservation(SNAPSHOT_MAX_AGE_MS);
    const [latch, observation, totals, ages] = await Promise.all([
      this.latch.read(),
      this.watcherStore.readObservation(),
      this.ledger.railTotals(),
      this.heartbeat.lastOkAgesSeconds(now),
    ]);
    return solanaAdminRailView({
      config: snapshot.config,
      settlements: this.settlementsOn(),
      incomplete: snapshot.incomplete,
      attested: snapshot.attestation.ok,
      latch,
      observation,
      outstandingAtomic: totals.outstandingAtomic,
      needsReviewCount: totals.needsReviewCount,
      heartbeatAgeSeconds: ages,
    });
  }

  /**
   * §7.8: the newest cleared `vault_config_changed` cause becomes the
   * watcher's expectation. Returns what was written, or null. A cause with
   * malformed values replaces nothing: the watcher re-latches on its next
   * tick if the difference still holds, with a fresh cause to acknowledge.
   */
  private async acknowledgeVaultConfig(
    causes: readonly SolanaAdminLatchCause[],
    session: ClientSession,
  ): Promise<SolanaVaultConfigValues | null> {
    const cause = newestVaultConfigCause(causes);
    if (!cause) return null;
    const observed = observedVaultConfig(cause.evidence ?? {});
    if (!observed) {
      this.logger.warn(
        'solana_rail_resume_vault_config_unreadable replaced=false',
      );
      return null;
    }
    const replaced = await this.watcherStore.replaceExpectedVaultConfig({
      vault: observed.vault,
      expected: observed.expected,
      session,
    });
    return replaced ? observed.expected : null;
  }

  /**
   * §7.3 retry and cancel: `disabled` while SOLANA_WITHDRAW_ENABLED is off,
   * `paused` while settlements are off or the latch is set (an unreadable
   * latch is set), `maintenance` while the config is incomplete.
   */
  private async retryRailUnavailable(): Promise<SolanaUnavailableReason | null> {
    if (!isSolanaWithdrawEnabled(this.env)) return 'disabled';
    if (!this.settlementsOn() || (await this.latch.isHalted())) {
      return 'paused';
    }
    const snapshot = await this.status.ensureFresh(SNAPSHOT_MAX_AGE_MS);
    if (
      !snapshot.attestation.ok ||
      snapshot.incomplete.length > 0 ||
      Date.now() - snapshot.checkedAt > SNAPSHOT_MAX_AGE_MS
    ) {
      return 'maintenance';
    }
    return null;
  }

  private settlementsOn(): boolean {
    // `?? ''` keeps an absent key from falling to the process.env default.
    return isWithdrawalSettlementsEnabled(
      this.env.WITHDRAWAL_SETTLEMENTS_ENABLED ?? '',
      this.env.WITHDRAWALS_ENABLED ?? '',
    );
  }

  /** A `method: 'solana_usdc'` row the admin's markets cover (§7.3). */
  private async scopedRow(
    id: Types.ObjectId,
    countrySet: AdminCountrySet,
  ): Promise<SolanaClaimRow> {
    const row = await this.ledger.findClaim(id);
    if (!row) {
      throw solanaRefusal(
        404,
        'SOLANA_WITHDRAWAL_NOT_FOUND',
        'No USDC withdrawal has this id.',
      );
    }
    // The existing refusal; a row with no market is outside every country.
    assertInScope(marketCodesOf(row), countrySet);
    return row;
  }

  /** The compare-and-set was lost: report the state the row is in now. */
  private async lostRace(id: Types.ObjectId) {
    const current = await this.ledger.findClaim(id);
    return stateConflict(
      current?.solana_claim_state ?? null,
      'The withdrawal changed while this action ran. Read it again.',
    );
  }
}
