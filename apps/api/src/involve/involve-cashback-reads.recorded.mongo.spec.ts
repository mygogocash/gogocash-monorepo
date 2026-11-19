import { HttpException } from '@nestjs/common';
import mongoose, { type Connection, type Model } from 'mongoose';

import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import {
  mongoCommandLog,
  recordedServiceCalls,
} from 'src/test-support/recorded-service-call';

import {
  assertInvolveCardAllowsCashback,
  assertInvolveProgrammeAllowsCashback,
  assertInvolveWrappedProgrammeAllowsCashback,
  involveProgrammeForbidsCashback,
} from '../offer/cashback-allowed';
import type { OfferCashbackAllowedPort } from '../offer/offer-cashback-allowed.port';
import { Offer, OfferSchema } from '../offer/schemas/offer.schema';
import { exactCommandLog } from '../offer/testing/exact-command-log';
import { MongoInvolveReadAdapter } from './involve-read.mongo.adapter';

/**
 * #6465 Part 5b, the cashback guard on option B. `InvolveService` no longer
 * hands the shared guard its Offer model: it hands it the reader
 * `InvolveReadPort.offerCashbackAllowedReads()` gives. The guard's rule is
 * the one copy in `offer/cashback-allowed.ts`.
 *
 * This spec proves the reader changes nothing the guard does. It replays,
 * unedited, the 15 recordings of `offer/cashback-allowed.recorded.mongo.spec.ts`
 * that cover the helpers the service calls (steps 01 to 12, 18, 23 and 24),
 * on the same stored offers, with the helpers called on the reader of a
 * `MongoInvolveReadAdapter` in place of the model. Each step compares the
 * answer (the 422 body included), the summarised commands, and every
 * command whole, in the order its keys were sent. The other 12 recordings
 * cover `programmeForbidsCashbackFor` and the brand names, which Involve
 * does not call; they stay with their own spec.
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

/** The recordings this spec does not replay: the helpers Involve never calls. */
const NOT_INVOLVE = [
  '13-forbids-for-involve.json',
  '14-forbids-for-accesstrade.json',
  '15-relinked-card-does-not-forbid-programme.json',
  '16-other-network-does-not-count.json',
  '17-invalid-id-reads-nothing.json',
  '19-brand-names.json',
  '20-brand-names-no-query.json',
  '21-brand-names-store-down.json',
  '22-brand-names-none-found.json',
  '25-id-as-numeric-text-reads.json',
  '26-legacy-row-counts-for-involve-only.json',
  '27-non-positive-and-fractional-ids-read-nothing.json',
];

