import { Types } from 'mongoose';

import { captureEveryLog } from 'src/test-support/capture-every-log';

import { MongoInvolveClickWriteAdapter } from './involve-click-write.mongo.adapter';
import type {
  ManualActivationReceipt,
  TrackingRelink,
} from './involve-click-write.port';

/**
 * #6465 Part 6: the commands `MongoInvolveClickWriteAdapter` sends, pinned
 * without a database. CI runs this file. The contract
 * (`involve-click-write.port.contract.*`) pins what each write does to the
 * rows; this file pins what it sends, which no row can show: the order of a
 * filter's keys, an option that changes nothing on a small fixture, a read
 * as a document against a read as plain rows.
 *
 * Each expected call is written out here, not built from the shared helpers
 * the adapter spreads, so a helper that changes fails here too. They are the
 * calls `InvolveService` sent before the move; the recorded steps of
 * `involve-click-write.recorded.mongo.spec.ts` hold the same commands as the
 * driver received them.
 */

const MEMBER = '0fa100000000000000000001';
const CARD = '0fb100000000000000000001';
const LINK = '0fd200000000000000000001';
const HASH = 'a'.repeat(64);
const NOW = new Date('2026-11-19T05:00:00.000Z');
const ACTOR = {
  type: 'system' as const,
  id: 'mint-circuit:involve',
  label: 'Involve mint circuit',
};
const READ = {
  source: 'involve',
  userId: MEMBER,
  offerId: 7001,
  merchantId: 8001,
  destinationHash: HASH,
};

/** The five fields of an exact link, as the service sent them. */
const EXACT_FILTER = {
  source: 'involve',
  user_id: new Types.ObjectId(MEMBER),
  offer_id: 7001,
  merchant_id: 8001,
  destination_hash: HASH,
};

/** The catalogue's liveness rule, as the service spread it. */
const LIVE_FILTER = {
  disabled: { $ne: true },
  status: { $nin: ['pending_review', 'rejected'] },
  partner_availability: { $ne: 'unavailable' },
  cashback_allowed: { $ne: false },
};

/** What a hide sets: the unavailable sync patch, then the hide's own fields. */
const hideSet = (wasLive: boolean) => ({
  partner_availability: 'unavailable',
  partner_last_synced_at: NOW,
  partner_last_sync_state: 'succeeded',
  partner_last_sync_error: null,
  partner_hidden_reason: 'mint_failures',
  partner_hidden_at: NOW,
  partner_hidden_by_type: 'system',
  partner_hidden_by_id: 'mint-circuit:involve',
  partner_hidden_by_label: 'Involve mint circuit',
  partner_hidden_was_live: wasLive,
});

type Call = unknown[];

/**
 * A model that remembers every call and answers `result`, or rejects with
 * `failure`. A query can be awaited as it is or through `lean`, and both are
 * remembered, so a read that changes from one to the other fails.
 */
function model(result: unknown, failure?: unknown) {
  const calls: Call[] = [];
  const settle = () =>
    failure === undefined ? Promise.resolve(result) : Promise.reject(failure);
  const query = (name: string) =>
    jest.fn((...args: unknown[]) => {
      calls.push([name, ...args]);
      return {
        lean: () => {
          calls.push(['lean']);
          return settle();
        },
        then: (
          onFulfilled?: ((value: unknown) => unknown) | null,
          onRejected?: ((reason: unknown) => unknown) | null,
        ) => {
          calls.push(['awaited']);
          return settle().then(onFulfilled, onRejected);
        },
      };
    });
  const insertOne = jest.fn((...args: unknown[]) => {
    calls.push(['insertOne', ...args]);
    return settle();
  });
  return {
    calls,
    findOne: query('findOne'),
    findOneAndUpdate: query('findOneAndUpdate'),
    updateOne: query('updateOne'),
    create: jest.fn((...args: unknown[]) => {
      calls.push(['create', ...args]);
      return settle();
    }),
    db: {
      collection: jest.fn((name: string) => {
        calls.push(['db.collection', name]);
        return { insertOne };
      }),
    },
  };
}

