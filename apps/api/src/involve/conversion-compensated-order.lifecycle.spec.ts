import { Types } from 'mongoose';
import { queryReturning } from 'src/test-support/query-returning';
import { QuestConversionLifecycleService } from 'src/quest-task-engine/conversion-lifecycle.service';
import { MongoConversionLifecycleAdapter } from 'src/quest-task-engine/conversion-lifecycle.mongo.adapter';

import { ConversionIngestService } from './conversion-ingest.service';
import { MongoConversionIngestAdapter } from './conversion-ingest.mongo.adapter';

// #3107 D36: a test that pins the earlier postback rule sets the brake off
// itself; every other test runs with the guard on, as production does.
afterEach(() => {
  delete process.env.INVOLVE_POSTBACK_WAITS_FOR_PULL_ENABLED;
});

/**
 * #3114 against the REAL conversion lifecycle on its pre-task-v2 (legacy) path,
 * which is what production runs. A partner row for an order the member was
 * compensated for is held as `order_compensated` on every write that does not
 * already pay. A held row stays held when a later write cannot name the order
 * (L4 to L10). The order is read from every adv_sub field, not only adv_sub2
 * (L11, L12). The hold looks up the union of the write's own keys and the stored
 * row's keys, so a write that names another order-like value cannot release it
 * (L13 to L15), while a different order for the same member is still approved
 * (L16). A pull never re-approves a rejected order the member was compensated
 * for, and a rejection still lands on a held order (L6). An approved row is never
 * moved: money is never taken back (L3).
 *
 * The harness is the one conversion-hold-release.lifecycle.spec.ts uses, with
 * two additions: the merchant-order claims collection is an in-memory stand-in
 * (approved writes reach the merchant-order fence), and an upsert inserts a
 * row when none matches, as the legacy write does for a first postback.
 */
const USER_ID = 'aaaaaaaaaaaaaaaaaaaa3516';
const OTHER_USER_ID = 'aaaaaaaaaaaaaaaaaaaaaaaa';
const COMPENSATION_ID = '6a1b2c3d4e5f60718293a4b5';
const COMPENSATION_AT = new Date('2026-10-20T03:00:00.000Z');
const ORDER_NUMBER = 'LZ2410ABC123';
const MINTED_AT = new Date('2026-07-01T00:00:00.000Z');
const PURCHASED_AT = new Date('2026-07-31T05:00:00.000Z');

type Doc = Record<string, unknown>;

function same(left: unknown, right: unknown): boolean {
  // Mongoose casts `conversion_id: '900003524'` to the schema's number.
  return String(left) === String(right);
}

function matches(doc: Doc, filter: Doc): boolean {
  return Object.entries(filter).every(([key, condition]) => {
    if (key === '$and') {
      return (condition as Doc[]).every((part) => matches(doc, part));
    }
    if (key === '$or') {
      return (condition as Doc[]).some((part) => matches(doc, part));
    }
    const value = doc[key];
    if (
      condition &&
      typeof condition === 'object' &&
      !(condition instanceof Types.ObjectId) &&
      !(condition instanceof Date)
    ) {
      return Object.entries(condition as Doc).every(([operator, operand]) => {
        if (operator === '$exists') return (value !== undefined) === operand;
        if (operator === '$in') {
          return (operand as unknown[]).some((option) =>
            option === null
              ? value === undefined || value === null
              : same(value, option),
          );
        }
        throw new Error(`unsupported operator ${operator}`);
      });
    }
    return value !== undefined && same(value, condition);
  });
}

/** The top-level equality fields of a filter: what an upsert inserts. */
function equalityFieldsOf(filter: Doc): Doc {
  const fields: Doc = {};
  for (const [key, condition] of Object.entries(filter)) {
    if (key === '$and') {
      for (const part of condition as Doc[])
        Object.assign(fields, equalityFieldsOf(part));
      continue;
    }
    if (key.startsWith('$')) continue;
    const isOperator =
      condition !== null &&
      typeof condition === 'object' &&
      !(condition instanceof Types.ObjectId) &&
      !(condition instanceof Date);
    if (!isOperator) fields[key] = condition;
  }
  return fields;
}

