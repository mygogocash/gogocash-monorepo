import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument } from 'mongoose';

export type AdminNotificationReadDocument =
  HydratedDocument<AdminNotificationRead>;

/**
 * Read state for the admin notification inbox — the ONLY thing the inbox
 * persists. The items themselves are derived on read from pending withdrawals
 * and pending-review offers, so this collection holds no copy of them and can
 * never disagree with them.
 *
 * Read state is PER-ADMIN (founder call 2026-08-15, #1863). Each admin gets their
 * own row per item, so marking something read is a personal action and never
 * clears anyone else's badge. This reversed the original shared model, where
 * admin A pressing "Read all" cleared admin B's queue.
 *
 * `read_by_admin_id` is therefore part of the uniqueness key, not attribution
 * only. Reverting to the shared model is the inverse one-field change: drop it
 * from the index below. The two decisions are coupled — the shared model was the
 * reason writes required `support`; because a read is now personal, the
 * controller allows `viewer`.
 *
 * No TTL. A TTL would delete the row while its subject is still pending, which
 * would resurrect an already-handled item in the bell. Growth is bounded by
 * `#withdrawals + #offers`, not by time.
 */
@Schema({ timestamps: true, collection: 'admin_notification_reads' })
export class AdminNotificationRead {
  /** Inbox item key — see ADMIN_NOTIFICATION_KEY_PATTERN (`w`/`o`/`s`/`c`/`m`). */
  @Prop({ type: String, required: true })
  item_key: string;

  /** Which admin marked it read. Part of the uniqueness key since #1863. */
  @Prop({ type: String, required: true })
  read_by_admin_id: string;

  @Prop({ type: Date, required: true })
  read_at: Date;
}

export const AdminNotificationReadSchema = SchemaFactory.createForClass(
  AdminNotificationRead,
);

/**
 * Unique on (item, admin) — #1863. Idempotency and concurrency-safety are
 * preserved but now scoped per admin: the SAME admin double-clicking races on
 * one `$setOnInsert` upsert and the loser's E11000 is a no-op, while a DIFFERENT
 * admin inserts their own row instead of colliding.
 *
 * The index name changed with its shape on purpose. Mongo will not redefine an
 * existing index in place, so reusing `uniq_admin_notification_read_item` for a
 * different key would fail at startup on any environment that already has it.
 * `scripts/migrate-admin-notification-read-index.ts` drops the old one.
 */
AdminNotificationReadSchema.index(
  { item_key: 1, read_by_admin_id: 1 },
  { name: 'uniq_admin_notification_read_item_admin', unique: true },
);
