import mongoose, { Connection, Model, Types } from 'mongoose';
import { QuestConversionLifecycleService } from 'src/quest-task-engine/conversion-lifecycle.service';
import { MongoConversionLifecycleAdapter } from 'src/quest-task-engine/conversion-lifecycle.mongo.adapter';
import {
  QuestConversionQuarantine,
  QuestConversionQuarantineSchema,
} from 'src/quest-task-engine/schemas/quest-conversion-quarantine.schema';
import {
  QuestConversionTransition,
  QuestConversionTransitionSchema,
} from 'src/quest-task-engine/schemas/quest-conversion-transition.schema';
import {
  QuestOutbox,
  QuestOutboxSchema,
} from 'src/quest-task-engine/schemas/quest-outbox.schema';
import { Offer, OfferSchema } from 'src/offer/schemas/offer.schema';
import { User, UserSchema } from 'src/user/schemas/user.schema';
import { buildApprovedUserConversionsFilter } from 'src/withdraw/conversion-user-id.util';
import {
  Conversion,
  ConversionSchema,
} from 'src/withdraw/schemas/conversion.schema';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from '../test-support/local-mongo-uri';
import { ConversionIngestService } from './conversion-ingest.service';
import { MongoConversionIngestAdapter } from './conversion-ingest.mongo.adapter';
import { Deeplink, DeeplinkSchema } from './schemas/deeplink.schema';

