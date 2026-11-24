import { Types } from 'mongoose';

import { MongoAdminOfferReviewAdapter } from './admin-offer-review.mongo.adapter';
import type { AdminOfferReviewPort } from './admin-offer-review.port';

/**
 * #6402 Part 42: each call `MongoAdminOfferReviewAdapter` sends, exactly as
 * `AdminService` (and `listOfferTermsHistory`) sent it before the move. The
 * model stand-ins log every call with its arguments and the query methods run
 * on it (`then` for a query that is awaited as it is). The arguments are
 * compared as JSON text in which an ObjectId reads `{"$oid":...}` and a date
 * `{"$date":...}`, which pins the key order of every filter, update and
 * option, and whether an id went to Mongoose as an ObjectId or as text (the
 * recorded wire texts see the cast command only, and skip in CI). An options
 * argument nothing sent before (a `maxTimeMS`, a `collation`) changes the
 * text too.
 */
type Call = { model: string; method: string; args: string; ran: string[] };

/** JSON text with ObjectIds and dates marked, read from the values before `toJSON`. */
function wire(value: unknown): string {
  return JSON.stringify(
    value,
    function (this: Record<string, unknown>, key: string, json: unknown) {
      const raw = this[key];
      if (raw instanceof Types.ObjectId) return { $oid: raw.toHexString() };
      if (raw instanceof Date) return { $date: raw.toISOString() };
      return json;
    },
  );
}

/** No row for a read of one, an empty list for a `find`. */
const nothing = async (method: string) => (method === 'find' ? [] : null);

function standIns(answer: (method: string) => Promise<unknown> = nothing) {
  const calls: Call[] = [];
  const model = (name: string) => {
    const log = (method: string, args: unknown[]) => {
      const call: Call = { model: name, method, args: wire(args), ran: [] };
      calls.push(call);
      const query = {
        select: (fields: unknown) => {
          call.ran.push(`select:${String(fields)}`);
          return query;
        },
        sort: (order: unknown) => {
          call.ran.push(`sort:${wire(order)}`);
          return query;
        },
        lean: () => {
          call.ran.push('lean');
          return query;
        },
        exec: () => {
          call.ran.push('exec');
          return answer(method);
        },
        then: (
          onFulfilled?: (value: unknown) => unknown,
          onRejected?: (reason: unknown) => unknown,
        ) => {
          call.ran.push('then');
          return answer(method).then(onFulfilled, onRejected);
        },
      };
      return query;
    };
    return {
      find: (...args: unknown[]) => log('find', args),
      findOne: (...args: unknown[]) => log('findOne', args),
      findById: (...args: unknown[]) => log('findById', args),
      findByIdAndUpdate: (...args: unknown[]) => log('findByIdAndUpdate', args),
      findOneAndUpdate: (...args: unknown[]) => log('findOneAndUpdate', args),
    };
  };
  const models = {
    offers: model('Offer'),
    fees: model('FeeRate'),
    shops: model('InvolveShop'),
    terms: model('BrandTermsVersion'),
  };
  const adapter = new MongoAdminOfferReviewAdapter(
    models.offers as never,
    models.fees as never,
    models.shops as never,
    models.terms as never,
  );
  return { adapter, calls, models };
}

const ID = '6442f1000000000000000001';
const OID = `{"$oid":"${ID}"}`;
const AT = new Date('2026-11-15T05:11:00.000Z');
const AT_TEXT = '{"$date":"2026-11-15T05:11:00.000Z"}';
const MEMBER_RATE_SELECT =
  'source offer_id offer_name offer_name_display commission_store commissions product_type upsize_special_commission upsize_product_types countries countries_iso';

