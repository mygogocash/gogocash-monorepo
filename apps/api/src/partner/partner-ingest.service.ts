import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import mongoose, { Model, Types } from 'mongoose';

import {
  QuestOutbox,
  QuestOutboxDocument,
} from 'src/quest-task-engine/schemas/quest-outbox.schema';
import { UserIdentityService } from 'src/user/user-identity.service';

import {
  CELO_ACTION_VERIFIER,
  type CeloActionVerifier,
  type CeloVerifierRejection,
} from './chain/celo-action-verifier';
import type { PartnerEventInputDto } from './dto/partner-events.dto';
import { PartnerCircuitBreakerService } from './partner-circuit-breaker.service';
import type { AuthenticatedPartnerRequest } from './partner-credential.guard';
import { PartnerIdentityReattributionService } from './partner-identity-reattribution.service';
import {
  buildPartnerActionOutboxDoc,
  partnerActionLegacySourceEventIdRegex,
  partnerActionSourceEventId,
} from './partner-outbox-emit';
import {
  PARTNER_ACTION_SOURCE_TYPE,
  type PartnerAction,
  type PartnerEventOutcome,
} from './partner-program.contract';
import { PartnerRegistryService } from './partner-registry.service';
import { evaluatePartnerIngestStatus } from './partner-status-gate';
import {
  PartnerEventReceipt,
  PartnerEventReceiptDocument,
  type PartnerQuarantineReason,
  type PartnerRejectionCode,
} from './schemas/partner-event-receipt.schema';

/**
 * One line item in the batch response. Always includes `event_id` so a
 * partner can reconcile its retry state without positional dependence on
 * the request array.
 */
export interface PartnerEventOutcomeResult {
  event_id: string;
  outcome: PartnerEventOutcome;
  /** Populated when `outcome === 'quarantined'`. */
  quarantine_reason?: PartnerQuarantineReason;
  /** Populated when `outcome === 'rejected'`. */
  rejection_code?: PartnerRejectionCode;
  /** Human-readable message — only for `rejected` so partners can debug. */
  rejection_message?: string;
  /**
   * Sandbox-only preview: for `accepted` outcomes on a sandbox credential
   * we return the list of task_keys the event WOULD match if it were live.
   * Empty array on a real-live receipt so a partner integrating against
   * sandbox can see the reward wiring without triggering it. Phase 8
   * enriches this with resolved quest_task_ids once ledger writes land.
   */
  would_match_tasks?: string[];
}

export interface PartnerIngestBatchResult {
  outcomes: PartnerEventOutcomeResult[];
}

/**
 * Per-event context assembled once per iteration. Kept as an interface so
 * the individual decision helpers stay narrow: none of them read the raw
 * DTO directly, which makes accidentally trusting an unvalidated field a
 * compile-time error.
 */
interface EventContext {
  event_id: string;
  action_key: string;
  action: PartnerAction | null;
  external_user_id: string | null;
  identity_provider: string;
  occurred_at: Date | null;
  amount: number | null;
  tx_hash: string | null;
  log_index: number | null;
  chain_id: number | null;
  raw: PartnerEventInputDto;
}

/**
 * `PartnerIngestService` — implements POST /partner/v1/events (#1060 Phase 6).
 *
 * ## What this file does NOT do (deliberate)
 *
 * - It NEVER writes to the ledger, QuestOutbox, or any reward table.
 *   Phase 8 is what wires accepted receipts into the outbox pipeline.
 *   This file only lands rows in `partner_event_receipts`.
 *
 * - It NEVER 400s for a single bad event. The batch always returns 200
 *   with a per-event outcome. A batch-level 4xx would let one malformed
 *   entry rot 499 legitimate ones on retry.
 *
 * - It NEVER attempts on-chain verification when the concrete
 *   `CeloActionVerifier` isn't injected. Phase 6 is DB + identity only;
 *   Phase 7 provides the concrete verifier and the presence check
 *   tightens automatically.
 *
 * ## Sandbox behavior
 *
 * When the caller's credential is `env === 'sandbox'`:
 *
 * - The event is validated against the live partner registry (same action
 *   catalog, same chain config) so a partner can dry-run its integration
 *   under production rules.
 * - `outcome=accepted` receipts still land in `partner_event_receipts` so
 *   the partner can see them in the admin console, but with `credential_env
 *   = 'sandbox'` so downstream Phase 8 outbox writes MUST filter them out.
 * - Accepted results include a `would_match_tasks` array of the partner's
 *   configured action keys so the integrator can wire against the visible
 *   preview. Empty for live receipts (the real outbox will emit them
 *   when Phase 8 lands).
 *
 * ## Idempotency
 *
 * Uniqueness on `(partner_key, event_id)` in `partner_event_receipts` is
 * the sole idempotency contract. A duplicate insert throws MongoServerError
 * with `code === 11000`, which we catch and rewrite to
 * `outcome=duplicate`. We never rely on an application-level "check then
 * write" — that would race under retries.
 */
