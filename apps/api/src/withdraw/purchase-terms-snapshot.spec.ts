import { MongoConversionTermsStoreAdapter } from './conversion-terms-store.mongo.adapter';
import {
  PURCHASE_TERMS_SNAPSHOT_FIELDS,
  buildPurchaseTermsSnapshot,
  resolvePurchaseTerms,
  stampPurchaseTermsSnapshot,
} from './purchase-terms-snapshot';
import { DEFAULT_MAX_CAP_ENFORCE_FROM } from './withdraw-conversion-cap';

/*
 * #3106: the brand terms in force are saved once, on a NEW purchase, and never
 * rewritten. The store below honours the one filter operator the stamp relies
 * on (`$exists: false`), so these tests exercise the real write-once guard.
 */

type Doc = Record<string, unknown>;

const CUTOFF = DEFAULT_MAX_CAP_ENFORCE_FROM;
const INGEST_STARTED = new Date('2026-10-21T04:00:00.000Z');
const STORED_NOW = new Date('2026-10-21T04:00:00.250Z');
const STORED_BEFORE = new Date('2026-10-01T00:00:00.000Z');
const PURCHASED = new Date('2026-10-20T10:00:00.000Z');
const NOW = () => new Date('2026-10-21T04:00:01.000Z');

function matches(doc: Doc, filter: Doc): boolean {
  return Object.entries(filter).every(([key, expected]) => {
    if (
      expected !== null &&
      typeof expected === 'object' &&
      '$exists' in (expected as Doc)
    ) {
      return (doc[key] !== undefined) === (expected as Doc).$exists;
    }
    return doc[key] === expected;
  });
}

function memoryStore(docs: Doc[]) {
  return {
    docs,
    findOne: jest.fn((filter: Doc) => ({
      lean: async () => {
        const doc = docs.find((candidate) => matches(candidate, filter));
        return doc ? { ...doc } : null;
      },
    })),
    updateOne: jest.fn(async (filter: Doc, update: { $set: Doc }) => {
      const doc = docs.find((candidate) => matches(candidate, filter));
      if (!doc) return { modifiedCount: 0 };
      Object.assign(doc, update.$set);
      return { modifiedCount: 1 };
    }),
  };
}

function offerStore(offers: Doc[]) {
  return {
    find: jest.fn((filter: Doc) => ({
      lean: async () =>
        offers
          .filter((offer) => {
            const want = filter.offer_id as unknown;
            if (want && typeof want === 'object' && '$in' in (want as Doc)) {
              return ((want as Doc).$in as unknown[]).includes(offer.offer_id);
            }
            return offer.offer_id === want;
          })
          .map((offer) => ({ ...offer })),
    })),
  };
}

function feeStore(fee: Doc | null) {
  return { findOne: jest.fn(() => ({ lean: async () => fee })) };
}

const partnerOffer = (extra: Doc = {}): Doc => ({
  offer_id: 42,
  source: 'involve',
  max_cap: 50,
  commission_store: 2.94,
  ...extra,
});

const newPurchase = (extra: Doc = {}): Doc => ({
  _id: 'row-1',
  conversion_id: 99,
  offer_id: 42,
  source: 'involve',
  payout: 100,
  currency: 'THB',
  datetime_conversion: PURCHASED,
  createdAt: STORED_NOW,
  ...extra,
});

function deps(rows: Doc[], offers: Doc[], fee: Doc | null) {
  const conversionModel = memoryStore(rows);
  const offerModel = offerStore(offers);
  const feeRateModel = feeStore(fee);
  return {
    // #6405 Part 34a, PR B: the stamp reads and writes through the store,
    // built over the same stand-ins the cases inspect.
    store: new MongoConversionTermsStoreAdapter(
      conversionModel as never,
      offerModel as never,
      feeRateModel as never,
    ),
    conversionModel,
    offerModel,
    feeRateModel,
    cutoff: CUTOFF,
    now: NOW,
  };
}

const FEE = { system: 30, max_cap: 1000 };