const adapterOf = (models: {
  offer?: unknown;
  deeplink?: unknown;
  user?: unknown;
}) =>
  new MongoInvolveClickWriteAdapter(
    (models.offer ?? {}) as never,
    (models.deeplink ?? {}) as never,
    (models.user ?? {}) as never,
  );

/**
 * What the model was sent, compared two ways: by value and type
 * (`toStrictEqual`: an `ObjectId` is not its hex, a `Date` is not its text),
 * and by the text of the calls, which keeps the order of every key.
 */
function expectSent(actual: unknown[][], expected: unknown[][]): void {
  expect(actual).toStrictEqual(expected);
  expect(JSON.stringify(actual)).toBe(JSON.stringify(expected));
}

const receipt = (): ManualActivationReceipt => ({
  id: '0fc100000000000000000001',
  user_id: MEMBER,
  merchant_id: '9001',
  offer_id: 9001,
  network_merchant_id: 9101,
  provider_offer_id: 7001,
  provider_merchant_id: 8001,
  catalog_offer_id: 9001,
  catalog_offer_source: 'manual',
  catalog_max_cap: 500,
  catalog_currency: 'THB',
  catalog_policy_version: 1_793_509_200_000,
  tracking_days: 30,
  confirm_days: 60,
  retention_days: 90,
  source: 'shop_detail_manual',
  deeplink: 'https://invol.co/manual-9001',
  expires_at: new Date('2027-02-17T05:00:00.000Z'),
  createdAt: NOW,
  updatedAt: NOW,
});

const relink = (): TrackingRelink => ({
  tracking_link: 'https://invol.co/relinked-7501',
  provider_offer_id: 7501,
  provider_merchant_id: 8501,
  partner_last_sync_state: 'succeeded',
  partner_last_sync_error: null,
  partner_last_synced_at: NOW,
});