describeLocalMongo(
  'the cashback guard on the reader InvolveReadPort hands out, replayed against the helper recordings (#6465 Part 5b)',
  () => {
    jest.setTimeout(120_000);
    let connection: Connection;
    let offers: Model<Offer>;
    // The effects are the ones the recordings were made with, on the same
    // collections, so each step's file compares whole.
    const replay = recordedServiceCalls(
      `${__dirname}/../test-support/recorded/offer-cashback-allowed`,
      {
        record: false,
        effects: {
          commands: mongoCommandLog(() => connection, ['offers', 'brands']),
          exact: exactCommandLog(() => connection, ['offers', 'brands']),
        },
      },
    );

    beforeAll(async () => {
      const database = `involve_cashback_reads_${process.pid}_${Date.now()}`;
      connection = await mongoose
        .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
          autoIndex: false,
          autoCreate: false,
          monitorCommands: true,
        })
        .asPromise();
      offers = connection.model(Offer.name, OfferSchema);
      await offers.createCollection();
      // The server's own unique `{ source, offer_id }` index refuses a seed
      // the real collection could not hold.
      await offers.createIndexes();
      // The offers the recordings were made on, row for row.
      await offers.collection.insertMany([
        { offer_id: 1001, source: 'involve', cashback_allowed: false },
        { offer_id: 1001, cashback_allowed: false },
        { offer_id: 1002, source: 'involve', cashback_allowed: true },
        { offer_id: 1003, source: 'involve' },
        { offer_id: 1004, source: 'involve', cashback_allowed: null },
        { offer_id: 1005, source: 'manual', cashback_allowed: false },
        { offer_id: 1005, source: 'optimise', cashback_allowed: false },
        { offer_id: 2001, source: 'involve', provider_offer_id: 1001 },
        { offer_id: 2001, provider_offer_id: 2001, cashback_allowed: true },
        {
          offer_id: 3001,
          source: 'involve',
          provider_offer_id: 4635,
          cashback_allowed: false,
        },
        {
          offer_id: 5002,
          source: 'involve',
          provider_offer_id: 9100,
          cashback_allowed: false,
        },
        {
          offer_id: 6001,
          source: 'involve',
          provider_offer_id: '6100',
          cashback_allowed: false,
        },
        { offer_id: 1732, source: 'involve', cashback_allowed: false },
        { offer_id: 1732, source: null, cashback_allowed: false },
        { offer_id: 777, source: 'accesstrade', cashback_allowed: false },
        { offer_id: 4648, source: 'involve', cashback_allowed: true },
        {
          offer_id: 5555,
          source: 'involve',
          provider_offer_id: 4648,
          cashback_allowed: false,
        },
        { offer_id: 3337, cashback_allowed: false },
        { offer_id: 7001, source: 'involve', provider_offer_id: '7100' },
        { offer_id: 7100, source: 'involve', cashback_allowed: false },
      ]);
    });

    afterAll(async () => {
      await connection?.dropDatabase().catch(() => undefined);
      await connection?.close();
      // Every recording of a helper Involve calls was replayed, and no other.
      expect(replay.unreplayed()).toEqual(NOT_INVOLVE);
    });

    /** The reader the service hands the guard, on the offers of this database. */
    const reads = (): OfferCashbackAllowedPort =>
      readerOver(offers).offerCashbackAllowedReads();

    it('replays the 15 recordings of the helpers Involve calls, byte for byte', async () => {
      await replay(
        '01-programme-missing',
        'assertInvolveProgrammeAllowsCashback:9999',
        () => caught(() => assertInvolveProgrammeAllowsCashback(reads(), 9999)),
      );
      await replay(
        '02-programme-flagged',
        'assertInvolveProgrammeAllowsCashback:1001',
        () => caught(() => assertInvolveProgrammeAllowsCashback(reads(), 1001)),
      );
      await replay(
        '03-programme-yes',
        'assertInvolveProgrammeAllowsCashback:1002',
        () => caught(() => assertInvolveProgrammeAllowsCashback(reads(), 1002)),
      );
      await replay(
        '04-programme-unanswered',
        'assertInvolveProgrammeAllowsCashback:1003',
        () => caught(() => assertInvolveProgrammeAllowsCashback(reads(), 1003)),
      );
      await replay(
        '05-programme-null',
        'assertInvolveProgrammeAllowsCashback:1004',
        () => caught(() => assertInvolveProgrammeAllowsCashback(reads(), 1004)),
      );
      await replay(
        '06-programme-other-networks',
        'assertInvolveProgrammeAllowsCashback:1005',
        () => caught(() => assertInvolveProgrammeAllowsCashback(reads(), 1005)),
      );
      await replay(
        '07-card-wraps-flagged-programme',
        'assertInvolveCardAllowsCashback:2001',
        () => caught(() => assertInvolveCardAllowsCashback(reads(), 2001)),
      );
      await replay(
        '08-card-own-row-flagged',
        'assertInvolveCardAllowsCashback:3001',
        () => caught(() => assertInvolveCardAllowsCashback(reads(), 3001)),
      );
      await replay(
        '09-wrapped-programme-forbids',
        'assertInvolveWrappedProgrammeAllowsCashback:9100',
        () =>
          caught(() =>
            assertInvolveWrappedProgrammeAllowsCashback(reads(), 9100),
          ),
      );
      await replay(
        '10-programme-forbids-by-offer-id',
        'involveProgrammeForbidsCashback:1001',
        () => caught(() => involveProgrammeForbidsCashback(reads(), 1001)),
      );
      await replay(
        '11-programme-forbids-by-provider-id',
        'involveProgrammeForbidsCashback:9100',
        () => caught(() => involveProgrammeForbidsCashback(reads(), 9100)),
      );
      await replay(
        '12-text-provider-id-does-not-forbid',
        'involveProgrammeForbidsCashback:6100',
        () => caught(() => involveProgrammeForbidsCashback(reads(), 6100)),
      );
      await replay(
        '18-store-down-exists',
        'involveProgrammeForbidsCashback:store-down',
        () =>
          caught(() =>
            involveProgrammeForbidsCashback(
              readerOver(storeDownOffer() as never).offerCashbackAllowedReads(),
              1001,
            ),
          ),
      );
      await replay(
        '23-card-wraps-flagged-programme-stored-as-text',
        'assertInvolveCardAllowsCashback:7001',
        () => caught(() => assertInvolveCardAllowsCashback(reads(), 7001)),
      );
      await replay(
        '24-card-allowed',
        'assertInvolveCardAllowsCashback:1002',
        () => caught(() => assertInvolveCardAllowsCashback(reads(), 1002)),
      );
    });
  },
);

/** The Involve read adapter on an offer model; the reader reads the offers only. */
function readerOver(offerModel: Model<Offer>): MongoInvolveReadAdapter {
  return new MongoInvolveReadAdapter(
    offerModel,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
  );
}

/** The answer of one helper call, as the recordings hold it. */
async function caught(run: () => Promise<unknown>): Promise<unknown> {
  try {
    const value = await run();
    return { ok: true, value: value === undefined ? null : value };
  } catch (error) {
    if (error instanceof HttpException) {
      return {
        ok: false,
        name: error.constructor.name,
        status: error.getStatus(),
        response: error.getResponse(),
      };
    }
    return {
      ok: false,
      name: error instanceof Error ? error.name : 'unknown',
      message: error instanceof Error ? error.message : String(error),
    };
  }
}

/** An offer model whose every read fails, as the recording's store-down step had. */
function storeDownOffer(): { exists: () => Promise<never> } {
  return {
    exists: () => Promise.reject(new Error('store down')),
  };
}