describe('stampPurchaseTermsSnapshot (#3106)', () => {
  it('saves the fee %, Max cap and member rate on a new purchase', async () => {
    const rows = [newPurchase()];
    const d = deps(rows, [partnerOffer()], FEE);
    const outcome = await stampPurchaseTermsSnapshot(
      d,
      { conversion_id: 99, source: 'involve' },
      { firstStoredFrom: INGEST_STARTED },
    );
    expect(outcome).toBe('stamped');
    expect(rows[0]).toMatchObject({
      terms_fee_percent: 30,
      terms_max_cap: 50,
      terms_member_rate: 2.94,
      terms_snapshot_at: NOW(),
    });
  });

  it('writes ONLY the terms fields: no stored amount is touched', async () => {
    const rows = [newPurchase()];
    const d = deps(rows, [partnerOffer()], FEE);
    await stampPurchaseTermsSnapshot(
      d,
      { conversion_id: 99, source: 'involve' },
      { firstStoredFrom: INGEST_STARTED },
    );
    const [filter, update] = d.conversionModel.updateOne.mock.calls[0];
    expect(filter).toEqual({
      _id: 'row-1',
      terms_fee_percent: { $exists: false },
    });
    expect(Object.keys(update)).toEqual(['$set']);
    for (const field of Object.keys(update.$set)) {
      expect(PURCHASE_TERMS_SNAPSHOT_FIELDS).toContain(field);
    }
    expect(rows[0].payout).toBe(100);
  });

  it('never stamps a purchase that existed before this ingest (no silent re-price)', async () => {
    const rows = [newPurchase({ createdAt: STORED_BEFORE })];
    const d = deps(rows, [partnerOffer()], FEE);
    const outcome = await stampPurchaseTermsSnapshot(
      d,
      { conversion_id: 99, source: 'involve' },
      { firstStoredFrom: INGEST_STARTED },
    );
    expect(outcome).toBe('not_new');
    expect(d.conversionModel.updateOne).not.toHaveBeenCalled();
    expect(d.feeRateModel.findOne).not.toHaveBeenCalled();
    expect(rows[0]).not.toHaveProperty('terms_fee_percent');
  });

  it('never stamps a row with no readable createdAt', async () => {
    const rows = [newPurchase({ createdAt: undefined })];
    const d = deps(rows, [partnerOffer()], FEE);
    expect(
      await stampPurchaseTermsSnapshot(
        d,
        { conversion_id: 99, source: 'involve' },
        { firstStoredFrom: INGEST_STARTED },
      ),
    ).toBe('not_new');
  });

  it('is write-once: a re-ingest after an admin edit changes nothing', async () => {
    const rows = [newPurchase()];
    const offers = [partnerOffer()];
    const fee = { ...FEE };
    const d = deps(rows, offers, fee);
    await stampPurchaseTermsSnapshot(
      d,
      { conversion_id: 99, source: 'involve' },
      { firstStoredFrom: INGEST_STARTED },
    );
    // Admin raises the fee and lowers the cap after the purchase.
    fee.system = 40;
    offers[0].max_cap = 10;
    const again = await stampPurchaseTermsSnapshot(
      d,
      { conversion_id: 99, source: 'involve' },
      { firstStoredFrom: INGEST_STARTED },
    );
    expect(again).toBe('already_decided');
    expect(rows[0]).toMatchObject({ terms_fee_percent: 30, terms_max_cap: 50 });
  });

  it('stamps a 0 Max cap as the global limit, never 0 (#2837 / D1)', async () => {
    const rows = [newPurchase()];
    const d = deps(rows, [partnerOffer({ max_cap: 0 })], FEE);
    await stampPurchaseTermsSnapshot(
      d,
      { conversion_id: 99, source: 'involve' },
      { firstStoredFrom: INGEST_STARTED },
    );
    expect(rows[0].terms_max_cap).toBe(FEE.max_cap);
  });

  it('saves no cap for a purchase made before the cap was shown', async () => {
    const rows = [
      newPurchase({ datetime_conversion: new Date('2026-06-01T00:00:00Z') }),
    ];
    const d = deps(rows, [partnerOffer()], FEE);
    await stampPurchaseTermsSnapshot(
      d,
      { conversion_id: 99, source: 'involve' },
      { firstStoredFrom: INGEST_STARTED },
    );
    expect(rows[0].terms_fee_percent).toBe(30);
    expect(rows[0]).not.toHaveProperty('terms_max_cap');
  });

  it('uses the global cap when the offer has none, as the wallet does', async () => {
    const rows = [newPurchase()];
    const d = deps(rows, [partnerOffer({ max_cap: undefined })], FEE);
    await stampPurchaseTermsSnapshot(
      d,
      { conversion_id: 99, source: 'involve' },
      { firstStoredFrom: INGEST_STARTED },
    );
    expect(rows[0].terms_max_cap).toBe(1000);
  });

  it('saves the upsize cap already decided for the purchase (#2845)', async () => {
    const previous = process.env.UPSIZE_MAX_CAP_ENFORCE_FROM;
    process.env.UPSIZE_MAX_CAP_ENFORCE_FROM = '2026-10-01T00:00:00.000Z';
    try {
      const rows = [
        newPurchase({
          upsize_window_matched: true,
          upsize_max_cap_snapshot: 500,
        }),
      ];
      const d = deps(rows, [partnerOffer({ max_cap: 200 })], FEE);
      await stampPurchaseTermsSnapshot(
        d,
        { conversion_id: 99, source: 'involve' },
        { firstStoredFrom: INGEST_STARTED },
      );
      expect(rows[0].terms_max_cap).toBe(500);
    } finally {
      if (previous === undefined) {
        delete process.env.UPSIZE_MAX_CAP_ENFORCE_FROM;
      } else {
        process.env.UPSIZE_MAX_CAP_ENFORCE_FROM = previous;
      }
    }
  });

  it('saves nothing without a Fee Structure (never a guessed fee)', async () => {
    for (const fee of [null, {}, { system: null }, { system: '30' }]) {
      const rows = [newPurchase()];
      const d = deps(rows, [partnerOffer()], fee as Doc | null);
      expect(
        await stampPurchaseTermsSnapshot(
          d,
          { conversion_id: 99, source: 'involve' },
          { firstStoredFrom: INGEST_STARTED },
        ),
      ).toBe('fee_missing');
      expect(rows[0]).not.toHaveProperty('terms_fee_percent');
    }
  });

  it('saves nothing when the offer row is missing (it may be restored)', async () => {
    const rows = [newPurchase()];
    const d = deps(rows, [], FEE);
    expect(
      await stampPurchaseTermsSnapshot(
        d,
        { conversion_id: 99, source: 'involve' },
        { firstStoredFrom: INGEST_STARTED },
      ),
    ).toBe('offer_missing');
    expect(rows[0]).not.toHaveProperty('terms_fee_percent');
  });

  it('skips payouts GoGoCash minted (paid in full, never on brand terms)', async () => {
    const rows = [newPurchase({ quest_synthetic_reward: true })];
    const d = deps(rows, [partnerOffer()], FEE);
    expect(
      await stampPurchaseTermsSnapshot(
        d,
        { conversion_id: 99, source: 'involve' },
        { firstStoredFrom: INGEST_STARTED },
      ),
    ).toBe('fee_exempt');
  });

  it('stamps a manual purchase with its click-time cap, only once its policy resolves', async () => {
    const manual = {
      catalog_offer_source: 'manual',
      catalog_offer_id: 7,
      catalog_max_cap: 25,
      catalog_currency: 'THB',
      catalog_policy_version: 1,
    };
    const rows = [newPurchase(manual)];
    const d = deps(
      rows,
      [{ offer_id: 7, source: 'manual', commission_store: 3 }],
      FEE,
    );
    expect(
      await stampPurchaseTermsSnapshot(
        d,
        { conversion_id: 99, source: 'involve' },
        { firstStoredFrom: INGEST_STARTED },
      ),
    ).toBe('stamped');
    expect(rows[0]).toMatchObject({
      terms_fee_percent: 30,
      terms_max_cap: 25,
      terms_member_rate: 3,
    });

    const unresolved = [
      newPurchase({ ...manual, catalog_policy_version: undefined }),
    ];
    expect(
      await stampPurchaseTermsSnapshot(
        deps(unresolved, [], FEE),
        { conversion_id: 99, source: 'involve' },
        { firstStoredFrom: INGEST_STARTED },
      ),
    ).toBe('cap_unresolved');
  });

  it('is a no-op when the row was not stored (refused or quarantined)', async () => {
    const d = deps([], [partnerOffer()], FEE);
    expect(
      await stampPurchaseTermsSnapshot(
        d,
        { conversion_id: 99, source: 'involve' },
        { firstStoredFrom: INGEST_STARTED },
      ),
    ).toBe('missing');
  });
});