// A copy per read, as Mongo returns. Not structuredClone: that turns an
// ObjectId into a plain object.
function copy(doc: Doc): Doc {
  const raw = doc.raw;
  return raw && typeof raw === 'object'
    ? { ...doc, raw: { ...(raw as Doc) } }
    : { ...doc };
}

/**
 * Mongo's `.select()` for the paths these specs name: the listed top-level
 * fields and `raw.*` keys, with `_id` always.
 */
function project(doc: Doc, fields: string[]): Doc {
  const out: Doc = { _id: doc._id };
  for (const field of fields) {
    if (field.startsWith('raw.')) {
      const raw = doc.raw as Doc | undefined;
      if (raw && typeof raw === 'object') {
        const projected = (out.raw ?? {}) as Doc;
        out.raw = projected;
        const key = field.slice('raw.'.length);
        if (key in raw) projected[key] = raw[key];
      }
    } else if (field in doc) {
      out[field] = doc[field];
    }
  }
  return out;
}

/**
 * A query over one stored row. `.select()` projects it; a read with no
 * `.select()` gets the whole document, as the lifecycle's own reads expect.
 */
function projectingQuery(found: Doc | null) {
  return {
    ...queryReturning(found),
    select: (projection: string) =>
      queryReturning(
        found === null
          ? null
          : project(found, projection.split(/\s+/).filter(Boolean)),
      ),
  };
}

function memoryConversions(initial: Doc[]) {
  const docs = initial.map((doc) => copy(doc));
  const find = (filter: Doc) => docs.find((doc) => matches(doc, filter));
  return {
    docs,
    model: {
      findOne: jest.fn((filter: Doc) => {
        const found = find(filter);
        return projectingQuery(found ? copy(found) : null);
      }),
      countDocuments: jest.fn((filter: Doc) =>
        queryReturning(docs.filter((doc) => matches(doc, filter)).length),
      ),
      findOneAndUpdate: jest.fn(
        async (
          filter: Doc,
          update: { $set?: Doc; $setOnInsert?: Doc },
          options?: Doc,
        ) => {
          const found = find(filter);
          if (!found) {
            if (!options?.upsert) return null;
            const inserted: Doc = {
              _id: new Types.ObjectId(),
              ...equalityFieldsOf(filter),
              ...(update.$setOnInsert ?? {}),
              ...(update.$set ?? {}),
            };
            docs.push(copy(inserted));
            return copy(inserted);
          }
          Object.assign(found, update.$set ?? {});
          return copy(found);
        },
      ),
      updateOne: jest.fn(),
    },
  };
}

/**
 * The merchant-order claims collection (`connection.collection(...)`): an
 * upsert that keeps the first `$setOnInsert` by `_id`, and a read by `_id`.
 */
function merchantClaimsCollection() {
  const claims = new Map<string, Doc>();
  return {
    updateOne: jest.fn(async (filter: Doc, update: { $setOnInsert?: Doc }) => {
      const id = String(filter._id);
      if (!claims.has(id)) {
        claims.set(id, { _id: filter._id, ...(update.$setOnInsert ?? {}) });
      }
      return { modifiedCount: 0 };
    }),
    findOne: jest.fn(async (filter: Doc) => {
      const found = claims.get(String(filter._id));
      return found ? { ...found } : null;
    }),
  };
}

/** The Lazada order a member's partner row carries, tagged to the member. */
const HELD_ROW_BASE: Doc = {
  conversion_id: 900003524,
  source: 'involve',
  provider_account: 'default',
  offer_id: 4648,
  merchant_id: 1,
  offer_name: 'Lazada Talent TH',
  adv_sub2: ORDER_NUMBER,
  aff_sub1: `user_id:${USER_ID}`,
  user_id: new Types.ObjectId(USER_ID),
  currency: 'THB',
  sale_amount: 1000,
  payout: 30,
  datetime_conversion: PURCHASED_AT,
};

