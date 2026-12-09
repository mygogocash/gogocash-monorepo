import mongoose, {
  type ClientSession,
  type Connection,
  mongo,
  Types,
} from 'mongoose';

import {
  WalletAdjustment,
  WalletAdjustmentSchema,
} from 'src/admin/wallets/schemas/wallet-adjustment.schema';
import { RELEASABLE_QUARANTINE_REASONS } from 'src/common/conversion-status';
import {
  MongoTransactionAdapter,
  mongoSessionOf,
  mongoTokenFor,
} from 'src/data-access/transaction.mongo.adapter';
import {
  GototrackActivationEvent,
  GototrackActivationEventSchema,
} from 'src/gototrack/schemas/gototrack-activation-event.schema';
import { Offer, OfferSchema } from 'src/offer/schemas/offer.schema';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { createFailingView } from 'src/test-support/mongo-port-contract';
import { User, UserSchema } from 'src/user/schemas/user.schema';
import { lockConfirmedCashbackAndLog } from 'src/withdraw/cashback-lock';
import { MongoConversionTermsStoreAdapter } from 'src/withdraw/conversion-terms-store.mongo.adapter';
import { applyPartnerReversal } from 'src/withdraw/partner-reversal-line';
import { stampPurchaseTermsSnapshot } from 'src/withdraw/purchase-terms-snapshot';
import {
  BrandTermsVersion,
  BrandTermsVersionSchema,
} from 'src/withdraw/schemas/brand-terms-version.schema';
import {
  Conversion,
  ConversionSchema,
} from 'src/withdraw/schemas/conversion.schema';
import { FeeRate, FeeRateSchema } from 'src/withdraw/schemas/feeRate.schema';
import { stampUpsizeMaxCapSnapshot } from 'src/withdraw/upsize-max-cap-snapshot';

import { MongoConversionIngestAdapter } from './conversion-ingest.mongo.adapter';
import type {
  HoldKeepNoteWrite,
  HoldKeepWrite,
} from './conversion-ingest.port';
import {
  describeConversionIngestPortContract,
  type ConversionIngestContractHarness,
} from './conversion-ingest.port.contract';
import {
  HOLD_KEEP_FIELD,
  NOT_KEPT_FILTER,
  type HoldKeepNoteChange,
  type HoldKeepRecord,
} from './hold-keep-record';
import { HOLD_RELEASE_FIELD } from './hold-release-receipt';
import { providerShopFieldsOf } from './involve-shopee-shop';
import { QUARANTINE_STATUS } from './postback-attribution';
import { Deeplink, DeeplinkSchema } from './schemas/deeplink.schema';

/**
 * #6466 Part 4 (Part 5 for the conversion reads, Part 7 for the activation and
 * compensation reads): the conversion ingest's port on a real MongoDB replica
 * set. Skipped unless QA_LOCAL_MONGO_URI is a loopback URI (`npm run
 * test:mongo`).
 *
 * The collections are made without their production indexes, as the links
 * read runs today (an unindexed lookup), and so that natural order is the
 * order rows were stored: an index on `createdAt` would return the right
 * first link even if the adapter dropped its sort. The conversions are made
 * without theirs too, so rows of different networks may share a conversion
 * id, as they may in the collection. The activations are made without their
 * expiry index, so no stored receipt is removed by the server while a test
 * reads it.
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

type Row = Record<string, unknown>;

/**
 * `stampProviderShop` from `involve-shopee-shop.ts` as it was on main at
 * be812af79, before #6398 Part 10a moved its write into the adapter: the old
 * side of the same-commands cases below.
 */
async function stampProviderShopAsOnMain(
  conversionModel: {
    updateOne: (
      filter: Row,
      update: Row,
      options: { timestamps: false },
    ) => PromiseLike<unknown>;
  },
  conversion: Row,
): Promise<'skipped' | 'stamped' | 'already_set'> {
  const fields = providerShopFieldsOf(conversion);
  const conversionId = conversion.conversion_id;
  if (!fields || conversionId === undefined || conversionId === null) {
    return 'skipped';
  }
  const result = (await conversionModel.updateOne(
    {
      conversion_id: conversionId,
      source: { $in: ['involve', null] },
      provider_shop_id: null,
    },
    { $set: fields },
    { timestamps: false },
  )) as { modifiedCount?: number } | null;
  return (result?.modifiedCount ?? 0) > 0 ? 'stamped' : 'already_set';
}

/** The model call both Keep writes made on main, as the session-less case sent it. */
type KeepModel = {
  updateOne: (filter: Row, update: Row, options: Row) => PromiseLike<unknown>;
};

/**
 * `ConversionIngestService.recordQuarantineKeep` as it was on main at
 * fc068fcfb, before #6466 Part 10 moved its write into the adapter, with no
 * session: the old side of the same-commands cases below.
 */
async function recordQuarantineKeepAsOnMain(
  conversionModel: KeepModel,
  conversionId: string,
  keep: HoldKeepWrite,
): Promise<boolean> {
  const result = (await conversionModel.updateOne(
    {
      conversion_id: conversionId,
      conversion_status: QUARANTINE_STATUS,
      flag_reason: { $in: [...RELEASABLE_QUARANTINE_REASONS] },
      [HOLD_RELEASE_FIELD]: { $exists: false },
      ...NOT_KEPT_FILTER,
    },
    {
      $set: {
        [HOLD_KEEP_FIELD]: {
          at: keep.now,
          by: keep.keptBy,
          note: keep.note,
        } satisfies HoldKeepRecord,
        'raw.hold_kept_at': keep.now.toISOString(),
        'raw.hold_kept_by': keep.keptBy,
        'raw.hold_kept_note': keep.note,
      },
    },
    {},
  )) as { matchedCount: number };
  return result.matchedCount === 1;
}

/** `ConversionIngestService.recordQuarantineKeepNote` as it was on main at fc068fcfb, with no session. */
async function recordQuarantineKeepNoteAsOnMain(
  conversionModel: KeepModel,
  conversionId: string,
  change: HoldKeepNoteWrite,
): Promise<boolean> {
  const noteChange: HoldKeepNoteChange = {
    note: change.note,
    by: change.by,
    at: change.now,
  };
  const openHold = {
    conversion_id: conversionId,
    conversion_status: QUARANTINE_STATUS,
    flag_reason: { $in: [...RELEASABLE_QUARANTINE_REASONS] },
    [HOLD_RELEASE_FIELD]: { $exists: false },
  };
  const write = change.legacy
    ? {
        filter: {
          ...openHold,
          [HOLD_KEEP_FIELD]: { $exists: false },
          'raw.hold_kept_at': { $exists: true },
        },
        update: {
          $set: {
            [HOLD_KEEP_FIELD]: {
              ...change.legacy,
              note_change: noteChange,
              version: 1,
            },
          },
        },
      }
    : {
        filter: {
          ...openHold,
          [HOLD_KEEP_FIELD]: { $type: 'object' },
          [`${HOLD_KEEP_FIELD}.version`]:
            change.version === 0 ? { $exists: false } : change.version,
        },
        update: {
          $set: {
            [`${HOLD_KEEP_FIELD}.note_change`]: noteChange,
            [`${HOLD_KEEP_FIELD}.version`]: change.version + 1,
          },
        },
      };
  const result = (await conversionModel.updateOne(
    write.filter,
    write.update,
    {},
  )) as { matchedCount: number };
  return result.matchedCount === 1;
}

const FAILING_ROWS = 'conversion_ingest_failing_rows';
const FAILING_OFFERS = 'conversion_ingest_failing_offers';
const FAILING_LINKS = 'conversion_ingest_failing_deeplinks';
const FAILING_CONVERSIONS = 'conversion_ingest_failing_conversions';
const FAILING_ACTIVATIONS = 'conversion_ingest_failing_activations';
const FAILING_COMPENSATIONS = 'conversion_ingest_failing_walletadjustments';
const FAILING_MEMBERS = 'conversion_ingest_failing_users';
const FAILING_FEES = 'conversion_ingest_failing_feerates';
const FAILING_TERMS_VERSIONS = 'conversion_ingest_failing_brand_terms_versions';

const OFFER_ID_FIELDS = ['_id'] as const;
const LINK_ID_FIELDS = ['_id', 'user_id'] as const;
const CONVERSION_ID_FIELDS = ['_id', 'user_id', 'activation_event_id'] as const;
const ACTIVATION_ID_FIELDS = ['_id'] as const;
const COMPENSATION_ID_FIELDS = ['_id', 'user_id'] as const;
const MEMBER_ID_FIELDS = ['_id', 'merged_into_user_id'] as const;
const FEE_ID_FIELDS = ['_id'] as const;
const TERMS_ID_FIELDS = ['_id'] as const;

/** A read or a write the driver sent, as the command monitor saw it. */
type SentCommand = { name: string; command: Record<string, unknown> };

/**
 * An `update` the driver started or the server answered, in the order the
 * monitor saw them. An answer carries the server's two counts: the rows the
 * update matched (`n`) and the rows it changed (`nModified`).
 */
type UpdateEvent =
  | { kind: 'started'; requestId: number }
  | { kind: 'answered'; requestId: number; matched: number; modified: number };

/** The row as the store keeps it: each named id field is an ObjectId, not text. */
function stored(row: Row, fields: readonly string[]): Row {
  const copy = structuredClone(row);
  for (const field of fields) {
    if (typeof copy[field] === 'string') {
      copy[field] = new Types.ObjectId(copy[field]);
    }
  }
  return copy;
}

