/**
 * #1863 follow-up: the per-admin read-state index must replace the legacy
 * unique-on-`item_key` index. Schema registration creates the compound index
 * but never drops the old one — Mongo will not redefine an index in place, and
 * leaving both up makes a second admin's mark-read / read-all hit E11000 on
 * `uniq_admin_notification_read_item` while the inbox itself still loads.
 *
 * Same guarantee as `scripts/migrate-admin-notification-read-index.ts`, runnable
 * at process start so a missed CLI apply cannot keep bricking the bell.
 */

export const ADMIN_NOTIFICATION_READ_OLD_INDEX =
  'uniq_admin_notification_read_item';
export const ADMIN_NOTIFICATION_READ_NEW_INDEX =
  'uniq_admin_notification_read_item_admin';

type IndexRow = { name?: string };

export type AdminNotificationReadIndexCollection = {
  indexes(): Promise<IndexRow[]>;
  createIndex(
    key: Record<string, number>,
    options: { name: string; unique: true },
  ): Promise<unknown>;
  dropIndex(name: string): Promise<unknown>;
};

export type AdminNotificationReadIndexResult =
  'ready' | 'created_new' | 'dropped_old' | 'migrated';

/**
 * Create the compound unique index first, then drop the legacy item-only
 * unique index. Create-before-drop keeps a uniqueness guarantee if create
 * fails; drop is what unblocks a second admin's personal read row.
 */
export async function ensureAdminNotificationReadIndex(
  collection: AdminNotificationReadIndexCollection,
): Promise<AdminNotificationReadIndexResult> {
  const indexes = await collection.indexes();
  const hasOld = indexes.some(
    (index) => index.name === ADMIN_NOTIFICATION_READ_OLD_INDEX,
  );
  const hasNew = indexes.some(
    (index) => index.name === ADMIN_NOTIFICATION_READ_NEW_INDEX,
  );

  let createdNew = false;
  if (!hasNew) {
    await collection.createIndex(
      { item_key: 1, read_by_admin_id: 1 },
      { name: ADMIN_NOTIFICATION_READ_NEW_INDEX, unique: true },
    );
    createdNew = true;
  }

  let droppedOld = false;
  if (hasOld) {
    await collection.dropIndex(ADMIN_NOTIFICATION_READ_OLD_INDEX);
    droppedOld = true;
  }

  if (createdNew && droppedOld) return 'migrated';
  if (createdNew) return 'created_new';
  if (droppedOld) return 'dropped_old';
  return 'ready';
}