/** The row as the ingest stored it before the compensation was given. */
const APPROVED_ROW: Doc = {
  ...HELD_ROW_BASE,
  _id: new Types.ObjectId(),
  conversion_status: 'approved',
  flagged: false,
  raw: { original_conversion_status: 'approved' },
};

/** A rejected order the member was compensated for. */
const REJECTED_ROW: Doc = {
  ...HELD_ROW_BASE,
  _id: new Types.ObjectId(),
  conversion_status: 'rejected',
  flagged: false,
  raw: { original_conversion_status: 'rejected' },
};

/** A row an earlier write already held for the order, as the ingest stores it. */
const STORED_HOLD_ROW: Doc = {
  ...HELD_ROW_BASE,
  _id: new Types.ObjectId(),
  conversion_status: 'quarantined',
  flagged: true,
  flag_reason: 'order_compensated',
  raw: {
    original_conversion_status: 'approved',
    compensation_adjustment_id: COMPENSATION_ID,
    compensated_at: COMPENSATION_AT.toISOString(),
  },
};

/**
 * `compensationLookup: false` leaves the WalletAdjustment model out, as a build
 * that does not register it does. A held row must still stay held then.
 */
function build(
  initial: Doc[] = [],
  options: { compensationLookup?: boolean } = {},
) {
  const store = memoryConversions(initial);
  const claims = merchantClaimsCollection();
  const connection = { collection: jest.fn(() => claims) };
  const quarantineModel = { updateOne: jest.fn().mockResolvedValue({}) };
  const lifecycle = new QuestConversionLifecycleService(
    connection as never,
    new MongoConversionLifecycleAdapter(
      store.model as never,
      { create: jest.fn() } as never,
      quarantineModel as never,
      { create: jest.fn() } as never,
      connection as never,
    ),
    {
      durableJournalRequired: jest.fn().mockResolvedValue(false),
      assertReady: jest.fn(),
    } as never,
    { freezeMatchingInSession: jest.fn() } as never,
  );
  const users = {
    [USER_ID]: { _id: new Types.ObjectId(USER_ID), market: 'TH' },
    [OTHER_USER_ID]: { _id: new Types.ObjectId(OTHER_USER_ID), market: 'TH' },
  } as Record<string, Doc>;
  // The catalogue: offer 4648 is Lazada (merchant 1), offer 9001 is Shopee (9).
  const catalogue: Record<number, number> = { 4648: 1, 9001: 9 };
  const offerModel = {
    findOne: jest.fn((filter: Doc) => {
      const merchantId =
        filter.source === 'involve'
          ? catalogue[Number(filter.offer_id)]
          : undefined;
      return queryReturning(
        merchantId === undefined ? null : { merchant_id: merchantId },
      );
    }),
  };
  // A mint exists for the member and the offer, so the order is attributed.
  const deeplinks = {
    exists: jest.fn().mockResolvedValue({ _id: 'mint' }),
    // The first mint, for the postback clock check (SEC-9).
    findOne: jest.fn(() => {
      const query = {
        sort: () => query,
        select: () => query,
        lean: async () => ({ createdAt: MINTED_AT }),
      };
      return query;
    }),
  };
  // The member's compensation for the order (#3114). Another member has none.
  const walletAdjustments = {
    findOne: jest.fn((filter: Doc) => {
      // The hold reads every key the row names in one `$in` (#3114).
      const key = filter['compensation_order.order_number_key'];
      const keys: unknown[] =
        typeof key === 'string'
          ? [key]
          : (((key as Doc | undefined)?.$in as unknown[] | undefined) ?? []);
      const hit =
        String(filter.user_id) === USER_ID && keys.includes(ORDER_NUMBER)
          ? {
              _id: new Types.ObjectId(COMPENSATION_ID),
              createdAt: COMPENSATION_AT,
            }
          : null;
      const query = {
        sort: () => query,
        select: () => query,
        lean: async () => hit,
      };
      return query;
    }),
  };
  const memberModel = {
    findById: jest.fn((id: unknown) =>
      queryReturning(users[String(id)] ?? null),
    ),
  };
  const service = new ConversionIngestService(
    store.model as never,
    offerModel as never,
    new MongoConversionIngestAdapter(
      offerModel as never,
      deeplinks as never,
      store.model as never,
      undefined as never,
      (options.compensationLookup === false
        ? undefined
        : walletAdjustments) as never,
      memberModel as never,
    ),
    memberModel as never,
    lifecycle,
    undefined, // analytics
    undefined, // notifications
    undefined, // activationEventModel
    undefined, // provisionalScore
    undefined, // sponsorAttribution
    undefined, // trackingTaps
    undefined, // partnerNotices
    undefined, // rejectionReasons
    undefined, // feeRateModel
    (options.compensationLookup === false
      ? undefined
      : walletAdjustments) as never,
  );
  const row = () => store.docs[0];
  return { service, row, store };
}

