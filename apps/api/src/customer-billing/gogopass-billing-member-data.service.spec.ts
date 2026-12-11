import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { Types } from 'mongoose';
import { MemberBillingQueryDto } from 'src/admin/member-activity/dto/member-billing-query.dto';
import { MongoGoGoPassBillingMemberDataAdapter } from './gogopass-billing-member-data.mongo.adapter';
import {
  GOGOPASS_BILLING_PAGE_LIMIT_MAX_PAGE,
  GoGoPassBillingMemberDataService,
} from './gogopass-billing-member-data.service';

type Doc = Record<string, unknown>;

const X = new Types.ObjectId('665f0c0ffee00000000000a1');
const Y = new Types.ObjectId('665f0c0ffee00000000000b2');
const X_RC = 'aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa';
const Y_RC = 'bbbbbbbb-2222-4222-8222-bbbbbbbbbbbb';
const ON = { GOGOPASS_BILLING_LEDGER_ENABLED: '1' };
const at = (iso: string) => new Date(iso);

const A1 = '0000000000000000000000a1';
const A2 = '0000000000000000000000a2';
const A3 = '0000000000000000000000a3';
const B1 = '0000000000000000000000b1';
const B2 = '0000000000000000000000b2';
const B3 = '0000000000000000000000b3';

/** MongoDB equality: null matches a missing or null field; ids and dates compare by value. */
function equals(actual: unknown, expected: unknown): boolean {
  if (expected === null || expected === undefined) {
    return actual === null || actual === undefined;
  }
  if (actual === null || actual === undefined) return false;
  if (expected instanceof Types.ObjectId || actual instanceof Types.ObjectId) {
    return String(actual) === String(expected);
  }
  if (expected instanceof Date && actual instanceof Date) {
    return actual.getTime() === expected.getTime();
  }
  return actual === expected;
}

/** Only the operators a member read may send; anything else throws. */
function fieldMatches(actual: unknown, condition: unknown): boolean {
  if (
    condition === null ||
    typeof condition !== 'object' ||
    condition instanceof Types.ObjectId ||
    condition instanceof Date
  ) {
    return equals(actual, condition);
  }
  return Object.entries(condition as Doc).every(([operator, argument]) => {
    if (operator === '$in') {
      return (argument as unknown[]).some((value) => equals(actual, value));
    }
    if (operator === '$nin') {
      return !(argument as unknown[]).some((value) => equals(actual, value));
    }
    if (operator === '$ne') return !equals(actual, argument);
    if (operator === '$type') {
      if (argument !== 'date') {
        throw new Error(
          `unexpected $type in a member read: ${String(argument)}`,
        );
      }
      return actual instanceof Date;
    }
    if (operator === '$gte') {
      return (
        actual instanceof Date &&
        argument instanceof Date &&
        actual.getTime() >= argument.getTime()
      );
    }
    if (operator === '$lt') {
      return (
        actual instanceof Date &&
        argument instanceof Date &&
        actual.getTime() < argument.getTime()
      );
    }
    if (operator === '$regex') {
      return (
        typeof actual === 'string' &&
        new RegExp(
          argument as string,
          ((condition as Doc).$options as string) ?? '',
        ).test(actual)
      );
    }
    if (operator === '$options') return true;
    throw new Error(`operator not allowed in a member read: ${operator}`);
  });
}

function matches(doc: Doc, filter: Doc): boolean {
  return Object.entries(filter).every(([key, condition]) => {
    if (key === '$and') {
      return (condition as Doc[]).every((part) => matches(doc, part));
    }
    if (key === '$or') {
      return (condition as Doc[]).some((part) => matches(doc, part));
    }
    if (key.startsWith('$')) throw new Error(`top-level ${key}`);
    return fieldMatches(doc[key], condition);
  });
}

function sortKey(value: unknown): number | string {
  return value instanceof Date ? value.getTime() : String(value);
}

/**
 * Just enough of a Mongoose model for the reader: find, findOne and findById
 * chains (select, sort, skip, limit, lean, exec) and countDocuments. Every
 * filter it is sent is recorded.
 */
class FakeModel {
  readonly filters: Doc[] = [];

  constructor(readonly docs: Doc[]) {}