describe('MongoInvolveClickWriteAdapter commands (#6465 Part 6)', () => {
  describe('findMemberIdByEmail', () => {
    it('sends findOne with the email alone, no projection, and reads a document', async () => {
      const user = model({ _id: new Types.ObjectId(MEMBER) });

      const found = await adapterOf({ user }).findMemberIdByEmail(
        'member@example.test',
      );

      expectSent(user.calls, [
        ['findOne', { email: 'member@example.test' }],
        ['awaited'],
      ]);
      expect(found).toBe(MEMBER);
    });

    it('answers null for no member, and the id as text for a member', async () => {
      await expect(
        adapterOf({ user: model(null) }).findMemberIdByEmail('a@example.test'),
      ).resolves.toBeNull();
      const found = await adapterOf({
        user: model({ _id: new Types.ObjectId(MEMBER) }),
      }).findMemberIdByEmail('a@example.test');
      expect(typeof found).toBe('string');
    });
  });

  describe('createDestinationLink', () => {
    const link = {
      offerId: 7001,
      merchantId: 8001,
      userId: MEMBER,
      deeplink: 'https://invol.co/minted-7001',
      source: 'involve',
      destinationUrl: 'https://shop.example.test/p/1',
      destinationHash: HASH,
      clickedAt: NOW,
    };

    it('sends create with the eight fields in this order, the member as an ObjectId and the one tap time', async () => {
      const deeplink = model({ _id: 'stored' });

      await adapterOf({ deeplink }).createDestinationLink(link);

      expectSent(deeplink.calls, [
        [
          'create',
          {
            offer_id: 7001,
            merchant_id: 8001,
            user_id: new Types.ObjectId(MEMBER),
            deeplink: 'https://invol.co/minted-7001',
            source: 'involve',
            destination_url: 'https://shop.example.test/p/1',
            destination_hash: HASH,
            click_date: [NOW],
          },
        ],
      ]);
    });

    it('answers created with the document as toObject() gives it, its ids as hex', async () => {
      const stored = {
        toObject: () => ({
          offer_id: 7001,
          user_id: new Types.ObjectId(MEMBER),
          click_date: [NOW],
          _id: new Types.ObjectId(LINK),
          __v: 0,
        }),
      };

      const answer = await adapterOf({
        deeplink: model(stored),
      }).createDestinationLink(link);

      expect(answer).toStrictEqual({
        outcome: 'created',
        row: {
          offer_id: 7001,
          user_id: MEMBER,
          click_date: [NOW],
          _id: LINK,
          __v: 0,
        },
      });
    });

    it('answers duplicate for the duplicate-key code 11000, and for nothing else', async () => {
      const refused = Object.assign(new Error('E11000 duplicate key'), {
        code: 11000,
      });

      await expect(
        adapterOf({
          deeplink: model(undefined, refused),
        }).createDestinationLink(link),
      ).resolves.toStrictEqual({ outcome: 'duplicate' });
    });

    it.each([
      ['the older duplicate code 11001', { code: 11001 }],
      ['a validation refusal, code 121', { code: 121 }],
      ['the code as text', { code: '11000' }],
      [
        'a duplicate inside a list of write errors',
        { writeErrors: [{ code: 11000 }] },
      ],
      ['an error with no code', {}],
    ])(
      'rethrows %s unchanged, as the service read only code 11000 as a duplicate',
      async (_label, fields) => {
        const failure = Object.assign(new Error('store refused'), fields);

        await expect(
          adapterOf({
            deeplink: model(undefined, failure),
          }).createDestinationLink(link),
        ).rejects.toBe(failure);
      },
    );

    it('rethrows a rejection that is not an object unchanged', async () => {
      await expect(
        adapterOf({
          deeplink: model(undefined, 'down'),
        }).createDestinationLink(link),
      ).rejects.toBe('down');
    });
  });

  describe('recordXtraClick', () => {
    it('sends updateOne with the four-field filter, a $setOnInsert of those and the link, a $push of the tap time, and upsert', async () => {
      const deeplink = model({ matchedCount: 0 });

      await adapterOf({ deeplink }).recordXtraClick({
        userId: MEMBER,
        offerId: 7001,
        merchantId: 8001,
        deeplink: 'https://invol.co/xtra-3001',
        clickedAt: NOW,
      });

      expectSent(deeplink.calls, [
        [
          'updateOne',
          {
            source: 'involve_xtra_click',
            user_id: new Types.ObjectId(MEMBER),
            offer_id: 7001,
            merchant_id: 8001,
          },
          {
            $setOnInsert: {
              source: 'involve_xtra_click',
              user_id: new Types.ObjectId(MEMBER),
              offer_id: 7001,
              merchant_id: 8001,
              deeplink: 'https://invol.co/xtra-3001',
            },
            $push: { click_date: NOW },
          },
          { upsert: true },
        ],
        ['awaited'],
      ]);
    });
  });

  describe('insertManualActivationReceipt', () => {
    it('sends insertOne through the driver on the activation events, with _id as an ObjectId and the twenty fields in this order', async () => {
      const deeplink = model({ acknowledged: true });

      await adapterOf({ deeplink }).insertManualActivationReceipt(receipt());

      expectSent(deeplink.calls, [
        ['db.collection', 'gogosense_activation_events'],
        [
          'insertOne',
          {
            _id: new Types.ObjectId('0fc100000000000000000001'),
            user_id: MEMBER,
            merchant_id: '9001',
            offer_id: 9001,
            network_merchant_id: 9101,
            provider_offer_id: 7001,
            provider_merchant_id: 8001,
            catalog_offer_id: 9001,
            catalog_offer_source: 'manual',
            catalog_max_cap: 500,
            catalog_currency: 'THB',
            catalog_policy_version: 1_793_509_200_000,
            tracking_days: 30,
            confirm_days: 60,
            retention_days: 90,
            source: 'shop_detail_manual',
            deeplink: 'https://invol.co/manual-9001',
            expires_at: new Date('2027-02-17T05:00:00.000Z'),
            createdAt: NOW,
            updatedAt: NOW,
          },
        ],
      ]);
    });
  });

  describe('touchExactDestination', () => {
    it('sends findOneAndUpdate with the five-field filter in this key order, a $push of the tap time and returnDocument after, and reads a document', async () => {
      const deeplink = model(null);

      await adapterOf({ deeplink }).touchExactDestination(READ, NOW);

      expectSent(deeplink.calls, [
        [
          'findOneAndUpdate',
          EXACT_FILTER,
          { $push: { click_date: NOW } },
          { returnDocument: 'after' },
        ],
        ['awaited'],
      ]);
    });

    it('answers the document as toObject() gives it with its ids as hex, and null for no row', async () => {
      const stored = {
        toObject: () => ({
          _id: new Types.ObjectId(LINK),
          user_id: new Types.ObjectId(MEMBER),
          click_date: [NOW],
        }),
      };

      await expect(
        adapterOf({ deeplink: model(stored) }).touchExactDestination(READ, NOW),
      ).resolves.toStrictEqual({
        _id: LINK,
        user_id: MEMBER,
        click_date: [NOW],
      });
      await expect(
        adapterOf({ deeplink: model(null) }).touchExactDestination(READ, NOW),
      ).resolves.toBeNull();
    });
  });

  describe('appendExactTap', () => {
    it('sends updateOne with the five-field filter in this key order and a $push of the tap time, and no option', async () => {
      const deeplink = model({ matchedCount: 1 });

      await adapterOf({ deeplink }).appendExactTap(READ, NOW);

      expectSent(deeplink.calls, [
        ['updateOne', EXACT_FILTER, { $push: { click_date: NOW } }],
        ['awaited'],
      ]);
    });
  });

  describe('appendLegacyTap', () => {
    it('sends updateOne with the id as the text it was given and destination_hash absent, in this key order, and a $push of the tap time', async () => {
      const deeplink = model({ matchedCount: 1 });

      await adapterOf({ deeplink }).appendLegacyTap(LINK, NOW);

      expectSent(deeplink.calls, [
        [
          'updateOne',
          { _id: LINK, destination_hash: { $exists: false } },
          { $push: { click_date: NOW } },
        ],
        ['awaited'],
      ]);
    });
  });

  describe('saveTrackingRelink', () => {
    it('sends updateOne with _id as an ObjectId alone and a $set of the six repair fields in this order', async () => {
      const offer = model({ matchedCount: 1 });

      await adapterOf({ offer }).saveTrackingRelink(CARD, relink());

      expectSent(offer.calls, [
        [
          'updateOne',
          { _id: new Types.ObjectId(CARD) },
          {
            $set: {
              tracking_link: 'https://invol.co/relinked-7501',
              provider_offer_id: 7501,
              provider_merchant_id: 8501,
              partner_last_sync_state: 'succeeded',
              partner_last_sync_error: null,
              partner_last_synced_at: NOW,
            },
          },
        ],
        ['awaited'],
      ]);
    });

    it('leaves out availability and any other field it is handed', async () => {
      const offer = model({ matchedCount: 1 });

      await adapterOf({ offer }).saveTrackingRelink(CARD, {
        ...relink(),
        partner_availability: 'available',
        disabled: false,
      } as TrackingRelink);

      const [, , update] = offer.calls[0] as [
        string,
        unknown,
        { $set: object },
      ];
      expect(Object.keys(update.$set)).toEqual([
        'tracking_link',
        'provider_offer_id',
        'provider_merchant_id',
        'partner_last_sync_state',
        'partner_last_sync_error',
        'partner_last_synced_at',
      ]);
    });
  });

  describe('countBrandMintFailure', () => {
    it('sends findOneAndUpdate with _id alone, the $inc before the $set of the two circuit dates, returnDocument after and the five-field projection, and reads plain rows', async () => {
      const offer = model(null);

      await adapterOf({ offer }).countBrandMintFailure(CARD, NOW);

      expectSent(offer.calls, [
        [
          'findOneAndUpdate',
          { _id: new Types.ObjectId(CARD) },
          {
            $inc: { consecutive_mint_failures: 1 },
            $set: {
              mint_circuit_last_failure_at: NOW,
              mint_circuit_updated_at: NOW,
            },
          },
          {
            returnDocument: 'after',
            projection:
              'consecutive_mint_failures tracking_liveness_skip_auto_hide offer_id offer_name offer_name_display',
          },
        ],
        ['lean'],
      ]);
    });

    it('answers the five fields the circuit reads and leaves out the id and any other field', async () => {
      const offer = model({
        _id: new Types.ObjectId(CARD),
        consecutive_mint_failures: 10,
        tracking_liveness_skip_auto_hide: false,
        offer_id: 7001,
        offer_name: 'Shop',
        offer_name_display: 'Shop Display',
        partner_availability: 'available',
      });

      const counted = await adapterOf({ offer }).countBrandMintFailure(
        CARD,
        NOW,
      );

      expect(counted).toStrictEqual({
        consecutive_mint_failures: 10,
        tracking_liveness_skip_auto_hide: false,
        offer_id: 7001,
        offer_name: 'Shop',
        offer_name_display: 'Shop Display',
      });
    });
  });

  describe('the three hides and the reset', () => {
    it('hideLiveBrandAfterMintFailures sends updateOne with _id, the pin and the liveness rule in this key order, and the hide marked as live', async () => {
      const offer = model({ matchedCount: 1 });

      const matched = await adapterOf({ offer }).hideLiveBrandAfterMintFailures(
        CARD,
        { now: NOW, actor: ACTOR },
      );

      expectSent(offer.calls, [
        [
          'updateOne',
          {
            _id: new Types.ObjectId(CARD),
            tracking_liveness_skip_auto_hide: { $ne: true },
            ...LIVE_FILTER,
          },
          { $set: hideSet(true) },
        ],
        ['awaited'],
      ]);
      expect(matched).toBe(true);
    });

    it('hideListedBrandAfterMintFailures sends updateOne with _id, the pin and not-unavailable in this key order, and the hide marked as not live', async () => {
      const offer = model({ matchedCount: 1 });

      const matched = await adapterOf({
        offer,
      }).hideListedBrandAfterMintFailures(CARD, { now: NOW, actor: ACTOR });

      expectSent(offer.calls, [
        [
          'updateOne',
          {
            _id: new Types.ObjectId(CARD),
            tracking_liveness_skip_auto_hide: { $ne: true },
            partner_availability: { $ne: 'unavailable' },
          },
          { $set: hideSet(false) },
        ],
        ['awaited'],
      ]);
      expect(matched).toBe(true);
    });

    it.each([
      ['hideLiveBrandAfterMintFailures'],
      ['hideListedBrandAfterMintFailures'],
    ] as const)('%s answers false when no row matched', async (method) => {
      const offer = model({ matchedCount: 0, modifiedCount: 0 });

      await expect(
        adapterOf({ offer })[method](CARD, { now: NOW, actor: ACTOR }),
      ).resolves.toBe(false);
    });

    it('markBrandUnavailableAfterMintFailures sends updateOne with _id and the pin, and the unavailable sync patch alone', async () => {
      const offer = model({ matchedCount: 1 });

      await adapterOf({ offer }).markBrandUnavailableAfterMintFailures(
        CARD,
        NOW,
      );

      expectSent(offer.calls, [
        [
          'updateOne',
          {
            _id: new Types.ObjectId(CARD),
            tracking_liveness_skip_auto_hide: { $ne: true },
          },
          {
            $set: {
              partner_availability: 'unavailable',
              partner_last_synced_at: NOW,
              partner_last_sync_state: 'succeeded',
              partner_last_sync_error: null,
            },
          },
        ],
        ['awaited'],
      ]);
    });

    it('closeBrandMintCircuit sends updateOne with _id alone and the zero count, the cleared failure date and the circuit date, in this order', async () => {
      const offer = model({ matchedCount: 1 });

      await adapterOf({ offer }).closeBrandMintCircuit(CARD, NOW);

      expectSent(offer.calls, [
        [
          'updateOne',
          { _id: new Types.ObjectId(CARD) },
          {
            $set: {
              consecutive_mint_failures: 0,
              mint_circuit_last_failure_at: null,
              mint_circuit_updated_at: NOW,
            },
          },
        ],
        ['awaited'],
      ]);
    });
  });

  describe('a store failure', () => {
    const failure = new Error('database unavailable');
    const calls: Array<
      [string, (adapter: MongoInvolveClickWriteAdapter) => Promise<unknown>]
    > = [
      ['findMemberIdByEmail', (a) => a.findMemberIdByEmail('m@example.test')],
      [
        'recordXtraClick',
        (a) =>
          a.recordXtraClick({
            userId: MEMBER,
            offerId: 7001,
            merchantId: 8001,
            deeplink: 'https://invol.co/xtra-3001',
            clickedAt: NOW,
          }),
      ],
      [
        'insertManualActivationReceipt',
        (a) => a.insertManualActivationReceipt(receipt()),
      ],
      ['touchExactDestination', (a) => a.touchExactDestination(READ, NOW)],
      ['appendExactTap', (a) => a.appendExactTap(READ, NOW)],
      ['appendLegacyTap', (a) => a.appendLegacyTap(LINK, NOW)],
      ['saveTrackingRelink', (a) => a.saveTrackingRelink(CARD, relink())],
      ['countBrandMintFailure', (a) => a.countBrandMintFailure(CARD, NOW)],
      [
        'hideLiveBrandAfterMintFailures',
        (a) =>
          a.hideLiveBrandAfterMintFailures(CARD, { now: NOW, actor: ACTOR }),
      ],
      [
        'hideListedBrandAfterMintFailures',
        (a) =>
          a.hideListedBrandAfterMintFailures(CARD, { now: NOW, actor: ACTOR }),
      ],
      [
        'markBrandUnavailableAfterMintFailures',
        (a) => a.markBrandUnavailableAfterMintFailures(CARD, NOW),
      ],
      ['closeBrandMintCircuit', (a) => a.closeBrandMintCircuit(CARD, NOW)],
    ];

    it.each(calls)(
      '%s rethrows the store error unchanged and logs nothing',
      async (_name, call) => {
        const capture = captureEveryLog();
        try {
          const down = model(undefined, failure);
          const adapter = adapterOf({
            offer: down,
            deeplink: down,
            user: down,
          });

          await expect(call(adapter)).rejects.toBe(failure);

          expect(capture.calls).toEqual([]);
          expect(capture.writes).toEqual([]);
        } finally {
          capture.restore();
        }
      },
    );
  });

  it('logs nothing on any working write, on rows that hold a member email and a tracked link', async () => {
    const capture = captureEveryLog();
    try {
      const stored = {
        _id: new Types.ObjectId(MEMBER),
        toObject: () => ({
          _id: new Types.ObjectId(LINK),
          deeplink: 'https://invol.co/secret-link',
        }),
      };
      const working = model(stored);
      const adapter = adapterOf({
        offer: working,
        deeplink: working,
        user: working,
      });

      await adapter.findMemberIdByEmail('private.member@example.test');
      await adapter.createDestinationLink({
        offerId: 7001,
        merchantId: 8001,
        userId: MEMBER,
        deeplink: 'https://invol.co/secret-link',
        source: 'involve',
        destinationUrl: '',
        destinationHash: HASH,
        clickedAt: NOW,
      });
      await adapter.touchExactDestination(READ, NOW);
      await adapter.insertManualActivationReceipt(receipt());
      await adapter.countBrandMintFailure(CARD, NOW);

      expect(capture.dump()).toBe('');
    } finally {
      capture.restore();
    }
  });

  it('rejects NoSQL injection payloads before invoking Mongoose models', async () => {
    const spyModel = {
      findOne: jest.fn(),
      create: jest.fn(),
      updateOne: jest.fn(),
    };
    const adapter = adapterOf({
      offer: spyModel,
      deeplink: spyModel,
      user: spyModel,
    });

    await expect(
      adapter.findMemberIdByEmail({ $ne: null } as never),
    ).rejects.toThrow(/not valid/);
    await expect(
      adapter.recordXtraClick({
        userId: MEMBER,
        offerId: { $gt: 0 } as never,
        merchantId: 8001,
        deeplink: 'https://invol.co/test',
        clickedAt: NOW,
      }),
    ).rejects.toThrow(/not valid/);
    await expect(
      adapter.createDestinationLink({
        offerId: 7001,
        merchantId: 8001,
        userId: MEMBER,
        deeplink: { $ne: null } as never,
        source: 'involve',
        destinationUrl: '',
        destinationHash: HASH,
        clickedAt: NOW,
      }),
    ).rejects.toThrow(/not valid/);
    expect(spyModel.findOne).not.toHaveBeenCalled();
    expect(spyModel.create).not.toHaveBeenCalled();
    expect(spyModel.updateOne).not.toHaveBeenCalled();
  });
});