/** The Involve pull for the order. The tag names the member unless overridden. */
function pull(overrides: Doc = {}): Doc {
  return {
    conversion_id: 900003524,
    conversion_status: 'approved',
    offer_id: 4648,
    merchant_id: 1,
    offer_name: 'Lazada Talent TH',
    adv_sub2: ORDER_NUMBER,
    datetime_conversion: PURCHASED_AT,
    currency: 'THB',
    sale_amount: 1000,
    payout: 30,
    aff_sub1: `user_id:${USER_ID}`,
    raw: { from: 'involve-api' },
    ...overrides,
  };
}

function pullWith(service: ConversionIngestService, overrides: Doc = {}) {
  return service.upsertFromAuthoritativePull(pull(overrides), 'involve');
}

/** An Involve postback for the order, tagged with the member. */
function postback(
  service: ConversionIngestService,
  status: string,
  overrides: Record<string, string> = {},
) {
  return service.upsertFromPostback({
    conversion_id: '900003524',
    offer_id: '4648',
    status,
    aff_sub: `user_id:${USER_ID}`,
    adv_sub2: ORDER_NUMBER,
    currency: 'THB',
    sale_amount: '1000',
    payout: '30',
    datetime_conversion: '2026-07-31 12:00:00',
    ...overrides,
  });
}

const HELD = {
  conversion_status: 'quarantined',
  flag_reason: 'order_compensated',
  flagged: true,
};

