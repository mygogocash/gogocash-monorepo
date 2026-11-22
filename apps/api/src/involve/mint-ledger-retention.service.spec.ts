import { Types } from 'mongoose';

import { MongoMintLedgerRetentionAdapter } from './mint-ledger-retention.mongo.adapter';
import { MintLedgerRetentionService } from './mint-ledger-retention.service';

const NOW = new Date('2026-10-29T00:00:00.000Z');
const DAY = 24 * 60 * 60 * 1000;
const at = (days: number) => new Date(NOW.getTime() + days * DAY);

type Doc = Record<string, unknown>;

function same(value: unknown, expected: unknown): boolean {
  if (value instanceof Types.ObjectId || expected instanceof Types.ObjectId) {
    return String(value) === String(expected);
  }
  if (value instanceof Date && expected instanceof Date) {
    return value.getTime() === expected.getTime();
  }
  return value === expected;
}

/**
 * Evaluates the filters this service sends, Mongo style: `null` also matches
 * a missing field. Any other operator throws, so a changed query fails loudly
 * instead of matching by chance.
 */
function matches(doc: Doc, filter: Doc): boolean {
  return Object.entries(filter).every(([field, expected]) => {
    const value = doc[field];
    if (expected === null) return value === null || value === undefined;
    if (
      typeof expected !== 'object' ||
      expected instanceof Types.ObjectId ||
      expected instanceof Date
    ) {
      return same(value, expected);
    }
    return Object.entries(expected as Doc).every(([operator, arg]) => {
      const time = value instanceof Date ? value.getTime() : Number.NaN;
      switch (operator) {
        case '$in':
          return (arg as unknown[]).some((item) =>
            item === null
              ? value === null || value === undefined
              : same(value, item),
          );
        case '$nin':
          return !(arg as unknown[]).some((item) => same(value, item));
        case '$gt':
          return time > (arg as Date).getTime();
        case '$gte':
          return time >= (arg as Date).getTime();
        case '$lte':
          return time <= (arg as Date).getTime();
        default:
          throw new Error(`fake: unsupported operator ${operator}`);
      }
    });
  });
}

/** A sort key, Mongo style: a date by its time, an id by its hex. */
function sortKey(value: unknown): number | string {
  if (value instanceof Date) return value.getTime();
  if (value instanceof Types.ObjectId) return value.toHexString();
  return value as number | string;
}

/** Mongo style inclusion projection: only the named fields, and `_id`. */
function project(rows: Doc[], fields?: Record<string, unknown>): Doc[] {
  if (!fields) return rows;
  return rows.map((doc) =>
    Object.fromEntries(
      Object.entries(doc).filter(([key]) => key === '_id' || fields[key] === 1),
    ),
  );
}

/** A collection: find(filter).sort().limit().select().lean(), and updateOne. */
function collection(store: Doc[]) {
  return {
    find: jest.fn((filter: Doc, projection?: Record<string, unknown>) => {
      let rows = store.filter((doc) => matches(doc, filter));
      let fields = projection;
      const query = {
        // Every key in order, as Mongo sorts: the next key breaks a tie.
        sort: jest.fn((order: Record<string, 1 | -1>) => {
          const keys = Object.entries(order);
          rows = [...rows].sort((a, b) => {
            for (const [field, direction] of keys) {
              const left = sortKey(a[field]);
              const right = sortKey(b[field]);
              if (left < right) return -direction;
              if (left > right) return direction;
            }
            return 0;
          });
          return query;
        }),
        limit: jest.fn((count: number) => {
          rows = rows.slice(0, count);
          return query;
        }),
        select: jest.fn((selected: Record<string, unknown>) => {
          fields = selected;
          return query;
        }),
        lean: jest.fn(async () => project(rows, fields)),
      };
      return query;
    }),
    /** Mongo style: the filter must match a stored row; `$max` only raises. */
    updateOne: jest.fn(async (filter: Doc, update: Doc) => {
      const doc = store.find((candidate) => matches(candidate, filter));
      let modified = false;
      if (doc) {
        for (const [field, value] of Object.entries(
          (update.$max ?? {}) as Doc,
        )) {
          const current = doc[field];
          if (
            !(current instanceof Date) ||
            (value as Date).getTime() > current.getTime()
          ) {
            doc[field] = value;
            modified = true;
          }
        }
      }
      return { matchedCount: doc ? 1 : 0, modifiedCount: modified ? 1 : 0 };
    }),
  };
}

