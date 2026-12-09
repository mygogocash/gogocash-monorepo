import { createHash } from 'node:crypto';
import type { AnalyticsOutboxRow } from './analytics-outbox.port';

export type OutboxUuidInput = Pick<
  AnalyticsOutboxRow,
  '_id' | 'source_type' | 'source_event_id'
>;

/**
 * Deterministic RFC 4122 UUID derived from `source_event_id` (scoped by
 * `source_type` when present, falling back to `_id` when `source_event_id` is
 * absent) so PostHog deduplicates duplicate deliveries after lease expiry or
 * post-send persistence errors (#6638). Never derived from `distinct_id`.
 */
export function outboxEventUuid(row: Partial<OutboxUuidInput>): string {
  const sourceEventId =
    typeof row.source_event_id === 'string' ? row.source_event_id.trim() : '';
  const sourceType =
    typeof row.source_type === 'string' ? row.source_type.trim() : '';
  const seed = sourceEventId
    ? `analytics-outbox:${sourceType ? `${sourceType}:` : ''}${sourceEventId}`
    : `analytics-outbox:id:${String(row._id ?? '')}`;

  const digest = createHash('sha256').update(seed, 'utf8').digest();
  const bytes = Uint8Array.from(digest.subarray(0, 16));
  // RFC 4122 version 5 + variant 10xx
  bytes[6] = (bytes[6]! & 0x0f) | 0x50;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;

  const hex = Buffer.from(bytes).toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}
