import { Types } from 'mongoose';

import { captureEveryLog } from 'src/test-support/capture-every-log';
import { TAP_SNAPSHOT_SOURCE_FIELDS } from 'src/tracking-tap/tap-snapshot';

import { MongoMissingOrderClaimAdapter } from './missing-order-claim.mongo.adapter';
import {
  CLAIM_MEMBER_FIELDS,
  CLAIM_OFFER_FIELDS,
} from './missing-order-claim.port';
import { describeMissingOrderClaimPortContract } from './missing-order-claim.port.contract';
import {
  MISSING_ORDER_TRACKED_LOOKUP_LIMIT,
  TRACKED_ORDER_PROJECTION,
  claimedOrderFilter,
  trackedOrderFilter,
} from './missing-order-tracked-order';
import {
  BROKEN_CLAIM_STORE_MESSAGE,
  brokenClaimStores,
  fakeClaimStores,
} from './testing/fake-missing-order-store';

/**
 * The claims port contract on in-memory fakes (#6463 Part 12). CI runs this
 * file. `missing-order-claim.port.contract.mongo.spec.ts` runs the same suite
 * on a real MongoDB and skips in CI.
 *
 * The real adapter runs over five models that have only the calls it sends
 * (see `testing/fake-missing-order-store.ts`): an option added to a call is a
 * missing method and fails. The claims keep the unique `dedupe_key`, as the
 * real collection does.
 */

const ID_FIELDS = [
  '_id',
  'user_id',
  'offer_id',
  'tap_id',
  'brand_id',
  'merged_into_user_id',
] as const;
const HEX_ID = /^[a-f0-9]{24}$/i;

/** A row as the store keeps it: a hex id is an ObjectId. */
function stored(row: Record<string, unknown>): Record<string, unknown> {
  const out = { ...row };
  for (const field of ID_FIELDS) {
    const value = out[field];
    if (typeof value === 'string' && HEX_ID.test(value)) {
      out[field] = new Types.ObjectId(value);
    }
  }
  return out;
}

/** A stored claim as a contract reads it: ids as hex, no `__v`. */
function hex(row: Record<string, unknown>): Record<string, unknown> {
  const out = { ...row };
  delete out.__v;
  for (const field of ID_FIELDS) {
    const value = out[field];
    if (value instanceof Types.ObjectId) out[field] = value.toHexString();
  }
  return out;
}

const byId = (a: Record<string, unknown>, b: Record<string, unknown>) =>
  String(a._id).localeCompare(String(b._id));

const idAt = (n: number) => n.toString(16).padStart(24, '0');
const oid = (n: number) => new Types.ObjectId(idAt(n));

/** A claim to store: the second attempt of the logging test is a duplicate. */
const NEW_CLAIM = {
  user_id: idAt(1),
  offer_id: idAt(11),
  customer_snapshot: { name: null, email: null, phone: null },
  offer_snapshot: { source: 'involve', provider_offer_id: 501, name: 'S' },
  evidence_refs: [],
  order_id: 'ORD-1',
  purchase_date: new Date('2026-11-05T00:00:00.000Z'),
  remarks: '',
  order_amount: 10,
  currency: 'THB',
  status: 'pending' as const,
  notes: [],
  schema_version: 2,
  dedupe_key: 'k',
};