describe('a compensated order is held on the real lifecycle (#3114)', () => {
  it('L1: a postback that says pending and a pull that says approved both leave the order held', async () => {
    const { service, row } = build();

    await postback(service, 'pending');
    expect(row()).toMatchObject(HELD);

    await pullWith(service, { conversion_status: 'approved' });
    expect(row()).toMatchObject(HELD);
    expect(row().conversion_status).not.toBe('approved');
    expect(row().conversion_status).not.toBe('paid');
  });

  it('L2: a pull that says approved cannot re-approve a rejected order the member was compensated for', async () => {
    const { service, row } = build([REJECTED_ROW]);

    await pullWith(service, { conversion_status: 'approved' });

    expect(row()).toMatchObject({ conversion_status: 'rejected' });
  });

  it('L3: an approved order is never moved by a pull or an admin replay (money is never taken back)', async () => {
    const { service, row } = build([APPROVED_ROW]);

    await pullWith(service, { conversion_status: 'approved' });
    expect(row()).toMatchObject({
      conversion_status: 'approved',
      flagged: false,
    });

    await service.upsertConversion(pull({ conversion_status: 'approved' }), {
      adapter: 'admin',
      authoritative: true,
    });
    expect(row()).toMatchObject({
      conversion_status: 'approved',
      flagged: false,
    });
  });

  it('L4: a postback that says approved without the order number cannot release a held order', async () => {
    const { service, row } = build();

    await postback(service, 'pending');
    expect(row()).toMatchObject(HELD);

    await postback(service, 'approved', { adv_sub2: '' });

    expect(row()).toMatchObject(HELD);
    expect(row().conversion_status).not.toBe('approved');
    expect(row().conversion_status).not.toBe('paid');
  });

  it('L5: a Shopee order held from a pull stays held when a postback for the same line names no offer', async () => {
    // #3107 D36: pins the earlier postback rule, which the brake restores.
    process.env.INVOLVE_POSTBACK_WAITS_FOR_PULL_ENABLED = 'false';
    const { service, row } = build();

    await pullWith(service, {
      offer_id: 9001,
      merchant_id: 9,
      offer_name: 'Shopee TH',
      adv_sub1: `CHK9988|${ORDER_NUMBER}`,
      adv_sub2: 'Shopee Talent Shampoo',
    });
    expect(row()).toMatchObject(HELD);

    // No offer_name: the mapper names the offer "Offer 9001", so the Shopee
    // order in adv_sub1 is not read. The postback does reach the store.
    await postback(service, 'approved', {
      offer_id: '9001',
      adv_sub1: `CHK9988|${ORDER_NUMBER}`,
      adv_sub2: 'Shopee Talent Shampoo',
    });

    expect(row().offer_name).toBe('Offer 9001');
    expect(row()).toMatchObject(HELD);
    expect(row().conversion_status).not.toBe('approved');
  });

  it('L6: a rejection still lands on a held order, because a rejection pays nobody', async () => {
    const { service, row } = build();

    await postback(service, 'pending');
    expect(row()).toMatchObject(HELD);

    await postback(service, 'rejected');

    expect(row()).toMatchObject({ conversion_status: 'rejected' });
  });

  it('L10: an out-of-range payout keeps its reason on a held order, and a later write that names no order still cannot release it', async () => {
    // #3107 D36: pins the earlier postback rule, which the brake restores.
    process.env.INVOLVE_POSTBACK_WAITS_FOR_PULL_ENABLED = 'false';
    const { service, row } = build();

    await postback(service, 'pending');
    expect(row()).toMatchObject(HELD);

    await postback(service, 'approved', { payout: '99999999' });
    expect(row()).toMatchObject({
      conversion_status: 'quarantined',
      flag_reason: 'amount_out_of_range',
    });

    await postback(service, 'approved', { adv_sub2: '' });
    expect(row()).toMatchObject(HELD);
    expect(row().conversion_status).not.toBe('approved');
  });

  it('L11: an Involve pull that names the order only in adv_sub1 is held from pending, and an approved pull after it stays held', async () => {
    const { service, row } = build();
    const named = {
      adv_sub1: ORDER_NUMBER,
      adv_sub2: 'Talent Shampoo 250ml',
    };

    await pullWith(service, { conversion_status: 'pending', ...named });
    expect(row()).toMatchObject(HELD);

    await pullWith(service, { conversion_status: 'approved', ...named });
    expect(row()).toMatchObject(HELD);
    expect(row().conversion_status).not.toBe('approved');
  });

  it('L12: a Shopee order with no offer_name, its order in adv_sub1 beside a checkout id, is held from pending and stays held when approved', async () => {
    const { service, row } = build();
    const shopee = {
      offer_id: '9001',
      adv_sub1: `CHK9988|${ORDER_NUMBER}`,
      adv_sub2: 'Shopee Talent Shampoo',
    };

    await postback(service, 'pending', shopee);
    expect(row()).toMatchObject(HELD);

    await postback(service, 'approved', shopee);
    expect(row()).toMatchObject(HELD);
    expect(row().conversion_status).not.toBe('approved');
  });

  it('L13: a held order that is rejected, then pulled as approved without the order number, never ends approved', async () => {
    const { service, row } = build();

    await postback(service, 'pending');
    expect(row()).toMatchObject(HELD);

    await postback(service, 'rejected');
    expect(row()).toMatchObject({ conversion_status: 'rejected' });

    await pullWith(service, {
      conversion_status: 'approved',
      adv_sub2: undefined,
    });

    expect(['quarantined', 'rejected']).toContain(row().conversion_status);
    expect(row().conversion_status).not.toBe('approved');
  });

  it('L14: a held order that is rejected, then pulled as approved with another order-like value in adv_sub1 and no adv_sub2, never ends approved', async () => {
    const { service, row } = build();

    await postback(service, 'pending');
    expect(row()).toMatchObject(HELD);

    await postback(service, 'rejected');
    expect(row()).toMatchObject({ conversion_status: 'rejected' });

    await pullWith(service, {
      conversion_status: 'approved',
      adv_sub1: 'CLICK12345',
      adv_sub2: undefined,
    });

    expect(['quarantined', 'rejected']).toContain(row().conversion_status);
    expect(row().conversion_status).not.toBe('approved');
  });

  it('L15: a Shopee order held from a pull, then rejected, then pulled as approved with its adv_sub1 cut to the checkout id, never ends approved', async () => {
    const { service, row } = build();
    const shopee = {
      offer_id: 9001,
      merchant_id: 9,
      offer_name: 'Shopee TH',
      adv_sub2: 'Shopee Talent Shampoo',
    };

    await pullWith(service, { ...shopee, adv_sub1: `CHK9988|${ORDER_NUMBER}` });
    expect(row()).toMatchObject(HELD);

    await postback(service, 'rejected', {
      offer_id: '9001',
      adv_sub1: `CHK9988|${ORDER_NUMBER}`,
      adv_sub2: 'Shopee Talent Shampoo',
    });
    expect(row()).toMatchObject({ conversion_status: 'rejected' });

    await pullWith(service, {
      ...shopee,
      conversion_status: 'approved',
      adv_sub1: 'CHK9988',
    });

    expect(['quarantined', 'rejected']).toContain(row().conversion_status);
    expect(row().conversion_status).not.toBe('approved');
  });

  it('L16: a different order for the same member, on its own conversion, is still approved', async () => {
    const { service, store } = build();

    await pullWith(service, {
      conversion_id: 900003525,
      adv_sub2: 'LZ2410XYZ999',
    });

    const other = store.docs.find(
      (doc) => String(doc.conversion_id) === '900003525',
    );
    expect(other).toMatchObject({ conversion_status: 'approved' });
    expect(other).not.toHaveProperty('flag_reason', 'order_compensated');
  });

  describe('with no WalletAdjustment lookup wired, a stored hold is kept', () => {
    it('L7: an approved pull does not release a stored hold, and the hold keeps its compensation', async () => {
      const { service, row } = build([STORED_HOLD_ROW], {
        compensationLookup: false,
      });

      await pullWith(service, { conversion_status: 'approved' });

      expect(row()).toMatchObject(HELD);
      expect(row().raw).toMatchObject({
        compensation_adjustment_id: COMPENSATION_ID,
      });
    });

    it('L8: an approved postback does not release a stored hold', async () => {
      const { service, row } = build([STORED_HOLD_ROW], {
        compensationLookup: false,
      });

      await postback(service, 'approved');

      expect(row()).toMatchObject(HELD);
    });

    it('L9: a stored hold with no recorded adjustment id still holds (fail closed)', async () => {
      const { service, row } = build(
        [
          {
            ...STORED_HOLD_ROW,
            raw: { original_conversion_status: 'approved' },
          },
        ],
        { compensationLookup: false },
      );

      await pullWith(service, { conversion_status: 'approved' });

      expect(row()).toMatchObject(HELD);
    });
  });
});