  private chain(filter: Doc, single: boolean) {
    this.filters.push(filter);
    let fields: string[] | undefined;
    let order: Array<[string, number]> = [];
    let skip = 0;
    let limit = Number.POSITIVE_INFINITY;
    const run = () => {
      const rows = this.docs
        .filter((doc) => matches(doc, filter))
        .sort((a, b) => {
          for (const [key, direction] of order) {
            const left = sortKey(a[key]);
            const right = sortKey(b[key]);
            if (left < right) return -direction;
            if (left > right) return direction;
          }
          return 0;
        })
        .slice(skip, skip + limit)
        .map((doc) =>
          fields
            ? Object.fromEntries(
                ['_id', ...fields]
                  .filter((field) => field in doc)
                  .map((field) => [field, doc[field]]),
              )
            : { ...doc },
        );
      return single ? (rows[0] ?? null) : rows;
    };
    const query = {
      select(value: string) {
        fields = value.split(/\s+/).filter(Boolean);
        return query;
      },
      sort(value: Record<string, number>) {
        order = Object.entries(value);
        return query;
      },
      skip(value: number) {
        skip = value;
        return query;
      },
      limit(value: number) {
        limit = value;
        return query;
      },
      lean() {
        return query;
      },
      exec: () => Promise.resolve(run()),
    };
    return query;
  }

  find(filter: Doc) {
    return this.chain(filter, false);
  }

  findOne(filter: Doc) {
    return this.chain(filter, true);
  }

  findById(id: unknown) {
    return this.chain({ _id: id }, true);
  }

  countDocuments(filter: Doc) {
    this.filters.push(filter);
    return {
      exec: () =>
        Promise.resolve(this.docs.filter((doc) => matches(doc, filter)).length),
    };
  }
}

/** A stored ledger row, with the fields no member read may return filled in. */
function ledgerRow(id: string, fields: Doc): Doc {
  return {
    _id: new Types.ObjectId(id),
    provider: 'revenuecat',
    verification: 'reported',
    event_id: `evt-${id}`,
    provider_event_type: 'RENEWAL',
    event_type: 'renewal',
    store: 'app_store',
    store_transaction_id: `tx-${id}`,
    original_transaction_id: `otx-${id}`,
    product_id: 'gogopass_monthly_thb_v2',
    period_type: 'normal',
    environment: 'production',
    price_minor: 4900,
    currency: 'THB',
    purchased_at: at('2026-10-01T00:00:00.000Z'),
    expires_at: at('2026-11-01T00:00:00.000Z'),
    received_at: at('2026-10-29T10:00:00.000Z'),
    createdAt: at('2026-10-29T10:00:00.000Z'),
    ...fields,
  };
}

function setup(account: Doc = { _id: X, revenuecat_app_user_id: X_RC }) {
  const users = new FakeModel([
    account,
    { _id: Y, revenuecat_app_user_id: Y_RC },
  ]);
  const ledger = new FakeModel([
    // X starts a trial: linked.
    ledgerRow(A1, {
      user_id: X,
      app_user_id: X_RC,
      event_type: 'initial',
      provider_event_type: 'INITIAL_PURCHASE',
      period_type: 'trial',
      price_minor: 0,
      observed_at: at('2026-09-01T00:00:00.000Z'),
    }),
    // X renews: linked.
    ledgerRow(A2, {
      user_id: X,
      app_user_id: X_RC,
      observed_at: at('2026-10-01T00:00:00.000Z'),
    }),
    // Written while the deletion of X was pending: the id of X, no link (#4581).
    ledgerRow(A3, {
      app_user_id: X_RC,
      event_type: 'cancel',
      provider_event_type: 'CANCELLATION',
      reason: 'unsubscribe',
      price_minor: 0,
      observed_at: at('2026-10-05T00:00:00.000Z'),
    }),
    // Another member renews.
    ledgerRow(B1, {
      user_id: Y,
      app_user_id: Y_RC,
      observed_at: at('2026-10-02T00:00:00.000Z'),
    }),
    // The RevenueCat id of X but the link of another member: never a row of X.
    ledgerRow(B2, {
      user_id: Y,
      app_user_id: X_RC,
      observed_at: at('2026-10-03T00:00:00.000Z'),
    }),
    // Nobody's: an alias id and no link.
    ledgerRow('0000000000000000000000c1', {
      app_user_id: '$RCAnonymousID:abc',
      observed_at: at('2026-10-04T00:00:00.000Z'),
    }),
  ]);
  const service = new GoGoPassBillingMemberDataService(
    new MongoGoGoPassBillingMemberDataAdapter(ledger as never, users as never),
  );
  return { service, ledger };
}