const HISTORY_FROM = new Date('2026-10-01T00:00:00.000Z');
const EDITED_BEFORE_PURCHASE = new Date('2026-10-19T00:00:00.000Z');
const EDITED_AFTER_PURCHASE = new Date('2026-10-20T12:00:00.000Z');
const EDITED_LATER = new Date('2026-10-20T18:00:00.000Z');

/** Honours the stamp's filter: scope, brand, `effective_from: { $gt }`; earliest first. */
function versionStore(versions: Doc[]) {
  return {
    findOne: jest.fn((filter: Doc) => ({
      lean: async () => {
        const after = (filter.effective_from as { $gt: Date }).$gt.getTime();
        const hit = versions
          .filter((v) => v.scope === filter.scope)
          .filter(
            (v) =>
              !('offer_source' in filter) ||
              v.offer_source === filter.offer_source,
          )
          .filter(
            (v) => !('offer_id' in filter) || v.offer_id === filter.offer_id,
          )
          .filter((v) => (v.effective_from as Date).getTime() > after)
          .sort(
            (a, b) =>
              (a.effective_from as Date).getTime() -
              (b.effective_from as Date).getTime(),
          )[0];
        return hit ? { ...hit } : null;
      },
    })),
  };
}

const offerVersion = (
  effective_from: Date,
  before: Doc,
  after: Doc,
  extra: Doc = {},
): Doc => ({
  scope: 'offer',
  offer_source: 'involve',
  offer_id: 42,
  effective_from,
  before,
  after,
  ...extra,
});
const feeVersion = (effective_from: Date, before: Doc, after: Doc): Doc => ({
  scope: 'fee_structure',
  effective_from,
  before,
  after,
});

