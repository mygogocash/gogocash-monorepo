import { model, Types } from 'mongoose';

import { Offer, OfferSchema } from '../offer/schemas/offer.schema';
import { offerTermsVersionRecord } from '../withdraw/brand-terms-versions';
import { MongoAdminOfferReviewAdapter } from './admin-offer-review.mongo.adapter';
import { listOfferTermsHistory as listThroughPort } from './offer-terms-history';

const OfferModel = model(Offer.name, OfferSchema);

/**
 * #6402 Part 42: the history reads through the offer review port. Each case
 * keeps its terms model stand-in behind the real MongoDB adapter, whose
 * calls these cases pin, and hands the offer's `_id` as the text the port's
 * rows carry.
 */
function listOfferTermsHistory(
  termsModel: unknown,
  offer: { _id: Types.ObjectId; source?: unknown; offer_id?: unknown },
) {
  return listThroughPort(
    new MongoAdminOfferReviewAdapter(
      {} as never,
      {} as never,
      undefined,
      termsModel as never,
    ),
    { ...offer, _id: offer._id.toHexString() },
  );
}

function fakeModel(rows: Record<string, unknown>[], total = rows.length) {
  const chain = {
    sort: jest.fn().mockReturnThis(),
    limit: jest.fn().mockReturnThis(),
    lean: jest.fn().mockResolvedValue(rows),
  };
  return {
    chain,
    model: {
      find: jest.fn().mockReturnValue(chain),
      countDocuments: jest.fn().mockResolvedValue(total),
    },
  };
}

/**
 * Stands in for the collection the saves write to. `find` and `countDocuments`
 * answer with the stored rows that match the filter the way Mongo matches the
 * keys the history reads: equality, `null` for a null or missing field, and `$in`.
 */
function storedVersions(rows: Record<string, unknown>[]) {
  const sameValue = (stored: unknown, wanted: unknown): boolean =>
    stored === null || wanted === null || typeof stored !== 'object'
      ? stored === wanted
      : String(stored) === String(wanted);
  const matching = (filter: Record<string, unknown>) =>
    rows.filter((row) =>
      Object.entries(filter).every(([field, wanted]) => {
        const stored = row[field] ?? null;
        return wanted !== null && typeof wanted === 'object' && '$in' in wanted
          ? (wanted as { $in: unknown[] }).$in.some((value) =>
              sameValue(stored, value),
            )
          : sameValue(stored, wanted);
      }),
    );
  return {
    find: jest.fn((filter: Record<string, unknown>) => ({
      sort: jest.fn().mockReturnThis(),
      limit: jest.fn().mockReturnThis(),
      lean: jest.fn().mockResolvedValue(matching(filter)),
    })),
    countDocuments: jest.fn(
      async (filter: Record<string, unknown>) => matching(filter).length,
    ),
  };
}

