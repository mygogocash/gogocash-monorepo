import {
  ADMIN_NOTIFICATION_READ_NEW_INDEX,
  ADMIN_NOTIFICATION_READ_OLD_INDEX,
  ensureAdminNotificationReadIndex,
} from './admin-notification-read-index';
// #6402 Part 9: the two readers of a MongoDB write error live in the adapter.
import {
  isAdminNotificationReadDuplicateKey,
  upsertedCountFromBulkWriteError,
} from './admin-notification.mongo.adapter';

describe('ensureAdminNotificationReadIndex', () => {
  it('is a no-op when only the per-admin index exists', async () => {
    const collection = {
      indexes: jest
        .fn()
        .mockResolvedValue([{ name: ADMIN_NOTIFICATION_READ_NEW_INDEX }]),
      createIndex: jest.fn(),
      dropIndex: jest.fn(),
    };

    await expect(ensureAdminNotificationReadIndex(collection)).resolves.toBe(
      'ready',
    );
    expect(collection.createIndex).not.toHaveBeenCalled();
    expect(collection.dropIndex).not.toHaveBeenCalled();
  });

  it('drops the legacy item-only unique index that bricks a second admin', async () => {
    const collection = {
      indexes: jest
        .fn()
        .mockResolvedValue([
          { name: ADMIN_NOTIFICATION_READ_OLD_INDEX },
          { name: ADMIN_NOTIFICATION_READ_NEW_INDEX },
        ]),
      createIndex: jest.fn(),
      dropIndex: jest.fn().mockResolvedValue(undefined),
    };

    await expect(ensureAdminNotificationReadIndex(collection)).resolves.toBe(
      'dropped_old',
    );
    expect(collection.createIndex).not.toHaveBeenCalled();
    expect(collection.dropIndex).toHaveBeenCalledWith(
      ADMIN_NOTIFICATION_READ_OLD_INDEX,
    );
  });

  it('creates the compound index before dropping the legacy one', async () => {
    const order: string[] = [];
    const collection = {
      indexes: jest
        .fn()
        .mockResolvedValue([{ name: ADMIN_NOTIFICATION_READ_OLD_INDEX }]),
      createIndex: jest.fn(async () => {
        order.push('create');
      }),
      dropIndex: jest.fn(async () => {
        order.push('drop');
      }),
    };

    await expect(ensureAdminNotificationReadIndex(collection)).resolves.toBe(
      'migrated',
    );
    expect(collection.createIndex).toHaveBeenCalledWith(
      { item_key: 1, read_by_admin_id: 1 },
      { name: ADMIN_NOTIFICATION_READ_NEW_INDEX, unique: true },
    );
    expect(order).toEqual(['create', 'drop']);
  });
});

describe('isAdminNotificationReadDuplicateKey', () => {
  it('recognises top-level and nested BulkWrite E11000', () => {
    expect(
      isAdminNotificationReadDuplicateKey(
        Object.assign(new Error('dup'), { code: 11000 }),
      ),
    ).toBe(true);
    expect(
      isAdminNotificationReadDuplicateKey({
        writeErrors: [{ code: 11000 }],
      }),
    ).toBe(true);
    expect(isAdminNotificationReadDuplicateKey(new Error('nope'))).toBe(false);
  });
});

describe('upsertedCountFromBulkWriteError', () => {
  it('reads upsertedCount from a BulkWriteError result when present', () => {
    expect(
      upsertedCountFromBulkWriteError({ result: { upsertedCount: 3 } }),
    ).toBe(3);
    expect(upsertedCountFromBulkWriteError(new Error('no result'))).toBe(0);
  });
});
