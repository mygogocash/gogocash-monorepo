import { Types } from 'mongoose';
import { MongoGoGoPassAccountLifecycleAdapter } from 'src/user/gogopass-account-lifecycle.mongo.adapter';
import { GoGoPassAccountLifecycleService } from 'src/user/gogopass-account-lifecycle.service';
import {
  GOGOPASS_BILLING_LEDGER_REQUIRED_INDEXES,
  gogopassBillingMemberRowsFilter,
  gogopassBillingMemberReadFilter,
} from './gogopass-billing-ledger.contract';
import { MongoGoGoPassBillingLedgerAdapter } from './gogopass-billing-ledger.mongo.adapter';
import { GoGoPassBillingLedgerService } from './gogopass-billing-ledger.service';

type Row = Record<string, unknown>;

type UsersQuery = {
  select: (projection: string) => UsersQuery;
  limit: (count: number) => UsersQuery;
  lean: () => UsersQuery;
  exec: () => Promise<Row[]>;
};

const X_ID = 'aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa';
const Y_ID = 'bbbbbbbb-2222-4222-8222-bbbbbbbbbbbb';
const ENABLED = { GOGOPASS_BILLING_LEDGER_ENABLED: '1' };
const receivedAt = new Date('2026-10-29T10:00:00.000Z');

function event(id: string, type: string, fields: Row) {
  return {
    event: {
      id,
      type,
      store: 'APP_STORE',
      product_id: 'gogopass_monthly_thb_v2',
      price_in_purchased_currency: 49,
      currency: 'THB',
      period_type: 'NORMAL',
      environment: 'PRODUCTION',
      event_timestamp_ms: 1793404800000,
      ...fields,
    },
  };
}

/**
 * MongoDB equality as these filters use it. A null or undefined value matches
 * a missing or null field, as it does in MongoDB, so a clause for a missing
 * RevenueCat id selects here what it would select in production.
 */
function fieldMatches(row: Row, field: string, expected: unknown): boolean {
  const actual = row[field];
  if (expected === undefined || expected === null) {
    return actual === undefined || actual === null;
  }
  if (actual === undefined || actual === null) return false;
  if (typeof expected === 'object' && '$in' in expected) {
    return (expected as { $in: unknown[] }).$in.some(
      (value) => String(value) === String(actual),
    );
  }
  return String(actual) === String(expected);
}

function matches(row: Row, filter: Row): boolean {
  return Object.entries(filter).every(([field, expected]) =>
    field === '$or'
      ? (expected as Row[]).some((clause) => matches(row, clause))
      : fieldMatches(row, field, expected),
  );
}

/** A users find chain that honours select and limit, as the database does. */
function usersModel(users: Row[]) {
  return {
    find: (filter: Row) => {
      let max = Number.POSITIVE_INFINITY;
      let fields: string[] | undefined;
      const chain: UsersQuery = {
        select: (projection) => {
          fields = projection.split(/\s+/).filter(Boolean);
          return chain;
        },
        limit: (count) => {
          max = count;
          return chain;
        },
        lean: () => chain,
        exec: async () =>
          users
            .filter((user) => matches(user, filter))
            .slice(0, max)
            .map((user) =>
              Object.fromEntries(
                (fields ?? Object.keys(user))
                  .filter((field) => field in user)
                  .map((field) => [field, user[field]]),
              ),
            ),
      };
      return chain;
    },
  };
}

/** The ledger collection: unique event ids, built indexes and $unset updates. */
function ledgerModel(rows: Row[]) {
  return {
    collection: {
      indexes: async () =>
        GOGOPASS_BILLING_LEDGER_REQUIRED_INDEXES.map((index) => ({
          name: index.name,
          key: index.key,
          ...(index.unique ? { unique: true } : {}),
          ...(index.partialFilterExpression
            ? { partialFilterExpression: index.partialFilterExpression }
            : {}),
        })),
    },
    create: async (row: Row) => {
      if (rows.some((stored) => stored.event_id === row.event_id)) {
        throw Object.assign(new Error('E11000 duplicate key error'), {
          code: 11000,
        });
      }
      rows.push({ ...row });
      return row;
    },
    updateMany: async (filter: Row, update: { $unset?: Row }) => {
      let modifiedCount = 0;
      for (const row of rows) {
        if (!matches(row, filter)) continue;
        for (const field of Object.keys(update.$unset ?? {})) delete row[field];
        modifiedCount += 1;
      }
      return { modifiedCount };
    },
  };
}

describe('gogopassBillingMemberRowsFilter (#4069)', () => {
  const userId = new Types.ObjectId();

  it('given the account RevenueCat id > then rows with the member link or that id are selected', () => {
    expect(gogopassBillingMemberRowsFilter(userId, ` ${X_ID} `)).toStrictEqual({
      $or: [{ user_id: userId }, { app_user_id: X_ID }],
    });
  });

  it.each([undefined, null, '', '   ', 42])(
    'given no usable RevenueCat id (%p) > then only the member link is selected',
    (revenueCatAppUserId) => {
      expect(
        gogopassBillingMemberRowsFilter(userId, revenueCatAppUserId),
      ).toStrictEqual({ $or: [{ user_id: userId }] });
    },
  );
});