describe('listOfferTermsHistory (#3106)', () => {
  it('listOfferTermsHistory > given an Involve offer > then it reads its versions by the stamp join key and its own _id, newest first, 50 at most', async () => {
    const { model, chain } = fakeModel([]);
    const _id = new Types.ObjectId();
    await listOfferTermsHistory(model as never, {
      _id,
      source: 'involve',
      offer_id: 5031,
    });
    const key = {
      scope: 'offer',
      offer_source: 'involve',
      offer_id: 5031,
      offer_ref: _id,
    };
    expect(model.find).toHaveBeenCalledWith(key);
    expect(chain.sort).toHaveBeenCalledWith({ effective_from: -1, _id: -1 });
    expect(chain.limit).not.toHaveBeenCalled();
    expect(model.countDocuments).not.toHaveBeenCalled();
  });

  it('listOfferTermsHistory > given an offer stored without a source > then it reads the involve key, as a save records it', async () => {
    const { model } = fakeModel([]);
    const _id = new Types.ObjectId();
    await listOfferTermsHistory(model as never, { _id, offer_id: 5031 });
    expect(model.find).toHaveBeenCalledWith({
      scope: 'offer',
      offer_source: 'involve',
      offer_id: 5031,
      offer_ref: _id,
    });
  });

  it('listOfferTermsHistory > given an Optimise offer > then it reads the key offerTermsVersionRecord writes for it', async () => {
    const before = {
      _id: new Types.ObjectId(),
      source: 'optimise',
      offer_id: 77,
      max_cap: 0,
      commission_store: 5,
    };
    const record = offerTermsVersionRecord({
      before,
      after: { max_cap: 10, commission_store: 5 },
      effectiveFrom: new Date('2026-10-28T03:15:00.000Z'),
    });
    expect(record).toMatchObject({
      scope: 'offer',
      offer_source: 'optimise',
      offer_id: 77,
    });
    const { model } = fakeModel([]);
    await listOfferTermsHistory(model as never, before);
    expect(model.find).toHaveBeenCalledWith({
      scope: record.scope,
      offer_source: record.offer_source,
      offer_id: record.offer_id,
      offer_ref: record.offer_ref,
    });
  });

  it.each([
    ['an empty string', ''],
    ['a string that is not a number', 'abc'],
    ['not a finite number', Number.NaN],
    ['missing', undefined],
    ['null', null],
  ])(
    'listOfferTermsHistory > given an offer whose offer id is %s > then it reads the versions a save records for it, under a null offer id and its own _id',
    async (_label, offerId) => {
      const before = {
        _id: new Types.ObjectId(),
        source: 'involve',
        offer_id: offerId as unknown,
        max_cap: 0,
        commission_store: 5,
      };
      const record = offerTermsVersionRecord({
        before,
        after: { max_cap: 0, commission_store: 7 },
        effectiveFrom: new Date('2026-10-28T03:15:00.000Z'),
      });
      expect(record).toMatchObject({
        scope: 'offer',
        offer_source: 'involve',
        offer_id: null,
        offer_ref: before._id,
      });
      const versionId = new Types.ObjectId();
      const { model, chain } = fakeModel(
        [
          {
            _id: versionId,
            effective_from: new Date('2026-10-28T03:15:00.000Z'),
            before: { max_cap: 0, member_rate: 5, cap_currency: null },
            after: { max_cap: 0, member_rate: 7, cap_currency: null },
            actor_id: 'admin-7',
            actor_label: 'ploy.k',
            actor_role: 'superadmin',
          },
        ],
        1,
      );

      const result = await listOfferTermsHistory(model as never, before);

      const key = {
        scope: 'offer',
        offer_source: 'involve',
        offer_id: null,
        offer_ref: before._id,
      };
      expect(model.find).toHaveBeenCalledWith(key);
      expect(model.countDocuments).not.toHaveBeenCalled();
      expect(chain.sort).toHaveBeenCalledWith({ effective_from: -1, _id: -1 });
      expect(chain.limit).not.toHaveBeenCalled();
      expect(result).toEqual({
        total: 1,
        data: [
          {
            id: versionId.toHexString(),
            effective_from: '2026-10-28T03:15:00.000Z',
            actor: { id: 'admin-7', label: 'ploy.k', role: 'superadmin' },
            before: { max_cap: 0, member_rate: 5, cap_currency: null },
            after: { max_cap: 0, member_rate: 7, cap_currency: null },
          },
        ],
      });
    },
  );

  it.each(['5031', ' 5031 '])(
    'listOfferTermsHistory > given an offer whose stored offer_id is the numeric string %j > then it reads the version an admin save wrote (as the number) and the one a brand save wrote (as null), and no version of another offer',
    async (storedOfferId) => {
      const _id = new Types.ObjectId();
      const effectiveFrom = new Date('2026-10-28T03:15:00.000Z');
      // The admin save reads the document through the Offer schema, which casts the id to a number.
      const adminVersion = offerTermsVersionRecord({
        before: OfferModel.hydrate({
          _id,
          source: 'involve',
          offer_id: storedOfferId,
          max_cap: 0,
          commission_store: 5,
        }),
        after: { max_cap: 0, commission_store: 7 },
        effectiveFrom,
      }) as Record<string, unknown>;
      // The brand save reads the raw document, where the id is still a string, so it records null.
      const brandVersion = offerTermsVersionRecord({
        before: {
          _id,
          source: 'involve',
          offer_id: storedOfferId,
          max_cap: 0,
          commission_store: 5,
        },
        after: { max_cap: 0, commission_store: 9 },
        effectiveFrom,
      }) as Record<string, unknown>;
      const otherOfferVersion = offerTermsVersionRecord({
        before: {
          _id: new Types.ObjectId(),
          source: 'involve',
          offer_id: 5031,
          max_cap: 0,
          commission_store: 5,
        },
        after: { max_cap: 0, commission_store: 11 },
        effectiveFrom,
      }) as Record<string, unknown>;
      expect(adminVersion).toMatchObject({ offer_id: 5031, offer_ref: _id });
      expect(brandVersion).toMatchObject({ offer_id: null, offer_ref: _id });

      const result = await listOfferTermsHistory(
        storedVersions([
          adminVersion,
          brandVersion,
          otherOfferVersion,
        ]) as never,
        { _id, source: 'involve', offer_id: storedOfferId },
      );

      expect(result.total).toBe(2);
      expect(result.data).toHaveLength(2);
      expect(result.data.map((entry) => entry.after.member_rate)).toEqual(
        expect.arrayContaining([7, 9]),
      );
    },
  );

  it('listOfferTermsHistory > given stored versions > then each reads as when it took effect, who saved it, and the terms before and after', async () => {
    const id = new Types.ObjectId();
    const { model } = fakeModel(
      [
        {
          _id: id,
          scope: 'offer',
          effective_from: new Date('2026-10-28T03:15:00.000Z'),
          recorded_at: new Date('2026-10-28T03:15:01.000Z'),
          before: { max_cap: null, member_rate: 7, cap_currency: null },
          after: { max_cap: 10, member_rate: 7, cap_currency: null },
          actor_id: 'admin-7',
          actor_label: 'ploy.k',
          actor_role: 'superadmin',
          offer_source: 'involve',
          offer_id: 5031,
        },
      ],
      1,
    );
    const result = await listOfferTermsHistory(model as never, {
      _id: new Types.ObjectId(),
      source: 'involve',
      offer_id: 5031,
    });
    expect(result).toEqual({
      total: 1,
      data: [
        {
          id: id.toHexString(),
          effective_from: '2026-10-28T03:15:00.000Z',
          actor: { id: 'admin-7', label: 'ploy.k', role: 'superadmin' },
          before: { max_cap: null, member_rate: 7, cap_currency: null },
          after: { max_cap: 10, member_rate: 7, cap_currency: null },
        },
      ],
    });
  });

  it('listOfferTermsHistory > given a version with unreadable values > then they read as null, never as a guess', async () => {
    const id = new Types.ObjectId();
    const { model } = fakeModel([
      {
        _id: id,
        effective_from: 'not a date',
        before: { max_cap: '10', member_rate: Number.NaN },
        after: { max_cap: 10, member_rate: 7, cap_currency: null },
        actor_id: null,
        actor_label: '',
      },
    ]);
    const result = await listOfferTermsHistory(model as never, {
      _id: new Types.ObjectId(),
      source: 'involve',
      offer_id: 5031,
    });
    expect(result.data).toEqual([
      {
        id: id.toHexString(),
        effective_from: null,
        actor: { id: null, label: null, role: null },
        before: { max_cap: null, member_rate: null, cap_currency: null },
        after: { max_cap: 10, member_rate: 7, cap_currency: null },
      },
    ]);
  });

  function listedOffer() {
    return {
      _id: new Types.ObjectId(),
      source: 'involve',
      offer_id: 5031,
    };
  }

  type RowTerms = {
    max_cap: number | null;
    member_rate: number | null;
    cap_currency?: string | null;
  };

  function versionRow(id: Types.ObjectId, before: RowTerms, after: RowTerms) {
    return {
      _id: id,
      effective_from: new Date('2026-10-28T03:15:00.000Z'),
      before,
      after,
      actor_id: 'admin-7',
      actor_label: 'ploy.k',
      actor_role: 'superadmin',
    };
  }

  it('listOfferTermsHistory > given a none-to-0 Max cap among a real change > then only the listed change is in data and total (#4554)', async () => {
    const shownId = new Types.ObjectId();
    const hiddenId = new Types.ObjectId();
    const { model, chain } = fakeModel(
      [
        versionRow(
          shownId,
          { max_cap: null, member_rate: 7 },
          { max_cap: 10, member_rate: 7 },
        ),
        versionRow(
          hiddenId,
          { max_cap: null, member_rate: 7 },
          { max_cap: 0, member_rate: 7 },
        ),
      ],
      2,
    );

    const result = await listOfferTermsHistory(model as never, listedOffer());

    expect(result.total).toBe(1);
    expect(result.data.map((entry) => entry.id)).toEqual([
      shownId.toHexString(),
    ]);
    expect(chain.limit).not.toHaveBeenCalled();
    expect(model.countDocuments).not.toHaveBeenCalled();
  });

  it('listOfferTermsHistory > given only a none-to-0 member rate > then data is empty and total is 0 (#4554)', async () => {
    const { model } = fakeModel([
      versionRow(
        new Types.ObjectId(),
        { max_cap: 10, member_rate: null },
        { max_cap: 10, member_rate: 0 },
      ),
    ]);

    const result = await listOfferTermsHistory(model as never, listedOffer());

    expect(result).toEqual({ data: [], total: 0 });
  });

  it('listOfferTermsHistory > given a Max cap that only moved past 2 decimals > then it is not listed (#4554)', async () => {
    const { model } = fakeModel([
      versionRow(
        new Types.ObjectId(),
        { max_cap: 10, member_rate: 7 },
        { max_cap: 10.004, member_rate: 7 },
      ),
    ]);

    const result = await listOfferTermsHistory(model as never, listedOffer());

    expect(result).toEqual({ data: [], total: 0 });
  });

  it('listOfferTermsHistory > given 51 listed changes and 2 hidden none-to-0 rows > then data is the newest 50 listed and total is 51 (#4554)', async () => {
    const shown = Array.from({ length: 51 }, (_, index) =>
      versionRow(
        new Types.ObjectId(),
        { max_cap: 10 + index, member_rate: 7 },
        { max_cap: 11 + index, member_rate: 7 },
      ),
    );
    const hidden = [
      versionRow(
        new Types.ObjectId(),
        { max_cap: null, member_rate: 7 },
        { max_cap: 0, member_rate: 7 },
      ),
      versionRow(
        new Types.ObjectId(),
        { max_cap: 10, member_rate: null },
        { max_cap: 10, member_rate: 0 },
      ),
    ];
    const { model } = fakeModel([...shown, ...hidden], 53);

    const result = await listOfferTermsHistory(model as never, listedOffer());

    expect(result.total).toBe(51);
    expect(result.data).toHaveLength(50);
    expect(result.data.map((entry) => entry.id)).toEqual(
      shown.slice(0, 50).map((row) => row._id.toHexString()),
    );
  });

  describe('a version with no recorded cap currency (#5438 slice 3, review round 3, M1)', () => {
    const currencies = (entry: {
      before: { cap_currency?: unknown };
      after: { cap_currency?: unknown };
    }) => [entry.before.cap_currency, entry.after.cap_currency];

    it('listOfferTermsHistory > given a version saved before the caps currency was recorded, older than an accept > then each side reads the currency the accept recorded before it (probe Q5)', async () => {
      const { model } = fakeModel([
        // The accept, newest first: both sides recorded.
        versionRow(
          new Types.ObjectId(),
          { max_cap: 500, member_rate: 3, cap_currency: 'THB' },
          { max_cap: 15, member_rate: 3, cap_currency: 'USD' },
        ),
        // October, typed in THB, recorded no currency.
        versionRow(
          new Types.ObjectId(),
          { max_cap: 300, member_rate: 3 },
          { max_cap: 500, member_rate: 3 },
        ),
      ]);

      const result = await listOfferTermsHistory(model as never, listedOffer());

      expect(result.data.map(currencies)).toEqual([
        ['THB', 'USD'],
        ['THB', 'THB'],
      ]);
    });

    it('listOfferTermsHistory > given several newer versions > then a missing side reads the nearest newer recorded one, not the newest', async () => {
      const { model } = fakeModel([
        versionRow(
          new Types.ObjectId(),
          { max_cap: 15, member_rate: 3, cap_currency: 'USD' },
          { max_cap: 20, member_rate: 3, cap_currency: 'USD' },
        ),
        versionRow(
          new Types.ObjectId(),
          { max_cap: 500, member_rate: 3, cap_currency: 'THB' },
          { max_cap: 15, member_rate: 3, cap_currency: 'USD' },
        ),
        // A newer version that recorded none is skipped over.
        versionRow(
          new Types.ObjectId(),
          { max_cap: 400, member_rate: 3 },
          { max_cap: 500, member_rate: 3 },
        ),
        versionRow(
          new Types.ObjectId(),
          { max_cap: 300, member_rate: 3 },
          { max_cap: 400, member_rate: 3 },
        ),
      ]);

      const result = await listOfferTermsHistory(model as never, listedOffer());

      expect(result.data.map(currencies)).toEqual([
        ['USD', 'USD'],
        ['THB', 'USD'],
        ['THB', 'THB'],
        ['THB', 'THB'],
      ]);
    });

    it('listOfferTermsHistory > given a hidden none-to-0 version that recorded a currency > then it still fills the older listed one', async () => {
      const { model } = fakeModel([
        versionRow(
          new Types.ObjectId(),
          { max_cap: 10, member_rate: null, cap_currency: 'THB' },
          { max_cap: 10, member_rate: 0, cap_currency: 'THB' },
        ),
        versionRow(
          new Types.ObjectId(),
          { max_cap: 300, member_rate: 3 },
          { max_cap: 10, member_rate: 3 },
        ),
      ]);

      const result = await listOfferTermsHistory(model as never, listedOffer());

      expect(result.total).toBe(1);
      expect(result.data.map(currencies)).toEqual([['THB', 'THB']]);
    });

    it('listOfferTermsHistory > given no newer version that recorded a currency > then the sides stay null, never a guess', async () => {
      const { model } = fakeModel([
        versionRow(
          new Types.ObjectId(),
          { max_cap: 400, member_rate: 3 },
          { max_cap: 500, member_rate: 3 },
        ),
        versionRow(
          new Types.ObjectId(),
          { max_cap: 300, member_rate: 3 },
          { max_cap: 400, member_rate: 3 },
        ),
      ]);

      const result = await listOfferTermsHistory(model as never, listedOffer());

      expect(result.data.map(currencies)).toEqual([
        [null, null],
        [null, null],
      ]);
    });

    it('listOfferTermsHistory > given a version that recorded its own currency > then it is never replaced by a newer one', async () => {
      const { model } = fakeModel([
        versionRow(
          new Types.ObjectId(),
          { max_cap: 500, member_rate: 3, cap_currency: 'THB' },
          { max_cap: 15, member_rate: 3, cap_currency: 'USD' },
        ),
        versionRow(
          new Types.ObjectId(),
          { max_cap: 20, member_rate: 3, cap_currency: 'USD' },
          { max_cap: 500, member_rate: 3, cap_currency: 'THB' },
        ),
      ]);

      const result = await listOfferTermsHistory(model as never, listedOffer());

      expect(result.data.map(currencies)).toEqual([
        ['THB', 'USD'],
        ['USD', 'THB'],
      ]);
    });
  });
});