const MEMBER = new Types.ObjectId();
const LIVE_MEMBER = {
  _id: MEMBER,
  anonymized_at: null,
  deletion_requested_at: null,
};

function reservation(over: Doc = {}): Doc {
  return {
    _id: 'r-1',
    source: 'involve',
    status: 'committed',
    user_id: MEMBER,
    offer_id: 5116,
    merchant_id: 77,
    created_at: at(-88),
    expires_at: at(1),
    ...over,
  };
}

function order(over: Doc = {}): Doc {
  return {
    user_id: MEMBER,
    offer_id: 5116,
    source: 'involve',
    conversion_status: 'pending',
    datetime_conversion: at(-80),
    ...over,
  };
}

/** An Involve card. Its `provider_*` ids are the live ids after a relink. */
function card(over: Doc = {}): Doc {
  return {
    offer_id: 9001,
    merchant_id: 1001,
    source: 'involve',
    provider_offer_id: 501,
    provider_merchant_id: 777,
    ...over,
  };
}

function setup(stores: {
  reservations?: Doc[];
  conversions?: Doc[];
  users?: Doc[];
  offers?: Doc[];
}) {
  const reservations = collection(stores.reservations ?? []);
  const conversions = collection(stores.conversions ?? []);
  const users = collection(stores.users ?? [LIVE_MEMBER]);
  const offers = collection(stores.offers ?? []);
  const service = new MintLedgerRetentionService(
    new MongoMintLedgerRetentionAdapter(
      reservations as never,
      conversions as never,
      users as never,
      offers as never,
    ),
  );
  return { service, reservations, conversions };
}

