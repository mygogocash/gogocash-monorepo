import { Logger } from '@nestjs/common';
import mongoose, { Types, type Connection, type Model } from 'mongoose';

import { Deeplink, DeeplinkSchema } from 'src/involve/schemas/deeplink.schema';
import { Offer, OfferSchema } from 'src/offer/schemas/offer.schema';
import { FeeRate, FeeRateSchema } from 'src/withdraw/schemas/feeRate.schema';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import type { EffectSource } from 'src/test-support/recorded-response';
import {
  mongoCommandLog,
  recordedServiceCalls,
} from 'src/test-support/recorded-service-call';

import { MongoImpactAdapter } from './impact.mongo.adapter';
import { ImpactAffiliateProvider } from './impact.provider';

/**
 * #6398 Part 2. The commands the Impact provider sends, recorded on the code
 * before the module joins the data-access layer list. The provider has no
 * route of its own, so each public method that reaches the database is
 * replayed on a real MongoDB (`npm run test:mongo`; skipped unless
 * QA_LOCAL_MONGO_URI is a loopback URI) and compared with a file under
 * `src/test-support/recorded/impact/`: the call, what it answered, the Nest
 * log lines, the driver commands on `offers`, `feerates` and `deeplinks`, the
 * rows left behind and the calls the Manual fee flag sent to the admin
 * activity stand-in.
 *
 * The partner is never called. The provider reaches the Partner API only
 * through `ImpactService.getActiveContracts`, so that is the one stand-in
 * (`contracts`); `ImpactService` and its HTTP client are not built. The
 * credentials are obviously synthetic. The clock is frozen at 12:00 on 15 Nov
 * 2026 in Bangkok. A failing store is a spy on the real model that rejects
 * once with "mongo down". `recordedServiceCalls` keeps no `maxTimeMS` and no
 * `timestamps: false` option; the second shows as the absence of an
 * `updatedAt` in the update.
 */
const RECORDED_NOW = new Date('2026-11-15T05:00:00.000Z');
const USER = '64b000000000000000000001';
const OTHER = '64b000000000000000000002';
const BRAND = '65b000000000000000000001';
const SWITCH = 'IMPACT_CATALOGUE_REFRESH_ENABLED';
const FEE_SWITCH = 'PROGRAM_MANUAL_FEE_ENABLED';
const GATE = 'IMPACT_ACTIVE_CONTRACT_GATE';
const SID = 'IMPACT_ACCOUNT_SID';
const TOKEN = 'IMPACT_AUTH_TOKEN';
const SHOP = 'https://shop.example.test/item?a=1';

const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

const WATCHED = ['offers', 'feerates', 'deeplinks'];

type Contract = Record<string, unknown>;

const contract = (campaignId: string, rate: string): Contract => ({
  Id: `C-${campaignId}`,
  CampaignId: campaignId,
  Status: 'ACTIVE',
  HasCampaignTerms: false,
  Terms: {
    Currency: 'USD',
    EventPayouts: [{ EventTypeName: 'Online Sale', DefaultPayoutRate: rate }],
  },
});

/** The stored Impact programmes the sync steps read and rewrite. */
const SYNC_ROWS = () => [
  {
    _id: new Types.ObjectId('65c000000000000000000001'),
    source: 'impact',
    offer_id: 910001,
    brand_id: BRAND,
    fee_mode: 'manual',
    commission_store: 35,
    countries_iso: ['TH'],
    sync_mode: 'managed',
    commissions: [{ Commission: '35% - 45%' }],
  },
  {
    source: 'impact',
    offer_id: 910002,
    sync_mode: 'managed',
    commissions: [{ Commission: '10%' }],
  },
  {
    source: 'impact',
    offer_id: 910003,
    sync_mode: 'manual',
    commissions: [{ Commission: '7%' }],
  },
  {
    source: 'impact',
    offer_id: 910005,
    commissions: [{ Commission: '2%' }],
  },
  {
    source: 'involve',
    offer_id: 910004,
    commissions: [{ Commission: '4%' }],
  },
];

/** The stored Impact programmes the mint and the refreshOffer steps read. */
const MINT_ROWS = () => [
  {
    source: 'impact',
    offer_id: 920001,
    tracking_link: 'https://impact.example.test/c/920001',
    allows_deep_linking: true,
    commissions: [{ Commission: '5%' }],
  },
  {
    source: 'impact',
    offer_id: 920002,
    tracking_link: 'https://impact.example.test/c/920002',
    allows_deep_linking: false,
  },
  { source: 'impact', offer_id: 920003, commissions: [{ Commission: '6%' }] },
  { source: 'involve', offer_id: 920004, tracking_link: 'not-impact' },
];

