import {
  buildConversionMaxCapExpression,
  conversionConfiguredMaxCap,
  loadOfferMaxCapIndex,
} from './conversion-offer-identity.util';
import { MongoConversionTermsStoreAdapter } from './conversion-terms-store.mongo.adapter';
import { stampUpsizeMaxCapSnapshot } from './upsize-max-cap-snapshot';

/*
 * #2845: the upsize decision is saved once, at ingest, and never rewritten.
 * The store below honours the one filter operator the stamp relies on
 * (`$exists: false`), so these tests exercise the real write-once guard.
 */

const ENFORCE_FROM = new Date('2026-10-01T00:00:00.000Z');
const INSIDE = new Date('2026-10-11T05:00:00.000Z'); // 11 Oct 12:00 Bangkok
const AFTER = new Date('2026-10-12T11:00:00.001Z'); // just past 18:00 Bangkok

const eventOffer = () => ({
  offer_id: 42,
  source: 'involve',
  max_cap: 200,
  upsize_max_cap: 500,
  upsize_start_date: '2026-10-10',
  upsize_end_date: '2026-10-12',
  upsize_start_time: '09:00',
  upsize_end_time: '18:00',
});

type Doc = Record<string, unknown>;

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
    offers,
    find: jest.fn(() => ({ lean: async () => offers.map((o) => ({ ...o })) })),
  };
}

/** What the payout paths read as this row's configured cap right now. */
async function configuredCap(row: Doc, offers: Doc[]) {
  const index = await loadOfferMaxCapIndex(offerStore(offers), [row]);
  return conversionConfiguredMaxCap(row, index, {
    upsizeEnforceFrom: ENFORCE_FROM,
  });
}

const NOW = () => new Date('2026-10-11T05:05:00.000Z');

/** The stamp's store and offer reader over the stand-ins (#6405 Part 34a, PR B). */
const over = <O>(conversionModel: unknown, offerModel: O) => ({
  store: new MongoConversionTermsStoreAdapter(
    conversionModel as never,
    offerModel as never,
  ),
  offerModel,
});