describe('GoGoPassBillingMemberDataService (#4069)', () => {
  it('given the member rows > then one page newest first, with only the allowed fields', async () => {
    const { service } = setup();

    const page = await service.pageForMember(X, 1, 20, ON);

    expect(page.data.map((row) => row.id)).toEqual([A3, A2, A1]);
    expect(page.meta).toEqual({ total: 3, page: 1, limit: 20, totalPages: 1 });
    expect(page.data[1]).toEqual({
      id: A2,
      event_type: 'renewal',
      occurred_at: '2026-10-01T00:00:00.000Z',
      product_id: 'gogopass_monthly_thb_v2',
      new_product_id: null,
      period_type: 'normal',
      store: 'app_store',
      environment: 'production',
      price_minor: 4900,
      currency: 'THB',
      reason: null,
      is_family_share: null,
      purchased_at: '2026-10-01T00:00:00.000Z',
      expires_at: '2026-11-01T00:00:00.000Z',
    });
    const text = JSON.stringify(page);
    for (const hidden of [
      'evt-',
      'tx-',
      'RENEWAL',
      'revenuecat',
      'reported',
      X_RC,
      X.toHexString(),
    ]) {
      expect(text).not.toContain(hidden);
    }
  });

  it('given a row with the member RevenueCat id and another member link > then it is not theirs, and the linked member reads it', async () => {
    const { service } = setup();

    const own = await service.pageForMember(X, 1, 20, ON);
    const other = await service.pageForMember(Y, 1, 20, ON);

    expect(own.data.map((row) => row.id)).not.toContain(B2);
    expect(other.data.map((row) => row.id)).toEqual([B2, B1]);
  });

  it('given an anonymized account > then nothing, not even a row a racing webhook linked after the erasure unlink', async () => {
    const { service, ledger } = setup({
      _id: X,
      anonymized_at: at('2026-11-01T03:00:00.000Z'),
    });
    // review-4069-s1b L2: a cancel lands while the purge runs, after its
    // ledger unlink; a webhook then links a row; the anonymize write follows.
    ledger.docs.push(
      ledgerRow('0000000000000000000000a4', {
        user_id: X,
        app_user_id: X_RC,
        observed_at: at('2026-11-01T02:00:00.000Z'),
      }),
    );

    const page = await service.pageForMember(X, 1, 20, ON);

    expect(page.data).toEqual([]);
    expect(page.meta.total).toBe(0);
    expect(page.trial).toEqual({ status: 'unknown', first_event_at: null });
    await expect(service.gatherForUser(X.toHexString())).resolves.toEqual({
      goGoPassBilling: [],
    });
    expect(ledger.filters).toEqual([]);
  });

  it('given an account with no RevenueCat id > then only rows with its member link, never a row with no id', async () => {
    const { service, ledger } = setup({ _id: X });
    ledger.docs.push(
      ledgerRow('0000000000000000000000c2', {
        event_type: 'transfer',
        provider_event_type: 'TRANSFER',
        price_minor: 0,
        observed_at: at('2026-10-06T00:00:00.000Z'),
      }),
    );

    const page = await service.pageForMember(X, 1, 20, ON);

    expect(page.data.map((row) => row.id)).toEqual([A2, A1]);
  });

  it('bounds the page at 100 rows, and a later page skips the earlier rows', async () => {
    const { service } = setup();

    expect((await service.pageForMember(X, 1, 500, ON)).meta.limit).toBe(100);
    const second = await service.pageForMember(X, 2, 2, ON);
    expect(second.data.map((row) => row.id)).toEqual([A1]);
    expect(second.meta).toEqual({ total: 3, page: 2, limit: 2, totalPages: 2 });
    expect(
      (await service.pageForMember(X, undefined, undefined, ON)).meta,
    ).toEqual({ total: 3, page: 1, limit: 20, totalPages: 1 });
  });

  it('caps the page at GOGOPASS_BILLING_PAGE_LIMIT_MAX_PAGE when the reader is called directly', async () => {
    const { service } = setup();

    // The admin query DTO refuses a page past the shared cap, so the reader caps it too.
    const page = await service.pageForMember(
      X,
      GOGOPASS_BILLING_PAGE_LIMIT_MAX_PAGE + 4000,
      20,
      ON,
    );

    expect(page.meta.page).toBe(GOGOPASS_BILLING_PAGE_LIMIT_MAX_PAGE);
  });

  it('keeps the admin billing query page Max on the same page-cap as the reader', async () => {
    // Drift guard: DTO @Max(page) must track GOGOPASS_BILLING_PAGE_LIMIT_MAX_PAGE.
    const atCap = await validate(
      plainToInstance(MemberBillingQueryDto, {
        page: GOGOPASS_BILLING_PAGE_LIMIT_MAX_PAGE,
      }),
    );
    const overCap = await validate(
      plainToInstance(MemberBillingQueryDto, {
        page: GOGOPASS_BILLING_PAGE_LIMIT_MAX_PAGE + 1,
      }),
    );

    expect(atCap).toHaveLength(0);
    expect(overCap.some((error) => error.property === 'page')).toBe(true);
  });

  it('reads trial use from the earliest production trial event, never from a sandbox one', async () => {
    const { service, ledger } = setup();
    ledger.docs.push(
      ledgerRow('0000000000000000000000a5', {
        user_id: X,
        app_user_id: X_RC,
        event_type: 'cancel',
        provider_event_type: 'CANCELLATION',
        period_type: 'trial',
        price_minor: 0,
        observed_at: at('2026-09-10T00:00:00.000Z'),
      }),
    );
    const trial = async () => (await service.pageForMember(X, 1, 20, ON)).trial;

    await expect(trial()).resolves.toEqual({
      status: 'used',
      first_event_at: '2026-09-01T00:00:00.000Z',
    });
    ledger.docs[0].environment = 'sandbox';
    await expect(trial()).resolves.toEqual({
      status: 'used',
      first_event_at: '2026-09-10T00:00:00.000Z',
    });
    ledger.docs[ledger.docs.length - 1].environment = 'sandbox';
    await expect(trial()).resolves.toEqual({
      status: 'unknown',
      first_event_at: null,
    });
  });

  it('given a trial row of another member under the RevenueCat id of X > then X keeps their own first trial', async () => {
    const { service, ledger } = setup();
    // Another member's earlier trial, under the RevenueCat id of X.
    ledger.docs.push(
      ledgerRow(B3, {
        user_id: Y,
        app_user_id: X_RC,
        event_type: 'initial',
        provider_event_type: 'INITIAL_PURCHASE',
        period_type: 'trial',
        observed_at: at('2026-08-01T00:00:00.000Z'),
      }),
    );

    const page = await service.pageForMember(X, 1, 20, ON);

    expect(page.trial).toEqual({
      status: 'used',
      first_event_at: '2026-09-01T00:00:00.000Z',
    });
  });

  it('given only another member holds a trial row > then X reads trial unknown', async () => {
    const { service, ledger } = setup();
    // A1, X's own trial, becomes a normal period, so only Y holds a trial row.
    ledger.docs[0].period_type = 'normal';
    ledger.docs.push(
      ledgerRow(B3, {
        user_id: Y,
        app_user_id: Y_RC,
        event_type: 'initial',
        provider_event_type: 'INITIAL_PURCHASE',
        period_type: 'trial',
        observed_at: at('2026-08-01T00:00:00.000Z'),
      }),
    );

    const page = await service.pageForMember(X, 1, 20, ON);

    expect(page.trial).toEqual({ status: 'unknown', first_event_at: null });
  });

  it('given an empty ledger > then an empty page, trial unknown, and recording only while the switch is exactly 1', async () => {
    const { service, ledger } = setup();
    ledger.docs.length = 0;

    await expect(service.pageForMember(X, 1, 20, {})).resolves.toEqual({
      data: [],
      meta: { total: 0, page: 1, limit: 20, totalPages: 0 },
      trial: { status: 'unknown', first_event_at: null },
      recording: false,
    });
    expect((await service.pageForMember(X, 1, 20, ON)).recording).toBe(true);
    await expect(service.gatherForUser(X.toHexString())).resolves.toEqual({
      goGoPassBilling: [],
    });
  });

  it('given no member or an unknown account > then the empty page, and the ledger is never read', async () => {
    const { service, ledger } = setup();

    await expect(service.pageForMember(null, 2, 10, ON)).resolves.toEqual({
      data: [],
      meta: { total: 0, page: 2, limit: 10, totalPages: 0 },
      trial: { status: 'unknown', first_event_at: null },
      recording: true,
    });
    const unknown = await service.pageForMember(
      new Types.ObjectId('665f0c0ffee00000000000ff'),
      1,
      20,
      ON,
    );
    expect(unknown.data).toEqual([]);
    await expect(service.gatherForUser('not-an-id')).resolves.toEqual({
      goGoPassBilling: [],
    });
    expect(ledger.filters).toEqual([]);
  });

  it('gatherForUser > the member own rows oldest first, allowlisted, grace-window row included', async () => {
    const { service } = setup();

    const { goGoPassBilling } = await service.gatherForUser(X.toHexString());

    expect(goGoPassBilling.map((row) => row.occurredAt)).toEqual([
      at('2026-09-01T00:00:00.000Z'),
      at('2026-10-01T00:00:00.000Z'),
      at('2026-10-05T00:00:00.000Z'),
    ]);
    // Amounts leave as the stored integer minor units, never major units.
    expect(goGoPassBilling.map((row) => row.priceMinor)).toEqual([0, 4900, 0]);
    expect(goGoPassBilling[2]).toEqual({
      eventType: 'cancel',
      occurredAt: at('2026-10-05T00:00:00.000Z'),
      productId: 'gogopass_monthly_thb_v2',
      periodType: 'normal',
      store: 'app_store',
      environment: 'production',
      priceMinor: 0,
      currency: 'THB',
      reason: 'unsubscribe',
      purchasedAt: at('2026-10-01T00:00:00.000Z'),
      expiresAt: at('2026-11-01T00:00:00.000Z'),
    });
    const text = JSON.stringify(goGoPassBilling);
    for (const hidden of [
      'evt-',
      'tx-',
      'RENEWAL',
      'revenuecat',
      'reported',
      X_RC,
      X.toHexString(),
      '000000000000000000000',
    ]) {
      expect(text).not.toContain(hidden);
    }
  });

  describe('activityEventsForMember (#4069 S1d)', () => {
    it('returns the member rows newest first within eventTypes, date range, and search while dropping another member link', async () => {
      const { service } = setup();

      const all = await service.activityEventsForMember(X, {
        eventTypes: ['initial', 'renewal', 'cancel'],
        limit: 10,
      });
      expect(all.total).toBe(3);
      expect(all.rows.map((r) => r.id)).toEqual([A3, A2, A1]);

      const ranged = await service.activityEventsForMember(X, {
        eventTypes: ['initial', 'renewal', 'cancel'],
        start: at('2026-10-01T00:00:00.000Z'),
        endExclusive: at('2026-10-05T00:00:00.000Z'),
        limit: 10,
      });
      expect(ranged.total).toBe(1);
      expect(ranged.rows.map((r) => r.id)).toEqual([A2]);

      const byReason = await service.activityEventsForMember(X, {
        eventTypes: ['initial', 'renewal', 'cancel'],
        search: 'unsubscribe',
        limit: 10,
      });
      expect(byReason.total).toBe(1);
      expect(byReason.rows.map((r) => r.id)).toEqual([A3]);

      const byTitle = await service.activityEventsForMember(X, {
        eventTypes: ['initial', 'renewal', 'cancel'],
        search: 'cancelled',
        titleMatchedEventTypes: ['cancel'],
        limit: 10,
      });
      expect(byTitle.total).toBe(1);
      expect(byTitle.rows.map((r) => r.id)).toEqual([A3]);
    });

    it('returns empty with zero ledger queries for anonymized or missing accounts', async () => {
      const { service, ledger } = setup({
        _id: X,
        anonymized_at: at('2026-11-01T03:00:00.000Z'),
      });
      await expect(
        service.activityEventsForMember(X, {
          eventTypes: ['renewal'],
          limit: 10,
        }),
      ).resolves.toEqual({ rows: [], total: 0 });
      await expect(
        service.activityEventsForMember(null, {
          eventTypes: ['renewal'],
          limit: 10,
        }),
      ).resolves.toEqual({ rows: [], total: 0 });
      expect(ledger.filters).toEqual([]);
    });
  });
});
