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
 * Read state is SHARED across admins, not per-admin: one operator clearing an
 * item clears it for the team, which is the correct model for a small ops team
 * where an item is either handled or it is not. The consequence is real and worth
 * knowing — admin A pressing "Read all" clears admin B's badge. Making it
 * per-admin later is a one-field change: add `read_by_admin_id` to the unique
 * index below.
 *
 * `read_by_admin_id` is recorded for attribution only; it is deliberately NOT
 * part of the uniqueness key.
 *
 * No TTL. A TTL would delete the row while its subject is still pending, which
 * would resurrect an already-handled item in the bell. Growth is bounded by
 * `#withdrawals + #offers`, not by time.
 */
@Schema({ timestamps: true, collection: 'admin_notification_reads' })
export class AdminNotificationRead {
  /** `w:<24-hex>` or `o:<24-hex>` — see ADMIN_NOTIFICATION_KEY_PATTERN. */
  @Prop({ type: String, required: true })
  item_key: string;

  /** Which admin marked it read. Attribution only, never part of the key. */
  @Prop({ type: String, required: true })
  read_by_admin_id: string;

  @Prop({ type: Date, required: true })
  read_at: Date;
}

export const AdminNotificationReadSchema = SchemaFactory.createForClass(
  AdminNotificationRead,
);

/**
 * Unique on the item alone, which is what makes mark-read idempotent and
 * concurrency-safe: two admins clicking at the same moment race on the same
 * `$setOnInsert` upsert, one wins, and the loser's E11000 is a no-op rather than
 * a duplicate row or an error.
 */
AdminNotificationReadSchema.index(
  { item_key: 1 },
  { name: 'uniq_admin_notification_read_item', unique: true },
);