/** Built in a variable, so the extra deps are not an excess-property compile error on main. */
function historyDeps(
  rows: Doc[],
  offers: Doc[],
  fee: Doc | null,
  versions: Doc[],
  historyFrom: Date | null = HISTORY_FROM,
) {
  const d = {
    ...deps(rows, offers, fee),
    termsVersionModel: versionStore(versions),
    historyFrom,
    warn: jest.fn(),
  };
  return d;
}

const stamp = (d: ReturnType<typeof historyDeps>) =>
  stampPurchaseTermsSnapshot(
    d,
    { conversion_id: 99, source: 'involve' },
    { firstStoredFrom: INGEST_STARTED },
  );

describe('stampPurchaseTermsSnapshot: the terms in force at the purchase time (#3106)', () => {
  it('a Max cap the brand switched on after the purchase does not apply (owner example)', async () => {
    const rows = [newPurchase()];
    const d = historyDeps(rows, [partnerOffer({ max_cap: 10 })], FEE, [
      offerVersion(
        EDITED_AFTER_PURCHASE,
        { max_cap: 0, member_rate: 2.94 },
        { max_cap: 10, member_rate: 2.94 },
      ),
    ]);
    expect(await stamp(d)).toBe('stamped');
    // Off at the purchase = the global limit.
    expect(rows[0]).toMatchObject({
      terms_fee_percent: 30,
      terms_max_cap: 1000,
      terms_member_rate: 2.94,
    });
  });

  it('a fee % changed after the purchase does not apply', async () => {
    const rows = [newPurchase()];
    const d = historyDeps(
      rows,
      [partnerOffer()],
      { system: 40, max_cap: 1000 },
      [
        feeVersion(
          EDITED_AFTER_PURCHASE,
          { fee_percent: 30, global_max_cap: 1000 },
          { fee_percent: 40, global_max_cap: 1000 },
        ),
      ],
    );
    expect(await stamp(d)).toBe('stamped');
    expect(rows[0]).toMatchObject({ terms_fee_percent: 30, terms_max_cap: 50 });
  });

  it('a member rate changed after the purchase is saved as it was', async () => {
    const rows = [newPurchase()];
    const d = historyDeps(rows, [partnerOffer({ commission_store: 5 })], FEE, [
      offerVersion(
        EDITED_AFTER_PURCHASE,
        { max_cap: 50, member_rate: 2.94 },
        { max_cap: 50, member_rate: 5 },
      ),
    ]);
    expect(await stamp(d)).toBe('stamped');
    expect(rows[0]).toMatchObject({
      terms_max_cap: 50,
      terms_member_rate: 2.94,
    });
  });

  it('after several later saves, the terms the first one replaced apply', async () => {
    const rows = [newPurchase()];
    const d = historyDeps(rows, [partnerOffer({ max_cap: 30 })], FEE, [
      offerVersion(
        EDITED_LATER,
        { max_cap: 20, member_rate: 2.94 },
        { max_cap: 30, member_rate: 2.94 },
      ),
      offerVersion(
        EDITED_AFTER_PURCHASE,
        { max_cap: 0, member_rate: 2.94 },
        { max_cap: 20, member_rate: 2.94 },
      ),
    ]);
    expect(await stamp(d)).toBe('stamped');
    expect(rows[0]).toMatchObject({ terms_max_cap: 1000 });
  });

  it('a manual purchase keeps its click-time cap and takes the fee in force at the purchase', async () => {
    const rows = [
      newPurchase({
        catalog_offer_source: 'manual',
        catalog_offer_id: 42,
        catalog_max_cap: 25,
        catalog_policy_version: 1,
        catalog_currency: 'THB',
      }),
    ];
    const d = historyDeps(
      rows,
      [partnerOffer()],
      { system: 40, max_cap: 1000 },
      [
        feeVersion(
          EDITED_AFTER_PURCHASE,
          { fee_percent: 30, global_max_cap: 1000 },
          { fee_percent: 40, global_max_cap: 1000 },
        ),
      ],
    );
    expect(await stamp(d)).toBe('stamped');
    expect(rows[0]).toMatchObject({ terms_fee_percent: 30, terms_max_cap: 25 });
    // The later-save lookup is keyed to the manual offer, not the network's offer with the same id.
    expect(d.termsVersionModel.findOne.mock.calls[1][0]).toMatchObject({
      scope: 'offer',
      offer_source: 'manual',
      offer_id: 42,
    });
  });

  it('reads the first save after the purchase, earliest first, per scope and brand', async () => {
    const d = historyDeps(
      [newPurchase()],
      [partnerOffer({ max_cap: 10 })],
      FEE,
      [
        offerVersion(
          EDITED_AFTER_PURCHASE,
          { max_cap: 0, member_rate: 2.94 },
          { max_cap: 10, member_rate: 2.94 },
        ),
      ],
    );
    await stamp(d);
    const projection = { before: 1, effective_from: 1 };
    const options = { sort: { effective_from: 1, _id: 1 } };
    expect(d.termsVersionModel.findOne).toHaveBeenCalledTimes(2);
    expect(d.termsVersionModel.findOne.mock.calls[0]).toEqual([
      { scope: 'fee_structure', effective_from: { $gt: PURCHASED } },
      projection,
      options,
    ]);
    expect(d.termsVersionModel.findOne.mock.calls[1]).toEqual([
      {
        scope: 'offer',
        offer_source: 'involve',
        offer_id: 42,
        effective_from: { $gt: PURCHASED },
      },
      projection,
      options,
    ]);
  });

  it('a history read that fails stamps the terms in force at ingest and says so', async () => {
    const rows = [newPurchase()];
    const d = historyDeps(rows, [partnerOffer({ max_cap: 10 })], FEE, [
      offerVersion(
        EDITED_AFTER_PURCHASE,
        { max_cap: 0, member_rate: 2.94 },
        { max_cap: 10, member_rate: 2.94 },
      ),
    ]);
    d.termsVersionModel.findOne.mockImplementation(() => ({
      lean: async () => {
        throw new Error('read failed');
      },
    }));
    expect(await stamp(d)).toBe('stamped');
    expect(rows[0]).toMatchObject({ terms_max_cap: 10 });
    expect(d.warn).toHaveBeenCalledTimes(1);
    expect(d.warn).toHaveBeenCalledWith(
      expect.stringContaining(
        'purchase_terms_history_read_failed row=row-1 reason=Error',
      ),
    );
  });

  it('a save made before the purchase changes nothing: the live terms were in force', async () => {
    const rows = [newPurchase()];
    const d = historyDeps(rows, [partnerOffer()], FEE, [
      offerVersion(
        EDITED_BEFORE_PURCHASE,
        { max_cap: 0, member_rate: 2.94 },
        { max_cap: 50, member_rate: 2.94 },
      ),
    ]);
    expect(await stamp(d)).toBe('stamped');
    expect(rows[0]).toMatchObject({ terms_max_cap: 50 });
  });

  it("another brand's save is ignored", async () => {
    const rows = [newPurchase()];
    const d = historyDeps(rows, [partnerOffer({ max_cap: 10 })], FEE, [
      offerVersion(
        EDITED_AFTER_PURCHASE,
        { max_cap: 0, member_rate: 2.94 },
        { max_cap: 10, member_rate: 2.94 },
        { offer_id: 43 },
      ),
    ]);
    expect(await stamp(d)).toBe('stamped');
    expect(rows[0]).toMatchObject({ terms_max_cap: 10 });
  });

  it('the history is not read while BRAND_TERMS_HISTORY_FROM is unset', async () => {
    const rows = [newPurchase()];
    const d = historyDeps(
      rows,
      [partnerOffer({ max_cap: 10 })],
      FEE,
      [
        offerVersion(
          EDITED_AFTER_PURCHASE,
          { max_cap: 0, member_rate: 2.94 },
          { max_cap: 10, member_rate: 2.94 },
        ),
      ],
      null,
    );
    expect(await stamp(d)).toBe('stamped');
    expect(rows[0]).toMatchObject({ terms_max_cap: 10 });
    expect(d.termsVersionModel.findOne).not.toHaveBeenCalled();
  });

  it('a purchase made before BRAND_TERMS_HISTORY_FROM keeps the terms in force at ingest', async () => {
    const rows = [newPurchase()];
    const d = historyDeps(
      rows,
      [partnerOffer({ max_cap: 10 })],
      FEE,
      [
        offerVersion(
          EDITED_AFTER_PURCHASE,
          { max_cap: 0, member_rate: 2.94 },
          { max_cap: 10, member_rate: 2.94 },
        ),
      ],
      new Date('2026-10-20T11:00:00.000Z'),
    );
    expect(await stamp(d)).toBe('stamped');
    expect(rows[0]).toMatchObject({ terms_max_cap: 10 });
    expect(d.termsVersionModel.findOne).not.toHaveBeenCalled();
  });

  it('a purchase made exactly at BRAND_TERMS_HISTORY_FROM is covered', async () => {
    const rows = [newPurchase()];
    const d = historyDeps(
      rows,
      [partnerOffer({ max_cap: 10 })],
      FEE,
      [
        offerVersion(
          EDITED_AFTER_PURCHASE,
          { max_cap: 0, member_rate: 2.94 },
          { max_cap: 10, member_rate: 2.94 },
        ),
      ],
      PURCHASED,
    );
    expect(await stamp(d)).toBe('stamped');
    expect(rows[0]).toMatchObject({ terms_max_cap: 1000 });
  });

  it('a purchase with no readable purchase time keeps the terms in force at ingest', async () => {
    const rows = [newPurchase({ datetime_conversion: undefined })];
    const d = historyDeps(rows, [partnerOffer({ max_cap: 10 })], FEE, [
      offerVersion(
        EDITED_AFTER_PURCHASE,
        { max_cap: 0, member_rate: 2.94 },
        { max_cap: 10, member_rate: 2.94 },
      ),
    ]);
    expect(await stamp(d)).toBe('stamped');
    expect(d.termsVersionModel.findOne).not.toHaveBeenCalled();
    expect(rows[0]).toMatchObject({ terms_max_cap: 10 });
  });

  it('a purchase already stamped is never re-stamped from the history', async () => {
    const rows = [newPurchase({ terms_fee_percent: 25, terms_max_cap: 80 })];
    const d = historyDeps(rows, [partnerOffer({ max_cap: 10 })], FEE, [
      offerVersion(
        EDITED_AFTER_PURCHASE,
        { max_cap: 0, member_rate: 2.94 },
        { max_cap: 10, member_rate: 2.94 },
      ),
    ]);
    expect(await stamp(d)).toBe('already_decided');
    expect(rows[0].terms_max_cap).toBe(80);
    expect(d.termsVersionModel.findOne).not.toHaveBeenCalled();
  });

  it('a global Max cap changed after the purchase does not apply', async () => {
    const rows = [newPurchase()];
    const d = historyDeps(
      rows,
      [partnerOffer({ max_cap: 0 })],
      { system: 30, max_cap: 500 },
      [
        feeVersion(
          EDITED_AFTER_PURCHASE,
          { fee_percent: 30, global_max_cap: 1000 },
          { fee_percent: 30, global_max_cap: 500 },
        ),
      ],
    );
    expect(await stamp(d)).toBe('stamped');
    expect(rows[0]).toMatchObject({
      terms_fee_percent: 30,
      terms_max_cap: 1000,
    });
  });

  it("a save of another network's brand with the same offer id is ignored", async () => {
    const rows = [
      newPurchase({
        source: 'accesstrade',
        provider_account: 'default',
        provider_conversion_id: '99',
      }),
    ];
    const d = historyDeps(
      rows,
      [partnerOffer({ source: 'accesstrade', max_cap: 10 })],
      FEE,
      [
        offerVersion(
          EDITED_AFTER_PURCHASE,
          { max_cap: 0, member_rate: 2.94 },
          { max_cap: 10, member_rate: 2.94 },
          { offer_source: 'accesstrade' },
        ),
        offerVersion(
          EDITED_AFTER_PURCHASE,
          { max_cap: 20, member_rate: 2.94 },
          { max_cap: 30, member_rate: 2.94 },
          { offer_source: 'involve' },
        ),
      ],
    );
    expect(
      await stampPurchaseTermsSnapshot(
        d,
        { conversion_id: 99, source: 'accesstrade' },
        { firstStoredFrom: INGEST_STARTED },
      ),
    ).toBe('stamped');
    // The AccessTrade brand was Off at the purchase: the global limit applies.
    expect(rows[0]).toMatchObject({ terms_max_cap: 1000 });
    expect(d.termsVersionModel.findOne.mock.calls[1][0]).toMatchObject({
      scope: 'offer',
      offer_source: 'accesstrade',
      offer_id: 42,
    });
  });

  it('a brand whose offer is no longer live stays offer_missing, even with a save in its history', async () => {
    const rows = [newPurchase()];
    const d = historyDeps(rows, [], FEE, [
      offerVersion(
        EDITED_AFTER_PURCHASE,
        { max_cap: 0, member_rate: 2.94 },
        { max_cap: 10, member_rate: 2.94 },
      ),
    ]);
    expect(await stamp(d)).toBe('offer_missing');
    expect(rows[0]).not.toHaveProperty('terms_fee_percent');
  });

  it('a brand with no Max cap stored at the purchase keeps the global limit when a cap is set later', async () => {
    const rows = [newPurchase()];
    const d = historyDeps(rows, [partnerOffer({ max_cap: 10 })], FEE, [
      offerVersion(
        EDITED_AFTER_PURCHASE,
        { max_cap: null, member_rate: 2.94 },
        { max_cap: 10, member_rate: 2.94 },
      ),
    ]);
    expect(await stamp(d)).toBe('stamped');
    expect(rows[0]).toMatchObject({
      terms_fee_percent: 30,
      terms_max_cap: 1000,
      terms_member_rate: 2.94,
    });
  });

  it('no fee % in force at the purchase stamps nothing (never a guessed fee)', async () => {
    const rows = [newPurchase()];
    const d = historyDeps(
      rows,
      [partnerOffer()],
      { system: 40, max_cap: 1000 },
      [
        feeVersion(
          EDITED_AFTER_PURCHASE,
          { fee_percent: null, global_max_cap: 1000 },
          { fee_percent: 40, global_max_cap: 1000 },
        ),
      ],
    );
    expect(await stamp(d)).toBe('fee_missing');
    expect(rows[0]).not.toHaveProperty('terms_fee_percent');
  });

  it('with the switch on and no history model, the terms in force at ingest are saved with no read warning', async () => {
    const rows = [newPurchase()];
    const d = {
      ...historyDeps(rows, [partnerOffer({ max_cap: 10 })], FEE, []),
      termsVersionModel: null,
    };
    expect(
      await stampPurchaseTermsSnapshot(
        d,
        { conversion_id: 99, source: 'involve' },
        { firstStoredFrom: INGEST_STARTED },
      ),
    ).toBe('stamped');
    expect(rows[0].terms_max_cap).toBe(10);
    expect(d.warn).not.toHaveBeenCalled();
  });

  it('no global Max cap in force at the purchase is never filled in from the live one (#4515 X10)', async () => {
    const rows = [newPurchase()];
    const d = historyDeps(rows, [partnerOffer({ max_cap: 0 })], FEE, [
      feeVersion(
        EDITED_AFTER_PURCHASE,
        { fee_percent: 30, global_max_cap: null },
        { fee_percent: 30, global_max_cap: 1000 },
      ),
    ]);
    expect(await stamp(d)).toBe('stamped');
    expect(rows[0]).toMatchObject({ terms_fee_percent: 30, terms_max_cap: 0 });
  });

  it('a purchase with no stored source is read as an Involve purchase, so its Involve save applies (#4515 Y5)', async () => {
    const rows = [newPurchase({ source: undefined })];
    const d = historyDeps(rows, [partnerOffer({ max_cap: 10 })], FEE, [
      offerVersion(
        EDITED_AFTER_PURCHASE,
        { max_cap: 0, member_rate: 2.94 },
        { max_cap: 10, member_rate: 2.94 },
      ),
    ]);
    expect(await stamp(d)).toBe('stamped');
    // Off at the purchase = the global limit, as for a stored Involve source.
    expect(rows[0]).toMatchObject({ terms_max_cap: 1000 });
  });
});