describeLocalMongo(
  'impact provider, recorded before the layer list (#6398 Part 2)',
  () => {
    jest.setTimeout(120_000);
    let connection: Connection;
    let offers: Model<unknown>;
    let deeplinks: Model<unknown>;
    let feeRates: Model<unknown>;
    let contracts: () => Promise<Contract[]> = () => Promise.resolve([]);
    const activityCalls: unknown[] = [];
    const OLD_ENV = { ...process.env };

    const replay = recordedServiceCalls(
      `${__dirname}/../test-support/recorded/impact`,
      {
        effects: {
          logs: loggerLines(),
          commands: mongoCommandLog(() => connection, WATCHED),
          activityCalls: {
            begin() {
              activityCalls.length = 0;
            },
            end() {
              return activityCalls.splice(0);
            },
          },
          offerRows: {
            async begin() {
              return undefined;
            },
            async end() {
              return rowsOf(offers, { offer_id: 1 });
            },
          },
          deeplinkRows: {
            async begin() {
              return undefined;
            },
            async end() {
              return rowsOf(deeplinks, { offer_id: 1, merchant_id: 1 });
            },
          },
        },
      },
    );

    const build = (feeModel: unknown = feeRates) =>
      new ImpactAffiliateProvider(
        new MongoImpactAdapter(
          offers as never,
          deeplinks as never,
          feeModel as never,
        ),
        { getActiveContracts: () => contracts() } as never,
        {
          append: (entry: unknown) => {
            activityCalls.push(entry);
            return Promise.resolve();
          },
        } as never,
      );

    /** Runs a step with the named variables set (a null value deletes one). */
    async function withEnv(
      vars: Record<string, string | null>,
      run: () => Promise<unknown>,
    ): Promise<unknown> {
      const before = { ...process.env };
      for (const [key, value] of Object.entries(vars)) {
        if (value === null) delete process.env[key];
        else process.env[key] = value;
      }
      try {
        return await run();
      } finally {
        process.env = before;
      }
    }

    async function reseed(rows: Array<Record<string, unknown>>) {
      await offers.collection.deleteMany({});
      await offers.collection.insertMany(rows as never);
    }

    beforeAll(async () => {
      jest.useFakeTimers({
        now: RECORDED_NOW,
        doNotFake: [
          'hrtime',
          'nextTick',
          'performance',
          'queueMicrotask',
          'setImmediate',
          'clearImmediate',
          'setInterval',
          'clearInterval',
          'setTimeout',
          'clearTimeout',
        ],
      });
      process.env[SID] = 'IR-SYNTHETIC-SID';
      process.env[TOKEN] = 'synthetic-token';
      process.env[GATE] = '1';
      delete process.env[SWITCH];
      delete process.env[FEE_SWITCH];
      const database = `recorded_impact_${process.pid}_${Date.now()}`;
      connection = await mongoose
        .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
          autoIndex: false,
          autoCreate: false,
          monitorCommands: true,
        })
        .asPromise();
      offers = model(connection, Offer.name, OfferSchema);
      deeplinks = model(connection, Deeplink.name, DeeplinkSchema);
      feeRates = model(connection, FeeRate.name, FeeRateSchema);
      await offers.createCollection();
      await deeplinks.createCollection();
      await feeRates.createCollection();
      await feeRates.collection.insertOne({ system: 30 } as never);
    });

    afterAll(async () => {
      process.env = { ...OLD_ENV };
      await connection?.dropDatabase().catch(() => undefined);
      await connection?.close();
      jest.useRealTimers();
      const orphans = replay.unreplayed();
      if (orphans.length > 0) {
        throw new Error(`No step replayed ${orphans.join(', ')}`);
      }
    });

    it('records the catalogue refresh: reads, the Manual fee flag, writes and their failures', async () => {
      contracts = () =>
        Promise.resolve([
          contract('910001', '40.00'),
          contract('910002', '10'),
          contract('910003', '99'),
          contract('910004', '8'),
        ]);
      const sync = (vars: Record<string, string | null>, provider = build()) =>
        caught(() => withEnv(vars, () => provider.syncOffers()));
      const fresh = () => reseed(SYNC_ROWS());

      await replay(
        '01-sync-off',
        { method: 'syncOffers', switch: null },
        () => sync({ [SWITCH]: null }),
        fresh,
      );
      await replay(
        '02-sync-dry-run',
        { method: 'syncOffers', switch: 'dry-run' },
        () => sync({ [SWITCH]: 'dry-run' }),
        fresh,
      );
      await replay(
        '03-sync-apply-fee-flag-off',
        { method: 'syncOffers', switch: '1' },
        () => sync({ [SWITCH]: '1', [FEE_SWITCH]: null }),
        fresh,
      );
      await replay(
        '04-sync-apply-fee-flag-on',
        { method: 'syncOffers', switch: '1', feeSwitch: '1' },
        () => sync({ [SWITCH]: '1', [FEE_SWITCH]: '1' }),
        fresh,
      );
      await replay(
        '05-sync-apply-fee-read-fails',
        { method: 'syncOffers', switch: '1', feeSwitch: '1', feeRead: 'down' },
        () => sync({ [SWITCH]: '1', [FEE_SWITCH]: '1' }, build(downFeeModel())),
        fresh,
      );
      await replay(
        '06-sync-apply-row-turns-manual-after-the-read',
        { method: 'syncOffers', switch: '1', note: 'row set to manual' },
        () => {
          const real = contracts;
          contracts = async () => {
            await offers.collection.updateOne(
              { offer_id: 910001 },
              { $set: { sync_mode: 'manual' } },
            );
            return real();
          };
          return sync({ [SWITCH]: '1' }).finally(() => {
            contracts = real;
          });
        },
        fresh,
      );
      await replay(
        '07-sync-apply-first-write-fails',
        { method: 'syncOffers', switch: '1', note: 'first updateOne rejects' },
        async () => {
          const spy = jest
            .spyOn(offers, 'updateOne')
            .mockImplementationOnce((() =>
              Promise.reject(new Error('mongo down'))) as never);
          try {
            return await sync({ [SWITCH]: '1' });
          } finally {
            spy.mockRestore();
          }
        },
        fresh,
      );
      await replay(
        '08-sync-apply-contracts-read-fails',
        { method: 'syncOffers', switch: '1', note: 'partner read rejects' },
        () => {
          const real = contracts;
          contracts = () => Promise.reject(new Error('partner down'));
          return sync({ [SWITCH]: '1' }).finally(() => {
            contracts = real;
          });
        },
        fresh,
      );
      await replay(
        '09-sync-gate-closed',
        { method: 'syncOffers', gate: null },
        () => sync({ [SWITCH]: '1', [GATE]: null }),
        fresh,
      );
    });

    it('records the mint: the offer read, the receipt upsert and its failure', async () => {
      await reseed(MINT_ROWS());
      await deeplinks.collection.deleteMany({});
      const mint = (
        req: { userId: string; offerId: number; merchantId: number },
        extra: { targetUrl?: string } = {},
        vars: Record<string, string | null> = {},
      ) =>
        caught(() =>
          withEnv(vars, () => build().mintTrackingLink({ ...req, ...extra })),
        );
      const base = { userId: USER, offerId: 920001, merchantId: 11 };

      await replay(
        '10-mint-base-link',
        { method: 'mintTrackingLink', ...base },
        () => mint(base),
      );
      await replay(
        '11-mint-same-member-again-pushes-a-tap',
        { method: 'mintTrackingLink', ...base },
        () => mint(base),
      );
      await replay(
        '12-mint-deep-link-target',
        { method: 'mintTrackingLink', ...base, targetUrl: SHOP },
        () => mint(base, { targetUrl: SHOP }),
      );
      await replay(
        '13-mint-deep-link-target-again',
        { method: 'mintTrackingLink', ...base, targetUrl: SHOP },
        () => mint(base, { targetUrl: SHOP }),
      );
      await replay(
        '14-mint-target-ignored-when-deep-linking-is-off',
        {
          method: 'mintTrackingLink',
          userId: USER,
          offerId: 920002,
          merchantId: 12,
          targetUrl: SHOP,
        },
        () =>
          mint(
            { userId: USER, offerId: 920002, merchantId: 12 },
            { targetUrl: SHOP },
          ),
      );
      await replay(
        '15-mint-other-member',
        { method: 'mintTrackingLink', ...base, userId: OTHER },
        () => mint({ ...base, userId: OTHER }),
      );
      await replay(
        '16-mint-other-merchant-same-member',
        { method: 'mintTrackingLink', ...base, merchantId: 99 },
        () => mint({ ...base, merchantId: 99 }),
      );
      await replay(
        '17-mint-offer-without-tracking-link',
        { method: 'mintTrackingLink', ...base, offerId: 920003 },
        () => mint({ ...base, offerId: 920003 }),
      );
      await replay(
        '18-mint-offer-not-stored-for-impact',
        { method: 'mintTrackingLink', ...base, offerId: 920004 },
        () => mint({ ...base, offerId: 920004 }),
      );
      await replay(
        '19-mint-member-id-not-a-user-id',
        { method: 'mintTrackingLink', ...base, userId: 'not-an-object-id' },
        () => mint({ ...base, userId: 'not-an-object-id' }),
      );
      await replay(
        '20-mint-gate-closed',
        { method: 'mintTrackingLink', ...base, gate: null },
        () => mint(base, {}, { [GATE]: null }),
      );
      await replay(
        '21-mint-receipt-write-fails',
        {
          method: 'mintTrackingLink',
          ...base,
          userId: OTHER,
          offerId: 920001,
          note: 'receipt rejects',
        },
        async () => {
          const spy = jest
            .spyOn(deeplinks, 'updateOne')
            .mockImplementationOnce((() =>
              Promise.reject(new Error('mongo down'))) as never);
          try {
            return await mint({ ...base, merchantId: 55 });
          } finally {
            spy.mockRestore();
          }
        },
      );
    });

    it('records refreshOffer: the one read and the patch it builds', async () => {
      await reseed([
        ...MINT_ROWS(),
        {
          source: 'impact',
          offer_id: 920005,
          tracking_link: 'https://impact.example.test/c/920005',
        },
      ]);
      const refresh = (
        offer: Record<string, unknown>,
        vars: Record<string, string | null> = {},
      ) => caught(() => withEnv(vars, () => build().refreshOffer(offer)));

      await replay(
        '22-refresh-offer-patch-link-and-terms',
        { method: 'refreshOffer', offer: { offer_id: 920001 } },
        () => refresh({ offer_id: 920001 }),
      );
      await replay(
        '23-refresh-offer-has-link-patch-terms-only',
        {
          method: 'refreshOffer',
          offer: {
            offer_id: 920001,
            tracking_link: 'https://held.example.test/',
          },
        },
        () =>
          refresh({
            offer_id: 920001,
            tracking_link: 'https://held.example.test/',
          }),
      );
      await replay(
        '24-refresh-offer-link-only-no-terms',
        { method: 'refreshOffer', offer: { offer_id: 920005 } },
        () => refresh({ offer_id: 920005 }),
      );
      await replay(
        '25-refresh-offer-nothing-to-patch',
        {
          method: 'refreshOffer',
          offer: {
            offer_id: 920005,
            tracking_link: 'https://held.example.test/',
          },
        },
        () =>
          refresh({
            offer_id: 920005,
            tracking_link: 'https://held.example.test/',
          }),
      );
      await replay(
        '26-refresh-offer-not-stored',
        { method: 'refreshOffer', offer: { offer_id: 920004 } },
        () => refresh({ offer_id: 920004 }),
      );
      await replay(
        '27-refresh-offer-without-an-offer-id',
        { method: 'refreshOffer', offer: { offer_id: 'x' } },
        () => refresh({ offer_id: 'x' }),
      );
      await replay(
        '28-refresh-offer-gate-closed',
        { method: 'refreshOffer', offer: { offer_id: 920001 }, gate: null },
        () => refresh({ offer_id: 920001 }, { [GATE]: null }),
      );
    });
  },
);