describeLocalMongo(
  'MongoConversionIngestAdapter on a real MongoDB (#6466)',
  () => {
    jest.setTimeout(60_000);
    const database = `data_access_conversion_ingest_${process.pid}_${Date.now()}`;
    let connection: Connection;
    let adapter: MongoConversionIngestAdapter;
    let brokenAdapter: MongoConversionIngestAdapter;
    let historyDownAdapter: MongoConversionIngestAdapter;
    const sent: SentCommand[] = [];
    const updateEvents: UpdateEvent[] = [];

    const offers = () => connection.collection('offers');
    const links = () => connection.collection('deeplinks');
    const conversions = () => connection.collection('conversions');
    const activations = () =>
      connection.collection('gogosense_activation_events');
    const compensations = () => connection.collection('walletadjustments');
    const members = () => connection.collection('users');
    const fees = () => connection.collection('feerates');
    const termsVersions = () => connection.collection('brand_terms_versions');

    beforeAll(async () => {
      connection = await mongoose
        .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
          autoIndex: false,
          autoCreate: false,
          // The driver emits `commandStarted` only when it is asked to, and the
          // command tests below read what each read sent.
          monitorCommands: true,
        })
        .asPromise();
      connection.getClient().on('commandStarted', (event) => {
        if (
          event.commandName === 'find' ||
          event.commandName === 'aggregate' ||
          event.commandName === 'update'
        ) {
          sent.push({
            name: event.commandName,
            command: event.command as Record<string, unknown>,
          });
        }
        if (event.commandName === 'update') {
          updateEvents.push({ kind: 'started', requestId: event.requestId });
        }
      });
      // The server's own counts of the rows each update matched (`n`) and
      // changed (`nModified`), for "two stamps at once": a guard that holds
      // lets one of them match the row and change it.
      connection.getClient().on('commandSucceeded', (event) => {
        if (event.commandName === 'update') {
          const reply = event.reply as { n?: number; nModified?: number };
          updateEvents.push({
            kind: 'answered',
            requestId: event.requestId,
            matched: reply.n ?? 0,
            modified: reply.nModified ?? 0,
          });
        }
      });
      adapter = new MongoConversionIngestAdapter(
        connection.model(Offer.name, OfferSchema) as never,
        connection.model(Deeplink.name, DeeplinkSchema) as never,
        connection.model(Conversion.name, ConversionSchema) as never,
        connection.model(
          GototrackActivationEvent.name,
          GototrackActivationEventSchema,
        ) as never,
        connection.model(
          WalletAdjustment.name,
          WalletAdjustmentSchema,
        ) as never,
        connection.model(User.name, UserSchema) as never,
        connection.model(FeeRate.name, FeeRateSchema) as never,
        connection.model(
          BrandTermsVersion.name,
          BrandTermsVersionSchema,
        ) as never,
      );

      await connection
        .collection(FAILING_ROWS)
        .insertOne({ _id: 'seed' } as never);
      for (const view of [
        FAILING_OFFERS,
        FAILING_LINKS,
        FAILING_CONVERSIONS,
        FAILING_ACTIVATIONS,
        FAILING_COMPENSATIONS,
        FAILING_MEMBERS,
        FAILING_FEES,
        FAILING_TERMS_VERSIONS,
      ]) {
        await createFailingView(connection, FAILING_ROWS, view);
      }
      const failingTermsVersions = connection.model(
        `${BrandTermsVersion.name}Failing`,
        BrandTermsVersionSchema,
        FAILING_TERMS_VERSIONS,
      );
      historyDownAdapter = new MongoConversionIngestAdapter(
        connection.model(Offer.name) as never,
        connection.model(Deeplink.name) as never,
        connection.model(Conversion.name) as never,
        connection.model(GototrackActivationEvent.name) as never,
        connection.model(WalletAdjustment.name) as never,
        connection.model(User.name) as never,
        connection.model(FeeRate.name) as never,
        failingTermsVersions as never,
      );
      brokenAdapter = new MongoConversionIngestAdapter(
        connection.model(
          `${Offer.name}Failing`,
          OfferSchema,
          FAILING_OFFERS,
        ) as never,
        connection.model(
          `${Deeplink.name}Failing`,
          DeeplinkSchema,
          FAILING_LINKS,
        ) as never,
        connection.model(
          `${Conversion.name}Failing`,
          ConversionSchema,
          FAILING_CONVERSIONS,
        ) as never,
        connection.model(
          `${GototrackActivationEvent.name}Failing`,
          GototrackActivationEventSchema,
          FAILING_ACTIVATIONS,
        ) as never,
        connection.model(
          `${WalletAdjustment.name}Failing`,
          WalletAdjustmentSchema,
          FAILING_COMPENSATIONS,
        ) as never,
        connection.model(
          `${User.name}Failing`,
          UserSchema,
          FAILING_MEMBERS,
        ) as never,
        connection.model(
          `${FeeRate.name}Failing`,
          FeeRateSchema,
          FAILING_FEES,
        ) as never,
        failingTermsVersions as never,
      );
    });

    afterAll(async () => {
      await connection?.dropDatabase().catch(() => undefined);
      await connection?.close();
    });

    const insert = async (
      collection: () => ReturnType<Connection['collection']>,
      rows: Row[],
      fields: readonly string[],
    ): Promise<void> => {
      if (rows.length === 0) return;
      await collection().insertMany(
        rows.map((r) => stored(r, fields)) as never,
      );
    };

    const harness = (): ConversionIngestContractHarness => ({
      port: () => adapter,
      reset: async () => {
        await offers().deleteMany({});
        await links().deleteMany({});
        await conversions().deleteMany({});
        await activations().deleteMany({});
        await compensations().deleteMany({});
        await members().deleteMany({});
        await fees().deleteMany({});
        await termsVersions().deleteMany({});
      },
      storeOffers: (rows) => insert(offers, rows, OFFER_ID_FIELDS),
      storeLinks: (rows) => insert(links, rows, LINK_ID_FIELDS),
      storeConversions: (rows) =>
        insert(conversions, rows, CONVERSION_ID_FIELDS),
      storedConversions: async () =>
        (await conversions().find({}).toArray()) as Row[],
      storeActivations: (rows) =>
        insert(activations, rows, ACTIVATION_ID_FIELDS),
      storeCompensations: (rows) =>
        insert(compensations, rows, COMPENSATION_ID_FIELDS),
      storedAdjustments: async () =>
        (await compensations().find({}).toArray()) as Row[],
      storeMembers: (rows) => insert(members, rows, MEMBER_ID_FIELDS),
      storeFeeStructures: (rows) => insert(fees, rows, FEE_ID_FIELDS),
      storeTermsVersions: (rows) =>
        insert(termsVersions, rows, TERMS_ID_FIELDS),
      brokenPort: () => brokenAdapter,
      expectStoreFailure: (caught) => {
        // A write on a view: the server refuses it with CommandNotSupportedOnView.
        expect(caught).toBeInstanceOf(mongo.MongoServerError);
        expect(caught).toMatchObject({ code: 166 });
      },
      portWithFailingTermsHistory: () => historyDownAdapter,
      transactions: () => new MongoTransactionAdapter(connection),
      callerTransaction: async (fn) => {
        const session = await connection.startSession();
        try {
          session.startTransaction();
          try {
            await fn(mongoTokenFor(session));
          } catch (error) {
            await session.abortTransaction();
            throw error;
          }
          await session.commitTransaction();
        } finally {
          await session.endSession();
        }
      },
      idleSession: async (fn) => {
        const session = await connection.startSession();
        try {
          await fn(session);
        } finally {
          await session.endSession();
        }
      },
    });

    describeConversionIngestPortContract('MongoDB', harness);

    describe('what only MongoDB can show', () => {
      const MEMBER = '6466a0000000000000000901';
      const DIRECT = { offer_id: 10, merchant_id: 77 };
      const oid = (n: number) =>
        new Types.ObjectId(`6466a${String(n).padStart(19, '0')}`);

      beforeEach(async () => {
        await offers().deleteMany({});
        await links().deleteMany({});
        await conversions().deleteMany({});
        await activations().deleteMany({});
        await compensations().deleteMany({});
      });

      it('keeps the collection names the service always used', () => {
        expect(offers().collectionName).toBe('offers');
        expect(links().collectionName).toBe('deeplinks');
        expect(
          connection.model(Conversion.name).collection.collectionName,
        ).toBe('conversions');
        expect(
          connection.model(GototrackActivationEvent.name).collection
            .collectionName,
        ).toBe('gogosense_activation_events');
        expect(
          connection.model(WalletAdjustment.name).collection.collectionName,
        ).toBe('walletadjustments');
      });

      it('answers a merchant id stored as null as null, and a missing one as absent', async () => {
        await offers().insertMany([
          { _id: oid(1), offer_id: 10, source: 'involve', merchant_id: null },
          { _id: oid(2), offer_id: 11, source: 'involve' },
        ] as never);

        await expect(adapter.involveOfferMerchant(10)).resolves.toEqual({
          merchant_id: null,
        });
        const missing = await adapter.involveOfferMerchant(11);
        expect(missing).toEqual({});
        expect(Object.keys(missing ?? { none: true })).toEqual([]);
      });

      it('sorts a creation time stored as text before a date, and returns it as the text it is', async () => {
        await links().insertMany([
          {
            _id: oid(11),
            user_id: new Types.ObjectId(MEMBER),
            offer_id: 10,
            merchant_id: 77,
            source: 'involve',
            createdAt: new Date('2026-01-01T00:00:00.000Z'),
          },
          {
            _id: oid(12),
            user_id: new Types.ObjectId(MEMBER),
            offer_id: 10,
            merchant_id: 77,
            source: 'involve',
            createdAt: '2026-06-01T00:00:00.000Z',
          },
        ] as never);

        await expect(
          adapter.firstMint(MEMBER, 'involve', DIRECT),
        ).resolves.toEqual({ createdAt: '2026-06-01T00:00:00.000Z' });
      });

      it('does not find a link whose member id is stored as text: the member is matched as the ObjectId it spells and never cast', async () => {
        await links().insertMany([
          {
            _id: oid(21),
            user_id: MEMBER,
            offer_id: 10,
            merchant_id: 77,
            source: 'involve',
            createdAt: new Date('2026-01-01T00:00:00.000Z'),
          },
        ] as never);

        await expect(adapter.hasMint(MEMBER, 'involve', DIRECT)).resolves.toBe(
          false,
        );
        await expect(
          adapter.firstMint(MEMBER, 'involve', DIRECT),
        ).resolves.toBeNull();
        await expect(
          adapter.mintIds(MEMBER, 'involve', [DIRECT]),
        ).resolves.toEqual([]);
      });

      describe('the conversion reads (Part 5)', () => {
        const stored = (n: number, over: Row = {}): Row => ({
          _id: oid(100 + n),
          conversion_id: 7000 + n,
          source: 'involve',
          user_id: new Types.ObjectId(MEMBER),
          activation_event_id: oid(200 + n),
          attribution_source: 'gototrack',
          createdAt: new Date('2026-11-01T05:00:00.000Z'),
          payout: 37.5,
          raw: { claim_attached_at: '2026-11-08T05:00:00.000Z' },
          ...over,
        });

        it('hands each id back as the ObjectId the store holds, and a date as a date, whole row or selected', async () => {
          await conversions().insertMany([stored(1)] as never);

          const whole = (await adapter.conversionRow(7001)) as Row;
          const involve = (await adapter.involveConversionRow(7001)) as Row;
          const manual = (await adapter.manualAttributionRow(7001)) as Row;
          const trust = (await adapter.postbackPredecessor(
            7001,
            'involve',
            null,
          )) as Row;
          const claim = (await adapter.claimAttachRow(7001)) as Row;

          for (const row of [whole, involve]) {
            expect(row._id).toBeInstanceOf(Types.ObjectId);
            expect(row.user_id).toBeInstanceOf(Types.ObjectId);
            expect(row.activation_event_id).toBeInstanceOf(Types.ObjectId);
            expect(row.createdAt).toBeInstanceOf(Date);
          }
          expect(manual._id).toBeInstanceOf(Types.ObjectId);
          expect(manual.user_id).toBeInstanceOf(Types.ObjectId);
          expect(manual.activation_event_id).toBeInstanceOf(Types.ObjectId);
          for (const row of [trust, claim]) {
            expect(row._id).toBeInstanceOf(Types.ObjectId);
            expect(row.user_id).toBeInstanceOf(Types.ObjectId);
          }
        });

        // The admin paths hold the conversion id as text and the store reads it
        // as the number Mongoose casts it to; a fake never casts, so the shared
        // contract calls with numbers and this is the one place that does not.
        const ID_READS: [string, (id: unknown) => Promise<unknown>][] = [
          ['conversionRow', (id) => adapter.conversionRow(id)],
          ['involveConversionRow', (id) => adapter.involveConversionRow(id)],
          ['conversionRowCount', (id) => adapter.conversionRowCount(id)],
          ['claimAttachRow', (id) => adapter.claimAttachRow(id)],
          ['pinnedFxRow', (id) => adapter.pinnedFxRow(id)],
          ['manualAttributionRow', (id) => adapter.manualAttributionRow(id)],
          [
            'postbackPredecessor',
            (id) => adapter.postbackPredecessor(id, 'involve', null),
          ],
        ];

        it.each(ID_READS)(
          '%s finds the row for the numeric text of its id, as it does for the number',
          async (_name, read) => {
            await conversions().insertMany([stored(1)] as never);

            const byNumber = await read(7001);
            const byText = await read('7001');

            expect(byNumber).not.toBeNull();
            expect(byNumber).not.toBe(0);
            expect(byText).toEqual(byNumber);
          },
        );

        it.each(ID_READS)(
          '%s rejects text that is no number with a CastError, before any command, as the service did',
          async (_name, read) => {
            await conversions().insertMany([stored(1)] as never);
            sent.length = 0;

            await expect(read('not-a-number')).rejects.toMatchObject({
              name: 'CastError',
            });
            expect(sent).toHaveLength(0);
          },
        );

        it('does not read a conversion id stored as text as a number, for the number or for its text', async () => {
          await conversions().insertMany([
            stored(1, { conversion_id: '7001' }),
          ] as never);

          for (const id of [7001, '7001']) {
            await expect(adapter.conversionRow(id)).resolves.toBeNull();
            await expect(adapter.conversionRowCount(id)).resolves.toBe(0);
          }
        });

        // Each conversion read sends the command the service sent before the
        // move: the same filter and the same selection, in the same key order
        // (the recorded specs compare commands as values, which ignores order).
        const PREDECESSOR_FIELDS = [
          'conversion_status',
          'flag_reason',
          'user_id',
          'aff_sub1',
          'hold_release',
          'hold_keep',
          'raw.hold_kept_at',
          'programme_cashback_held_at',
          'cap_currency_held_at',
          'raw.released_at',
          'raw.released_by',
          'raw.released_from_status',
          'raw.release_note',
          'raw.compensation_adjustment_id',
          'raw.compensated_at',
          'conversion_id',
          'provider_conversion_id',
          'merchant_id',
          'offer_name',
          'adv_sub1',
          'adv_sub2',
          'adv_sub3',
          'adv_sub4',
          'adv_sub5',
          'quest_synthetic_reward',
          'reward_idempotency_key',
          'quest_payout_key',
        ];
        const CLAIM_FIELDS = [
          'attribution_source',
          'user_id',
          'raw.claim_attached_at',
          'raw.claim_attached_by',
          'raw.claim_attached_user_id',
          'raw.claim_attach_order_id',
          'raw.claim_attach_reason',
          'raw.claim_attach_idempotency_key',
        ];
        const INVOLVE_SOURCE = '{"$in":["involve",null]}';
        const COMMANDS: [
          string,
          () => Promise<unknown>,
          { filter: string; projection?: string[] },
        ][] = [
          [
            'networkOrderRow with a legacy id',
            () =>
              adapter.networkOrderRow(
                'optimise',
                'OPT-1',
                [4503599627370501, 31000001],
              ),
            {
              filter:
                '{"conversion_id":{"$in":[4503599627370501,31000001]},"source":"optimise","provider_conversion_id":"OPT-1"}',
              projection: ['conversion_id'],
            },
          ],
          [
            'networkOrderRow with one id',
            () =>
              adapter.networkOrderRow('impact', 'IMP-1', [4503599627370502]),
            {
              filter:
                '{"conversion_id":{"$in":[4503599627370502]},"source":"impact","provider_conversion_id":"IMP-1"}',
              projection: ['conversion_id'],
            },
          ],
          [
            'postbackPredecessor for involve',
            () => adapter.postbackPredecessor(7001, 'involve', null),
            {
              filter: `{"conversion_id":7001,"source":${INVOLVE_SOURCE}}`,
              projection: PREDECESSOR_FIELDS,
            },
          ],
          [
            'postbackPredecessor for another network',
            () => adapter.postbackPredecessor(7001, 'optimise', 'OPT-1'),
            {
              filter:
                '{"conversion_id":7001,"source":"optimise","provider_conversion_id":"OPT-1"}',
              projection: PREDECESSOR_FIELDS,
            },
          ],
          [
            'postbackPredecessor for another network with no partner order id',
            () => adapter.postbackPredecessor(7001, 'optimise', null),
            {
              filter: '{"conversion_id":7001,"source":"optimise"}',
              projection: PREDECESSOR_FIELDS,
            },
          ],
          [
            'pinnedFxRow',
            () => adapter.pinnedFxRow(7001),
            {
              filter: '{"conversion_id":7001}',
              projection: [
                'ingest_fx_rate',
                'original_currency',
                'ingest_fx_pending',
                'flagged',
                'flag_reason',
                'payout',
                'sale_amount',
                'base_payout',
                'bonus_payout',
              ],
            },
          ],
          [
            'manualAttributionRow',
            () => adapter.manualAttributionRow(7001),
            {
              // Mongoose casts the filter and puts `$or` ahead of the path, as
              // it did for the service's own call.
              filter:
                '{"$or":[{"source":"involve"},{"source":{"$exists":false}}],"conversion_id":7001}',
              projection: [
                'offer_id',
                'merchant_id',
                'user_id',
                'aff_sub1',
                'activation_event_id',
                'attribution_source',
                'catalog_offer_id',
                'catalog_offer_source',
                'catalog_max_cap',
                'catalog_currency',
                'catalog_policy_version',
              ],
            },
          ],
          [
            'conversionRow',
            () => adapter.conversionRow(7001),
            { filter: '{"conversion_id":7001}' },
          ],
          [
            'involveConversionRow',
            () => adapter.involveConversionRow(7001),
            { filter: `{"conversion_id":7001,"source":${INVOLVE_SOURCE}}` },
          ],
          [
            'claimAttachRow',
            () => adapter.claimAttachRow(7001),
            {
              filter: `{"conversion_id":7001,"source":${INVOLVE_SOURCE}}`,
              projection: CLAIM_FIELDS,
            },
          ],
        ];

        it.each(COMMANDS)(
          '%s sends the one find the service sent: the same filter and selection in the same key order, with no sort, time limit or hint',
          async (_name, run, expected) => {
            sent.length = 0;

            await run();

            expect(sent).toHaveLength(1);
            const { name, command } = sent[0];
            expect(name).toBe('find');
            expect(command.find).toBe('conversions');
            expect(JSON.stringify(command.filter)).toBe(expected.filter);
            if (expected.projection === undefined) {
              expect(command.projection).toBeUndefined();
            } else {
              const projection = command.projection as Record<string, unknown>;
              expect(Object.keys(projection)).toEqual(expected.projection);
              expect(Object.values(projection).every((v) => v === 1)).toBe(
                true,
              );
            }
            expect(command.limit).toBe(1);
            expect(command.singleBatch).toBe(true);
            for (const option of ['sort', 'maxTimeMS', 'hint']) {
              expect(command[option]).toBeUndefined();
            }
          },
        );

        it('conversionRowCount sends the aggregate the driver builds for countDocuments: a match and a group', async () => {
          sent.length = 0;

          await adapter.conversionRowCount(7001);

          expect(sent).toHaveLength(1);
          expect(sent[0].name).toBe('aggregate');
          expect(sent[0].command.aggregate).toBe('conversions');
          expect(JSON.stringify(sent[0].command.pipeline)).toBe(
            '[{"$match":{"conversion_id":7001}},{"$group":{"_id":1,"n":{"$sum":1}}}]',
          );
        });
      });

      describe('the partner-state stamps (Part 6)', () => {
        const AT = new Date('2026-11-09T05:00:00.000Z');
        const FROM = new Date('2026-11-05T05:00:00.000Z');
        const STORED_AT = new Date('2026-11-06T05:00:00.000Z');
        const REFUSAL = {
          at: AT,
          reason: 'lifecycle_rejected',
          by: 'Synthetic Reviewer',
        };

        /** A stored conversion every stamp below finds for conversion id 7001 + n, unless `over` says otherwise. */
        const row = (n: number, over: Row = {}): Row => ({
          _id: oid(300 + n),
          conversion_id: 7001 + n,
          source: 'involve',
          user_id: new Types.ObjectId(MEMBER),
          conversion_status: 'approved',
          createdAt: STORED_AT,
          updatedAt: STORED_AT,
          raw: { partner_field: 'synthetic partner payload' },
          ...over,
        });

        type Stamp = {
          name: string;
          run: (id: unknown, at?: Date) => Promise<void>;
          /** The stored row it writes, for conversion id 7001. */
          qualifies: Row;
          /** What the row it wrote holds. */
          wrote: (stored: Row) => boolean;
          /** The update statement's filter and `$set`, as the service sent them, with `updatedAt` as a placeholder. */
          filter: string;
          set: string;
        };

        const INVOLVE = '{"$in":["involve",null]}';
        const STAMPS: Stamp[] = [
          {
            name: 'stampPartnerStatus for involve',
            run: (id) => adapter.stampPartnerStatus(id, 'involve', 'paid'),
            qualifies: row(0),
            wrote: (stored) => stored.partner_status === 'paid',
            filter: `{"conversion_id":7001,"source":${INVOLVE},"conversion_status":{"$ne":"quarantined"},"partner_status":{"$ne":"paid"}}`,
            set: '{"$set":{"partner_status":"paid","updatedAt":"<updatedAt>"}}',
          },
          {
            name: 'stampPartnerStatus for another network',
            run: (id) => adapter.stampPartnerStatus(id, 'optimise', 'approved'),
            qualifies: row(0, { source: 'optimise' }),
            wrote: (stored) => stored.partner_status === 'approved',
            filter:
              '{"conversion_id":7001,"source":"optimise","conversion_status":{"$ne":"quarantined"},"partner_status":{"$ne":"approved"}}',
            set: '{"$set":{"partner_status":"approved","updatedAt":"<updatedAt>"}}',
          },
          {
            name: 'stampPartnerPaidTime',
            run: (id, at = AT) => adapter.stampPartnerPaidTime(id, at),
            qualifies: row(0),
            wrote: (stored) => stored.partner_paid_at instanceof Date,
            filter: `{"conversion_id":7001,"source":${INVOLVE},"conversion_status":{"$ne":"quarantined"},"partner_paid_at":null}`,
            set: '{"$set":{"partner_paid_at":"2026-11-09T05:00:00.000Z","updatedAt":"<updatedAt>"}}',
          },
          {
            name: 'stampApprovedTime for involve with no creation bound',
            run: (id, at = AT) =>
              adapter.stampApprovedTime(id, 'involve', at, null),
            qualifies: row(0),
            wrote: (stored) => stored.partner_approved_at instanceof Date,
            filter: `{"conversion_id":7001,"source":${INVOLVE},"conversion_status":{"$in":["approved","paid"]},"partner_approved_at":null}`,
            set: '{"$set":{"partner_approved_at":"2026-11-09T05:00:00.000Z","updatedAt":"<updatedAt>"}}',
          },
          {
            name: 'stampApprovedTime for involve with a creation bound',
            run: (id, at = AT) =>
              adapter.stampApprovedTime(id, 'involve', at, FROM),
            qualifies: row(0),
            wrote: (stored) => stored.partner_approved_at instanceof Date,
            filter: `{"conversion_id":7001,"source":${INVOLVE},"conversion_status":{"$in":["approved","paid"]},"partner_approved_at":null,"createdAt":{"$gte":"2026-11-05T05:00:00.000Z"}}`,
            set: '{"$set":{"partner_approved_at":"2026-11-09T05:00:00.000Z","updatedAt":"<updatedAt>"}}',
          },
          {
            // No recorded step sends this pair (a network row and a creation
            // bound); each half is recorded on its own.
            name: 'stampApprovedTime for another network with a creation bound',
            run: (id, at = AT) =>
              adapter.stampApprovedTime(id, 'impact', at, FROM),
            qualifies: row(0, { source: 'impact' }),
            wrote: (stored) => stored.partner_approved_at instanceof Date,
            filter:
              '{"conversion_id":7001,"source":"impact","conversion_status":{"$in":["approved","paid"]},"partner_approved_at":null,"createdAt":{"$gte":"2026-11-05T05:00:00.000Z"}}',
            set: '{"$set":{"partner_approved_at":"2026-11-09T05:00:00.000Z","updatedAt":"<updatedAt>"}}',
          },
          {
            name: 'stampReleaseRefusal',
            run: (id, at = AT) =>
              adapter.stampReleaseRefusal(id, { ...REFUSAL, at }),
            qualifies: row(0, { conversion_status: 'quarantined' }),
            wrote: (stored) =>
              (stored.raw as Row).release_refused_reason ===
              'lifecycle_rejected',
            filter: '{"conversion_id":7001}',
            set: '{"$set":{"raw.release_refused_at":"2026-11-09T05:00:00.000Z","raw.release_refused_reason":"lifecycle_rejected","raw.release_refused_by":"Synthetic Reviewer","updatedAt":"<updatedAt>"}}',
          },
        ];
        const byName = STAMPS.map((stamp) => [stamp.name, stamp] as const);

        const storedById = async (id: Types.ObjectId): Promise<Row> =>
          (await conversions().findOne({ _id: id })) as Row;

        it.each(byName)(
          '%s sends the one update the service sent: the same filter and $set in the same key order, one row, no upsert and no other option',
          async (_name, stamp) => {
            await conversions().insertMany([stamp.qualifies] as never);
            sent.length = 0;
            const before = Date.now();

            await stamp.run(7001);

            expect(sent).toHaveLength(1);
            const { name, command } = sent[0];
            expect(name).toBe('update');
            expect(command.update).toBe('conversions');
            expect(command.ordered).toBe(true);
            for (const option of [
              'writeConcern',
              'bypassDocumentValidation',
              'let',
              'comment',
              'maxTimeMS',
            ]) {
              expect(command[option]).toBeUndefined();
            }
            const statements = command.updates as Row[];
            expect(statements).toHaveLength(1);
            const [statement] = statements;
            // The filter and the update alone: no `upsert` and no `multi` (the
            // server reads both as false), no hint, collation or array filters.
            // A recording writes the two missing flags as false.
            expect(Object.keys(statement)).toEqual(['q', 'u']);
            expect(JSON.stringify(statement.q)).toBe(stamp.filter);
            expect(
              JSON.stringify(statement.u, (key, value: unknown) =>
                key === 'updatedAt' ? '<updatedAt>' : value,
              ),
            ).toBe(stamp.set);
            const stampedAt = ((statement.u as Row).$set as Row)
              .updatedAt as Date;
            expect(stampedAt).toBeInstanceOf(Date);
            expect(stampedAt.getTime()).toBeGreaterThanOrEqual(before);
          },
        );

        it.each(byName)(
          '%s moves `updatedAt` on the row it writes and on no other',
          async (_name, stamp) => {
            const other = row(1);
            await conversions().insertMany([other, stamp.qualifies] as never);
            const before = Date.now();

            await stamp.run(7001);

            const written = await storedById(
              stamp.qualifies._id as Types.ObjectId,
            );
            expect(stamp.wrote(written)).toBe(true);
            expect(
              (written.updatedAt as Date).getTime(),
            ).toBeGreaterThanOrEqual(before);
            expect(await storedById(other._id as Types.ObjectId)).toEqual(
              other,
            );
          },
        );

        it.each(byName)(
          '%s writes the row for the numeric text of its id, as it does for the number',
          async (_name, stamp) => {
            await conversions().insertMany([stamp.qualifies] as never);

            await stamp.run('7001');

            expect(
              stamp.wrote(
                await storedById(stamp.qualifies._id as Types.ObjectId),
              ),
            ).toBe(true);
          },
        );

        it.each(byName)(
          '%s rejects text that is no number with a CastError, before any command, as the service did',
          async (_name, stamp) => {
            await conversions().insertMany([stamp.qualifies] as never);
            sent.length = 0;

            await expect(stamp.run('not-a-number')).rejects.toMatchObject({
              name: 'CastError',
            });
            expect(sent).toHaveLength(0);
            expect(
              await storedById(stamp.qualifies._id as Types.ObjectId),
            ).toEqual(stamp.qualifies);
          },
        );

        it.each(byName)(
          '%s does not write a row whose conversion id is stored as text, for the number or for its text',
          async (_name, stamp) => {
            const textId: Row = { ...stamp.qualifies, conversion_id: '7001' };
            await conversions().insertMany([textId] as never);

            await stamp.run(7001);
            await stamp.run('7001');

            expect(await storedById(textId._id as Types.ObjectId)).toEqual(
              textId,
            );
          },
        );

        it('stampReleaseRefusal rejects on a row whose `raw` is null, as the service did, and leaves the row as it was', async () => {
          const nullRaw = row(0, { raw: null });
          await conversions().insertMany([nullRaw] as never);

          await expect(
            adapter.stampReleaseRefusal(7001, REFUSAL),
          ).rejects.toMatchObject({ code: 28 });
          expect(await storedById(nullRaw._id as Types.ObjectId)).toEqual(
            nullRaw,
          );
        });

        // Several callers at once, released together: the server's own counts
        // of the rows it matched and changed show the guard holds under a race
        // (one match, one change), and that the release refusal, which has no
        // guard, lets every caller write (one match and one change each). Both
        // counts are asserted, because the partner word is the same for every
        // caller: with its guard dropped, every caller matches the row and
        // rewrites the value it holds, the model's `updatedAt` can repeat
        // within a millisecond, and the server then counts no change for the
        // rewrite, so `nModified` alone can read 1 as it does with the guard.
        // A round "raced" when every update was on the wire before the first
        // answer came back.
        const CALLERS = 6;
        const ROUNDS = 10;
        const RACES: [string, number][] = [
          ['stampPartnerStatus for involve', 1],
          ['stampPartnerPaidTime', 1],
          ['stampApprovedTime for involve with no creation bound', 1],
          ['stampApprovedTime for another network with a creation bound', 1],
          ['stampReleaseRefusal', CALLERS],
        ];

        it.each(RACES)(
          '%s: callers at once change the row %i time(s) in each round, and the rounds raced',
          async (name, changes) => {
            const stamp = STAMPS.find((each) => each.name === name) as Stamp;
            let raced = 0;
            for (let round = 0; round < ROUNDS; round += 1) {
              await conversions().deleteMany({});
              await conversions().insertMany([stamp.qualifies] as never);
              updateEvents.length = 0;
              let release!: () => void;
              const gate = new Promise<void>((resolve) => {
                release = resolve;
              });
              const callers = Array.from({ length: CALLERS }, async (_, i) => {
                await gate;
                return stamp.run(7001, new Date(AT.getTime() + i * 60_000));
              });
              release();
              await Promise.all(callers);

              const answers = updateEvents.filter(
                (event) => event.kind === 'answered',
              ) as { matched: number; modified: number }[];
              expect(answers).toHaveLength(CALLERS);
              const counts = answers.reduce(
                (sum, answer) => ({
                  matched: sum.matched + answer.matched,
                  modified: sum.modified + answer.modified,
                }),
                { matched: 0, modified: 0 },
              );
              expect(counts).toEqual({ matched: changes, modified: changes });
              const firstAnswer = updateEvents.findIndex(
                (event) => event.kind === 'answered',
              );
              if (
                updateEvents
                  .slice(0, firstAnswer)
                  .filter((event) => event.kind === 'started').length ===
                CALLERS
              ) {
                raced += 1;
              }
              expect(
                stamp.wrote(
                  await storedById(stamp.qualifies._id as Types.ObjectId),
                ),
              ).toBe(true);
            }
            expect(raced).toBeGreaterThan(0);
          },
        );
      });

      describe('the activation and compensation reads (Part 7)', () => {
        const RECEIPT = '6466a0000000000000001201';
        const AT = new Date('2026-11-17T05:00:00.000Z');
        const receipt = (over: Row = {}): Row => ({
          _id: new Types.ObjectId(RECEIPT),
          user_id: MEMBER,
          merchant_id: 'synthetic-manual',
          offer_id: 900001,
          network_merchant_id: 5500,
          provider_offer_id: 4400,
          provider_merchant_id: 5500,
          catalog_offer_id: 900001,
          catalog_offer_source: 'manual',
          catalog_max_cap: 200,
          catalog_currency: 'THB',
          catalog_policy_version: 1,
          source: 'shop_detail_manual',
          deeplink: 'https://go.example.test/m',
          expires_at: new Date('2026-11-20T05:00:00.000Z'),
          createdAt: new Date('2026-11-01T05:00:00.000Z'),
          updatedAt: new Date('2026-11-01T05:00:00.000Z'),
          __v: 0,
          ...over,
        });
        const compensation = (n: number, over: Row = {}): Row => ({
          _id: oid(1100 + n),
          user_id: new Types.ObjectId(MEMBER),
          type: 'credit',
          amount: 10,
          currency: 'THB',
          reason: 'Synthetic compensation',
          reward_kind: 'compensation',
          compensation_order: { order_number_key: 'ORDER-11111111' },
          createdAt: new Date('2026-11-12T05:00:00.000Z'),
          updatedAt: new Date('2026-11-12T05:00:00.000Z'),
          __v: 0,
          ...over,
        });

        /** A sort as `[key, direction]` pairs: the driver may hold it as a Map. */
        const sortPairs = (sort: unknown): unknown[] =>
          sort instanceof Map
            ? Array.from(sort.entries())
            : Object.entries(sort as Record<string, unknown>);

        const READS: [
          string,
          () => Promise<unknown>,
          {
            collection: string;
            filter: string;
            sort?: [string, number][];
            projection?: string[];
          },
        ][] = [
          [
            'orderCompensation',
            () =>
              adapter.orderCompensation(MEMBER, [
                'ORDER-11111111',
                'ORDER-22222222',
              ]),
            {
              collection: 'walletadjustments',
              filter: `{"user_id":"${MEMBER}","type":"credit","reward_kind":"compensation","compensation_order.order_number_key":{"$in":["ORDER-11111111","ORDER-22222222"]}}`,
              sort: [['createdAt', 1]],
              projection: ['_id', 'createdAt'],
            },
          ],
          [
            'ownedManualOfferActivation',
            () => adapter.ownedManualOfferActivation(RECEIPT, MEMBER, 4400, AT),
            {
              collection: 'gogosense_activation_events',
              filter: `{"_id":"${RECEIPT}","user_id":"${MEMBER}","source":"shop_detail_manual","provider_offer_id":4400,"expires_at":{"$gt":"2026-11-17T05:00:00.000Z"}}`,
            },
          ],
          [
            'activationEvent',
            () => adapter.activationEvent(RECEIPT),
            {
              collection: 'gogosense_activation_events',
              filter: `{"_id":"${RECEIPT}"}`,
            },
          ],
        ];

        it.each(READS)(
          '%s sends the one find the service sent: the same filter in the same key order, the same sort and selection, one row, no time limit or hint',
          async (_name, run, expected) => {
            sent.length = 0;

            await run();

            expect(sent).toHaveLength(1);
            const { name, command } = sent[0];
            expect(name).toBe('find');
            expect(command.find).toBe(expected.collection);
            expect(JSON.stringify(command.filter)).toBe(expected.filter);
            if (expected.sort === undefined) {
              expect(command.sort).toBeUndefined();
            } else {
              expect(sortPairs(command.sort)).toEqual(expected.sort);
            }
            if (expected.projection === undefined) {
              expect(command.projection).toBeUndefined();
            } else {
              const projection = command.projection as Record<string, unknown>;
              expect(Object.keys(projection)).toEqual(expected.projection);
              expect(Object.values(projection).every((v) => v === 1)).toBe(
                true,
              );
            }
            expect(command.limit).toBe(1);
            expect(command.singleBatch).toBe(true);
            for (const option of ['maxTimeMS', 'hint', 'skip', 'collation']) {
              expect(command[option]).toBeUndefined();
            }
          },
        );

        it('sends each id as an ObjectId, the receipt member as text and the receipt time as a date, as the service did', async () => {
          sent.length = 0;

          await adapter.orderCompensation(MEMBER, ['ORDER-11111111']);
          await adapter.ownedManualOfferActivation(RECEIPT, MEMBER, 4400, AT);
          await adapter.activationEvent(RECEIPT);

          const [compensationRead, receiptRead, activationRead] = sent.map(
            (event) => event.command.filter as Row,
          );
          expect(compensationRead.user_id).toBeInstanceOf(Types.ObjectId);
          expect(receiptRead._id).toBeInstanceOf(Types.ObjectId);
          expect(receiptRead.user_id).toBe(MEMBER);
          expect((receiptRead.expires_at as Row).$gt).toEqual(AT);
          expect((receiptRead.expires_at as Row).$gt).toBeInstanceOf(Date);
          expect(activationRead._id).toBeInstanceOf(Types.ObjectId);
        });

        it('hands an activation back as the store holds it: its id an ObjectId, its times dates, a member stored as an ObjectId as that ObjectId', async () => {
          await activations().insertMany([
            receipt({ user_id: new Types.ObjectId(MEMBER) }),
          ] as never);

          const found = (await adapter.activationEvent(RECEIPT)) as Row;

          expect(found._id).toBeInstanceOf(Types.ObjectId);
          expect(found.user_id).toBeInstanceOf(Types.ObjectId);
          expect(found.expires_at).toBeInstanceOf(Date);
          expect(found.createdAt).toBeInstanceOf(Date);
          expect(found.__v).toBe(0);
        });

        it('does not find a receipt whose member is stored as an ObjectId: the member is matched as the text it is and never cast', async () => {
          await activations().insertMany([
            receipt({ user_id: new Types.ObjectId(MEMBER) }),
          ] as never);

          await expect(
            adapter.ownedManualOfferActivation(RECEIPT, MEMBER, 4400, AT),
          ).resolves.toBeNull();
        });

        it('does not find a receipt whose partner offer is stored as text: the store reads the partner offer as a number', async () => {
          await activations().insertMany([
            receipt({ provider_offer_id: '4400' }),
          ] as never);

          await expect(
            adapter.ownedManualOfferActivation(RECEIPT, MEMBER, 4400, AT),
          ).resolves.toBeNull();
        });

        it('does not find a compensation whose member is stored as text: the member is matched as the ObjectId it spells', async () => {
          await compensations().insertMany([
            compensation(1, { user_id: MEMBER }),
          ] as never);

          await expect(
            adapter.orderCompensation(MEMBER, ['ORDER-11111111']),
          ).resolves.toBeNull();
        });

        it("answers a compensation's id as its text, and only the id and the creation time", async () => {
          await compensations().insertMany([compensation(1)] as never);

          await expect(
            adapter.orderCompensation(MEMBER, ['ORDER-11111111']),
          ).resolves.toStrictEqual({
            _id: oid(1101).toHexString(),
            createdAt: new Date('2026-11-12T05:00:00.000Z'),
          });
        });
      });
    });

    // #6466 Part 9. The old call is each rule called the way the service
    // called it on main (conversion-ingest.service.ts at cce9da7bc: the upsert
    // :3397, stampUpsizeSnapshot :3910, stampPurchaseTerms :3782,
    // stampProviderShopFields :3937, lockCashback :3844 with no session,
    // judgePartnerReversal :3469 with no session), on the same models and the
    // same stored rows. The shop stamp's helper left `involve-shopee-shop.ts`
    // in #6398 Part 10a; its old call is that helper's body as it was on main
    // at be812af79 (`stampProviderShopAsOnMain` below). The adapter must send the same commands, byte for
    // byte, answer the same and leave the same rows, and none of them may run
    // in a transaction.
    describe('the helper-wrapped writes and the legacy upsert, on MongoDB (Part 9)', () => {
      const MEMBER = '6466a0000000000000000901';
      const KEPT = '6466a0000000000000000903';
      const oid = (n: number) =>
        new Types.ObjectId(`6466a${String(n).padStart(19, '0')}`);
      const day = (d: number) => new Date(Date.UTC(2026, 10, d, 5));
      const SWITCHES = [
        'CASHBACK_LOCK_ENABLED',
        'PARTNER_REVERSAL_LINE_ENABLED',
        'PAID_ONLY_WITHDRAW_FROM',
        'BRAND_TERMS_HISTORY_FROM',
        'MAX_CAP_ENFORCE_FROM',
        'UPSIZE_MAX_CAP_ENFORCE_FROM',
      ] as const;
      const saved: Partial<Record<string, string>> = {};

      /** Each command the driver started while `recording` is on, made plain the moment it is sent. */
      const commands: { name: string; command: unknown }[] = [];
      let recording = false;
      /** The session fields that change on every run, and the time fields that are "now". */
      const VOLATILE = new Set([
        'lsid',
        'txnNumber',
        '$clusterTime',
        '$db',
        '$readPreference',
      ]);
      const RECENT_MS = 10 * 60 * 1000;
      const plainOf = (value: unknown, now: number): unknown => {
        if (value instanceof Date) {
          return Math.abs(now - value.getTime()) < RECENT_MS
            ? '<now>'
            : { $date: value.toISOString() };
        }
        const bson = (value as { _bsontype?: unknown } | null)?._bsontype;
        if (bson === 'ObjectId') {
          const id = value as Types.ObjectId;
          return Math.abs(now - id.getTimestamp().getTime()) < RECENT_MS
            ? '<new id>'
            : { $oid: id.toHexString() };
        }
        if (typeof bson === 'string') return { [`$${bson}`]: String(value) };
        if (Array.isArray(value)) return value.map((v) => plainOf(v, now));
        if (value !== null && typeof value === 'object') {
          return Object.fromEntries(
            Object.entries(value).map(([k, v]) => [k, plainOf(v, now)]),
          );
        }
        return value;
      };

      beforeAll(() => {
        connection.getClient().on('commandStarted', (event) => {
          if (!recording) return;
          const command = Object.fromEntries(
            Object.entries(event.command as Record<string, unknown>).filter(
              ([key]) => !VOLATILE.has(key),
            ),
          );
          commands.push({
            name: event.commandName,
            command: plainOf(command, Date.now()),
          });
        });
      });

      beforeEach(async () => {
        for (const key of SWITCHES) {
          saved[key] = process.env[key];
          delete process.env[key];
        }
        for (const collection of [
          offers,
          links,
          conversions,
          activations,
          compensations,
          members,
          fees,
          termsVersions,
        ]) {
          await collection().deleteMany({});
        }
      });
      afterEach(() => {
        for (const key of SWITCHES) {
          if (saved[key] === undefined) delete process.env[key];
          else process.env[key] = saved[key];
        }
      });

      const models = () => ({
        conversionModel: connection.model(Conversion.name),
        offerModel: connection.model(Offer.name),
        feeRateModel: connection.model(FeeRate.name),
        walletAdjustmentModel: connection.model(WalletAdjustment.name),
        userModel: connection.model(User.name),
        termsVersionModel: connection.model(BrandTermsVersion.name),
      });

      /** MEMBER's Involve order 7001, Confirmed, with saved terms (20%, cap 50) and a payout of 100, joined to offer 10. */
      const order = (over: Row = {}): Row => ({
        _id: oid(701),
        conversion_id: 7001,
        source: 'involve',
        provider_conversion_id: 'ORDER-1',
        conversion_status: 'approved',
        user_id: new Types.ObjectId(MEMBER),
        aff_sub1: `user_id:${MEMBER}`,
        offer_id: 10,
        catalog_offer_id: 10,
        merchant_id: 77,
        offer_name: 'Synthetic Shop',
        currency: 'THB',
        payout: 100,
        sale_amount: 1000,
        terms_fee_percent: 20,
        terms_max_cap: 50,
        datetime_conversion: day(2),
        createdAt: day(2),
        updatedAt: day(2),
        raw: { partner_field: 'synthetic partner payload' },
        ...over,
      });

      /** The stand-ins every rule may read: the catalogue, the Fee Structure, a brand-terms save, the members and another member's line. */
      const seed = async (rows: Row[]): Promise<void> => {
        await offers().insertMany([
          {
            _id: oid(1351),
            offer_id: 10,
            merchant_id: 77,
            source: 'optimise',
            max_cap: 40,
            commission_store: '3%',
            upsize_max_cap: 70,
            upsize_start_date: '2026-11-01',
            upsize_end_date: '2026-11-03',
          },
          {
            _id: oid(1352),
            offer_id: 10,
            merchant_id: 77,
            source: 'involve',
            max_cap: 50,
            commission_store: '8%',
            upsize_max_cap: 80,
            upsize_start_date: '2026-11-01',
            upsize_end_date: '2026-11-03',
          },
        ] as never);
        await fees().insertOne({
          _id: oid(1301),
          system: 20,
          max_cap: 30,
        } as never);
        await termsVersions().insertMany([
          {
            _id: oid(1403),
            scope: 'fee_structure',
            effective_from: day(3),
            before: { fee_percent: 15, global_max_cap: 80 },
          },
          {
            _id: oid(1407),
            scope: 'offer',
            offer_source: 'involve',
            offer_id: 10,
            effective_from: day(3),
            before: { max_cap: 30, member_rate: 6 },
          },
        ] as never);
        await members().insertMany([
          {
            _id: new Types.ObjectId(MEMBER),
            merged_into_user_id: new Types.ObjectId(KEPT),
          },
          { _id: new Types.ObjectId(KEPT) },
        ] as never);
        await compensations().insertOne({
          _id: oid(1509),
          user_id: oid(902),
          type: 'debit',
          amount: 50,
          currency: 'THB',
          idempotency_key: `partner-reversal:${oid(799).toHexString()}:1:take_back`,
          partner_reversal: { kind: 'take_back', episode: 1 },
        } as never);
        if (rows.length > 0) await conversions().insertMany(rows as never);
      };

      /** Every stored row of the written collections, made plain, in natural order. */
      const storedState = async () => {
        const now = Date.now();
        return {
          conversions: plainOf(await conversions().find({}).toArray(), now),
          lines: plainOf(await compensations().find({}).toArray(), now),
        };
      };

      /** What one call sends, answers and leaves, from a fresh store holding `rows`. */
      const run = async (
        rows: Row[],
        call: () => Promise<unknown>,
        lines: Row[] = [],
      ): Promise<{
        sent: typeof commands;
        answer: unknown;
        state: unknown;
      }> => {
        for (const collection of [
          offers,
          conversions,
          compensations,
          members,
          fees,
          termsVersions,
        ]) {
          await collection().deleteMany({});
        }
        await seed(rows.map((r) => ({ ...r })));
        if (lines.length > 0) {
          await compensations().insertMany(
            lines.map((l) => ({ ...l })) as never,
          );
        }
        commands.length = 0;
        recording = true;
        let answer: unknown;
        try {
          answer = await call();
        } finally {
          recording = false;
        }
        return {
          sent: commands.splice(0),
          answer: plainOf(answer, Date.now()),
          state: await storedState(),
        };
      };

      const quietLogger = () => {
        const lines: string[] = [];
        return {
          lines,
          log: (m: string) => lines.push(`log ${m}`),
          warn: (m: string) => lines.push(`warn ${m}`),
        };
      };
      const payload = {
        conversion_id: 7001,
        source: 'involve',
        provider_conversion_id: 'ORDER-1',
        conversion_status: 'pending',
        offer_id: 12,
        merchant_id: 78,
        offer_name: 'Legacy Shop',
        aff_sub1: `user_id:${MEMBER}`,
        payout: 12.5,
        sale_amount: 250,
        currency: 'USD',
        datetime_conversion: day(7),
        not_a_declared_field: 'dropped by the strict schema',
      };
      const involve = { conversion_id: 7001, source: 'involve' };
      const shop = {
        conversion_id: 7001,
        source: 'involve',
        offer_id: 5031,
        merchant_id: 103877,
        adv_sub5: '123456789|PREFERRED|ORDERED_IN_SAME_SHOP',
      };
      const refusal = {
        conversion_id: 7001,
        source: 'involve',
        aff_sub1: `user_id:${MEMBER}`,
        conversion_status: 'rejected',
        rejection_reason_type: 'cancelled_or_returned',
      };

      type Case = {
        name: string;
        env?: Record<string, string>;
        rows: Row[];
        old: () => Promise<unknown>;
        moved: () => Promise<unknown>;
        /** The write commands the case must send, in order (`[]` for a case that only reads). */
        writes: string[];
        /** Lines stored with the rows before the call. */
        lines?: Row[];
      };
      const CASES: Case[] = [
        {
          name: 'upsertLegacyConversion, a new row',
          rows: [],
          old: () =>
            models().conversionModel.findOneAndUpdate(
              { conversion_id: 7001 },
              { ...payload },
              { upsert: true, returnDocument: 'after' },
            ) as unknown as Promise<unknown>,
          moved: () => adapter.upsertLegacyConversion(7001, { ...payload }),
          writes: ['findAndModify'],
        },
        {
          name: 'upsertLegacyConversion, a stored row',
          rows: [order()],
          old: () =>
            models().conversionModel.findOneAndUpdate(
              { conversion_id: 7001 },
              { ...payload },
              { upsert: true, returnDocument: 'after' },
            ) as unknown as Promise<unknown>,
          moved: () => adapter.upsertLegacyConversion(7001, { ...payload }),
          writes: ['findAndModify'],
        },
        {
          name: 'stampUpsizeSnapshot, a purchase in the window',
          rows: [order({ conversion_status: 'pending' })],
          old: () =>
            stampUpsizeMaxCapSnapshot(
              {
                store: new MongoConversionTermsStoreAdapter(
                  models().conversionModel as never,
                  models().offerModel as never,
                ),
                offerModel: models().offerModel as never,
                enforceFrom: day(1),
              },
              { ...involve },
            ),
          moved: () => adapter.stampUpsizeSnapshot({ ...involve }, day(1)),
          writes: ['update'],
        },
        {
          name: 'stampPurchaseTerms, the live terms',
          rows: [order({ conversion_status: 'pending' })].map((r) => {
            const copy = { ...r };
            delete copy.terms_fee_percent;
            delete copy.terms_max_cap;
            return copy;
          }),
          old: () =>
            stampPurchaseTermsSnapshot(
              {
                store: new MongoConversionTermsStoreAdapter(
                  models().conversionModel as never,
                  models().offerModel as never,
                  models().feeRateModel as never,
                ),
                offerModel: models().offerModel as never,
                termsVersionModel: models().termsVersionModel as never,
                warn: () => undefined,
              },
              { ...involve },
              { firstStoredFrom: day(1) },
            ),
          moved: () =>
            adapter.stampPurchaseTerms({ ...involve }, day(1), () => undefined),
          writes: ['update'],
        },
        {
          name: 'stampPurchaseTerms, the terms the history replaced',
          env: { BRAND_TERMS_HISTORY_FROM: '2026-11-01T00:00:00.000Z' },
          rows: [order({ conversion_status: 'pending' })].map((r) => {
            const copy = { ...r };
            delete copy.terms_fee_percent;
            delete copy.terms_max_cap;
            return copy;
          }),
          old: () =>
            stampPurchaseTermsSnapshot(
              {
                store: new MongoConversionTermsStoreAdapter(
                  models().conversionModel as never,
                  models().offerModel as never,
                  models().feeRateModel as never,
                ),
                offerModel: models().offerModel as never,
                termsVersionModel: models().termsVersionModel as never,
                warn: () => undefined,
              },
              { ...involve },
              { firstStoredFrom: day(1) },
            ),
          moved: () =>
            adapter.stampPurchaseTerms({ ...involve }, day(1), () => undefined),
          writes: ['update'],
        },
        {
          name: 'stampProviderShop, a stamp',
          rows: [order()],
          old: () =>
            stampProviderShopAsOnMain(models().conversionModel, { ...shop }),
          moved: () => adapter.stampProviderShop({ ...shop }),
          writes: ['update'],
        },
        {
          name: 'stampProviderShop, a shop already stamped',
          rows: [order({ provider_shop_id: '555' })],
          old: () =>
            stampProviderShopAsOnMain(models().conversionModel, { ...shop }),
          moved: () => adapter.stampProviderShop({ ...shop }),
          writes: ['update'],
        },
        {
          name: 'lockConfirmedCashback, a lock',
          env: { CASHBACK_LOCK_ENABLED: '1' },
          rows: [order()],
          old: async () => {
            const logger = quietLogger();
            await lockConfirmedCashbackAndLog(
              {
                conversionModel: models().conversionModel as never,
                feeRateModel: models().feeRateModel as never,
              },
              { ...involve },
              'after_write',
              logger,
              { failClosed: false },
            );
            return logger.lines;
          },
          moved: async () => {
            const logger = quietLogger();
            await adapter.lockConfirmedCashback(
              { ...involve },
              'after_write',
              logger,
              false,
            );
            return logger.lines;
          },
          writes: ['update'],
        },
        {
          name: 'lockConfirmedCashback, a cap that is Off',
          env: { CASHBACK_LOCK_ENABLED: '1' },
          rows: [order({ terms_max_cap: 0 })],
          old: async () => {
            const logger = quietLogger();
            await lockConfirmedCashbackAndLog(
              {
                conversionModel: models().conversionModel as never,
                feeRateModel: models().feeRateModel as never,
              },
              { ...involve },
              'before_write',
              logger,
              { failClosed: true },
            );
            return logger.lines;
          },
          moved: async () => {
            const logger = quietLogger();
            await adapter.lockConfirmedCashback(
              { ...involve },
              'before_write',
              logger,
              true,
            );
            return logger.lines;
          },
          writes: ['update'],
        },
        {
          name: 'applyPartnerReversal, a take-back on the kept account',
          env: { PARTNER_REVERSAL_LINE_ENABLED: '1' },
          rows: [order()],
          old: () =>
            applyPartnerReversal(
              {
                conversionModel: models().conversionModel as never,
                offerModel: models().offerModel as never,
                feeRateModel: models().feeRateModel as never,
                walletAdjustmentModel: models().walletAdjustmentModel as never,
                userModel: models().userModel as never,
              },
              { ...refusal },
              {
                adapter: 'postback',
                authoritative: false,
                partnerWord: undefined,
              },
            ),
          moved: () =>
            adapter.applyPartnerReversal(
              { ...refusal },
              {
                adapter: 'postback',
                authoritative: false,
                partnerWord: undefined,
              },
            ),
          writes: ['insert', 'update'],
        },
        {
          name: 'applyPartnerReversal, a restore',
          env: { PARTNER_REVERSAL_LINE_ENABLED: '1' },
          rows: [
            order({
              partner_reversal_open_at: day(9),
              partner_reversal_count: 1,
            }),
          ],
          lines: [
            {
              _id: oid(1501),
              user_id: new Types.ObjectId(KEPT),
              type: 'debit',
              amount: 50,
              currency: 'THB',
              idempotency_key: `partner-reversal:${oid(701).toHexString()}:1:take_back`,
            },
          ],
          old: () =>
            applyPartnerReversal(
              {
                conversionModel: models().conversionModel as never,
                offerModel: models().offerModel as never,
                feeRateModel: models().feeRateModel as never,
                walletAdjustmentModel: models().walletAdjustmentModel as never,
                userModel: models().userModel as never,
              },
              { ...refusal, conversion_status: 'approved' },
              {
                adapter: 'authoritative_pull',
                authoritative: true,
                partnerWord: 'paid',
              },
            ),
          moved: () =>
            adapter.applyPartnerReversal(
              { ...refusal, conversion_status: 'approved' },
              {
                adapter: 'authoritative_pull',
                authoritative: true,
                partnerWord: 'paid',
              },
            ),
          writes: ['insert', 'update'],
        },
        {
          name: 'applyPartnerReversal, an operator refusal',
          rows: [
            order({
              partner_reversal_open_at: day(9),
              partner_reversal_count: 1,
            }),
          ],
          old: () =>
            applyPartnerReversal(
              {
                conversionModel: models().conversionModel as never,
                offerModel: models().offerModel as never,
                feeRateModel: models().feeRateModel as never,
                walletAdjustmentModel: models().walletAdjustmentModel as never,
                userModel: models().userModel as never,
              },
              { ...refusal },
              {
                adapter: 'admin',
                authoritative: false,
                partnerWord: undefined,
              },
            ),
          moved: () =>
            adapter.applyPartnerReversal(
              { ...refusal },
              {
                adapter: 'admin',
                authoritative: false,
                partnerWord: undefined,
              },
            ),
          writes: [],
        },
      ];

      it.each(CASES.map((c) => [c.name, c] as const))(
        '%s sends what the service sent, byte for byte, answers the same, leaves the same rows, and runs in no transaction',
        async (_name, c) => {
          for (const [key, value] of Object.entries(c.env ?? {})) {
            process.env[key] = value;
          }
          const old = await run(c.rows, c.old, c.lines);
          const moved = await run(c.rows, c.moved, c.lines);

          expect(moved.sent.length).toBeGreaterThan(0);
          expect(
            moved.sent
              .map((s) => s.name)
              .filter((name) =>
                ['update', 'insert', 'findAndModify', 'delete'].includes(name),
              ),
          ).toEqual(c.writes);
          expect(JSON.stringify(moved.sent)).toBe(JSON.stringify(old.sent));
          if (!c.name.startsWith('upsertLegacyConversion')) {
            expect(moved.answer).toEqual(old.answer);
          }
          expect(moved.state).toEqual(old.state);
          for (const { command } of moved.sent) {
            expect(command).not.toHaveProperty('autocommit');
            expect(command).not.toHaveProperty('startTransaction');
          }
        },
      );

      it('the upsert is one findAndModify on conversions by the id alone: the payload in a $set, the times Mongoose adds, the declared defaults on insert, upsert and new, no other option', async () => {
        await run([], () => Promise.resolve());
        commands.length = 0;
        recording = true;
        try {
          await adapter.upsertLegacyConversion(7001, { ...payload });
        } finally {
          recording = false;
        }

        expect(commands).toHaveLength(1);
        const { name, command } = commands[0] as {
          name: string;
          command: Record<string, unknown>;
        };
        expect(name).toBe('findAndModify');
        expect(command.findAndModify).toBe('conversions');
        expect(command.query).toEqual({ conversion_id: 7001 });
        expect(command.new).toBe(true);
        expect(command.upsert).toBe(true);
        const update = command.update as Record<
          string,
          Record<string, unknown>
        >;
        expect(Object.keys(update)).toEqual(['$setOnInsert', '$set']);
        // Mongoose casts the plain payload into a `$set` led by `updatedAt`,
        // then the declared fields in reverse order; the undeclared field is
        // dropped (strict schema).
        const { not_a_declared_field: _dropped, ...declared } = payload;
        expect(Object.keys(update.$set)).toEqual([
          'updatedAt',
          ...Object.keys(declared).reverse(),
        ]);
        expect(update.$set.updatedAt).toBe('<now>');
        expect(update.$setOnInsert.createdAt).toBe('<now>');
        // The whole command, keys in order: no sort, projection, write concern,
        // time limit or hint, and `remove` only as the driver's own false.
        expect(Object.keys(command)).toEqual([
          'findAndModify',
          'query',
          'remove',
          'new',
          'upsert',
          'update',
        ]);
        expect(command.remove).toBe(false);
      });

      it('drops a payload field the conversions schema does not declare, as the service write did', async () => {
        await adapter.upsertLegacyConversion(7001, { ...payload });

        const stored = (await conversions().findOne({
          conversion_id: 7001,
        })) as Row;
        expect(stored).not.toHaveProperty('not_a_declared_field');
        expect(stored.offer_name).toBe('Legacy Shop');
      });

      it('two writes of one new conversion id at once leave one row with the unique index production holds on conversion_id (conversion_id_1, S0.10); a write that loses the race rejects with the duplicate-key code alone', async () => {
        await conversions().createIndex(
          { conversion_id: 1 },
          { name: 'conversion_id_1', unique: true },
        );
        const losses: number[] = [];
        try {
          for (let round = 0; round < 20; round += 1) {
            await conversions().deleteMany({});
            const settled = await Promise.allSettled([
              adapter.upsertLegacyConversion(7001, { ...payload }),
              adapter.upsertLegacyConversion(7001, {
                ...payload,
                offer_name: 'Second Shop',
                payout: 44,
              }),
            ]);

            const rows = (await conversions()
              .find({ conversion_id: 7001 })
              .toArray()) as Row[];
            expect(rows).toHaveLength(1);
            expect(['Legacy Shop', 'Second Shop']).toContain(
              rows[0].offer_name,
            );
            expect(rows[0].payout).toBe(
              rows[0].offer_name === 'Legacy Shop' ? 12.5 : 44,
            );
            expect(settled.some((s) => s.status === 'fulfilled')).toBe(true);
            for (const outcome of settled) {
              if (outcome.status === 'rejected') {
                expect((outcome.reason as { code?: unknown }).code).toBe(11000);
                losses.push(round);
              }
            }
          }
        } finally {
          await conversions().dropIndex('conversion_id_1');
        }
        expect(losses.length).toBeLessThanOrEqual(20);
      });

      it("two reversals of one Confirmed order at once write one take-back line under the line collection's unique key (uniq_wallet_adjustment_user_command), and open the order once", async () => {
        process.env.PARTNER_REVERSAL_LINE_ENABLED = '1';
        await connection.model(WalletAdjustment.name).createIndexes();
        try {
          for (let round = 0; round < 12; round += 1) {
            await run([order()], () => Promise.resolve());
            const verdicts = await Promise.all([
              adapter.applyPartnerReversal(
                { ...refusal },
                {
                  adapter: 'postback',
                  authoritative: false,
                },
              ),
              adapter.applyPartnerReversal(
                { ...refusal },
                {
                  adapter: 'authoritative_pull',
                  authoritative: true,
                },
              ),
            ]);

            for (const verdict of verdicts) {
              expect(verdict.refuseNotice).toBe(true);
              expect(['take_back_recorded', 'take_back_repeat']).toContain(
                verdict.outcome,
              );
            }
            const lines = (await compensations()
              .find({ user_id: new Types.ObjectId(KEPT) })
              .toArray()) as Row[];
            expect(lines).toHaveLength(1);
            expect(lines[0].idempotency_key).toBe(
              `partner-reversal:${oid(701).toHexString()}:1:take_back`,
            );
            const stored = (await conversions().findOne({
              _id: oid(701),
            })) as Row;
            expect(stored.partner_reversal_count).toBe(1);
            expect(stored.partner_reversal_open_at).toBeInstanceOf(Date);
          }
        } finally {
          await compensations().dropIndexes();
        }
      });
    });

    describe('the Keep writes, on MongoDB (Part 10)', () => {
      const oid = (n: number) =>
        new Types.ObjectId(`6466a${String(n).padStart(19, '0')}`);
      const STORED_AT = new Date('2026-11-02T05:00:00.000Z');
      const KEEP = {
        keptBy: 'Synthetic Keeper',
        note: 'Asked the partner for the order export',
        now: new Date('2026-11-20T05:00:00.000Z'),
      };
      const OTHER_KEEP = {
        keptBy: 'Other Keeper',
        note: 'Waiting on the partner',
        now: new Date('2026-11-21T05:00:00.000Z'),
      };
      const NOTE = {
        by: 'Synthetic Editor',
        note: 'Partner confirmed the order',
        now: new Date('2026-11-22T05:00:00.000Z'),
      };
      const LEGACY = {
        at: '2026-10-01T03:00:00.000Z',
        by: 'Legacy Keeper',
        note: 'Kept before the record existed',
      };

      /** Open hold 7001: quarantined, a reason the reviewed release accepts, no release receipt, never kept. */
      const hold = (over: Row = {}): Row => ({
        _id: oid(1001),
        conversion_id: 7001,
        source: 'involve',
        conversion_status: 'quarantined',
        flag_reason: 'unmatched_attribution',
        createdAt: STORED_AT,
        updatedAt: STORED_AT,
        raw: { partner_field: 'synthetic partner payload' },
        ...over,
      });
      const kept = (version?: number): Row =>
        hold({
          hold_keep: {
            at: new Date('2026-11-18T05:00:00.000Z'),
            by: 'Synthetic Keeper',
            note: 'First keep note',
            ...(version === undefined ? {} : { version }),
          },
        });
      const legacy = (): Row =>
        hold({
          raw: {
            partner_field: 'synthetic partner payload',
            hold_kept_at: LEGACY.at,
            hold_kept_by: LEGACY.by,
            hold_kept_note: LEGACY.note,
          },
        });

      beforeEach(async () => {
        await conversions().deleteMany({});
      });

      /** Each update statement `run` sent, as plain JSON, its `updatedAt` a placeholder. */
      const updatesOf = async (run: () => Promise<unknown>) => {
        sent.length = 0;
        await run();
        return sent
          .filter((command) => command.name === 'update')
          .flatMap((command) => command.command.updates as Row[])
          .map((statement) =>
            JSON.parse(
              JSON.stringify(statement).replace(
                /"updatedAt":"[^"]+"/g,
                '"updatedAt":"<updatedAt>"',
              ),
            ),
          );
      };

      const conversionModel = () => connection.model(Conversion.name);

      it.each<
        [string, () => Row, () => Promise<unknown>, () => Promise<unknown>]
      >([
        [
          'the Keep',
          () => hold(),
          () => adapter.recordHoldKeep('7001', KEEP, null),
          () => recordQuarantineKeepAsOnMain(conversionModel(), '7001', KEEP),
        ],
        [
          'a note change on version 0',
          () => kept(),
          () =>
            adapter.recordHoldKeepNote(
              '7001',
              { ...NOTE, version: 0, legacy: null },
              null,
            ),
          () =>
            recordQuarantineKeepNoteAsOnMain(conversionModel(), '7001', {
              ...NOTE,
              version: 0,
              legacy: null,
            }),
        ],
        [
          'a note change on version 2',
          () => kept(2),
          () =>
            adapter.recordHoldKeepNote(
              '7001',
              { ...NOTE, version: 2, legacy: null },
              null,
            ),
          () =>
            recordQuarantineKeepNoteAsOnMain(conversionModel(), '7001', {
              ...NOTE,
              version: 2,
              legacy: null,
            }),
        ],
        [
          'a note change from the stamp',
          () => legacy(),
          () =>
            adapter.recordHoldKeepNote(
              '7001',
              { ...NOTE, version: 0, legacy: LEGACY },
              null,
            ),
          () =>
            recordQuarantineKeepNoteAsOnMain(conversionModel(), '7001', {
              ...NOTE,
              version: 0,
              legacy: LEGACY,
            }),
        ],
      ])(
        '%s sends the update statement the service sent on main, and stores the same row',
        async (_name, makeStored, moved, onMain) => {
          // A fresh fixture for each write: `structuredClone` would turn the
          // row's ObjectId into a plain object that no id lookup finds.
          await conversions().insertOne(makeStored() as never);
          const before = await updatesOf(onMain);
          const wroteBefore = await conversions().findOne({ _id: oid(1001) });
          await conversions().deleteMany({});
          await conversions().insertOne(makeStored() as never);
          const after = await updatesOf(moved);
          const wroteAfter = await conversions().findOne({ _id: oid(1001) });

          expect(before).toHaveLength(1);
          expect(after).toEqual(before);
          expect(wroteBefore).not.toBeNull();
          expect(wroteAfter).not.toBeNull();
          expect({ ...wroteAfter, updatedAt: null }).toEqual({
            ...wroteBefore,
            updatedAt: null,
          });
          expect(wroteBefore?.updatedAt).toBeInstanceOf(Date);
          expect(wroteAfter?.updatedAt).toBeInstanceOf(Date);
          expect(wroteAfter?.updatedAt).not.toEqual(STORED_AT);
        },
      );

      it('reads a conversion id given as numeric text as the number, as the schema casts it, and rejects text that is no number with a cast error', async () => {
        await conversions().insertOne(hold() as never);

        await expect(
          adapter.recordHoldKeep('not-a-number', KEEP, null),
        ).rejects.toMatchObject({ name: 'CastError' });
        await expect(
          adapter.recordHoldKeepNote(
            'not-a-number',
            { ...NOTE, version: 0, legacy: null },
            null,
          ),
        ).rejects.toMatchObject({ name: 'CastError' });
        await expect(adapter.recordHoldKeep('7001', KEEP, null)).resolves.toBe(
          true,
        );
        const stored = (await conversions().findOne({ _id: oid(1001) })) as Row;
        expect(stored.hold_keep).toEqual({
          at: KEEP.now,
          by: KEEP.keptBy,
          note: KEEP.note,
        });
      });

      it("sends each write on the caller's idle session (its lsid) with no transaction, and on a session of the driver's own without one", async () => {
        await conversions().insertMany([
          hold(),
          { ...kept(), _id: oid(1002), conversion_id: 7002 },
        ] as never);
        const session: ClientSession = await connection.startSession();
        try {
          sent.length = 0;
          await expect(
            adapter.recordHoldKeep(7001, KEEP, null, session),
          ).resolves.toBe(true);
          await expect(
            adapter.recordHoldKeepNote(
              7002,
              { ...NOTE, version: 0, legacy: null },
              null,
              session,
            ),
          ).resolves.toBe(true);
          await adapter.recordHoldKeep(7001, KEEP, null);
          const updates = sent.filter((command) => command.name === 'update');
          expect(updates).toHaveLength(3);
          const lsid = (command: SentCommand) =>
            mongo.BSON.EJSON.stringify(command.command.lsid);
          expect(lsid(updates[0])).toBe(mongo.BSON.EJSON.stringify(session.id));
          expect(lsid(updates[1])).toBe(mongo.BSON.EJSON.stringify(session.id));
          expect(lsid(updates[2])).not.toBe(
            mongo.BSON.EJSON.stringify(session.id),
          );
          // A retryable write carries a txnNumber outside a transaction too;
          // only a write inside one is sent with `autocommit: false`.
          for (const update of updates) {
            expect(update.command.autocommit).toBeUndefined();
          }
        } finally {
          await session.endSession();
        }
      });

      it('two Keeps of one hold in conflict, each in its own run: the one that wrote first keeps it, the other hits the write conflict, runs again and answers false, and the hold holds the first Keep whole', async () => {
        const transactions = new MongoTransactionAdapter(connection);
        await conversions().insertOne(hold() as never);
        let attempts = 0;
        let rivalAnswer: boolean | undefined;

        const answered = await transactions.run(async (tx) => {
          attempts += 1;
          const firstAttempt = attempts === 1;
          // The loser reads the hold first, so its snapshot is taken.
          await conversions().findOne(
            { _id: oid(1001) },
            { session: mongoSessionOf(tx) },
          );
          // The winner commits outside the loser's session, on the first attempt only.
          if (firstAttempt) {
            rivalAnswer = await adapter.recordHoldKeep(7001, KEEP, null);
          }
          // The loser then writes the same row: a write conflict on the first attempt.
          return adapter.recordHoldKeep(7001, OTHER_KEEP, tx);
        });

        expect(rivalAnswer).toBe(true);
        expect(attempts).toBe(2);
        expect(answered).toBe(false);
        const stored = (await conversions().findOne({
          _id: oid(1001),
        })) as Row;
        expect(stored.hold_keep).toEqual({
          at: KEEP.now,
          by: KEEP.keptBy,
          note: KEEP.note,
        });
        expect(stored.raw).toEqual({
          partner_field: 'synthetic partner payload',
          hold_kept_at: KEEP.now.toISOString(),
          hold_kept_by: KEEP.keptBy,
          hold_kept_note: KEEP.note,
        });
      });

      it('two note changes of one Keep on one version in conflict, each in its own run: the one that wrote first changes it, the other hits the write conflict, runs again and answers false, and the record holds the first change whole', async () => {
        const transactions = new MongoTransactionAdapter(connection);
        const OTHER_NOTE = {
          ...NOTE,
          by: 'Other Editor',
          note: 'One more week',
        };
        await conversions().insertOne(kept() as never);
        let attempts = 0;
        let rivalAnswer: boolean | undefined;

        const answered = await transactions.run(async (tx) => {
          attempts += 1;
          const firstAttempt = attempts === 1;
          await conversions().findOne(
            { _id: oid(1001) },
            { session: mongoSessionOf(tx) },
          );
          if (firstAttempt) {
            rivalAnswer = await adapter.recordHoldKeepNote(
              7001,
              { ...NOTE, version: 0, legacy: null },
              null,
            );
          }
          return adapter.recordHoldKeepNote(
            7001,
            { ...OTHER_NOTE, version: 0, legacy: null },
            tx,
          );
        });

        expect(rivalAnswer).toBe(true);
        expect(attempts).toBe(2);
        expect(answered).toBe(false);
        const stored = (await conversions().findOne({
          _id: oid(1001),
        })) as Row;
        expect((stored.hold_keep as Row).note_change).toEqual({
          note: NOTE.note,
          by: NOTE.by,
          at: NOTE.now,
        });
        expect((stored.hold_keep as Row).version).toBe(1);
      });
    });
  },
);