@Injectable()
export class PartnerIngestService {
  private readonly logger = new Logger(PartnerIngestService.name);

  constructor(
    @InjectModel(PartnerEventReceipt.name)
    private readonly receiptModel: Model<PartnerEventReceiptDocument>,
    private readonly registry: PartnerRegistryService,
    private readonly identities: UserIdentityService,
    private readonly circuitBreaker: PartnerCircuitBreakerService,
    // Optional so unit tests that don't exercise the live outbox path can
    // still construct the service without a QuestOutbox model. In production
    // the ProviderModule always binds it; a missing binding at runtime is
    // logged loudly (see emitPartnerOutbox) so a misconfigured module cannot
    // silently swallow the awarding side of the pipeline.
    @Optional()
    @InjectModel(QuestOutbox.name)
    private readonly outboxModel: Model<QuestOutboxDocument> | null = null,
    @Optional()
    @Inject(CELO_ACTION_VERIFIER)
    private readonly chainVerifier: CeloActionVerifier | null = null,
    // Optional: promote identity-quarantine receipts on partner retry when
    // the user linked after the original park. Production always binds it.
    // Explicit @Inject — SWC does not emit design:type metadata reliably.
    @Optional()
    @Inject(PartnerIdentityReattributionService)
    private readonly identityReattributor: PartnerIdentityReattributionService | null = null,
  ) {}