describe('stampPurchaseTermsSnapshot: the upsize cap at the purchase time (#2845, #3106)', () => {
  let previous: string | undefined;
  beforeEach(() => {
    previous = process.env.UPSIZE_MAX_CAP_ENFORCE_FROM;
    process.env.UPSIZE_MAX_CAP_ENFORCE_FROM = '2026-10-01T00:00:00.000Z';
  });
  afterEach(() => {
    if (previous === undefined) {
      delete process.env.UPSIZE_MAX_CAP_ENFORCE_FROM;
    } else {
      process.env.UPSIZE_MAX_CAP_ENFORCE_FROM = previous;
    }
  });

  it('a purchase in a live upsize window with no saved decision keeps the upsize cap when a later save replaced the base cap', async () => {
    const rows = [newPurchase()];
    const d = historyDeps(
      rows,
      [
        partnerOffer({
          max_cap: 200,
          upsize_max_cap: 500,
          upsize_start_date: '2026-10-19',
          upsize_start_time: '09:00',
          upsize_end_date: '2026-10-21',
          upsize_end_time: '18:00',
        }),
      ],
      FEE,
      [
        offerVersion(
          EDITED_AFTER_PURCHASE,
          { max_cap: 100, member_rate: 2.94 },
          { max_cap: 200, member_rate: 2.94 },
        ),
      ],
    );
    expect(await stamp(d)).toBe('stamped');
    // The base Max cap in force at the purchase was 100. The live upsize window
    // covers the purchase, so its upsize cap replaces that base cap.
    expect(rows[0]).toMatchObject({ terms_max_cap: 500 });
  });
});