describe('MintLedgerRetentionService.sweep (#3109, D28)', () => {
  // The write checks the deadline against the clock at write time, so the
  // clock is pinned: every test runs at NOW unless it moves it.
  beforeEach(() => {
    jest.useFakeTimers({ now: NOW });
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('given a committed row due tomorrow whose member has a Pending order on that programme > then apply keeps it 7 more days', async () => {
    const { service, reservations } = setup({
      reservations: [reservation()],
      conversions: [order()],
    });

    const result = await service.sweep({ apply: true, now: NOW });

    expect(reservations.updateOne).toHaveBeenCalledWith(
      { _id: 'r-1', status: 'committed', expires_at: { $gt: NOW } },
      { $max: { expires_at: at(7) } },
    );
    expect(result).toEqual({
      due: 1,
      extended: 1,
      unchanged: 0,
      skipped_member: 0,
      truncated: false,
    });
  });

  it('given dry-run > then it counts the same and writes nothing', async () => {
    const { service, reservations } = setup({
      reservations: [reservation()],
      conversions: [order()],
    });

    const result = await service.sweep({ apply: false, now: NOW });

    expect(reservations.updateOne).not.toHaveBeenCalled();
    expect(result).toMatchObject({ due: 1, extended: 1 });
  });

  it('given no order > then the row is left to expire as today', async () => {
    const { service, reservations } = setup({ reservations: [reservation()] });

    const result = await service.sweep({ apply: true, now: NOW });

    expect(reservations.updateOne).not.toHaveBeenCalled();
    expect(result).toMatchObject({ due: 1, extended: 0, unchanged: 1 });
  });

  it('given the order was Confirmed 10 days ago > then the row is kept 30 days after that', async () => {
    const { service, reservations } = setup({
      reservations: [reservation()],
      conversions: [
        order({
          conversion_status: 'approved',
          lifecycle_occurred_at: at(-10),
        }),
      ],
    });

    await service.sweep({ apply: true, now: NOW });

    expect(reservations.updateOne).toHaveBeenCalledWith(
      { _id: 'r-1', status: 'committed', expires_at: { $gt: NOW } },
      { $max: { expires_at: at(20) } },
    );
  });

  it('given a legacy order with no network and no status time > then it still counts, timed by when it was placed', async () => {
    const { service, reservations } = setup({
      reservations: [reservation()],
      conversions: [
        order({
          source: undefined,
          conversion_status: 'rejected',
          datetime_conversion: at(-50),
        }),
      ],
    });

    await service.sweep({ apply: true, now: NOW });

    expect(reservations.updateOne).toHaveBeenCalledWith(
      { _id: 'r-1', status: 'committed', expires_at: { $gt: NOW } },
      { $max: { expires_at: at(40) } },
    );
  });

  it('given an order placed before a row was made > then it keeps only the older row it may belong to', async () => {
    const { service, reservations } = setup({
      reservations: [
        reservation({ _id: 'r-new', created_at: at(-88), expires_at: at(2) }),
        reservation({ _id: 'r-old', created_at: at(-400), expires_at: at(1) }),
      ],
      conversions: [order({ datetime_conversion: at(-100) })],
    });

    const result = await service.sweep({ apply: true, now: NOW });

    expect(reservations.updateOne).toHaveBeenCalledTimes(1);
    expect(reservations.updateOne).toHaveBeenCalledWith(
      { _id: 'r-old', status: 'committed', expires_at: { $gt: NOW } },
      { $max: { expires_at: at(7) } },
    );
    expect(result).toMatchObject({ due: 2, extended: 1, unchanged: 1 });
  });

  it('given orders only on another programme or from another network > then it keeps nothing', async () => {
    const { service, reservations } = setup({
      reservations: [reservation()],
      conversions: [order({ offer_id: 9999 }), order({ source: 'optimise' })],
    });

    const result = await service.sweep({ apply: true, now: NOW });

    expect(reservations.updateOne).not.toHaveBeenCalled();
    expect(result).toMatchObject({ unchanged: 1 });
  });

  it.each([
    ['erased', { anonymized_at: at(-1) }],
    ['waiting for deletion', { deletion_requested_at: at(-2) }],
  ])(
    'given the member is %s > then nothing is kept longer',
    async (_label, state) => {
      const { service, reservations } = setup({
        reservations: [reservation()],
        conversions: [order()],
        users: [{ ...LIVE_MEMBER, ...state }],
      });

      const result = await service.sweep({ apply: true, now: NOW });

      expect(reservations.updateOne).not.toHaveBeenCalled();
      expect(result).toMatchObject({ due: 1, extended: 0, skipped_member: 1 });
    },
  );

  it('passes on the stub: given rows not due within 3 days, not committed, or already past their deadline > then none is read', async () => {
    const { service, reservations } = setup({
      reservations: [
        reservation({ _id: 'r-later', expires_at: at(5) }),
        reservation({ _id: 'r-reserved', status: 'reserved' }),
        reservation({ _id: 'r-past', expires_at: at(-1) }),
      ],
      conversions: [order()],
    });

    const result = await service.sweep({ apply: true, now: NOW });

    expect(reservations.updateOne).not.toHaveBeenCalled();
    expect(result).toMatchObject({ due: 0, extended: 0 });
  });

  it('never keeps a row past 2 years after it was made', async () => {
    const { service, reservations } = setup({
      reservations: [reservation({ created_at: at(-728), expires_at: at(1) })],
      conversions: [order({ datetime_conversion: at(-700) })],
    });

    await service.sweep({ apply: true, now: NOW });

    expect(reservations.updateOne).toHaveBeenCalledWith(
      { _id: 'r-1', status: 'committed', expires_at: { $gt: NOW } },
      { $max: { expires_at: at(2) } },
    );
  });

  it('given more due rows than one run reads > then it reads the earliest and says it was truncated', async () => {
    const { service, reservations } = setup({
      reservations: [
        reservation({ _id: 'r-c', expires_at: at(3) }),
        reservation({ _id: 'r-a', expires_at: at(1) }),
        reservation({ _id: 'r-b', expires_at: at(2) }),
      ],
      conversions: [order()],
    });

    const result = await service.sweep({ apply: true, now: NOW, maxRows: 2 });

    expect(
      reservations.updateOne.mock.calls.map(([filter]) => filter._id),
    ).toEqual(['r-a', 'r-b']);
    expect(result).toMatchObject({ due: 2, extended: 2, truncated: true });
  });

  it.each([['involve'], [undefined]])(
    'given a relinked Involve card (source %p) whose member has a Pending order on its provider offer > then apply keeps the row 7 more days',
    async (source) => {
      const { service, reservations } = setup({
        reservations: [reservation({ offer_id: 9001 })],
        conversions: [order({ offer_id: 501 })],
        offers: [card({ source })],
      });

      const result = await service.sweep({ apply: true, now: NOW });

      expect(result).toMatchObject({ due: 1, extended: 1, unchanged: 0 });
      expect(reservations.updateOne).toHaveBeenCalledWith(
        expect.objectContaining({ _id: 'r-1' }),
        { $max: { expires_at: at(7) } },
      );
    },
  );

  it('given a Pending order on the provider merchant id of a relinked card > then apply keeps the row 7 more days', async () => {
    const { service, reservations } = setup({
      reservations: [reservation({ offer_id: 9001 })],
      conversions: [order({ offer_id: 777 })],
      offers: [card()],
    });

    const result = await service.sweep({ apply: true, now: NOW });

    expect(result).toMatchObject({ due: 1, extended: 1, unchanged: 0 });
    expect(reservations.updateOne).toHaveBeenCalledWith(
      expect.objectContaining({ _id: 'r-1' }),
      { $max: { expires_at: at(7) } },
    );
  });

  it.each([
    [
      'was never relinked',
      { provider_offer_id: undefined, provider_merchant_id: undefined },
    ],
    ['is manual', { source: 'manual' }],
    // Ingest refuses a relinked mint on a card with no readable merchant id.
    ['has no merchant id', { merchant_id: undefined }],
  ])(
    'given the card %s > then an order on its provider offer keeps nothing',
    async (_label, over) => {
      const { service, reservations } = setup({
        reservations: [reservation({ offer_id: 9001 })],
        conversions: [order({ offer_id: 501 })],
        offers: [card(over)],
      });

      const result = await service.sweep({ apply: true, now: NOW });

      expect(reservations.updateOne).not.toHaveBeenCalled();
      expect(result).toMatchObject({ due: 1, unchanged: 1 });
    },
  );

  it('given the row expired after the run read it > then apply does not push its deadline later', async () => {
    const stored = reservation();
    const { service } = setup({
      reservations: [stored],
      conversions: [order()],
    });
    jest.setSystemTime(at(2));

    await service.sweep({ apply: true, now: NOW });

    expect(stored.expires_at).toEqual(at(1));
  });

  it('given two members and two programmes in one batch > then an order keeps only the row of the same member on the same programme', async () => {
    const OTHER = new Types.ObjectId();
    const { service, reservations } = setup({
      reservations: [
        reservation({ _id: 'r-a-p1', offer_id: 5116 }),
        reservation({ _id: 'r-b-p2', user_id: OTHER, offer_id: 6000 }),
      ],
      conversions: [
        order(),
        order({ user_id: OTHER, offer_id: 5116 }),
        order({ offer_id: 6000 }),
      ],
      users: [LIVE_MEMBER, { ...LIVE_MEMBER, _id: OTHER }],
    });

    const result = await service.sweep({ apply: true, now: NOW });

    expect(reservations.updateOne).toHaveBeenCalledTimes(1);
    expect(reservations.updateOne).toHaveBeenCalledWith(
      expect.objectContaining({ _id: 'r-a-p1' }),
      { $max: { expires_at: at(7) } },
    );
    expect(result).toEqual({
      due: 2,
      extended: 1,
      unchanged: 1,
      skipped_member: 0,
      truncated: false,
    });
  });

  describe('the order read cap (review of #4476)', () => {
    it('reads the orders newest first, ties broken by id, so the cut is the same on every run', async () => {
      const { service, conversions } = setup({
        reservations: [reservation()],
        conversions: [order()],
      });

      await service.sweep({ apply: true, now: NOW });

      const read = conversions.find.mock.results[0].value;
      expect(read.sort).toHaveBeenCalledWith({
        datetime_conversion: -1,
        _id: -1,
      });
      expect(read.limit).toHaveBeenCalledWith(20_000);
    });

    it('given more orders than one read takes > then it reads the newest, leaves a row whose only order is older than the cut to expire, and says it was truncated', async () => {
      const HEAVY = new Types.ObjectId();
      // Stored first, so a read in stored order would still see it.
      const olderThanTheCut = order({
        _id: new Types.ObjectId(),
        datetime_conversion: at(-85),
      });
      const newest = Array.from({ length: 20_000 }, () =>
        order({
          _id: new Types.ObjectId(),
          user_id: HEAVY,
          datetime_conversion: at(-10),
        }),
      );
      const { service, reservations } = setup({
        reservations: [
          reservation({ _id: 'r-member', expires_at: at(1) }),
          reservation({ _id: 'r-heavy', user_id: HEAVY, expires_at: at(2) }),
        ],
        conversions: [olderThanTheCut, ...newest],
        users: [LIVE_MEMBER, { ...LIVE_MEMBER, _id: HEAVY }],
      });

      const result = await service.sweep({ apply: true, now: NOW });

      expect(reservations.updateOne).toHaveBeenCalledTimes(1);
      expect(reservations.updateOne).toHaveBeenCalledWith(
        expect.objectContaining({ _id: 'r-heavy' }),
        { $max: { expires_at: at(7) } },
      );
      expect(result).toEqual({
        due: 2,
        extended: 1,
        unchanged: 1,
        skipped_member: 0,
        truncated: true,
      });
    });
  });

  describe("ingest's direct first on a relinked card (review of #4476)", () => {
    it("given the member also has a committed row of their own on the provider offer > then an order there keeps that row, not the relinked card's", async () => {
      const { service, reservations } = setup({
        reservations: [
          reservation({ _id: 'r-card', offer_id: 9001, merchant_id: 1001 }),
          // Not due: read only to learn the member has their own mint on 501.
          reservation({
            _id: 'r-own',
            offer_id: 501,
            merchant_id: 5010,
            expires_at: at(40),
          }),
        ],
        conversions: [order({ offer_id: 501, merchant_id: 5010 })],
        offers: [card()],
      });

      const result = await service.sweep({ apply: true, now: NOW });

      expect(reservations.updateOne).not.toHaveBeenCalled();
      expect(result).toMatchObject({ due: 1, extended: 0, unchanged: 1 });
    });

    it('given that own row is due too > then the order keeps only that row', async () => {
      const { service, reservations } = setup({
        reservations: [
          reservation({
            _id: 'r-card',
            offer_id: 9001,
            merchant_id: 1001,
            expires_at: at(1),
          }),
          reservation({
            _id: 'r-own',
            offer_id: 501,
            merchant_id: 5010,
            expires_at: at(2),
          }),
        ],
        conversions: [order({ offer_id: 501, merchant_id: 5010 })],
        offers: [
          card(),
          card({
            offer_id: 501,
            merchant_id: 5010,
            provider_offer_id: undefined,
            provider_merchant_id: undefined,
          }),
        ],
      });

      const result = await service.sweep({ apply: true, now: NOW });

      expect(reservations.updateOne).toHaveBeenCalledTimes(1);
      expect(reservations.updateOne).toHaveBeenCalledWith(
        expect.objectContaining({ _id: 'r-own' }),
        { $max: { expires_at: at(7) } },
      );
      expect(result).toMatchObject({ due: 2, extended: 1, unchanged: 1 });
    });

    it.each([
      ['is for another merchant', { merchant_id: 9999 }],
      ['is not committed', { status: 'reserved' }],
    ])(
      "given the member's own row on the provider offer %s > then the order still keeps the relinked card's row",
      async (_label, over) => {
        const { service, reservations } = setup({
          reservations: [
            reservation({ _id: 'r-card', offer_id: 9001, merchant_id: 1001 }),
            reservation({
              _id: 'r-own',
              offer_id: 501,
              merchant_id: 5010,
              expires_at: at(40),
              ...over,
            }),
          ],
          conversions: [order({ offer_id: 501, merchant_id: 5010 })],
          offers: [card()],
        });

        const result = await service.sweep({ apply: true, now: NOW });

        expect(reservations.updateOne).toHaveBeenCalledWith(
          expect.objectContaining({ _id: 'r-card' }),
          { $max: { expires_at: at(7) } },
        );
        expect(result).toMatchObject({ due: 1, extended: 1 });
      },
    );

    it("given another member has their own row on the provider offer > then it does not stop this member's order keeping the card's row", async () => {
      const OTHER = new Types.ObjectId();
      const { service, reservations } = setup({
        reservations: [
          reservation({ _id: 'r-card', offer_id: 9001, merchant_id: 1001 }),
          // OTHER is in the same batch, so the run reads OTHER's rows as well.
          reservation({
            _id: 'r-other',
            user_id: OTHER,
            offer_id: 6000,
            merchant_id: 60,
          }),
          reservation({
            _id: 'r-other-own',
            user_id: OTHER,
            offer_id: 501,
            merchant_id: 5010,
            expires_at: at(40),
          }),
        ],
        conversions: [order({ offer_id: 501, merchant_id: 5010 })],
        offers: [card()],
        users: [LIVE_MEMBER, { ...LIVE_MEMBER, _id: OTHER }],
      });

      const result = await service.sweep({ apply: true, now: NOW });

      expect(reservations.updateOne).toHaveBeenCalledTimes(1);
      expect(reservations.updateOne).toHaveBeenCalledWith(
        expect.objectContaining({ _id: 'r-card' }),
        { $max: { expires_at: at(7) } },
      );
      expect(result).toMatchObject({ due: 2, extended: 1, unchanged: 1 });
    });

    it('given no order on a provider id of a relinked card > then it reads no ledger rows beyond the due ones', async () => {
      const { service, reservations } = setup({
        reservations: [reservation({ offer_id: 9001 })],
        conversions: [order({ offer_id: 9001 })],
        offers: [card()],
      });

      await service.sweep({ apply: true, now: NOW });

      expect(reservations.find).toHaveBeenCalledTimes(1);
    });

    it("given their own row on the provider offer was made after the order > then the order still keeps the card's row", async () => {
      const { service, reservations } = setup({
        reservations: [
          reservation({ _id: 'r-card', offer_id: 9001, merchant_id: 1001 }),
          reservation({
            _id: 'r-own',
            offer_id: 501,
            merchant_id: 5010,
            created_at: at(-30),
            expires_at: at(60),
          }),
        ],
        conversions: [order({ offer_id: 501, merchant_id: 5010 })],
        offers: [card()],
      });

      const result = await service.sweep({ apply: true, now: NOW });

      expect(reservations.updateOne).toHaveBeenCalledWith(
        expect.objectContaining({ _id: 'r-card' }),
        { $max: { expires_at: at(7) } },
      );
      expect(result).toMatchObject({ due: 1, extended: 1 });
    });

    it("given their own row on the provider offer is due and was made after the order > then the order keeps only the card's row", async () => {
      const { service, reservations } = setup({
        reservations: [
          reservation({
            _id: 'r-card',
            offer_id: 9001,
            merchant_id: 1001,
            expires_at: at(1),
          }),
          reservation({
            _id: 'r-own',
            offer_id: 501,
            merchant_id: 5010,
            created_at: at(-30),
            expires_at: at(2),
          }),
        ],
        conversions: [order({ offer_id: 501, merchant_id: 5010 })],
        offers: [
          card(),
          card({
            offer_id: 501,
            merchant_id: 5010,
            provider_offer_id: undefined,
            provider_merchant_id: undefined,
          }),
        ],
      });

      const result = await service.sweep({ apply: true, now: NOW });

      expect(reservations.updateOne).toHaveBeenCalledTimes(1);
      expect(reservations.updateOne).toHaveBeenCalledWith(
        expect.objectContaining({ _id: 'r-card' }),
        { $max: { expires_at: at(7) } },
      );
      expect(result).toMatchObject({ due: 2, extended: 1, unchanged: 1 });
    });

    it('given their own row on the provider offer was made less than a day after the order > then the order keeps only that row', async () => {
      const { service, reservations } = setup({
        reservations: [
          reservation({
            _id: 'r-card',
            offer_id: 9001,
            merchant_id: 1001,
            expires_at: at(1),
          }),
          reservation({
            _id: 'r-own',
            offer_id: 501,
            merchant_id: 5010,
            created_at: at(-79.5),
            expires_at: at(2),
          }),
        ],
        conversions: [order({ offer_id: 501, merchant_id: 5010 })],
        offers: [
          card(),
          card({
            offer_id: 501,
            merchant_id: 5010,
            provider_offer_id: undefined,
            provider_merchant_id: undefined,
          }),
        ],
      });

      const result = await service.sweep({ apply: true, now: NOW });

      expect(reservations.updateOne).toHaveBeenCalledTimes(1);
      expect(reservations.updateOne).toHaveBeenCalledWith(
        expect.objectContaining({ _id: 'r-own' }),
        { $max: { expires_at: at(7) } },
      );
      expect(result).toMatchObject({ due: 2, extended: 1, unchanged: 1 });
    });

    it("given the order and the member's own row both have merchant id 0 > then the card's row is still kept", async () => {
      const { service, reservations } = setup({
        reservations: [
          reservation({ _id: 'r-card', offer_id: 9001, merchant_id: 1001 }),
          reservation({
            _id: 'r-own',
            offer_id: 501,
            merchant_id: 0,
            expires_at: at(40),
          }),
        ],
        conversions: [order({ offer_id: 501, merchant_id: 0 })],
        offers: [card()],
      });

      const result = await service.sweep({ apply: true, now: NOW });

      expect(reservations.updateOne).toHaveBeenCalledWith(
        expect.objectContaining({ _id: 'r-card' }),
        { $max: { expires_at: at(7) } },
      );
      expect(result).toMatchObject({ due: 1, extended: 1 });
    });
  });
});