describe('stampUpsizeMaxCapSnapshot', () => {
  it('saves the upsize cap on a purchase inside the window', async () => {
    const conversions = memoryStore([
      { _id: 'a', conversion_id: 1, offer_id: 42, datetime_conversion: INSIDE },
    ]);
    const outcome = await stampUpsizeMaxCapSnapshot(
      {
        ...over(conversions, offerStore([eventOffer()])),
        enforceFrom: ENFORCE_FROM,
        now: NOW,
      },
      { conversion_id: 1, offer_id: 42 },
    );
    expect(outcome).toBe('stamped');
    expect(conversions.docs[0]).toMatchObject({
      upsize_window_matched: true,
      upsize_max_cap_snapshot: 500,
      upsize_snapshot_at: NOW(),
    });
  });

  it('saves "outside" for a purchase outside the window, with no cap', async () => {
    const conversions = memoryStore([
      { _id: 'a', conversion_id: 1, offer_id: 42, datetime_conversion: AFTER },
    ]);
    await stampUpsizeMaxCapSnapshot(
      {
        ...over(conversions, offerStore([eventOffer()])),
        enforceFrom: ENFORCE_FROM,
        now: NOW,
      },
      { conversion_id: 1 },
    );
    expect(conversions.docs[0].upsize_window_matched).toBe(false);
    expect('upsize_max_cap_snapshot' in conversions.docs[0]).toBe(false);
  });

  it('writes nothing, and reads nothing, while the upsize cap is not enforced', async () => {
    const conversions = memoryStore([
      { _id: 'a', conversion_id: 1, offer_id: 42, datetime_conversion: INSIDE },
    ]);
    const offers = offerStore([eventOffer()]);
    await expect(
      stampUpsizeMaxCapSnapshot(
        { ...over(conversions, offers), enforceFrom: null },
        { conversion_id: 1 },
      ),
    ).resolves.toBe('disabled');
    expect(conversions.findOne).not.toHaveBeenCalled();
    expect(offers.find).not.toHaveBeenCalled();
    expect(conversions.docs[0].upsize_window_matched).toBeUndefined();
  });

  it('skips manual-link purchases: their cap is the click-time snapshot', async () => {
    const conversions = memoryStore([
      {
        _id: 'm',
        conversion_id: 9,
        offer_id: 42,
        catalog_offer_source: 'manual',
        catalog_max_cap: 50,
        datetime_conversion: INSIDE,
      },
    ]);
    await expect(
      stampUpsizeMaxCapSnapshot(
        {
          ...over(conversions, offerStore([eventOffer()])),
          enforceFrom: ENFORCE_FROM,
        },
        { conversion_id: 9 },
      ),
    ).resolves.toBe('manual');
    expect(conversions.updateOne).not.toHaveBeenCalled();
  });

  /*
   * Archive review P1. An offer that cannot be found is not a decision:
   * offers can be deleted and restored, and ingest does not require one. A
   * saved "outside the window" would be final under the write-once guard.
   */
  it('leaves the purchase undecided when its offer cannot be found, so a later ingest decides it', async () => {
    const conversions = memoryStore([
      { _id: 'a', conversion_id: 1, offer_id: 42, datetime_conversion: INSIDE },
    ]);
    const offers = offerStore([]);
    const deps = {
      ...over(conversions, offers),
      enforceFrom: ENFORCE_FROM,
      now: NOW,
    };

    await expect(
      stampUpsizeMaxCapSnapshot(deps, { conversion_id: 1 }),
    ).resolves.toBe('offer_missing');
    expect(conversions.updateOne).not.toHaveBeenCalled();
    expect(conversions.docs[0].upsize_window_matched).toBeUndefined();
    // Meanwhile it reads nothing it does not have: the base rule's fallback.
    expect(await configuredCap(conversions.docs[0], [])).toBeNull();

    // The offer is restored; the next ingest of the purchase decides it.
    offers.offers.push(eventOffer());
    await expect(
      stampUpsizeMaxCapSnapshot(deps, { conversion_id: 1 }),
    ).resolves.toBe('stamped');
    expect(conversions.docs[0]).toMatchObject({
      upsize_window_matched: true,
      upsize_max_cap_snapshot: 500,
    });
  });

  it('addresses non-Involve rows by the provider tuple, as the lifecycle writer does', async () => {
    const conversions = memoryStore([
      {
        _id: 'o',
        conversion_id: 'opt:7',
        source: 'optimise',
        provider_account: 'default',
        provider_conversion_id: 'opt:7',
        offer_id: 42,
        datetime_conversion: INSIDE,
      },
    ]);
    await stampUpsizeMaxCapSnapshot(
      {
        ...over(
          conversions,
          offerStore([{ ...eventOffer(), source: 'optimise' }]),
        ),
        enforceFrom: ENFORCE_FROM,
      },
      { conversion_id: 'opt:7', source: 'optimise' },
    );
    expect(conversions.findOne).toHaveBeenCalledWith(
      {
        source: 'optimise',
        provider_account: 'default',
        provider_conversion_id: 'opt:7',
      },
      expect.any(Object),
    );
    expect(conversions.docs[0].upsize_max_cap_snapshot).toBe(500);
  });

  it('re-ingesting never overwrites a saved snapshot, even after the offer changed', async () => {
    const conversions = memoryStore([
      { _id: 'a', conversion_id: 1, offer_id: 42, datetime_conversion: INSIDE },
    ]);
    const offers = offerStore([eventOffer()]);
    const deps = {
      ...over(conversions, offers),
      enforceFrom: ENFORCE_FROM,
      now: NOW,
    };
    await expect(
      stampUpsizeMaxCapSnapshot(deps, { conversion_id: 1 }),
    ).resolves.toBe('stamped');
    const saved = { ...conversions.docs[0] };

    // Admin reuses the upsize fields for the next event, then the provider
    // re-sends the conversion (pending -> approved).
    offers.offers[0] = {
      ...eventOffer(),
      upsize_max_cap: 50,
      upsize_start_date: '2026-11-11',
      upsize_end_date: '2026-11-12',
    };
    for (let attempt = 0; attempt < 3; attempt += 1) {
      await expect(
        stampUpsizeMaxCapSnapshot(
          { ...deps, now: () => new Date() },
          { conversion_id: 1 },
        ),
      ).resolves.toBe('already_decided');
    }
    expect(conversions.docs[0]).toEqual(saved);
    expect(conversions.updateOne).toHaveBeenCalledTimes(1);
  });

  it('a racing writer that lands first wins; the second write is refused by the guard', async () => {
    const conversions = memoryStore([
      { _id: 'a', conversion_id: 1, offer_id: 42, datetime_conversion: INSIDE },
    ]);
    // Both readers see an undecided row before either writes.
    const findOne = conversions.findOne.getMockImplementation()!;
    const staleRead = findOne({ conversion_id: 1 });
    conversions.docs[0].upsize_window_matched = false; // the other writer
    conversions.findOne.mockImplementationOnce(() => staleRead);
    await expect(
      stampUpsizeMaxCapSnapshot(
        {
          ...over(conversions, offerStore([eventOffer()])),
          enforceFrom: ENFORCE_FROM,
        },
        { conversion_id: 1 },
      ),
    ).resolves.toBe('already_decided');
    expect(conversions.docs[0].upsize_window_matched).toBe(false);
    expect(conversions.docs[0].upsize_max_cap_snapshot).toBeUndefined();
  });
});