/*
 * #3095, the owner's rule "GGC gets paid = member gets paid", against a REAL
 * Mongo, on the writer production runs today (the lifecycle's legacy path).
 * The unit and lifecycle specs fake the store and the member read, so only
 * this suite shows that the member is read lean through the real projection
 * and sees the flags the User schema declares, that the Conversion schema
 * keeps the receipt the pull writes (a strict schema drops what it does not
 * declare), and that an accepted order reaches, and stays out of, the
 * withdrawable balance. Skipped unless QA_LOCAL_MONGO_URI is a loopback URI;
 * runs in its own database, dropped in afterAll. Run it with `npm run
 * test:mongo -w gogocash-api --
 * src/involve/conversion-ingest.no-click-pull.mongo.spec.ts`.
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

const SWITCH = 'PULL_ACCEPTS_NO_CLICK_ORDERS_ENABLED';

describeLocalMongo(
  'the Involve pull accepts an order with no click record (local Mongo, #3095)',
  () => {
    jest.setTimeout(60_000);
    const databaseName = `gogocash_no_click_pull_${process.pid}_${Date.now()}`;
    const DAY_MS = 24 * 60 * 60 * 1000;
    let connection: Connection;
    let conversionModel: Model<Conversion>;
    let ingest: ConversionIngestService;
    let previousSwitch: string | undefined;
    let nextConversionId = 8100;

    // A fresh id for every order, so no test reads another's row.
    const conversionId = () => (nextConversionId += 1);

    // The members have no mint: no deeplinks are ever inserted, which is the
    // whole point. `extra` closes, disables or merges the account. The users
    // collection keeps the app's unique index on `id_firebase`, so each member
    // carries its own value.
    async function member(extra: Record<string, unknown> = {}) {
      const id = new Types.ObjectId();
      await connection.collection('users').insertOne({
        _id: id,
        id_firebase: `firebase-${id.toHexString()}`,
        market: 'TH',
        ...extra,
      });
      return id;
    }

    const withdrawable = (memberId: Types.ObjectId) =>
      conversionModel.countDocuments(
        buildApprovedUserConversionsFilter(memberId),
      );

    const stored = (id: number) =>
      conversionModel
        .findOne({ conversion_id: id })
        .lean<Record<string, unknown>>();

    const pull = (
      id: number,
      memberId: Types.ObjectId,
      over: Record<string, unknown> = {},
    ) =>
      ingest.upsertFromAuthoritativePull(
        {
          conversion_id: id,
          offer_id: 10,
          merchant_id: 77,
          offer_name: 'Shop',
          conversion_status: 'approved',
          datetime_conversion: new Date(Date.now() - 2 * DAY_MS),
          currency: 'THB',
          sale_amount: 1000,
          payout: 50,
          aff_sub1: `user_id:${memberId.toHexString()}`,
          ...over,
        },
        'involve',
      );

    const involveStamp = (at: Date) => {
      const pad = (n: number) => String(n).padStart(2, '0');
      return (
        `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())} ` +
        `${pad(at.getHours())}:${pad(at.getMinutes())}:${pad(at.getSeconds())}`
      );
    };

    const postback = (id: number, memberId: Types.ObjectId, status: string) =>
      ingest.upsertFromPostback({
        conversion_id: String(id),
        offer_id: '10',
        offer_name: 'Shop',
        datetime_conversion: involveStamp(new Date(Date.now() - 2 * DAY_MS)),
        payout: '50',
        sale_amount: '1000',
        aff_sub: `user_id:${memberId.toHexString()}`,
        status,
      });

    beforeAll(async () => {
      previousSwitch = process.env[SWITCH];
      connection = await mongoose
        .createConnection(localMongoDatabaseUri(baseMongoUri!, databaseName))
        .asPromise();
      conversionModel = connection.model(Conversion.name, ConversionSchema);
      const offerModel = connection.model(Offer.name, OfferSchema);
      const deeplinkModel = connection.model(Deeplink.name, DeeplinkSchema);
      const userModel = connection.model(User.name, UserSchema);
      const lifecycle = new QuestConversionLifecycleService(
        connection,
        new MongoConversionLifecycleAdapter(
          conversionModel as never,
          connection.model(
            QuestConversionTransition.name,
            QuestConversionTransitionSchema,
          ) as never,
          connection.model(
            QuestConversionQuarantine.name,
            QuestConversionQuarantineSchema,
          ) as never,
          connection.model(QuestOutbox.name, QuestOutboxSchema) as never,
          connection,
        ),
        // Production today: no task-v2 fence, so the legacy writer runs.
        { durableJournalRequired: async () => false } as never,
        {} as never,
      );
      ingest = new ConversionIngestService(
        conversionModel as never,
        offerModel as never,
        new MongoConversionIngestAdapter(
          offerModel as never,
          deeplinkModel as never,
          conversionModel as never,
          undefined as never,
          undefined as never,
          userModel as never,
        ),
        userModel as never,
        lifecycle,
      );
      // Schemas are autoIndex:false; build the production index set.
      await conversionModel.createIndexes();
      await connection
        .collection('offers')
        .insertOne({ offer_id: 10, source: 'involve', merchant_id: 77 });
    });

    beforeEach(() => {
      process.env[SWITCH] = '1';
    });

    afterAll(async () => {
      if (previousSwitch === undefined) delete process.env[SWITCH];
      else process.env[SWITCH] = previousSwitch;
      await connection?.dropDatabase();
      await connection?.close();
    });

    it('given a postback that held an order, when the pull reads it > then it is lifted, receipted and withdrawable', async () => {
      const memberId = await member();
      const id = conversionId();

      // A postback alone never releases the order, switch on or not.
      await postback(id, memberId, 'pending');
      expect(await stored(id)).toMatchObject({
        conversion_status: 'quarantined',
        flag_reason: 'unmatched_attribution',
      });
      expect(await withdrawable(memberId)).toBe(0);

      await pull(id, memberId, { conversion_status: 'approved' });

      expect(await stored(id)).toMatchObject({
        conversion_status: 'approved',
        flagged: false,
        hold_release: {
          at: expect.any(Date),
          by: 'authoritative_pull',
          reason: 'unmatched_attribution',
        },
        raw: expect.objectContaining({
          attribution_receipt_source: 'authoritative_pull_no_click',
          released_by: 'authoritative_pull',
        }),
      });
      expect(await withdrawable(memberId)).toBe(1);
    });

    it('given an order the pull reads first > then it is stored accepted, with the receipt the schema keeps', async () => {
      const memberId = await member();
      const id = conversionId();

      await pull(id, memberId);

      expect(await stored(id)).toMatchObject({
        conversion_status: 'approved',
        hold_release: {
          at: expect.any(Date),
          by: 'authoritative_pull',
          reason: 'unmatched_attribution',
        },
      });
      expect((await stored(id))?.flagged).not.toBe(true);
      expect(await withdrawable(memberId)).toBe(1);
    });

    it('given the switch is turned off after the pull accepted an order > then it is not held again and a later rejection lands', async () => {
      const memberId = await member();
      const pending = conversionId();
      const approved = conversionId();
      await pull(pending, memberId, { conversion_status: 'pending' });
      await pull(approved, memberId);
      expect(await withdrawable(memberId)).toBe(1);

      delete process.env[SWITCH];
      await pull(pending, memberId, { conversion_status: 'pending' });
      expect((await stored(pending))?.conversion_status).toBe('pending');

      await pull(approved, memberId, { conversion_status: 'rejected' });
      expect((await stored(approved))?.conversion_status).toBe('rejected');
      expect(await withdrawable(memberId)).toBe(0);
    });

    it.each([
      ['disabled', { disabled: true }],
      ['anonymized', { anonymized_at: new Date('2026-10-01T00:00:00.000Z') }],
      [
        'scheduled for deletion',
        { deletion_scheduled_for: new Date('2026-12-01T00:00:00.000Z') },
      ],
      [
        'asked to be deleted',
        { deletion_requested_at: new Date('2026-11-01T00:00:00.000Z') },
      ],
    ])(
      'given the member is %s > then the order stays held and out of the balance',
      async (_name, flags) => {
        const memberId = await member(flags);
        const id = conversionId();

        await pull(id, memberId);

        expect(await stored(id)).toMatchObject({
          conversion_status: 'quarantined',
          flag_reason: 'unmatched_attribution',
        });
        expect((await stored(id))?.hold_release).toBeUndefined();
        expect(await withdrawable(memberId)).toBe(0);
      },
    );

    it('given the member was merged into another account > then the order stays held', async () => {
      const keptId = await member();
      const closedId = await member({ merged_into_user_id: keptId });
      const id = conversionId();

      await pull(id, closedId);

      expect(await stored(id)).toMatchObject({
        conversion_status: 'quarantined',
        flag_reason: 'unmatched_attribution',
      });
      expect((await stored(id))?.hold_release).toBeUndefined();
    });

    it('given a person Kept the held order > then the pull does not lift it', async () => {
      const memberId = await member();
      const id = conversionId();
      await postback(id, memberId, 'pending');
      // What the Held screen's Keep writes: the record, on a top-level field.
      await conversionModel.collection.updateOne(
        { conversion_id: id },
        {
          $set: {
            hold_keep: {
              at: new Date(),
              by: 'ops@gogocash.co',
              note: 'The member looks wrong: kept for a check',
            },
          },
        },
      );
      expect(await stored(id)).toMatchObject({
        hold_keep: expect.objectContaining({ by: 'ops@gogocash.co' }),
      });

      await pull(id, memberId, { conversion_status: 'approved' });

      expect(await stored(id)).toMatchObject({
        conversion_status: 'quarantined',
        flag_reason: 'unmatched_attribution',
        flagged: true,
        hold_keep: expect.objectContaining({ by: 'ops@gogocash.co' }),
      });
      expect((await stored(id))?.hold_release).toBeUndefined();
      expect(await withdrawable(memberId)).toBe(0);
    });

    it('given the partner turned the order down > then it stays held', async () => {
      const memberId = await member();
      const id = conversionId();

      await pull(id, memberId, { conversion_status: 'rejected' });

      expect(await stored(id)).toMatchObject({
        conversion_status: 'quarantined',
        flag_reason: 'unmatched_attribution',
      });
      expect(await withdrawable(memberId)).toBe(0);
    });

    it('given an amount out of range > then the integrity guard still holds it, with no receipt', async () => {
      const memberId = await member();
      const id = conversionId();

      await pull(id, memberId, { payout: 20_000_000 });

      expect(await stored(id)).toMatchObject({
        conversion_status: 'quarantined',
        flag_reason: 'amount_out_of_range',
      });
      expect((await stored(id))?.hold_release).toBeUndefined();
    });

    it('given the switch is off > then the pull holds the order as before', async () => {
      delete process.env[SWITCH];
      const memberId = await member();
      const id = conversionId();

      await pull(id, memberId);

      expect(await stored(id)).toMatchObject({
        conversion_status: 'quarantined',
        flag_reason: 'unmatched_attribution',
      });
      expect((await stored(id))?.hold_release).toBeUndefined();
      expect(await withdrawable(memberId)).toBe(0);
    });
  },
);
