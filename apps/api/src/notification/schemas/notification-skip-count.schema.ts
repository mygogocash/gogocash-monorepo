import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument } from 'mongoose';

/**
 * #5813 — the skip counter: how many sends were skipped, and why.
 *
 * A send that is skipped (opted out, no verified email, a repeat, push not in
 * the rollout, ...) writes no ledger row, so nothing could count it. This
 * collection does: ONE document per Bangkok calendar day, message key,
 * channel and reason, raised with `$inc` on an upsert. It stays small (at most
 * days x messages x channels x reasons documents) because every key but the
 * day comes from a closed list, checked before each write.
 *
 * Bookkeeping, never a gate: nothing on the send path reads it, and a write
 * that fails never fails or delays a send. Transactional emails' 30-day counts
 * (`GET /admin/emails/counts`) are its only reader.
 *
 * Privacy (PDPA): a day, a catalog message key, a channel, a closed-vocabulary
 * reason and a number. Never a member id, an address, a provider id or free
 * text, so an erased account leaves nothing here to erase.
 *
 * `autoIndex: false` and `autoCreate: false`, the repo rule: an API deploy
 * never builds an index or creates this collection. The unique key
 * `{ day, event_key, channel, reason }` is built out of band by
 * `npm run migrate:notification-skip-count-index -w gogocash-api`
 * (notification-skip-count-index.migration.ts), which owns its definition, so
 * it is deliberately NOT declared here. Until it exists the writer fails
 * closed and writes nothing: without a unique key, two concurrent first
 * skips of one key could each insert a document and the counts would split.
 */
export const NOTIFICATION_SKIP_COUNT_COLLECTION = 'notification_skip_counts';

export type NotificationSkipCountDocument =
  HydratedDocument<NotificationSkipCount>;

@Schema({
  collection: NOTIFICATION_SKIP_COUNT_COLLECTION,
  versionKey: false,
  timestamps: false,
  autoIndex: false,
  autoCreate: false,
})
export class NotificationSkipCount {
  /** The Bangkok calendar day of the skip decision, `YYYY-MM-DD`. */
  @Prop({ type: String, required: true })
  day: string;

  /** The catalog key: a member message, or an ops alert kind. */
  @Prop({ type: String, required: true })
  event_key: string;

  /** `email`, `push` or `line`. */
  @Prop({ type: String, required: true })
  channel: string;

  /** One of `ADMIN_V2_EMAIL_SKIP_REASONS`. */
  @Prop({ type: String, required: true })
  reason: string;

  /**
   * Skip decisions counted under this key. No schema default, on purpose: on
   * an upsert Mongoose would add `$setOnInsert: { count: 0 }` beside the
   * writer's `$inc: { count: 1 }`, and MongoDB refuses two operators on one
   * path. `$inc` on a new document creates the field at 1.
   */
  @Prop({ type: Number, required: true })
  count: number;
}

export const NotificationSkipCountSchema = SchemaFactory.createForClass(
  NotificationSkipCount,
);