/** A fee store whose read rejects, as the Manual fee flag's own read sees it. */
function downFeeModel() {
  return {
    findOne: () => ({ lean: () => Promise.reject(new Error('mongo down')) }),
  };
}

async function rowsOf(
  target: Model<unknown>,
  sort: Record<string, 1 | -1>,
): Promise<unknown[]> {
  const rows = (await target
    .find()
    .sort(sort)
    .lean()
    .exec()) as unknown as Array<Record<string, unknown>>;
  return rows.map((row) => {
    const copy = { ...row };
    delete copy._id;
    return copy;
  });
}

function model(
  connection: Connection,
  name: string,
  schema: mongoose.Schema,
): Model<unknown> {
  // connection.model() is typed wider than Model<unknown>.
  return connection.model(name, schema) as never;
}

async function caught(run: () => Promise<unknown>): Promise<unknown> {
  try {
    const value = await run();
    return { ok: true, value: value === undefined ? null : value };
  } catch (error) {
    return {
      ok: false,
      name: error instanceof Error ? error.name : 'unknown',
      message: error instanceof Error ? error.message : String(error),
    };
  }
}

function loggerLines(): EffectSource {
  const lines: unknown[] = [];
  const spies: jest.SpyInstance[] = [];
  return {
    begin() {
      lines.length = 0;
      for (const spy of spies.splice(0)) spy.mockRestore();
      for (const level of ['log', 'warn', 'error'] as const) {
        spies.push(
          jest
            .spyOn(Logger.prototype, level)
            .mockImplementation((message: unknown) => {
              lines.push({ level, message: String(message) });
            }),
        );
      }
    },
    end() {
      for (const spy of spies.splice(0)) spy.mockRestore();
      return lines.splice(0);
    },
  };
}
