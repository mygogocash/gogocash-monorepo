import mongoose, { type Connection, Types } from 'mongoose';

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
 * #6466 Part 4 (and Part 5 for the conversion reads): the conversion ingest's
 * port on a real MongoDB replica set. Skipped unless QA_LOCAL_MONGO_URI is a
 * loopback URI (`npm run test:mongo`).
 *
 * The collections are made without their production indexes, as the links
 * read runs today (an unindexed lookup), and so that natural order is the
 * order rows were stored: an index on `createdAt` would return the right
 * first link even if the adapter dropped its sort. The conversions are made
 * without theirs too, so rows of different networks may share a conversion
 * id, as they may in the collection.
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

type Row = Record<string, unknown>;

const FAILING_ROWS = 'conversion_ingest_failing_rows';
const FAILING_OFFERS = 'conversion_ingest_failing_offers';
const FAILING_LINKS = 'conversion_ingest_failing_deeplinks';
const FAILING_CONVERSIONS = 'conversion_ingest_failing_conversions';

const OFFER_ID_FIELDS = ['_id'] as const;
const LINK_ID_FIELDS = ['_id', 'user_id'] as const;
const CONVERSION_ID_FIELDS = ['_id', 'user_id', 'activation_event_id'] as const;

/** A read the driver sent, as the command monitor saw it. */
type SentCommand = { name: string; command: Record<string, unknown> };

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

    const offers = () => connection.collection('offers');
    const links = () => connection.collection('deeplinks');
    const conversions = () => connection.collection('conversions');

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
        if (event.commandName === 'find' || event.commandName === 'aggregate') {
          sent.push({
            name: event.commandName,
            command: event.command as Record<string, unknown>,
          });
        }
      });
      adapter = new MongoConversionIngestAdapter(
        connection.model(Offer.name, OfferSchema) as never,
        connection.model(Deeplink.name, DeeplinkSchema) as never,
        connection.model(Conversion.name, ConversionSchema) as never,
      );

      await connection
        .collection(FAILING_ROWS)
        .insertOne({ _id: 'seed' } as never);
      for (const view of [FAILING_OFFERS, FAILING_LINKS, FAILING_CONVERSIONS]) {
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
      },
      storeOffers: (rows) => insert(offers, rows, OFFER_ID_FIELDS),
      storeLinks: (rows) => insert(links, rows, LINK_ID_FIELDS),
      storeConversions: (rows) =>
        insert(conversions, rows, CONVERSION_ID_FIELDS),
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
      });

      it('keeps the collection names the service always used', () => {
        expect(offers().collectionName).toBe('offers');
        expect(links().collectionName).toBe('deeplinks');
        expect(
          connection.model(Conversion.name).collection.collectionName,
        ).toBe('conversions');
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
    });
  },
);