describe('MongoAdminOfferReviewAdapter sends the calls the admin service sent (#6402 Part 42)', () => {
  const cases: Array<
    [
      string,
      (port: AdminOfferReviewPort) => Promise<unknown>,
      Omit<Call, 'ran'> & { ran: string[] },
    ]
  > = [
    [
      'offerMarkets: findById by an ObjectId, the two market fields, lean',
      (p) => p.offerMarkets(ID),
      {
        model: 'Offer',
        method: 'findById',
        args: `[${OID}]`,
        ran: ['select:countries_iso countries', 'lean', 'exec'],
      },
    ],
    [
      'changeOfferMarket, add: findByIdAndUpdate by the text id, $addToSet, after, the list only, lean',
      (p) => p.changeOfferMarket(ID, { op: 'add', market: 'SG' }),
      {
        model: 'Offer',
        method: 'findByIdAndUpdate',
        args: `["${ID}",{"$addToSet":{"countries_iso":"SG"}},{"returnDocument":"after"}]`,
        ran: ['select:countries_iso', 'lean', 'exec'],
      },
    ],
    [
      'changeOfferMarket, remove: findByIdAndUpdate by the text id, $pull, after, the list only, lean',
      (p) => p.changeOfferMarket(ID, { op: 'remove', market: 'SG' }),
      {
        model: 'Offer',
        method: 'findByIdAndUpdate',
        args: `["${ID}",{"$pull":{"countries_iso":"SG"}},{"returnDocument":"after"}]`,
        ran: ['select:countries_iso', 'lean', 'exec'],
      },
    ],
    [
      'offerToReview: findById by the text id, every field, lean',
      (p) => p.offerToReview(ID),
      {
        model: 'Offer',
        method: 'findById',
        args: `["${ID}"]`,
        ran: ['lean', 'exec'],
      },
    ],
    [
      'approveOffer without an answer: findByIdAndUpdate by the text id, $set then $unset, after, hydrated',
      (p) =>
        p.approveOffer(ID, {
          reviewed_by: 'synthetic-approver',
          reviewed_at: AT,
          offer_name: 'Synthetic Name',
          offer_name_display: 'Synthetic Display',
        }),
      {
        model: 'Offer',
        method: 'findByIdAndUpdate',
        args: `["${ID}",{"$set":{"status":"approved","reviewed_by":"synthetic-approver","reviewed_at":${AT_TEXT},"offer_name":"Synthetic Name","offer_name_display":"Synthetic Display"},"$unset":{"rejection_reason":""}},{"returnDocument":"after"}]`,
        ran: ['exec'],
      },
    ],
    [
      'approveOffer with no name: the $set holds the status, the reviewer and the time only',
      (p) =>
        p.approveOffer(ID, {
          reviewed_by: 'synthetic-approver',
          reviewed_at: AT,
        }),
      {
        model: 'Offer',
        method: 'findByIdAndUpdate',
        args: `["${ID}",{"$set":{"status":"approved","reviewed_by":"synthetic-approver","reviewed_at":${AT_TEXT}},"$unset":{"rejection_reason":""}},{"returnDocument":"after"}]`,
        ran: ['exec'],
      },
    ],
    [
      'approveOffer with an answer: findOneAndUpdate on the text id and an unanswered row, the answer last in $set, after, hydrated',
      (p) =>
        p.approveOffer(ID, {
          reviewed_by: 'synthetic-approver',
          reviewed_at: AT,
          offer_name_display: 'Synthetic Display',
          cashback_allowed: false,
        }),
      {
        model: 'Offer',
        method: 'findOneAndUpdate',
        args: `[{"_id":"${ID}","cashback_allowed":null},{"$set":{"status":"approved","reviewed_by":"synthetic-approver","reviewed_at":${AT_TEXT},"offer_name_display":"Synthetic Display","cashback_allowed":false},"$unset":{"rejection_reason":""}},{"returnDocument":"after"}]`,
        ran: ['exec'],
      },
    ],
    [
      'rejectOffer: findByIdAndUpdate by the text id, the five fields in order, after, hydrated',
      (p) =>
        p.rejectOffer(ID, {
          reviewed_by: 'synthetic-rejecter',
          reviewed_at: AT,
          rejection_reason: 'Synthetic reason',
        }),
      {
        model: 'Offer',
        method: 'findByIdAndUpdate',
        args: `["${ID}",{"$set":{"status":"rejected","extra_store":false,"reviewed_by":"synthetic-rejecter","reviewed_at":${AT_TEXT},"rejection_reason":"Synthetic reason"}},{"returnDocument":"after"}]`,
        ran: ['exec'],
      },
    ],
    [
      'memberRateOffer: findById by an ObjectId, the check fields, lean',
      (p) => p.memberRateOffer(ID),
      {
        model: 'Offer',
        method: 'findById',
        args: `[${OID}]`,
        ran: [`select:${MEMBER_RATE_SELECT}`, 'lean', 'exec'],
      },
    ],
    [
      'activeXtraShops: find by the programme ObjectId, active and the Xtra source, four fields, lean',
      (p) => p.activeXtraShops(ID),
      {
        model: 'InvolveShop',
        method: 'find',
        args: `[{"offerId":${OID},"active":true,"source":"involve_shopeextra"}]`,
        ran: [
          'select:shopId shopName cashbackRate commissionRateRaw',
          'lean',
          'exec',
        ],
      },
    ],
    [
      'feeStructure: findOne with no argument at all, hydrated',
      (p) => p.feeStructure(),
      { model: 'FeeRate', method: 'findOne', args: '[]', ran: ['exec'] },
    ],
    [
      'termsHistoryOffer: findById by an ObjectId, the history fields, lean',
      (p) => p.termsHistoryOffer(ID),
      {
        model: 'Offer',
        method: 'findById',
        args: `[${OID}]`,
        ran: ['select:source offer_id countries countries_iso', 'lean', 'exec'],
      },
    ],
    [
      'offerTermsVersions, one partner id: find by the stamp key, newest first, lean, awaited as it is',
      (p) =>
        p.offerTermsVersions({
          offerSource: 'involve',
          offerIds: [7001],
          offerRef: ID,
        }),
      {
        model: 'BrandTermsVersion',
        method: 'find',
        args: `[{"scope":"offer","offer_source":"involve","offer_id":7001,"offer_ref":${OID}}]`,
        ran: ['sort:{"effective_from":-1,"_id":-1}', 'lean', 'then'],
      },
    ],
    [
      'offerTermsVersions, no partner id: offer_id null',
      (p) =>
        p.offerTermsVersions({
          offerSource: 'optimise',
          offerIds: [null],
          offerRef: ID,
        }),
      {
        model: 'BrandTermsVersion',
        method: 'find',
        args: `[{"scope":"offer","offer_source":"optimise","offer_id":null,"offer_ref":${OID}}]`,
        ran: ['sort:{"effective_from":-1,"_id":-1}', 'lean', 'then'],
      },
    ],
    [
      'offerTermsVersions, a number and null: offer_id $in, the number first',
      (p) =>
        p.offerTermsVersions({
          offerSource: 'involve',
          offerIds: [7015, null],
          offerRef: ID,
        }),
      {
        model: 'BrandTermsVersion',
        method: 'find',
        args: `[{"scope":"offer","offer_source":"involve","offer_id":{"$in":[7015,null]},"offer_ref":${OID}}]`,
        ran: ['sort:{"effective_from":-1,"_id":-1}', 'lean', 'then'],
      },
    ],
  ];

  it.each(cases)('%s', async (_name, call, expected) => {
    const { adapter, calls } = standIns();
    await call(adapter);
    expect(calls).toStrictEqual([expected]);
  });

  it('turns an ObjectId in a lean row into its text at any depth, and keeps a date', async () => {
    const brand = new Types.ObjectId('6442f2000000000000000002');
    const { adapter } = standIns(async () => ({
      _id: new Types.ObjectId(ID),
      brand_id: brand,
      nested: [{ ref: brand }],
      reviewed_at: AT,
    }));
    await expect(adapter.offerToReview(ID)).resolves.toStrictEqual({
      _id: ID,
      brand_id: brand.toHexString(),
      nested: [{ ref: brand.toHexString() }],
      reviewed_at: AT,
    });
  });

  it.each([
    [
      'approveOffer',
      (p: AdminOfferReviewPort) =>
        p.approveOffer(ID, { reviewed_by: 'a', reviewed_at: AT }),
    ],
    [
      'rejectOffer',
      (p: AdminOfferReviewPort) =>
        p.rejectOffer(ID, {
          reviewed_by: 'a',
          reviewed_at: AT,
          rejection_reason: 'r',
        }),
    ],
    ['feeStructure', (p: AdminOfferReviewPort) => p.feeStructure()],
  ])(
    '%s hands a document on as its toObject(), its ids as text',
    async (_name, call) => {
      const { adapter } = standIns(async () => ({
        toObject: () => ({ _id: new Types.ObjectId(ID), system: 25 }),
        system: 'a getter the row does not show',
      }));
      await expect(call(adapter)).resolves.toStrictEqual({
        _id: ID,
        system: 25,
      });
    },
  );

  it.each([
    ['offerMarkets', (p: AdminOfferReviewPort) => p.offerMarkets(ID)],
    [
      'changeOfferMarket',
      (p: AdminOfferReviewPort) =>
        p.changeOfferMarket(ID, { op: 'add', market: 'SG' }),
    ],
    ['offerToReview', (p: AdminOfferReviewPort) => p.offerToReview(ID)],
    [
      'approveOffer',
      (p: AdminOfferReviewPort) =>
        p.approveOffer(ID, { reviewed_by: 'a', reviewed_at: AT }),
    ],
    [
      'rejectOffer',
      (p: AdminOfferReviewPort) =>
        p.rejectOffer(ID, {
          reviewed_by: 'a',
          reviewed_at: AT,
          rejection_reason: 'r',
        }),
    ],
    ['memberRateOffer', (p: AdminOfferReviewPort) => p.memberRateOffer(ID)],
    ['feeStructure', (p: AdminOfferReviewPort) => p.feeStructure()],
    ['termsHistoryOffer', (p: AdminOfferReviewPort) => p.termsHistoryOffer(ID)],
  ])('%s answers null when the model answers none', async (_name, call) => {
    const { adapter } = standIns(async () => null);
    await expect(call(adapter)).resolves.toBeNull();
  });

  it.each([
    ['offerMarkets', (p: AdminOfferReviewPort) => p.offerMarkets(ID)],
    [
      'changeOfferMarket',
      (p: AdminOfferReviewPort) =>
        p.changeOfferMarket(ID, { op: 'remove', market: 'SG' }),
    ],
    ['offerToReview', (p: AdminOfferReviewPort) => p.offerToReview(ID)],
    [
      'approveOffer',
      (p: AdminOfferReviewPort) =>
        p.approveOffer(ID, {
          reviewed_by: 'a',
          reviewed_at: AT,
          cashback_allowed: true,
        }),
    ],
    [
      'rejectOffer',
      (p: AdminOfferReviewPort) =>
        p.rejectOffer(ID, {
          reviewed_by: 'a',
          reviewed_at: AT,
          rejection_reason: 'r',
        }),
    ],
    ['memberRateOffer', (p: AdminOfferReviewPort) => p.memberRateOffer(ID)],
    ['activeXtraShops', (p: AdminOfferReviewPort) => p.activeXtraShops(ID)],
    ['feeStructure', (p: AdminOfferReviewPort) => p.feeStructure()],
    ['termsHistoryOffer', (p: AdminOfferReviewPort) => p.termsHistoryOffer(ID)],
    [
      'offerTermsVersions',
      (p: AdminOfferReviewPort) =>
        p.offerTermsVersions({
          offerSource: 'involve',
          offerIds: [1],
          offerRef: ID,
        }),
    ],
  ])(
    '%s hands the store error on unchanged: nothing is caught',
    async (_name, call) => {
      const failure = Object.assign(new Error('synthetic store failure'), {
        code: 11000,
      });
      const { adapter } = standIns(async () => {
        throw failure;
      });
      await expect(call(adapter)).rejects.toBe(failure);
    },
  );

  it('with no Xtra shop model (a hand-built spec), answers no shops and reads nothing', async () => {
    const { models, calls } = standIns(async () => [{ _id: 'never' }]);
    const adapter = new MongoAdminOfferReviewAdapter(
      models.offers as never,
      models.fees as never,
    );
    await expect(adapter.activeXtraShops(ID)).resolves.toStrictEqual([]);
    expect(calls).toStrictEqual([]);
  });

  it('with no terms history model (a hand-built spec), answers undefined and reads nothing', async () => {
    const { models, calls } = standIns(async () => [{ _id: 'never' }]);
    const adapter = new MongoAdminOfferReviewAdapter(
      models.offers as never,
      models.fees as never,
      models.shops as never,
    );
    await expect(
      adapter.offerTermsVersions({
        offerSource: 'involve',
        offerIds: [7001],
        offerRef: ID,
      }),
    ).resolves.toBeUndefined();
    expect(calls).toStrictEqual([]);
  });
});
