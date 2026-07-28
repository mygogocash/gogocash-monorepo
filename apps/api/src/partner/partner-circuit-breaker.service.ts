import { Injectable, Logger } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';

import { isPartnerEnabled } from './partner-kill-switch';
import {
  PartnerCircuitBreakerEvent,
  PartnerCircuitBreakerEventDocument,
  type PartnerCircuitBreakerReason,
} from './schemas/partner-circuit-breaker-event.schema';

/**
 * Injected accessors + snapshot the breaker needs to decide. Kept as
 * seams (rather than the breaker reading them itself) so:
 *
 * - The `PartnerApp.daily_point_cap` is snapshotted by the caller and
 *   passed in — the breaker cannot see a mid-request config change turn
 *   a legitimate booking into a quarantine.
 * - The "how many points already accepted today" query is owned by
 *   Phase 6 (ingest journal), which doesn't exist on this branch yet.
 *   Phase 6 will supply the real accessor; the tests here supply a
 *   deterministic one.
 * - `env` + `now` are threaded through so tests can pin them without
 *   mutating global state.
 */
export interface PartnerCircuitBreakerContext {
  getAcceptedPointsToday(partnerKey: string): Promise<number>;
  dailyPointCap: number | null;
  env?: Record<string, string | undefined>;
  now?: Date;
}

export interface PartnerCircuitBreakerInput {
  partner_key: string;
  /** Absent for kill-switch checks that aren't tied to a specific action. */
  action_key?: string;
  attempted_points: number;
  detail?: string;
}

export type PartnerCircuitBreakerDecision =
  | { outcome: 'accept' }
  | {
      outcome: 'quarantine';
      reason: PartnerCircuitBreakerReason;
      breaker_event_id: string;
    };

/**
 * Format one UTC-day bucket. Kept private + stable so the breaker rows
 * and the counters they're compared against always agree on the day
 * boundary.
 */
function utcDayBucket(now: Date): string {
  return now.toISOString().slice(0, 10);
}

/**
 * Emergency-brake service for partner ingest.
 *
 * Every ingest attempt calls `evaluate()` before it books points. If the
 * kill switch is flipped or the daily point cap is exhausted, the
 * breaker records a durable row, emits a greppable log line, and returns
 * a `quarantine` decision — the caller stops writing to the ledger and
 * routes the event to the quarantine bucket instead.
 *
 * This service does NOT block ingest by itself: it returns a decision.
 * That keeps ingest orchestration in one place (Phase 6) and lets the
 * breaker be exercised in isolation from the ingest controller.
 */
@Injectable()
export class PartnerCircuitBreakerService {
  private readonly logger = new Logger(PartnerCircuitBreakerService.name);

  constructor(
    @InjectModel(PartnerCircuitBreakerEvent.name)
    private readonly breakerModel: Model<PartnerCircuitBreakerEventDocument>,
  ) {}

  async evaluate(
    input: PartnerCircuitBreakerInput,
    ctx: PartnerCircuitBreakerContext,
  ): Promise<PartnerCircuitBreakerDecision> {
    const partnerKey = normalizeKey(input.partner_key);
    const attempted = coerceNonNegativeInteger(
      input.attempted_points,
      'attempted_points',
    );
    const env = ctx.env ?? process.env;
    const now = ctx.now ?? new Date();

    if (!isPartnerEnabled(partnerKey, env)) {
      const eventId = await this.recordTrip({
        partnerKey,
        actionKey: null,
        reason: 'kill_switch',
        dayUtc: null,
        attemptedPoints: 0,
        capPoints: null,
        detail: input.detail?.slice(0, 256) ?? null,
      });
      return {
        outcome: 'quarantine',
        reason: 'kill_switch',
        breaker_event_id: eventId,
      };
    }

    const cap = ctx.dailyPointCap;
    if (typeof cap === 'number' && cap >= 0) {
      const already = coerceNonNegativeInteger(
        await ctx.getAcceptedPointsToday(partnerKey),
        'getAcceptedPointsToday',
      );
      if (already + attempted > cap) {
        const eventId = await this.recordTrip({
          partnerKey,
          actionKey: input.action_key?.trim() || null,
          reason: 'daily_point_cap_exhausted',
          dayUtc: utcDayBucket(now),
          attemptedPoints: attempted,
          capPoints: cap,
          detail: input.detail?.slice(0, 256) ?? null,
        });
        return {
          outcome: 'quarantine',
          reason: 'daily_point_cap_exhausted',
          breaker_event_id: eventId,
        };
      }
    }

    return { outcome: 'accept' };
  }

  private async recordTrip(input: {
    partnerKey: string;
    actionKey: string | null;
    reason: PartnerCircuitBreakerReason;
    dayUtc: string | null;
    attemptedPoints: number;
    capPoints: number | null;
    detail: string | null;
  }): Promise<string> {
    // A single greppable prefix (`partner_circuit_breaker`) lets an
    // on-call filter Railway logs for every trip without joining across
    // logger names. Structured k=v pairs so a future logfmt/JSON
    // transport can parse it without regex.
    this.logger.warn(
      `partner_circuit_breaker trip ` +
        `partner=${input.partnerKey} ` +
        `action=${input.actionKey ?? '-'} ` +
        `reason=${input.reason} ` +
        `day=${input.dayUtc ?? '-'} ` +
        `attempted=${input.attemptedPoints} ` +
        `cap=${input.capPoints ?? '-'}`,
    );
    try {
      const doc = await this.breakerModel.create({
        partner_key: input.partnerKey,
        action_key: input.actionKey,
        reason: input.reason,
        day_utc: input.dayUtc,
        attempted_points: input.attemptedPoints,
        cap_points: input.capPoints,
        detail: input.detail,
      });
      const rawId = (doc as unknown as { _id: Types.ObjectId | string })._id;
      return typeof rawId === 'string' ? rawId : rawId.toString();
    } catch (error) {
      // Durability best-effort: if Mongo is unreachable we must NOT let
      // the breaker return `accept` — the log line already went out, and
      // a synthetic id lets the caller thread the quarantine decision
      // through. The next successful trip will land normally.
      this.logger.error(
        `partner_circuit_breaker persist_failed partner=${input.partnerKey} reason=${input.reason} ` +
          `error=${error instanceof Error ? error.message : String(error)}`,
      );
      return `ephemeral-${new Types.ObjectId().toString()}`;
    }
  }
}

function normalizeKey(partnerKey: unknown): string {
  const key =
    typeof partnerKey === 'string' ? partnerKey.trim().toLowerCase() : '';
  if (!key) {
    throw new Error('partner_key is required.');
  }
  return key;
}

function coerceNonNegativeInteger(value: unknown, fieldName: string): number {
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < 0) {
    throw new Error(`${fieldName} must be a non-negative integer`);
  }
  return parsed;
}