  async ingestBatch(input: {
    partner: AuthenticatedPartnerRequest;
    events: PartnerEventInputDto[];
  }): Promise<PartnerIngestBatchResult> {
    // Load the partner config once per batch. If the partner has been
    // deleted between credential-verify and here (rare but possible),
    // every event in the batch legitimately fails identity resolution
    // upstream; we still record a rejection per event rather than a
    // batch-level 5xx.
    const partnerConfig = await this.loadPartnerOrNull(
      input.partner.partner_key,
    );

    const perPartnerMax =
      partnerConfig?.ingest_limits?.max_batch ?? Number.MAX_SAFE_INTEGER;
    // The DTO already caps at 500; the per-partner cap can only be tighter.
    // Events beyond the partner's cap are marked rejected rather than
    // silently dropped so the partner sees the truncation.
    const outcomes: PartnerEventOutcomeResult[] = [];
    for (let i = 0; i < input.events.length; i++) {
      const event = input.events[i];
      if (i >= perPartnerMax) {
        outcomes.push(
          await this.recordRejection({
            partner: input.partner,
            event_id: event?.event_id ?? `<index:${i}>`,
            action_key: event?.action_key ?? '<unknown>',
            code: 'INVALID_PAYLOAD',
            message: `Batch exceeds partner max_batch=${perPartnerMax}.`,
            configRevision: partnerConfig?.config_revision ?? 0,
          }),
        );
        continue;
      }
      // One event's failure never breaks the loop — catch-all as a last
      // resort so an unexpected exception doesn't drop the remaining
      // outcomes on the floor.
      try {
        const outcome = await this.ingestOne({
          partner: input.partner,
          event,
          partnerConfig,
        });
        outcomes.push(outcome);
      } catch (error) {
        this.logger.error(
          `Unexpected ingest failure for partner=${input.partner.partner_key} event_id=${event?.event_id}: ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
        outcomes.push(
          await this.recordRejection({
            partner: input.partner,
            event_id: event?.event_id ?? '<unknown>',
            action_key: event?.action_key ?? '<unknown>',
            code: 'INVALID_PAYLOAD',
            message: 'Internal ingest error while processing this event.',
            configRevision: partnerConfig?.config_revision ?? 0,
          }),
        );
      }
    }
    return { outcomes };
  }

  private async ingestOne(input: {
    partner: AuthenticatedPartnerRequest;
    event: PartnerEventInputDto;
    partnerConfig: Awaited<
      ReturnType<PartnerRegistryService['getByKey']>
    > | null;
  }): Promise<PartnerEventOutcomeResult> {
    const { partner, event, partnerConfig } = input;
    const configRevision = partnerConfig?.config_revision ?? 0;

    // ---------- Shape-level rejects ----------
    const eventId = trimOrEmpty(event?.event_id);
    if (!eventId) {
      return this.recordRejection({
        partner,
        event_id: '<missing>',
        action_key: trimOrEmpty(event?.action_key) || '<unknown>',
        code: 'INVALID_PAYLOAD',
        message: 'event_id is required.',
        configRevision,
      });
    }
    const actionKey = trimOrEmpty(event?.action_key);
    if (!actionKey) {
      return this.recordRejection({
        partner,
        event_id: eventId,
        action_key: '<unknown>',
        code: 'INVALID_PAYLOAD',
        message: 'action_key is required.',
        configRevision,
      });
    }

    // ---------- Duplicate check via unique index ----------
    // Fast-path read; the unique index below is the real arbiter. This just
    // saves a scrypt-cost identity resolve when the partner is retrying.
    const alreadySeen = await this.receiptModel
      .findOne({ partner_key: partner.partner_key, event_id: eventId })
      .lean();
    if (alreadySeen) {
      // Identity may have linked after we parked PARTNER_IDENTITY_UNLINKED.
      // Promote on retry so a failed/raced link()-time reattribute cannot
      // permanently black-hole the award behind `duplicate`.
      if (
        alreadySeen.outcome === 'quarantined' &&
        alreadySeen.quarantine_reason === 'PARTNER_IDENTITY_UNLINKED' &&
        this.identityReattributor &&
        alreadySeen.identity_provider &&
        alreadySeen.external_user_id
      ) {
        const identity = await this.identities.findByProviderExternal(
          alreadySeen.identity_provider,
          alreadySeen.external_user_id,
        );
        if (identity?.user_id) {
          const promoted =
            await this.identityReattributor.promoteIdentityQuarantineReceipt({
              receipt: alreadySeen as typeof alreadySeen & {
                _id: Types.ObjectId;
                partner_key: string;
                credential_env: 'live' | 'sandbox';
                event_id: string;
                action_key: string;
                config_revision: number;
              },
              userId:
                identity.user_id instanceof Types.ObjectId
                  ? identity.user_id
                  : new Types.ObjectId(String(identity.user_id)),
            });
          if (promoted) {
            return {
              event_id: eventId,
              outcome: 'accepted',
            };
          }
        }
      }
      return {
        event_id: eventId,
        outcome: 'duplicate',
      };
    }

    // ---------- Action lookup ----------
    if (!partnerConfig) {
      return this.recordRejection({
        partner,
        event_id: eventId,
        action_key: actionKey,
        code: 'UNKNOWN_ACTION',
        message: `Partner "${partner.partner_key}" is not registered.`,
        configRevision,
      });
    }

    // Admin status is the operator money brake (Partners UI Suspend / draft).
    // Credential verify alone is not enough — an unrevoked live secret must
    // not mint while the partner app is suspended, draft, or still sandbox.
    const statusGate = evaluatePartnerIngestStatus(
      partnerConfig.status,
      partner.env,
    );
    if (statusGate.allowed === false) {
      return this.recordRejection({
        partner,
        event_id: eventId,
        action_key: actionKey,
        code: 'PARTNER_STATUS_BLOCKED',
        message: statusGate.message,
        configRevision,
      });
    }

    const action = (partnerConfig.actions ?? []).find(
      (a) => a.action_key === actionKey,
    );
    if (!action) {
      return this.recordRejection({
        partner,
        event_id: eventId,
        action_key: actionKey,
        code: 'UNKNOWN_ACTION',
        message: `action_key "${actionKey}" is not declared for this partner.`,
        configRevision,
      });
    }
    if (!action.enabled) {
      return this.recordRejection({
        partner,
        event_id: eventId,
        action_key: actionKey,
        code: 'ACTION_DISABLED',
        message: `action_key "${actionKey}" is currently disabled.`,
        configRevision,
      });
    }

    // ---------- occurred_at parse + replay window ----------
    const occurredAt = parseOccurredAt(event.occurred_at);
    if (!occurredAt) {
      return this.recordRejection({
        partner,
        event_id: eventId,
        action_key: actionKey,
        code: 'INVALID_PAYLOAD',
        message: 'occurred_at must be an ISO-8601 timestamp.',
        configRevision,
      });
    }
    const replayHours = partnerConfig.ingest_limits?.replay_window_hours ?? 24;
    const oldestAllowed = Date.now() - replayHours * 3_600_000;
    if (occurredAt.getTime() < oldestAllowed) {
      return this.recordRejection({
        partner,
        event_id: eventId,
        action_key: actionKey,
        code: 'REPLAY_WINDOW_EXCEEDED',
        message: `occurred_at is older than replay_window_hours=${replayHours}.`,
        configRevision,
      });
    }

    // ---------- Amount rules ----------
    // Chain-receipt actions MUST NOT carry a partner-attested amount — the
    // ERC-20 Transfer log is the source of truth. Amount-bearing
    // partner_attested / first_party actions MUST carry one.
    if (action.verification_mode === 'chain_receipt' && event.amount != null) {
      return this.recordRejection({
        partner,
        event_id: eventId,
        action_key: actionKey,
        code: 'AMOUNT_FORBIDDEN_FOR_CHAIN_RECEIPT',
        message:
          'chain_receipt events derive amount from the on-chain Transfer log; do not send `amount`.',
        configRevision,
      });
    }
    if (
      action.verification_mode !== 'chain_receipt' &&
      action.value_kind === 'amount_minor' &&
      (event.amount == null || !Number.isFinite(event.amount))
    ) {
      return this.recordRejection({
        partner,
        event_id: eventId,
        action_key: actionKey,
        code: 'AMOUNT_REQUIRED',
        message:
          'value_kind=amount_minor requires an integer `amount` in minor units.',
        configRevision,
      });
    }

    // ---------- Identity extraction ----------
    // `wallet` is a convenience alias for `external_user_id` when the
    // partner's identity model is wallet-based. Whichever the partner uses,
    // the resolved `identity_provider` string is what `UserIdentityService`
    // matches on — for MiniPay that is `'minipay'`, keyed off partner_key.
    const rawExternal =
      partnerConfig.identity.primary === 'wallet_address'
        ? (event.wallet ?? event.external_user_id)
        : (event.external_user_id ?? event.wallet);
    const externalUserId = trimOrEmpty(rawExternal);
    if (!externalUserId) {
      return this.recordRejection({
        partner,
        event_id: eventId,
        action_key: actionKey,
        code: 'IDENTITY_MISSING',
        message:
          partnerConfig.identity.primary === 'wallet_address'
            ? '`wallet` (or `external_user_id`) is required.'
            : '`external_user_id` is required.',
        configRevision,
      });
    }

    const identityProvider = partnerIdentityProvider(partner.partner_key);
    const canonicalExternal = canonicalizeExternal(
      identityProvider,
      externalUserId,
    );

    // ---------- Chain provenance (chain_receipt only) ----------
    if (action.verification_mode === 'chain_receipt') {
      if (
        !trimOrEmpty(event.tx_hash) ||
        typeof event.log_index !== 'number' ||
        typeof event.chain_id !== 'number'
      ) {
        return this.recordRejection({
          partner,
          event_id: eventId,
          action_key: actionKey,
          code: 'CHAIN_PROVENANCE_MISSING',
          message:
            'chain_receipt events require tx_hash, log_index, and chain_id.',
          configRevision,
        });
      }

      // Phase 7 verifier is mandatory for chain-receipt acceptance. Keep the
      // port optional at construction so isolated unit tests can omit it, but
      // fail closed at the money boundary if production wiring ever drifts.
      if (!partnerConfig.chain_config) {
        return this.recordRejection({
          partner,
          event_id: eventId,
          action_key: actionKey,
          code: 'CHAIN_VERIFICATION_FAILED',
          message:
            'Partner has no chain_config; refusing to accept chain_receipt event.',
          configRevision,
        });
      }
      if (!this.chainVerifier) {
        return this.recordRejection({
          partner,
          event_id: eventId,
          action_key: actionKey,
          code: 'CHAIN_VERIFICATION_FAILED',
          message:
            'Chain verifier is unavailable; refusing to accept chain_receipt event.',
          configRevision,
        });
      }
      const verifyInput = {
        partner_key: partner.partner_key,
        action_key: action.action_key,
        chain_id: event.chain_id,
        tx_hash: event.tx_hash,
        log_index: event.log_index,
        claimed_recipient: canonicalExternal,
        chain_config: {
          chain_id: partnerConfig.chain_config.chain_id,
          confirmations: partnerConfig.chain_config.confirmations,
          token_allowlist: partnerConfig.chain_config.token_allowlist,
        },
      };
      const result = await this.chainVerifier.verify(verifyInput);
      if (result.ok === false) {
        const rejection = result;
        return this.recordRejection({
          partner,
          event_id: eventId,
          action_key: actionKey,
          code: mapVerifierRejection(rejection.reason),
          message: `On-chain verification failed: ${rejection.reason}${
            rejection.detail ? ` (${rejection.detail})` : ''
          }.`,
          configRevision,
          occurred_at: occurredAt,
          external_user_id: canonicalExternal,
          identity_provider: identityProvider,
          tx_hash: event.tx_hash,
          log_index: event.log_index,
          chain_id: event.chain_id,
        });
      }
    }

    // ---------- Identity resolution ----------
    const identity = await this.identities.findByProviderExternal(
      identityProvider,
      canonicalExternal,
    );

    if (!identity) {
      // Quarantine: the partner told us about an event before the user
      // linked their account. `PartnerIdentityReattributionService` will
      // stamp this receipt with the user_id when the link finally lands.
      const context: EventContext = {
        event_id: eventId,
        action_key: actionKey,
        action,
        external_user_id: canonicalExternal,
        identity_provider: identityProvider,
        occurred_at: occurredAt,
        amount:
          action.verification_mode === 'chain_receipt'
            ? null
            : (event.amount ?? null),
        tx_hash: event.tx_hash ?? null,
        log_index: event.log_index ?? null,
        chain_id: event.chain_id ?? null,
        raw: event,
      };
      return this.writeReceipt({
        partner,
        context,
        outcome: 'quarantined',
        quarantine_reason: 'PARTNER_IDENTITY_UNLINKED',
        configRevision,
      });
    }

    // ---------- Accepted ----------
    const context: EventContext = {
      event_id: eventId,
      action_key: actionKey,
      action,
      external_user_id: canonicalExternal,
      identity_provider: identityProvider,
      occurred_at: occurredAt,
      amount:
        action.verification_mode === 'chain_receipt'
          ? null
          : (event.amount ?? null),
      tx_hash: event.tx_hash ?? null,
      log_index: event.log_index ?? null,
      chain_id: event.chain_id ?? null,
      raw: event,
    };

    // #1060 Phase 8 — Circuit breaker BEFORE accept. Kill switch and daily
    // cap trips must land as durable quarantine receipts (not raw rejects) so
    // ops can replay the receipt once the trip clears. Sandbox goes through
    // the same evaluation so an integrator sees the same behavior — but a
    // sandbox trip still cannot emit outbox (see the live guard below).
    //
    // attempted_points=1 is a lower-bound stand-in: the actual points a
    // matched quest task will mint are quest-scoped and not knowable at
    // ingest time. TODO(#1060): once we have per-quest partner point
    // projections we can raise this to the true worst-case value. Until
    // then the daily_point_cap effectively caps "accepted events per day
    // per partner", which matches how MiniPay's launch guardrail is set.
    const breakerDecision = await this.circuitBreaker.evaluate(
      {
        partner_key: partner.partner_key,
        action_key: actionKey,
        attempted_points: 1,
        detail: `credential=${partner.credential_id} env=${partner.env}`,
      },
      {
        dailyPointCap: partnerConfig.daily_point_cap ?? null,
        getAcceptedPointsToday: (partnerKey) =>
          this.countAcceptedPointsToday(partnerKey),
      },
    );
    if (breakerDecision.outcome === 'quarantine') {
      const quarantineReason: PartnerQuarantineReason =
        breakerDecision.reason === 'kill_switch'
          ? 'PARTNER_KILL_SWITCH_TRIPPED'
          : 'PARTNER_DAILY_CAP_EXHAUSTED';
      return this.writeReceipt({
        partner,
        context,
        outcome: 'quarantined',
        // Attribute the receipt to the resolved user even on quarantine — a
        // later manual replay by ops needs the user_id in hand, and the
        // breaker trip is the operator's fault, not the user's.
        user_id: identity.user_id,
        quarantine_reason: quarantineReason,
        configRevision,
      });
    }

    // #1060 Phase 8 — LIVE ONLY outbox emission. Sandbox integrators see the
    // action_key they WOULD credit against but the outbox stays empty so a
    // sandbox event cannot mint points. Order matters: emit outbox first
    // (idempotent via uniq_quest_outbox_source_event on (source_type,
    // source_event_id)) then write the receipt (idempotent via
    // uniq_partner_event on (partner_key, event_id)). If the receipt write
    // races and loses, the winning receipt already exists and outbox
    // dedup means we don't double-emit — either way the partner sees the
    // same accepted/duplicate outcome and the ledger only mints once.
    if (partner.env === 'live') {
      // Re-read the operator brake at the last safe point. A batch can spend
      // significant time in chain verification, so the snapshot loaded at
      // batch start is not authoritative enough for a live money-path write.
      const currentPartnerConfig = await this.loadPartnerOrNull(
        partner.partner_key,
      );
      const currentStatusGate = evaluatePartnerIngestStatus(
        currentPartnerConfig?.status,
        partner.env,
      );
      if (currentStatusGate.allowed === false) {
        return this.recordRejection({
          partner,
          event_id: eventId,
          action_key: actionKey,
          code: 'PARTNER_STATUS_BLOCKED',
          message: currentStatusGate.message,
          configRevision:
            currentPartnerConfig?.config_revision ?? configRevision,
        });
      }

      await this.emitPartnerOutbox({
        partnerKey: partner.partner_key,
        action,
        context,
        userId: identity.user_id,
        configRevision,
      });
    }

    return this.writeReceipt({
      partner,
      context,
      outcome: 'accepted',
      user_id: identity.user_id,
      configRevision,
      would_match_tasks:
        partner.env === 'sandbox' ? [action.action_key] : undefined,
    });
  }

  /**
   * Emit the QuestOutbox row for an accepted LIVE partner event. This is the
   * seam between Phase 6 ingest and Phase 8 quest reward wiring — see the
   * class docblock for the sandbox-vs-live guard and idempotency contract.
   *
   * A failed outbox write is a hard failure: we throw so the caller records
   * the ingest attempt as an unexpected error (and the partner retries with
   * the same event_id). Silently swallowing here would mean an accepted
   * receipt with no downstream award — the exact "money-path silent failure"
   * the CTO mandate refuses.
   */
  private async emitPartnerOutbox(input: {
    partnerKey: string;
    action: PartnerAction;
    context: EventContext;
    userId: Types.ObjectId;
    configRevision: number;
  }): Promise<void> {
    if (!this.outboxModel) {
      // Fail loudly rather than silently accept a live event with no outbox.
      // The module wiring binds QuestOutbox unconditionally in production;
      // this branch only fires when a misconfigured composition boots.
      throw new Error(
        'QuestOutbox model is not bound; refusing to accept live partner event without an outbox row.',
      );
    }
    // source_event_id / payload shape is shared with identity-quarantine
    // promotion via buildPartnerActionOutboxDoc — do not inline a second copy.
    const partnerKey = String(input.partnerKey ?? '')
      .trim()
      .toLowerCase();
    const eventId = String(input.context.event_id ?? '').trim();
    if (await this.hasPartnerOutboxForEvent(partnerKey, eventId)) {
      // Stable id already present, OR a legacy `:vN` orphan from before the
      // config_revision cutover. Either way the award side is covered —
      // creating again would double-credit after an admin revision bump.
      return;
    }
    try {
      await this.outboxModel.create(
        buildPartnerActionOutboxDoc({
          partnerKey,
          action: input.action,
          eventId,
          userId: input.userId,
          configRevision: input.configRevision,
          occurredAt: input.context.occurred_at,
          amountMinor: input.context.amount,
          txHash: input.context.tx_hash,
          logIndex: input.context.log_index,
          chainId: input.context.chain_id,
        }),
      );
    } catch (error) {
      // Duplicate source_event_id — concurrent retry of the same event.
      // Outbox award side is covered; proceed to the receipt write.
      if ((error as { code?: number })?.code === 11000) {
        return;
      }
      throw error;
    }
  }

  /**
   * True when QuestOutbox already has a row for this partner event — stable
   * `partner:key:event` or legacy `partner:key:event:vN`.
   */
  private async hasPartnerOutboxForEvent(
    partnerKey: string,
    eventId: string,
  ): Promise<boolean> {
    if (!this.outboxModel || !partnerKey || !eventId) return false;
    const stableId = partnerActionSourceEventId(partnerKey, eventId);
    const exact = await this.outboxModel
      .findOne({
        source_type: PARTNER_ACTION_SOURCE_TYPE,
        source_event_id: stableId,
      })
      .select('_id')
      .lean();
    if (exact) return true;
    const legacy = await this.outboxModel
      .findOne({
        source_type: PARTNER_ACTION_SOURCE_TYPE,
        source_event_id: mongoose.trusted({
          $regex: partnerActionLegacySourceEventIdRegex(partnerKey, eventId),
        }),
      })
      .select('_id')
      .lean();
    return legacy != null;
  }

  /**
   * Sum of accepted LIVE receipts recorded today for a partner. Feeds the
   * circuit breaker's daily_point_cap check. Kept as a countDocuments()
   * against the receipt collection so a partner cannot exceed the cap by
   * racing multiple ingest requests — every retry lands a receipt (or
   * dedupes against one) and this count is monotonically consistent.
   *
   * NOTE: this counts EVENTS, not points, matching the attempted_points=1
   * stand-in above. When we lift the stand-in, this will need to sum
   * projected points instead.
   */
  private async countAcceptedPointsToday(partnerKey: string): Promise<number> {
    const now = new Date();
    const startOfUtcDay = new Date(
      Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()),
    );
    return this.receiptModel.countDocuments({
      partner_key: partnerKey.trim().toLowerCase(),
      credential_env: 'live',
      outcome: 'accepted',
      createdAt: mongoose.trusted({ $gte: startOfUtcDay }),
    });
  }

  /**
   * The single write seam into `partner_event_receipts`. Every code path
   * that lands a row (accepted / quarantined / rejected) goes through this
   * so the shape is uniform and the unique-index race is handled in one
   * place.
   */
  private async writeReceipt(input: {
    partner: AuthenticatedPartnerRequest;
    context: EventContext;
    outcome: PartnerEventOutcome;
    quarantine_reason?: PartnerQuarantineReason;
    rejection_code?: PartnerRejectionCode;
    rejection_message?: string;
    user_id?: Types.ObjectId | null;
    configRevision: number;
    would_match_tasks?: string[];
  }): Promise<PartnerEventOutcomeResult> {
    const doc = {
      partner_key: input.partner.partner_key,
      credential_env: input.partner.env,
      event_id: input.context.event_id,
      action_key: input.context.action_key,
      outcome: input.outcome,
      quarantine_reason: input.quarantine_reason ?? null,
      rejection_code: input.rejection_code ?? null,
      rejection_message: input.rejection_message ?? null,
      user_id: input.user_id ?? null,
      identity_provider: input.context.identity_provider,
      external_user_id: input.context.external_user_id,
      occurred_at: input.context.occurred_at,
      amount_minor: input.context.amount,
      tx_hash: input.context.tx_hash,
      log_index: input.context.log_index,
      chain_id: input.context.chain_id,
      config_revision: input.configRevision,
    };

    try {
      await this.receiptModel.create(doc);
    } catch (error) {
      // Concurrent duplicate: another request has already landed a receipt
      // for the same (partner_key, event_id). Convert to the deterministic
      // `duplicate` outcome so the partner sees the same shape whether the
      // duplicate arrived first or second.
      if ((error as { code?: number })?.code === 11000) {
        return {
          event_id: input.context.event_id,
          outcome: 'duplicate',
        };
      }
      throw error;
    }

    const result: PartnerEventOutcomeResult = {
      event_id: input.context.event_id,
      outcome: input.outcome,
    };
    if (input.outcome === 'quarantined' && input.quarantine_reason) {
      result.quarantine_reason = input.quarantine_reason;
    }
    if (input.outcome === 'rejected') {
      if (input.rejection_code) result.rejection_code = input.rejection_code;
      if (input.rejection_message) {
        result.rejection_message = input.rejection_message;
      }
    }
    if (input.would_match_tasks && input.would_match_tasks.length > 0) {
      result.would_match_tasks = [...input.would_match_tasks];
    }
    return result;
  }

  /**
   * Convenience wrapper for rejection paths where the caller only knows
   * the code + message and doesn't have a fully-populated EventContext.
   * Kept private because "rejection with no other context" is a Phase 6
   * concept only — Phase 8 will always have a resolved user_id.
   */
  private recordRejection(input: {
    partner: AuthenticatedPartnerRequest;
    event_id: string;
    action_key: string;
    code: PartnerRejectionCode;
    message: string;
    configRevision: number;
    occurred_at?: Date | null;
    external_user_id?: string | null;
    identity_provider?: string | null;
    tx_hash?: string | null;
    log_index?: number | null;
    chain_id?: number | null;
  }): Promise<PartnerEventOutcomeResult> {
    const context: EventContext = {
      event_id: input.event_id,
      action_key: input.action_key,
      action: null,
      external_user_id: input.external_user_id ?? null,
      identity_provider: input.identity_provider ?? '',
      occurred_at: input.occurred_at ?? null,
      amount: null,
      tx_hash: input.tx_hash ?? null,
      log_index: input.log_index ?? null,
      chain_id: input.chain_id ?? null,
      raw: {} as PartnerEventInputDto,
    };
    return this.writeReceipt({
      partner: input.partner,
      context,
      outcome: 'rejected',
      rejection_code: input.code,
      rejection_message: input.message,
      configRevision: input.configRevision,
    });
  }

  private async loadPartnerOrNull(
    partnerKey: string,
  ): Promise<Awaited<ReturnType<PartnerRegistryService['getByKey']>> | null> {
    try {
      return await this.registry.getByKey(partnerKey);
    } catch {
      // Missing partner is exceptional but not a 5xx — every event in the
      // batch will fail action lookup below and record a rejection.
      return null;
    }
  }
}

function trimOrEmpty(value: unknown): string {
  if (typeof value !== 'string') return '';
  return value.trim();
}

function parseOccurredAt(value: unknown): Date | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  const parsed = new Date(trimmed);
  if (Number.isNaN(parsed.getTime())) return null;
  return parsed;
}

/**
 * Partner-key → identity-provider mapping. Kept small and explicit rather
 * than making callers pass the provider in the DTO — the partner's chosen
 * identity provider is a registry concern, not a per-event one, and letting
 * the client name the provider would open a cross-partner identity crossover.
 *
 * When a new partner onboards with a different provider string than the
 * partner_key (rare), extend this map — do NOT read it from the DTO.
 */
function partnerIdentityProvider(partnerKey: string): string {
  const key = String(partnerKey ?? '')
    .trim()
    .toLowerCase();
  // Default: the provider string in `user_identities` matches the partner
  // key. For MiniPay this yields `'minipay'`, which is exactly what
  // `UserIdentityService.link()` writes for a MiniPay-linked wallet.
  return key;
}

/**
 * Duplicate of `canonicalizeExternal` in UserIdentityService, kept private
 * to avoid exporting a mutable-by-provider helper. If a third partner ever
 * needs case-folding, add the case here AND in UserIdentityService — the
 * two must agree on the canonical form or reads will miss writes.
 */
function canonicalizeExternal(provider: string, external: string): string {
  const trimmed = String(external ?? '').trim();
  if (!trimmed) return trimmed;
  switch (provider) {
    case 'minipay':
      return trimmed.toLowerCase();
    default:
      return trimmed;
  }
}

/**
 * Map a verifier rejection reason to the closed set of per-event rejection
 * codes the partner-facing contract exposes. RPC failures, chain mismatch,
 * and wash trades all funnel to `CHAIN_VERIFICATION_FAILED` — the detail
 * message carries the specific reason for logs.
 */
function mapVerifierRejection(
  reason: CeloVerifierRejection,
): PartnerRejectionCode {
  switch (reason) {
    case 'CHAIN_ID_MISMATCH':
    case 'RECEIPT_NOT_FOUND':
    case 'RECEIPT_FAILED':
    case 'CONFIRMATIONS_INSUFFICIENT':
    case 'TRANSFER_LOG_MISSING':
    case 'TOKEN_NOT_ALLOWLISTED':
    case 'WASH_TRANSFER':
    case 'AMOUNT_BELOW_MINIMUM':
    case 'RPC_UNAVAILABLE':
      return 'CHAIN_VERIFICATION_FAILED';
    default: {
      // Exhaustiveness — a new reason added to CeloVerifierRejection must
      // be considered here at compile time.
      const _exhaustive: never = reason;
      return 'CHAIN_VERIFICATION_FAILED';
    }
  }
}