describe('gogopassBillingMemberReadFilter (#4069)', () => {
  const userId = new Types.ObjectId();

  it('given a member > then their rows, minus any row linked to another account', () => {
    expect(gogopassBillingMemberReadFilter(userId, ` ${X_ID} `)).toStrictEqual({
      $and: [
        { $or: [{ user_id: userId }, { app_user_id: X_ID }] },
        { user_id: { $in: [null, userId] } },
      ],
    });
    expect(gogopassBillingMemberReadFilter(userId, undefined)).toStrictEqual({
      $and: [
        { $or: [{ user_id: userId }] },
        { user_id: { $in: [null, userId] } },
      ],
    });
  });
});

describe('GoGoPass billing rows of one member (#4069)', () => {
  it('given rows written while the deletion was pending > then the member reads them after cancelling, and after erasure none is linked to or readable for them', async () => {
    const xId = new Types.ObjectId();
    const yId = new Types.ObjectId();
    const x: Row = {
      _id: xId,
      revenuecat_app_user_id: X_ID,
      deletion_requested_at: null,
      anonymized_at: null,
    };
    const y: Row = {
      _id: yId,
      revenuecat_app_user_id: Y_ID,
      deletion_requested_at: null,
      anonymized_at: null,
    };
    const rows: Row[] = [];
    const ledger = ledgerModel(rows);
    const writer = new GoGoPassBillingLedgerService(
      new MongoGoGoPassBillingLedgerAdapter(
        ledger as never,
        usersModel([x, y]) as never,
      ),
    );
    const lifecycle = new GoGoPassAccountLifecycleService(
      new MongoGoGoPassAccountLifecycleAdapter(
        {
          updateOne: jest.fn().mockResolvedValue({ modifiedCount: 0 }),
        } as never,
        {
          updateMany: jest.fn().mockResolvedValue({ modifiedCount: 0 }),
        } as never,
        ledger as never,
      ),
    );
    const record = (payload: unknown) =>
      writer.recordWebhookEvent(payload, receivedAt, ENABLED);
    const rowOf = (eventId: string) =>
      rows.find((row) => row.event_id === eventId);
    const rowsOf = (member: Row) =>
      rows
        .filter((row) =>
          matches(
            row,
            gogopassBillingMemberRowsFilter(
              member._id as Types.ObjectId,
              member.revenuecat_app_user_id,
            ) as Row,
          ),
        )
        .map((row) => row.event_id);

    // An active member: the renewal is linked.
    await expect(
      record(
        event('evt-1', 'RENEWAL', {
          app_user_id: X_ID,
          transaction_id: 'tx-1',
        }),
      ),
    ).resolves.toBe('recorded');

    // X asks to delete the account: rows are still written, without the link.
    x.deletion_requested_at = new Date('2026-10-01T00:00:00.000Z');
    await expect(
      record(
        event('evt-2', 'RENEWAL', {
          app_user_id: X_ID,
          transaction_id: 'tx-2',
        }),
      ),
    ).resolves.toBe('recorded');
    // This event names X only through an alias.
    await expect(
      record(
        event('evt-3', 'CANCELLATION', {
          app_user_id: '$RCAnonymousID:abc',
          aliases: ['$RCAnonymousID:abc', X_ID],
          cancel_reason: 'UNSUBSCRIBE',
          transaction_id: 'tx-2',
        }),
      ),
    ).resolves.toBe('recorded');
    // Another member, and an event that matches nobody and carries no id.
    await expect(
      record(
        event('evt-4', 'RENEWAL', {
          app_user_id: Y_ID,
          transaction_id: 'tx-9',
        }),
      ),
    ).resolves.toBe('recorded');
    await expect(
      record(
        event('evt-5', 'TRANSFER', { transferred_to: ['$RCAnonymousID:zzz'] }),
      ),
    ).resolves.toBe('recorded');
    expect(rowOf('evt-2')).not.toHaveProperty('user_id');
    expect(rowOf('evt-3')).not.toHaveProperty('user_id');
    expect(rowOf('evt-5')).not.toHaveProperty('app_user_id');

    // X cancels the deletion: UserService.cancelAccountDeletion clears the
    // deletion fields and writes nothing to the ledger.
    x.deletion_requested_at = null;
    expect(rowsOf(x)).toEqual(['evt-1', 'evt-2', 'evt-3']);
    expect(rowsOf(y)).toEqual(['evt-4']);

    // X asks again and the nightly purge erases the account: the ledger
    // unlink runs while the id is still on the account, then the anonymize
    // write clears the id (UserService.runAccountErasures).
    const erasedAt = new Date('2026-11-01T03:00:00.000Z');
    x.deletion_requested_at = new Date('2026-10-02T00:00:00.000Z');
    await lifecycle.prepareAnonymization(xId, erasedAt, X_ID);
    delete x.revenuecat_app_user_id;
    x.anonymized_at = erasedAt;

    expect(rowsOf(x)).toEqual([]);
    expect(
      rows.filter(
        (row) =>
          String(row.user_id) === String(xId) || row.app_user_id === X_ID,
      ),
    ).toEqual([]);
    expect(rowOf('evt-4')?.app_user_id).toBe(Y_ID);
    expect(String(rowOf('evt-4')?.user_id)).toBe(String(yId));
    expect(rowsOf(y)).toEqual(['evt-4']);
  });
});
