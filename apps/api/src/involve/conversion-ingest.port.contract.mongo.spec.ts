import mongoose, { type Connection, Types } from 'mongoose';

import {
  WalletAdjustment,
  WalletAdjustmentSchema,
} from 'src/admin/wallets/schemas/wallet-adjustment.schema';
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
import {
  Conversion,
  ConversionSchema,
} from 'src/withdraw/schemas/conversion.schema';

import { MongoConversionIngestAdapter } from './conversion-ingest.mongo.adapter';
import {
  describeConversionIngestPortContract,
  type ConversionIngestContractHarness,
} from './conversion-ingest.port.contract';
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

const FAILING_ROWS = 'conversion_ingest_failing_rows';
const FAILING_OFFERS = 'conversion_ingest_failing_offers';
const FAILING_LINKS = 'conversion_ingest_failing_deeplinks';
const FAILING_CONVERSIONS = 'conversion_ingest_failing_conversions';
const FAILING_ACTIVATIONS = 'conversion_ingest_failing_activations';
const FAILING_COMPENSATIONS = 'conversion_ingest_failing_walletadjustments';

const OFFER_ID_FIELDS = ['_id'] as const;
const LINK_ID_FIELDS = ['_id', 'user_id'] as const;
const CONVERSION_ID_FIELDS = ['_id', 'user_id', 'activation_event_id'] as const;
const ACTIVATION_ID_FIELDS = ['_id'] as const;
const COMPENSATION_ID_FIELDS = ['_id', 'user_id'] as const;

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
    const sent: SentCommand[] = [];
    const updateEvents: UpdateEvent[] = [];

    const offers = () => connection.collection('offers');
    const links = () => connection.collection('deeplinks');
    const conversions = () => connection.collection('conversions');
    const activations = () =>
      connection.collection('gogosense_activation_events');
    const compensations = () => connection.collection('walletadjustments');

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
      ]) {
        await createFailingView(connection, FAILING_ROWS, view);
      }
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
      brokenPort: () => brokenAdapter,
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
  },
);