describe('stampPurchaseTermsSnapshot: BRAND_TERMS_HISTORY_FROM from the environment (#3106)', () => {
  let previous: string | undefined;
  beforeEach(() => {
    previous = process.env.BRAND_TERMS_HISTORY_FROM;
  });
  afterEach(() => {
    if (previous === undefined) {
      delete process.env.BRAND_TERMS_HISTORY_FROM;
    } else {
      process.env.BRAND_TERMS_HISTORY_FROM = previous;
    }
  });

  /**
   * The ingest passes no `historyFrom`, so production reads the environment at
   * each stamp. These build the deps without the key to exercise that path.
   */
  function envDeps(rows: Doc[], offers: Doc[], versions: Doc[]) {
    const { historyFrom: _historyFrom, ...deps } = historyDeps(
      rows,
      offers,
      FEE,
      versions,
    );
    return deps;
  }
  const versionedOffer = [
    offerVersion(
      EDITED_AFTER_PURCHASE,
      { max_cap: 0, member_rate: 2.94 },
      { max_cap: 10, member_rate: 2.94 },
    ),
  ];

  it('stamps the terms in force at the purchase when the variable is set', async () => {
    process.env.BRAND_TERMS_HISTORY_FROM = '2026-10-01T00:00:00.000Z';
    const rows = [newPurchase()];
    const d = envDeps(rows, [partnerOffer({ max_cap: 10 })], versionedOffer);
    expect(
      await stampPurchaseTermsSnapshot(
        d,
        { conversion_id: 99, source: 'involve' },
        { firstStoredFrom: INGEST_STARTED },
      ),
    ).toBe('stamped');
    expect(rows[0]).toMatchObject({ terms_max_cap: 1000 });
    expect(d.termsVersionModel.findOne).toHaveBeenCalledTimes(2);
  });

  it('keeps the terms in force at ingest when the variable is unset', async () => {
    delete process.env.BRAND_TERMS_HISTORY_FROM;
    const rows = [newPurchase()];
    const d = envDeps(rows, [partnerOffer({ max_cap: 10 })], versionedOffer);
    expect(
      await stampPurchaseTermsSnapshot(
        d,
        { conversion_id: 99, source: 'involve' },
        { firstStoredFrom: INGEST_STARTED },
      ),
    ).toBe('stamped');
    expect(rows[0]).toMatchObject({ terms_max_cap: 10 });
    expect(d.termsVersionModel.findOne).not.toHaveBeenCalled();
  });
});

describe('resolvePurchaseTerms / buildPurchaseTermsSnapshot (#3106)', () => {
  it('omits the cap only when there is none, and the member rate when unknown', () => {
    expect(
      buildPurchaseTermsSnapshot({
        feeSystemPercent: 30,
        maxCap: Number.POSITIVE_INFINITY,
        now: NOW(),
      }),
    ).toEqual({ terms_fee_percent: 30, terms_snapshot_at: NOW() });
    expect(
      buildPurchaseTermsSnapshot({
        feeSystemPercent: 30,
        maxCap: 0,
        memberRate: 0,
        now: NOW(),
      }),
    ).toEqual({
      terms_fee_percent: 30,
      terms_max_cap: 0,
      terms_member_rate: 0,
      terms_snapshot_at: NOW(),
    });
  });

  it('refuses a cap it cannot read instead of guessing', () => {
    const offerMaxCaps = new Map([['involve\u000042', { max_cap: 'x' }]]);
    expect(
      resolvePurchaseTerms(newPurchase() as never, {
        fee: { system: 30 },
        offerMaxCaps,
        cutoff: CUTOFF,
      }),
    ).toEqual({ terms: null, reason: 'cap_unresolved' });
  });
});