describe('MongoMissingOrderClaimAdapter on the fake stores (CI)', () => {
  const stores = fakeClaimStores();
  const adapter = () =>
    new MongoMissingOrderClaimAdapter(
      stores.missionOrderModel as never,
      stores.offerModel as never,
      stores.userModel as never,
      stores.trackingTapModel as never,
      stores.conversionModel as never,
    );
  const brokenAdapter = () => {
    const broken = brokenClaimStores();
    return new MongoMissingOrderClaimAdapter(
      broken.missionOrderModel as never,
      broken.offerModel as never,
      broken.userModel as never,
      broken.trackingTapModel as never,
      broken.conversionModel as never,
    );
  };

  describeMissingOrderClaimPortContract('fake stores', () => ({
    port: adapter,
    reset: async () => stores.clear(),
    insertClaims: async (rows) => stores.insertClaims(rows.map(stored)),
    storedClaims: async () => stores.claims().map(hex).sort(byId),
    insertOffers: async (rows) => stores.insertOffers(rows.map(stored)),
    insertUsers: async (rows) => stores.insertUsers(rows.map(stored)),
    insertTaps: async (rows) => stores.insertTaps(rows.map(stored)),
    insertConversions: async (rows) =>
      stores.insertConversions(rows.map(stored)),
    idAt,
    brokenPort: brokenAdapter,
    isStoreDownError: (error) =>
      error instanceof Error && error.message === BROKEN_CLAIM_STORE_MESSAGE,
  }));

  describe('the queries the adapter sends', () => {
    beforeEach(() => stores.clear());

    const member = idAt(1);
    const query = { search: '' };

    it('keeps the offer fields a claim copies in the order the service has always selected them', () => {
      expect(CLAIM_OFFER_FIELDS.join(' ')).toBe(
        'source offer_id offer_name offer_name_display',
      );
    });

    it('reads the offer of a claim with one lean findById and the four fields, and nothing else', async () => {
      await adapter().findClaimOffer(idAt(11));

      expect(stores.calls).toEqual([
        {
          model: 'Offer',
          method: 'findById',
          filter: { _id: oid(11) },
          select: 'source offer_id offer_name offer_name_display',
          lean: true,
        },
      ]);
    });

    it('looks for an open claim with one lean findOne of the member that reads only _id', async () => {
      await adapter().hasOpenClaimForOrder(member, 'ORD-1');

      expect(stores.calls).toEqual([
        {
          model: 'MissionOrder',
          method: 'findOne',
          filter: claimedOrderFilter(oid(1), 'ORD-1'),
          select: '_id',
          lean: true,
        },
      ]);
    });

    it('keeps the member fields a claim reads in the order the service has always selected them', () => {
      expect(CLAIM_MEMBER_FIELDS.join(' ')).toBe(
        'username name email mobile phone merged_into_user_id',
      );
    });

    it('reads the member of a claim with one lean findOne of the id as an ObjectId and the six fields, and nothing else', async () => {
      await adapter().findClaimMember(idAt(1));

      expect(stores.calls).toEqual([
        {
          model: 'User',
          method: 'findOne',
          filter: { _id: oid(1) },
          select: 'username name email mobile phone merged_into_user_id',
          lean: true,
        },
      ]);
    });

    it("reads the member's conversions that may hold the order with one lean find: the tracked-order filter, the guard's fields and the lookup limit", async () => {
      await adapter().findTrackedOrderCandidates(member, 'ORD-1');

      expect(stores.calls).toEqual([
        {
          model: 'Conversion',
          method: 'find',
          filter: trackedOrderFilter(oid(1), 'ORD-1'),
          select: TRACKED_ORDER_PROJECTION,
          limit: MISSING_ORDER_TRACKED_LOOKUP_LIMIT,
          lean: true,
        },
      ]);
      expect(MISSING_ORDER_TRACKED_LOOKUP_LIMIT).toBe(20);
    });

    it('reads the tap with one lean findOne, newest first, the snapshot fields and a half-second limit, as the helper always did', async () => {
      const purchaseDate = new Date('2026-11-05T00:00:00.000Z');

      await adapter().findClaimTapSnapshot({
        userId: member,
        partner: 'involve',
        providerOfferId: 501,
        purchaseDate,
      });

      expect(stores.calls).toEqual([
        {
          model: 'TrackingTap',
          method: 'findOne',
          filter: {
            user_id: oid(1),
            offer_id: 501,
            partner: 'involve',
            result: 'success',
            occurred_at: { $lt: new Date('2026-11-06T00:00:00.000Z') },
          },
          sort: { occurred_at: -1 },
          select: TAP_SNAPSHOT_SOURCE_FIELDS,
          maxTimeMS: 500,
          lean: true,
        },
      ]);
    });

    it.each([
      ['not a number', Number.NaN],
      ['positive infinity', Number.POSITIVE_INFINITY],
      ['negative infinity', Number.NEGATIVE_INFINITY],
    ])(
      'sends no tap read for a provider id of %s (#6398 Part 9a)',
      async (_name, providerOfferId) => {
        await adapter().findClaimTapSnapshot({
          userId: member,
          partner: 'involve',
          providerOfferId,
          purchaseDate: new Date('2026-11-05T00:00:00.000Z'),
        });

        expect(stores.calls).toEqual([]);
      },
    );

    it('rejects a member id that is not an id and sends no tap read first (#6398 Part 9a)', async () => {
      await expect(
        adapter().findClaimTapSnapshot({
          userId: 'not-an-object-id',
          partner: 'involve',
          providerOfferId: 501,
          purchaseDate: new Date('2026-11-05T00:00:00.000Z'),
        }),
      ).rejects.toThrow();

      expect(stores.calls).toEqual([]);
    });

    it('stores a claim with one constructor and one save, the ids built as ids and nothing read before it', async () => {
      await adapter().createMissingOrderClaim({
        user_id: member,
        offer_id: idAt(11),
        customer_snapshot: { name: null, email: null, phone: null },
        offer_snapshot: {
          source: 'involve',
          provider_offer_id: 501,
          name: 'S',
        },
        evidence_refs: [],
        order_id: 'ORD-1',
        purchase_date: new Date('2026-11-05T00:00:00.000Z'),
        remarks: '',
        order_amount: 10,
        currency: 'THB',
        status: 'pending',
        notes: [],
        schema_version: 2,
        dedupe_key: 'k',
        tap_id: idAt(300),
        tap_occurred_at: new Date('2026-11-04T00:00:00.000Z'),
        tap_partner: 'involve',
        tap_flow: 'shop_now',
      });

      expect(stores.calls).toHaveLength(1);
      expect(stores.calls[0]).toEqual({
        model: 'MissionOrder',
        method: 'save',
        document: expect.objectContaining({
          user_id: oid(1),
          offer_id: oid(11),
          tap_id: oid(300),
        }),
      });
    });

    it("reads a page with a lean find of the member's claims with the skip and the limit, no sort, then the offers and the members once each", async () => {
      stores.insertClaims([
        stored({
          _id: idAt(101),
          user_id: idAt(1),
          offer_id: idAt(11),
          order_id: 'A',
        }),
        stored({
          _id: idAt(102),
          user_id: idAt(1),
          offer_id: idAt(12),
          order_id: 'B',
        }),
      ]);

      await adapter().listClaims(member, query, { skip: 3, limit: 2 });

      expect(stores.calls).toEqual([
        {
          model: 'MissionOrder',
          method: 'find',
          filter: {
            $or: [
              { order_id: { $regex: '', $options: 'i' } },
              { orderId: { $regex: '', $options: 'i' } },
            ],
            user_id: oid(1),
          },
          skip: 3,
          limit: 2,
          lean: true,
        },
      ]);
      stores.calls.length = 0;
      await adapter().listClaims(member, query, { skip: 0, limit: 10 });
      expect(stores.calls.slice(1)).toEqual([
        {
          model: 'Offer',
          method: 'find',
          filter: { _id: { $in: [oid(11), oid(12)] } },
          select: 'offer_name',
          lean: true,
        },
        {
          model: 'User',
          method: 'find',
          filter: { _id: { $in: [oid(1)] } },
          select: 'name email',
          lean: true,
        },
      ]);
    });

    it('builds the filter the service always built: the escaped search, the status, the date range, the member last', async () => {
      await adapter().listClaims(
        member,
        {
          search: 'A.(',
          status: 'approved',
          purchasedFrom: new Date('2026-11-01T00:00:00.000Z'),
          purchasedTo: new Date('2026-11-09T00:00:00.000Z'),
        },
        { skip: 0, limit: 10 },
      );

      const filter = stores.calls[0].filter ?? {};
      expect(Object.keys(filter)).toEqual([
        '$or',
        'status',
        'purchase_date',
        'user_id',
      ]);
      expect(filter).toEqual({
        $or: [
          { order_id: { $regex: 'A\\.\\(', $options: 'i' } },
          { orderId: { $regex: 'A\\.\\(', $options: 'i' } },
        ],
        status: 'approved',
        purchase_date: {
          $gte: new Date('2026-11-01T00:00:00.000Z'),
          $lte: new Date('2026-11-09T00:00:00.000Z'),
        },
        user_id: oid(1),
      });
    });

    it('sends a lone bound as that bound only, and no status or date key when none is given', async () => {
      await adapter().listClaims(
        member,
        { search: '', purchasedTo: new Date('2026-11-09T00:00:00.000Z') },
        { skip: 0, limit: 10 },
      );
      await adapter().listClaims(member, query, { skip: 0, limit: 10 });

      expect(stores.calls[0].filter?.purchase_date).toEqual({
        $lte: new Date('2026-11-09T00:00:00.000Z'),
      });
      expect(Object.keys(stores.calls[1].filter ?? {})).toEqual([
        '$or',
        'user_id',
      ]);
    });

    it('sends each offer id once, in the order the claims come, an id and the same id as text apart and null kept', async () => {
      stores.insertOffers([stored({ _id: idAt(11), offer_name: 'A' })]);
      stores.insertClaims([
        stored({
          _id: idAt(101),
          user_id: idAt(1),
          offer_id: idAt(11),
          order_id: 'A',
        }),
        stored({
          _id: idAt(102),
          user_id: idAt(1),
          offer_id: idAt(11),
          order_id: 'B',
        }),
        { _id: oid(103), user_id: oid(1), offer_id: null, order_id: 'C' },
        // text for the same id: Mongoose casts it when the query is sent
        { _id: oid(104), user_id: oid(1), offer_id: idAt(11), order_id: 'D' },
        { _id: oid(105), user_id: oid(1), order_id: 'E' },
      ]);

      await adapter().listClaims(member, query, { skip: 0, limit: 10 });

      expect(stores.calls[1].filter).toEqual({
        _id: { $in: [oid(11), null, idAt(11)] },
      });
    });

    it('reads no offer when every claim on the page stores null or no offer id, and no member for an empty page', async () => {
      stores.insertClaims([
        { _id: oid(103), user_id: oid(1), offer_id: null, order_id: 'C' },
      ]);

      await adapter().listClaims(member, query, { skip: 0, limit: 10 });
      const afterOnlyNull = stores.calls.map((call) => call.model);
      stores.calls.length = 0;
      await adapter().listClaims(idAt(7), query, { skip: 0, limit: 10 });

      expect(afterOnlyNull).toEqual(['MissionOrder', 'User']);
      expect(stores.calls.map((call) => call.model)).toEqual(['MissionOrder']);
    });

    describe("offer ids stored as populate meets them (the claim's id paths are Mixed)", () => {
      const claimRow = (n: number, offer: unknown) => ({
        _id: oid(100 + n),
        user_id: oid(1),
        offer_id: offer,
        order_id: `ORD-${n}`,
      });

      it('names each element of a stored array, each id once with the ids beside it, and joins the first element', async () => {
        stores.insertOffers([
          stored({ _id: idAt(11), offer_name: 'Eleven' }),
          stored({ _id: idAt(12), offer_name: 'Twelve' }),
        ]);
        stores.insertClaims([
          claimRow(1, [oid(11), oid(12)]),
          claimRow(2, oid(12)),
          claimRow(3, [[oid(13)], oid(11)]),
        ]);

        const rows = await adapter().listClaims(member, query, {
          skip: 0,
          limit: 10,
        });

        expect(stores.calls[1].filter).toEqual({
          _id: { $in: [oid(11), oid(12), oid(13)] },
        });
        expect(
          rows.map((row) => row.offer_id as { offer_name?: string } | null),
        ).toEqual([
          { _id: idAt(11), offer_name: 'Eleven' },
          { _id: idAt(12), offer_name: 'Twelve' },
          null,
        ]);
      });

      it('leaves an empty array as it is and names no id for it', async () => {
        stores.insertClaims([claimRow(1, [])]);

        const rows = await adapter().listClaims(member, query, {
          skip: 0,
          limit: 10,
        });

        expect(stores.calls.map((call) => call.model)).toEqual([
          'MissionOrder',
          'User',
        ]);
        expect(rows[0].offer_id).toEqual([]);
      });

      it('names the _id of an object that holds one, and joins the offer it names', async () => {
        stores.insertOffers([stored({ _id: idAt(11), offer_name: 'Eleven' })]);
        stores.insertClaims([
          claimRow(1, { _id: oid(11) }),
          claimRow(2, oid(11)),
        ]);

        const rows = await adapter().listClaims(member, query, {
          skip: 0,
          limit: 10,
        });

        expect(stores.calls[1].filter).toEqual({ _id: { $in: [oid(11)] } });
        expect(rows.map((row) => row.offer_id)).toEqual([
          { _id: idAt(11), offer_name: 'Eleven' },
          { _id: idAt(11), offer_name: 'Eleven' },
        ]);
      });

      it('never makes objects unique: two objects that hold no _id are two entries', async () => {
        stores.insertClaims([claimRow(1, { a: 1 }), claimRow(2, { a: 1 })]);

        await adapter().listClaims(member, query, { skip: 0, limit: 10 });

        expect(stores.calls[1].filter).toEqual({
          _id: { $in: [{ a: 1 }, { a: 1 }] },
        });
      });

      it('flattens nested arrays all the way down', async () => {
        stores.insertClaims([claimRow(1, [[[oid(14)]], oid(11)])]);

        await adapter()
          .listClaims(member, query, { skip: 0, limit: 10 })
          .catch(() => undefined);

        expect(stores.calls[1].filter).toStrictEqual({
          _id: { $in: [oid(14), oid(11)] },
        });
      });

      it('names no id for an element of a stored array that is undefined', async () => {
        stores.insertClaims([claimRow(1, [oid(11), undefined])]);

        await adapter()
          .listClaims(member, query, { skip: 0, limit: 10 })
          .catch(() => undefined);

        expect(stores.calls[1].filter).toStrictEqual({
          _id: { $in: [oid(11)] },
        });
      });

      it('does not take an object whose _id is null for an id holder: the object itself is named', async () => {
        stores.insertClaims([claimRow(1, { _id: null })]);

        await adapter()
          .listClaims(member, query, { skip: 0, limit: 10 })
          .catch(() => undefined);

        expect(stores.calls[1].filter).toStrictEqual({
          _id: { $in: [{ _id: null }] },
        });
      });

      it('joins an id stored as upper-case text to nothing, as populate did: the join reads the id as it is stored', async () => {
        stores.insertOffers([stored({ _id: idAt(11), offer_name: 'Eleven' })]);
        stores.insertClaims([claimRow(1, idAt(11).toUpperCase())]);

        const rows = await adapter().listClaims(member, query, {
          skip: 0,
          limit: 10,
        });

        expect(stores.calls[1].model).toBe('Offer');
        expect(rows[0].offer_id).toBeNull();
      });

      it('makes text and numbers unique by value: 7 and "7" stay apart, null once', async () => {
        stores.insertClaims([
          claimRow(1, 7),
          claimRow(2, '7'),
          claimRow(3, null),
          claimRow(4, null),
          claimRow(5, 7),
          claimRow(6, '7'),
        ]);

        await adapter()
          .listClaims(member, query, { skip: 0, limit: 10 })
          .catch(() => undefined);

        expect(stores.calls[1].filter).toEqual({
          _id: { $in: [7, '7', null] },
        });
      });
    });

    it('looks for the open claim with this exact filter, in this key order', async () => {
      await adapter().hasOpenClaimForOrder(member, 'ORD-1');

      const filter = stores.calls[0].filter ?? {};
      expect(Object.keys(filter)).toEqual(['user_id', 'status', '$or']);
      expect(filter).toEqual({
        user_id: oid(1),
        status: { $ne: 'rejected' },
        $or: [
          { order_id: { $regex: '^\\s*ORD-1\\s*$', $options: 'i' } },
          { orderId: { $regex: '^\\s*ORD-1\\s*$', $options: 'i' } },
        ],
      });
    });

    it('sends exactly the ids the page names, no undefined among them', async () => {
      stores.insertOffers([stored({ _id: idAt(11), offer_name: 'A' })]);
      stores.insertClaims([
        { _id: oid(101), user_id: oid(1), offer_id: oid(11), order_id: 'A' },
        { _id: oid(105), user_id: oid(1), order_id: 'E' },
      ]);

      await adapter().listClaims(member, query, { skip: 0, limit: 10 });

      expect(stores.calls[1].filter).toStrictEqual({
        _id: { $in: [oid(11)] },
      });
    });

    it('fails the whole page when only the members lookup fails', async () => {
      stores.insertClaims([
        { _id: oid(101), user_id: oid(1), offer_id: oid(11), order_id: 'A' },
      ]);
      const onlyMembersDown = new MongoMissingOrderClaimAdapter(
        stores.missionOrderModel as never,
        stores.offerModel as never,
        brokenClaimStores().userModel as never,
        stores.trackingTapModel as never,
        stores.conversionModel as never,
      );

      await expect(
        onlyMembersDown.listClaims(member, query, { skip: 0, limit: 10 }),
      ).rejects.toThrow(BROKEN_CLAIM_STORE_MESSAGE);
    });

    it('counts with one countDocuments on the same filter', async () => {
      await adapter().countClaims(member, { search: 'x', status: 'pending' });

      expect(stores.calls).toEqual([
        {
          model: 'MissionOrder',
          method: 'countDocuments',
          filter: {
            $or: [
              { order_id: { $regex: 'x', $options: 'i' } },
              { orderId: { $regex: 'x', $options: 'i' } },
            ],
            status: 'pending',
            user_id: oid(1),
          },
        },
      ]);
    });

    it('starts both lookups of a page whichever one fails: the members are read though the offers fail', async () => {
      stores.insertClaims([
        {
          _id: oid(104),
          user_id: oid(1),
          offer_id: 'not-an-id',
          order_id: 'D',
        },
      ]);

      await expect(
        adapter().listClaims(member, query, { skip: 0, limit: 10 }),
      ).rejects.toThrow('Cast to ObjectId failed');

      expect(stores.calls.map((call) => call.model)).toEqual([
        'MissionOrder',
        'Offer',
        'User',
      ]);
    });
  });

  describe('where a model throws while its query is built', () => {
    // A recorded step spies a model so that it throws when the query is built,
    // not when it is awaited. The reads that sit in a Promise.all with another
    // read must throw at the call as the service's own call did, or the read
    // beside them starts when it never did.
    const throwing = () => {
      throw new Error('built and thrown');
    };
    const portOver = (models: Record<string, unknown>) =>
      new MongoMissingOrderClaimAdapter(
        (models.missionOrderModel ?? {}) as never,
        (models.offerModel ?? {}) as never,
        (models.userModel ?? {}) as never,
        (models.trackingTapModel ?? {}) as never,
        (models.conversionModel ?? {}) as never,
      );

    /**
     * Calls a port method the way the service does and says whether it threw at
     * the call. A method made `async` would hand back a rejected promise
     * instead; it is marked handled here so that it fails the assertion and does
     * not take the worker down.
     */
    const throwsAtTheCall = (call: () => Promise<unknown>) => {
      try {
        void call().catch(() => undefined);
        return false;
      } catch (error) {
        return (error as Error).message === 'built and thrown';
      }
    };

    it('throws at the call, not as a rejection, from the offer read', () => {
      const port = portOver({ offerModel: { findById: throwing } });

      expect(throwsAtTheCall(() => port.findClaimOffer(idAt(11)))).toBe(true);
    });

    it('throws at the call, not as a rejection, from the open claim read', () => {
      const port = portOver({ missionOrderModel: { findOne: throwing } });

      expect(
        throwsAtTheCall(() => port.hasOpenClaimForOrder(idAt(1), 'ORD-1')),
      ).toBe(true);
    });

    it('throws at the call, not as a rejection, from the member read (#6463 Part 18)', () => {
      const port = portOver({ userModel: { findOne: throwing } });

      expect(throwsAtTheCall(() => port.findClaimMember(idAt(1)))).toBe(true);
    });

    it('throws at the call, not as a rejection, from the conversion read (#6463 Part 18)', () => {
      const port = portOver({ conversionModel: { find: throwing } });

      expect(
        throwsAtTheCall(() =>
          port.findTrackedOrderCandidates(idAt(1), 'ORD-1'),
        ),
      ).toBe(true);
    });

    it('throws at the call for a member id that is not an id, before either read is built', () => {
      const built: string[] = [];
      const port = portOver({
        userModel: {
          findOne: () => {
            built.push('User');
            return {};
          },
        },
        conversionModel: {
          find: () => {
            built.push('Conversion');
            return {};
          },
        },
      });

      expect(() => port.findClaimMember('not-an-object-id')).toThrow();
      expect(() =>
        port.findTrackedOrderCandidates('not-an-object-id', 'ORD-1'),
      ).toThrow();
      expect(built).toEqual([]);
    });

    it('answers undefined, as the helper always did, when the tap model throws while its query is built', async () => {
      const port = portOver({ trackingTapModel: { findOne: throwing } });

      await expect(
        port.findClaimTapSnapshot({
          userId: idAt(1),
          partner: 'involve',
          providerOfferId: 501,
          purchaseDate: new Date('2026-11-05T00:00:00.000Z'),
        }),
      ).resolves.toBeUndefined();
    });
  });

  describe('the member read and the conversion read are sent when their answer is first asked for (#6463 Part 18)', () => {
    // The service builds each of them before a read that is sent at its call,
    // and hands both to one Promise.all. Sent at the call, the member read or
    // the conversion read would reach the store before the read beside it,
    // which main's own queries never did, and the recorded command logs hold
    // that order. One `setImmediate` turn passes before "nothing sent" is
    // read, so a read sent a microtask after the call is seen too.
    beforeEach(() => stores.clear());
    const turn = () =>
      new Promise<void>((resolve) => {
        setImmediate(resolve);
      });
    type Port = ReturnType<typeof adapter>;

    it.each<[string, (port: Port) => Promise<unknown>, string]>([
      ['the member read', (port) => port.findClaimMember(idAt(1)), 'User'],
      [
        'the conversion read',
        (port) => port.findTrackedOrderCandidates(idAt(1), 'ORD-1'),
        'Conversion',
      ],
    ])(
      '%s is built at the call, sent when first asked for, and sent once however often it is asked for',
      async (_name, read, model) => {
        const answer = read(adapter());
        await turn();

        expect(stores.calls.map((call) => call.model)).toEqual([model]);
        expect(stores.started).toEqual([]);

        await answer;
        await answer;
        expect(stores.started.map((call) => call.model)).toEqual([model]);
      },
    );

    it('sends the offer read before the member read built ahead of it, when one Promise.all takes both', async () => {
      const port = adapter();
      const memberRead = port.findClaimMember(idAt(1));

      await Promise.all([port.findClaimOffer(idAt(11)), memberRead]);

      expect(stores.started.map((call) => call.model)).toEqual([
        'Offer',
        'User',
      ]);
    });

    it('sends the open claim read before the conversion read listed ahead of it, when one Promise.all takes both', async () => {
      const port = adapter();

      await Promise.all([
        port.findTrackedOrderCandidates(idAt(1), 'ORD-1'),
        port.hasOpenClaimForOrder(idAt(1), 'ORD-1'),
      ]);

      expect(stores.started.map((call) => call.model)).toEqual([
        'MissionOrder',
        'Conversion',
      ]);
    });

    it('answers the rows as plain rows with hex ids, and the store failure as it is', async () => {
      stores.insertUsers([
        { _id: oid(1), username: 'm', merged_into_user_id: oid(3) },
      ]);
      stores.insertConversions([
        { _id: oid(401), user_id: oid(1), adv_sub2: 'ORD-1' },
      ]);

      await expect(adapter().findClaimMember(idAt(1))).resolves.toEqual({
        _id: idAt(1),
        username: 'm',
        merged_into_user_id: idAt(3),
      });
      await expect(
        adapter().findTrackedOrderCandidates(idAt(1), 'ORD-1'),
      ).resolves.toEqual([{ _id: idAt(401), adv_sub2: 'ORD-1' }]);
      await expect(brokenAdapter().findClaimMember(idAt(1))).rejects.toThrow(
        BROKEN_CLAIM_STORE_MESSAGE,
      );
      await expect(
        brokenAdapter().findTrackedOrderCandidates(idAt(1), 'ORD-1'),
      ).rejects.toThrow(BROKEN_CLAIM_STORE_MESSAGE);
    });
  });

  describe('logging', () => {
    it('logs nothing, on success or on a store failure: no Nest level, no console and no stream', async () => {
      const capture = captureEveryLog();
      try {
        for (const port of [adapter(), brokenAdapter()]) {
          const attempts = [
            () => port.findClaimOffer(idAt(11)),
            () => port.findClaimMember(idAt(1)),
            () => port.findTrackedOrderCandidates(idAt(1), 'ORD-1'),
            () =>
              port.findClaimTapSnapshot({
                userId: idAt(1),
                partner: 'involve',
                providerOfferId: 501,
                purchaseDate: new Date('2026-11-05T00:00:00.000Z'),
              }),
            () => port.hasOpenClaimForOrder(idAt(1), 'ORD-1'),
            () =>
              port.listClaims(idAt(1), { search: '' }, { skip: 0, limit: 10 }),
            () => port.countClaims(idAt(1), { search: '' }),
            () => port.createMissingOrderClaim(NEW_CLAIM),
            () => port.createMissingOrderClaim(NEW_CLAIM),
          ];
          for (const attempt of attempts) {
            await Promise.resolve(attempt()).catch(() => undefined);
          }
        }
      } finally {
        capture.restore();
      }

      expect(capture.calls).toEqual([]);
      expect(capture.writes).toEqual([]);
    });
  });
});
