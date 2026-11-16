import mongoose from 'mongoose';

import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';

import type { FallbackFxRefusal } from './fallback-fx-sanity';
import { FallbackFxRefusalAlertService } from './fallback-fx-refusal-alert.service';
import { MongoFxAdapter } from './fx.mongo.adapter';
import {
  FxSourceHealth,
  FxSourceHealthSchema,
} from './schemas/fx-source-health.schema';

/**
 * #5907 review L1 against a REAL Mongo: one row per refused currency, its
 * refused pairs kept by aggregation-pipeline updates. The unit spec fakes the
 * model, so only a real server shows that `$setUnion`, `$setDifference`, the
 * gap restart and the `$size: 0` delete do what the service says, through
 * Mongoose 9 (`updatePipeline`, the schema's timestamps). Skipped unless
 * QA_LOCAL_MONGO_URI (or MONGO_URI) is a loopback server, as the other
 * *.mongo.spec.ts suites; runs in its own database, dropped in afterAll.
 */
const baseMongoUri = optionalLocalMongoUri(
  process.env.QA_LOCAL_MONGO_URI ?? process.env.MONGO_URI,
);
const suite = baseMongoUri ? describe : describe.skip;

/** Sunday 12:00 in Bangkok (05:00 UTC). */
const AT = new Date('2026-11-08T05:00:00.000Z');
const MINUTE_MS = 60 * 1000;
const HOUR_MS = 60 * MINUTE_MS;
const later = (ms: number) => new Date(AT.getTime() + ms);

const refusal = (code: string): FallbackFxRefusal => ({
  code,
  rate: 1,
  reason: 'outside_band',
  detail: 'x',
});

suite('Fallback FX refusal rows on a real Mongo (#5907 review L1)', () => {
  jest.setTimeout(120_000);

  const database = `fallback_fx_refusal_${process.pid}_${Date.now()}`;
  const mongoUri = baseMongoUri
    ? localMongoDatabaseUri(baseMongoUri, database)
    : '';
  let connection: mongoose.Connection;
  let healthModel: mongoose.Model<FxSourceHealth>;
  let dispatch: jest.Mock;
  let service: FallbackFxRefusalAlertService;

  beforeAll(async () => {
    connection = await mongoose
      .createConnection(mongoUri, { autoIndex: false, autoCreate: false })
      .asPromise();
    healthModel = connection.model<FxSourceHealth>(
      FxSourceHealth.name,
      FxSourceHealthSchema,
    );
  });

  beforeEach(async () => {
    await healthModel.deleteMany({});
    dispatch = jest.fn().mockResolvedValue({ status: 'sent' });
    service = new FallbackFxRefusalAlertService(
      new MongoFxAdapter({} as never, healthModel),
      { dispatch } as never,
    );
  });

  afterAll(async () => {
    await connection?.dropDatabase();
    await connection?.close();
  });

  async function row(id = 'fallback-fx-refused:VND') {
    return healthModel.findById(id).lean().exec();
  }

  it('given one slipped currency refused in three tables > then one row lists every pair, and one email at 6 hours lists the tables', async () => {
    await service.recordRefusal(
      'VND',
      'VND',
      [refusal('USD'), refusal('THB')],
      AT,
    );
    await service.recordRefusal('USD', 'VND', [refusal('VND')], later(1));
    await service.recordRefusal('MYR', 'VND', [refusal('VND')], later(2));
    // The same pair again adds nothing.
    await service.recordRefusal('USD', 'VND', [refusal('VND')], later(3));

    const stored = await row();
    expect([...(stored?.refused_pairs ?? [])].sort()).toEqual([
      'MYR:VND',
      'USD:VND',
      'VND:THB',
      'VND:USD',
    ]);
    expect(stored?.failing_since).toEqual(AT);
    expect(stored?.last_failed_at).toEqual(later(3));
    expect(await healthModel.countDocuments()).toBe(1);
    expect(dispatch).not.toHaveBeenCalled();

    await service.recordRefusal(
      'VND',
      'VND',
      [refusal('USD')],
      later(6 * HOUR_MS),
    );
    await service.recordRefusal(
      'USD',
      'VND',
      [refusal('VND')],
      later(6 * HOUR_MS + 10 * MINUTE_MS),
    );

    expect(dispatch).toHaveBeenCalledTimes(1);
    expect(dispatch.mock.calls[0][0]).toEqual(
      expect.objectContaining({
        occurrenceId: 'fx-fallback-rate-refused:VND:2026-11-08T05:00:00.000Z',
        vars: expect.objectContaining({
          currency: 'VND',
          fxBases: 'MYR, USD, VND',
        }),
      }),
    );
  });

  it('given some pairs accepted again > then they come off the row and the episode goes on; given the last accepted > then the row is deleted', async () => {
    await service.recordRefusal(
      'VND',
      'VND',
      [refusal('USD'), refusal('THB')],
      AT,
    );
    await service.recordRefusal('USD', 'VND', [refusal('VND')], AT);

    // The USD table keeps VND: that pair is off VND's row.
    await service.recordAcceptance('USD', ['VND', 'THB'], later(MINUTE_MS));
    expect([...((await row())?.refused_pairs ?? [])].sort()).toEqual([
      'VND:THB',
      'VND:USD',
    ]);

    // The VND table keeps USD only: THB is still refused.
    await service.recordAcceptance('VND', ['USD'], later(2 * MINUTE_MS));
    expect((await row())?.refused_pairs).toEqual(['VND:THB']);
    expect((await row())?.failing_since).toEqual(AT);

    await service.recordAcceptance('VND', ['THB', 'MYR'], later(3 * MINUTE_MS));
    expect(await row()).toBeNull();
  });

  it('given a refusal later than the acceptance that empties the row > then the row is kept, and its episode with it', async () => {
    await service.recordRefusal('USD', 'VND', [refusal('VND')], AT);
    await service.recordRefusal('MYR', 'VND', [refusal('VND')], later(HOUR_MS));

    // An acceptance from a screen older than the last refusal arrives late.
    await service.recordAcceptance('USD', ['VND'], later(30 * MINUTE_MS));
    await service.recordAcceptance('MYR', ['VND'], later(30 * MINUTE_MS));

    const kept = await row();
    expect(kept?.refused_pairs).toEqual([]);
    expect(kept?.failing_since).toEqual(AT);
  });

  it('given a silence longer than the gap > then the count and the list of pairs start again', async () => {
    await service.recordRefusal('USD', 'VND', [refusal('VND')], AT);
    await service.recordRefusal(
      'MYR',
      'VND',
      [refusal('VND')],
      later(6 * HOUR_MS + MINUTE_MS),
    );

    const restarted = await row();
    expect(restarted?.refused_pairs).toEqual(['MYR:VND']);
    expect(restarted?.failing_since).toEqual(later(6 * HOUR_MS + MINUTE_MS));
    expect(dispatch).not.toHaveBeenCalled();
  });

  it('given accepted rates no row lists > then no row is created or touched, and the BOT row is never touched', async () => {
    await healthModel.collection.insertOne({
      _id: 'bot.or.th/Stat-ExchangeRate/v2/DAILY_AVG_EXG_RATE',
      failing_since: AT,
      last_failed_at: AT,
    } as never);

    await service.recordAcceptance('USD', ['VND', 'THB'], AT);

    expect(await healthModel.countDocuments()).toBe(1);
  });
});