describe('payout paths prefer the saved snapshot', () => {
  it('a snapshotted purchase keeps its cap after the offer is edited; a pre-change row still reads the live offer', async () => {
    const conversions = memoryStore([
      {
        _id: 'new',
        conversion_id: 1,
        offer_id: 42,
        datetime_conversion: INSIDE,
      },
    ]);
    const offers = [eventOffer()] as Doc[];
    await stampUpsizeMaxCapSnapshot(
      {
        ...over(conversions, offerStore(offers)),
        enforceFrom: ENFORCE_FROM,
      },
      { conversion_id: 1 },
    );
    const snapshotted = conversions.docs[0];
    const preChange = {
      conversion_id: 2,
      offer_id: 42,
      datetime_conversion: INSIDE,
    };
    expect(await configuredCap(snapshotted, offers)).toBe(500);
    expect(await configuredCap(preChange, offers)).toBe(500);

    offers[0] = { ...eventOffer(), upsize_max_cap: 900 };
    expect(await configuredCap(snapshotted, offers)).toBe(500);
    expect(await configuredCap(preChange, offers)).toBe(900);

    offers[0] = { ...eventOffer(), upsize_max_cap: null };
    expect(await configuredCap(snapshotted, offers)).toBe(500);
    expect(await configuredCap(preChange, offers)).toBe(200);
  });

  it('reads the kill switch from the environment: unset, invalid and set', async () => {
    const previous = process.env.UPSIZE_MAX_CAP_ENFORCE_FROM;
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    const row = {
      offer_id: 42,
      datetime_conversion: INSIDE,
      upsize_window_matched: true,
      upsize_max_cap_snapshot: 500,
    };
    const index = await loadOfferMaxCapIndex(offerStore([eventOffer()]), [row]);
    try {
      delete process.env.UPSIZE_MAX_CAP_ENFORCE_FROM;
      expect(conversionConfiguredMaxCap(row, index)).toBe(200);
      expect(JSON.stringify(buildConversionMaxCapExpression(5))).not.toContain(
        'upsize',
      );

      process.env.UPSIZE_MAX_CAP_ENFORCE_FROM = 'next tuesday';
      expect(conversionConfiguredMaxCap(row, index)).toBe(200);
      expect(JSON.stringify(buildConversionMaxCapExpression(5))).not.toContain(
        'upsize',
      );

      process.env.UPSIZE_MAX_CAP_ENFORCE_FROM = ENFORCE_FROM.toISOString();
      expect(conversionConfiguredMaxCap(row, index)).toBe(500);
      expect(JSON.stringify(buildConversionMaxCapExpression(5))).toContain(
        '$upsize_max_cap_snapshot',
      );
    } finally {
      if (previous === undefined)
        delete process.env.UPSIZE_MAX_CAP_ENFORCE_FROM;
      else process.env.UPSIZE_MAX_CAP_ENFORCE_FROM = previous;
      warn.mockRestore();
    }
  });
});
