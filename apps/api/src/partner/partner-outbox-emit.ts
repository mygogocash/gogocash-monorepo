import { Types } from 'mongoose';

import {
  PARTNER_ACTION_SOURCE_TYPE,
  type PartnerAction,
} from './partner-program.contract';

/**
 * Stable QuestOutbox `source_event_id` for a partner S2S event.
 *
 * MUST align with receipt uniqueness `(partner_key, event_id)`. Never fold
 * `config_revision` into this string — an admin edit bumps revision and a
 * retry after outbox-then-receipt failure would otherwise mint a second
 * outbox (double points).
 */
export function partnerActionSourceEventId(
  partnerKey: string,
  eventId: string,
): string {
  return `partner:${partnerKey}:${eventId}`;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Mongo `$regex` source matching legacy `partner:<key>:<event>:v<n>` rows. */
export function partnerActionLegacySourceEventIdRegex(
  partnerKey: string,
  eventId: string,
): string {
  return `^${escapeRegExp(partnerActionSourceEventId(partnerKey, eventId))}:v\\d+$`;
}

/**
 * True when `sourceEventId` is the stable id OR a legacy
 * `partner:<key>:<event>:v<n>` row from before the revision was dropped.
 */
export function matchesPartnerActionSourceEventId(
  sourceEventId: string,
  partnerKey: string,
  eventId: string,
): boolean {
  const stable = partnerActionSourceEventId(partnerKey, eventId);
  if (sourceEventId === stable) return true;
  return new RegExp(
    partnerActionLegacySourceEventIdRegex(partnerKey, eventId),
  ).test(sourceEventId);
}

/**
 * Shared QuestOutbox create payload for LIVE partner_action awards.
 *
 * Kept as a pure builder so ingest accept and identity-quarantine promotion
 * cannot drift on `source_event_id` / settlement hold / rank_bearing shape —
 * the quest-task engine fences on this exact contract.
 */
export function buildPartnerActionOutboxDoc(input: {
  partnerKey: string;
  action: PartnerAction;
  eventId: string;
  userId: Types.ObjectId;
  configRevision: number;
  occurredAt: Date | null | undefined;
  amountMinor: number | null | undefined;
  txHash: string | null | undefined;
  logIndex: number | null | undefined;
  chainId: number | null | undefined;
}): {
  source_type: typeof PARTNER_ACTION_SOURCE_TYPE;
  source_event_id: string;
  aggregate_id: string;
  event_type: 'partner_action_recorded';
  transition_version: 1;
  occurred_at: Date;
  payload: Record<string, unknown>;
  status: 'pending';
  attempts: 0;
  available_at: Date;
} {
  const partnerKey = String(input.partnerKey ?? '')
    .trim()
    .toLowerCase();
  const eventId = String(input.eventId ?? '').trim();
  if (!partnerKey) {
    throw new Error('buildPartnerActionOutboxDoc requires partnerKey');
  }
  if (!eventId) {
    throw new Error('buildPartnerActionOutboxDoc requires eventId');
  }
  if (!(input.userId instanceof Types.ObjectId)) {
    throw new Error('buildPartnerActionOutboxDoc requires an ObjectId userId');
  }
  if (!input.action || typeof input.action.action_key !== 'string') {
    throw new Error('buildPartnerActionOutboxDoc requires a PartnerAction');
  }

  const sourceEventId = partnerActionSourceEventId(partnerKey, eventId);
  const occurredAt =
    input.occurredAt instanceof Date ? input.occurredAt : new Date();
  const holdHours = Number(input.action.settlement_hold_hours ?? 0);
  const availableAt = new Date(
    occurredAt.getTime() +
      (Number.isFinite(holdHours) ? holdHours : 0) * 3_600_000,
  );

  return {
    source_type: PARTNER_ACTION_SOURCE_TYPE,
    source_event_id: sourceEventId,
    aggregate_id: input.userId.toHexString(),
    event_type: 'partner_action_recorded',
    transition_version: 1,
    occurred_at: occurredAt,
    payload: {
      user_id: input.userId.toHexString(),
      partner_key: partnerKey,
      action_key: input.action.action_key,
      rank_bearing: input.action.rank_bearing,
      verification_mode: input.action.verification_mode,
      value_kind: input.action.value_kind,
      amount_minor: input.amountMinor ?? null,
      tx_hash: input.txHash ?? null,
      log_index: input.logIndex ?? null,
      chain_id: input.chainId ?? null,
      settlement_hold_hours: input.action.settlement_hold_hours,
      // Audit only — never part of source_event_id (see partnerActionSourceEventId).
      config_revision: input.configRevision,
    },
    status: 'pending',
    attempts: 0,
    available_at: availableAt,
  };
}
