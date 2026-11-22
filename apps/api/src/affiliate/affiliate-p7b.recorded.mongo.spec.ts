import { Logger } from '@nestjs/common';
import mongoose, { Types, type Connection, type Model } from 'mongoose';

import { AffiliateProviderRegistry } from 'src/affiliate/affiliate-provider.registry';
import { Brand, BrandSchema } from 'src/brand/schemas/brand.schema';
import { Offer, OfferSchema } from 'src/offer/schemas/offer.schema';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import {
  checkEveryStepReplayed,
  jestRunFilter,
} from 'src/test-support/recorded-boot';
import type { EffectSource } from 'src/test-support/recorded-response';
import { changedRowsIn } from 'src/test-support/recorded-rows';
import {
  recordedServiceCalls,
  summarizeMongoCommand,
} from 'src/test-support/recorded-service-call';

import {
  MongoAffiliateLifecycleAdapter,
  mongoAutoLiveCompareSetLive,
  mongoAutoLiveFindBrandLogos,
  mongoAutoLiveFindWaitingCandidates,
  mongoAutoReturnCompareSetReturn,
  mongoAutoReturnFindCandidates,
  mongoAutoReturnReadReturnLanded,
  mongoAutoReturnUpdateHopProbe,
  mongoBackupCashbackRefusedExists,
  mongoBackupFindBrandMainLinks,
  mongoBackupFindCandidateRows,
  mongoBackupFindPrimaryRow,
  mongoTrackingFindActiveOffer,
  mongoTrackingFindUnmanagedOffer,
} from './affiliate-lifecycle.mongo.adapter';
import { BackupPartnerResolver } from './backup-partner';

const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

const BASE_CLOCK = new Date('2026-11-17T06:00:00.000Z');
const RECORDINGS_DIR = `${__dirname}/../test-support/recorded/affiliate-p7b`;
const WATCHED = ['offers', 'brands'];

function clockOf(stepName: string): Date {
  const n = Number.parseInt(stepName.slice(0, 2), 10);
  return new Date(BASE_CLOCK.getTime() + n * 60_000);
}

/**
 * #6398 Part 7b — store entry points for backup-partner, affiliate-tracking
 * reads, catalogue-auto-return, and programme-auto-live before port DI.
 * Accesstrade #6711/#6723 shape: decoys per predicate, limit+1 lists, gate
 * steps, row-change effects, per-step clock before seed. Run one step:
 * `npm run test:mongo -w gogocash-api -- src/affiliate/affiliate-p7b.recorded.mongo.spec.ts`
 * with jest focused on the step name via the 26 separate `it`s below.
 */
describeLocalMongo(
  'affiliate lifecycle store entry points, recorded before the port (#6398 Part 7b)',
  () => {
    jest.setTimeout(120_000);
    let connection: Connection;
    let reader: Connection;
    let offers: Model<Offer>;
    let brands: Model<Brand>;
    const OLD_ENV = { ...process.env };

    const replay = recordedServiceCalls(RECORDINGS_DIR, {
      effects: {
        logs: loggerLines(),
        commands: commandLog(() => connection, WATCHED),
        offerChanges: changedRowsIn(() => reader, 'offers'),
        brandChanges: changedRowsIn(() => reader, 'brands'),
      },
    });

    const recordStep = (
      name: string,
      call: unknown,
      run: () => Promise<unknown>,
      prepare?: () => Promise<void>,
    ) => {
      it(name, async () => {
        await replay(
          name,
          call,
          () => caught(run),
          async () => {
            jest.setSystemTime(clockOf(name));
            await offers.deleteMany({});
            await brands.deleteMany({});
            if (prepare) await prepare();
          },
        );
      });
    };

    beforeAll(async () => {
      jest.useFakeTimers({
        now: BASE_CLOCK,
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
      const database = `recorded_affiliate_p7b_${process.pid}_${Date.now()}`;
      connection = await mongoose
        .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
          autoIndex: false,
          autoCreate: false,
          monitorCommands: true,
        })
        .asPromise();
      offers = connection.model(Offer.name, OfferSchema);
      brands = connection.model(Brand.name, BrandSchema);
      await offers.createCollection();
      await brands.createCollection();
      const databaseName = connection.db!.databaseName;
      reader = await mongoose
        .createConnection(localMongoDatabaseUri(baseMongoUri!, databaseName))
        .asPromise();
    });

    afterAll(async () => {
      process.env = { ...OLD_ENV };
      await reader?.close();
      await connection?.dropDatabase().catch(() => undefined);
      await connection?.close();
      jest.useRealTimers();
      checkEveryStepReplayed(
        replay.unreplayed(),
        RECORDINGS_DIR,
        jestRunFilter(),
      );
    });

    const brandId = new Types.ObjectId('65e3000000000000000000b1');
    const primaryId = new Types.ObjectId('65e3000000000000000000a1');
    const backupId = new Types.ObjectId('65e3000000000000000000a2');
    const trackingActiveId = new Types.ObjectId('65e3000000000000000000e1');
    const trackingUnmanagedId = new Types.ObjectId('65e3000000000000000000e2');
    const returnFindId = new Types.ObjectId('65e3000000000000000000f1');
    const cashbackRefusedId = new Types.ObjectId('65e3000000000000000000f2');
    const waitingLiveId = new Types.ObjectId('65e3000000000000000000c2');

    const RETURN_FILTER = {
      source: 'optimise',
      disabled: { $ne: true },
      status: { $nin: ['pending_review', 'rejected'] },
      partner_availability: 'unavailable',
      tracking_link: { $type: 'string' },
      $and: [
        { $or: [{ offer_id: { $in: [7001] } }] },
        { partner_hidden_reason: { $in: ['partner_dropped'] } },
      ],
    };

    recordStep(
      '01-backup-find-primary',
      { fn: 'mongoBackupFindPrimaryRow' },
      () =>
        mongoBackupFindPrimaryRow(
          offers,
          {
            source: 'involve',
            offer_id: 4648,
            merchant_id: 11,
            deeplink: '',
          },
          500,
        ),
      async () => {
        await offers.create({
          _id: primaryId,
          brand_id: brandId,
          source: 'involve',
          offer_id: 4648,
          merchant_id: 11,
          offer_name: 'Primary',
          countries_iso: ['TH'],
          tracking_link: 'https://invol.co/lazada',
          status: 'approved',
          disabled: false,
        });
        await offers.create({
          _id: new Types.ObjectId('65e3000000000000000000a9'),
          brand_id: brandId,
          source: 'involve',
          offer_id: 4648,
          merchant_id: 99,
          offer_name: 'Decoy Merchant',
          status: 'approved',
          disabled: false,
        });
      },
    );

    recordStep(
      '02-backup-find-candidates',
      { fn: 'mongoBackupFindCandidateRows' },
      () =>
        mongoBackupFindCandidateRows(offers, {
          brandId,
          primaryId,
          primarySource: 'involve',
          otherSources: ['optimise', 'accesstrade', 'impact'],
          maxTimeMs: 500,
        }),
      async () => {
        await offers.insertMany([
          {
            _id: primaryId,
            brand_id: brandId,
            source: 'involve',
            offer_id: 4648,
            merchant_id: 11,
            offer_name: 'Primary',
            countries_iso: ['TH'],
            status: 'approved',
            disabled: false,
          },
          {
            _id: backupId,
            brand_id: brandId,
            source: 'accesstrade',
            offer_id: 520,
            merchant_id: 22,
            offer_name: 'Backup',
            countries_iso: ['TH'],
            status: 'approved',
            disabled: false,
          },
          {
            _id: new Types.ObjectId('65e3000000000000000000b2'),
            brand_id: brandId,
            source: 'accesstrade',
            offer_id: 521,
            merchant_id: 23,
            offer_name: 'Decoy Disabled',
            countries_iso: ['TH'],
            status: 'approved',
            disabled: true,
          },
          {
            _id: new Types.ObjectId('65e3000000000000000000b3'),
            brand_id: new Types.ObjectId('65e3000000000000000000b9'),
            source: 'optimise',
            offer_id: 522,
            merchant_id: 24,
            offer_name: 'Decoy Brand',
            countries_iso: ['TH'],
            status: 'approved',
            disabled: false,
          },
        ]);
      },
    );

    recordStep(
      '03-backup-candidates-limit-plus-one',
      { fn: 'mongoBackupFindCandidateRows', limit: '20+1' },
      async () => {
        const rows = await mongoBackupFindCandidateRows(offers, {
          brandId,
          primaryId,
          primarySource: 'involve',
          otherSources: ['optimise', 'accesstrade', 'impact'],
          maxTimeMs: 500,
        });
        return { count: rows.length, ids: rows.map((r) => String(r._id)) };
      },
      async () => {
        const docs = [
          {
            _id: primaryId,
            brand_id: brandId,
            source: 'involve',
            offer_id: 4648,
            merchant_id: 11,
            offer_name: 'Primary',
            status: 'approved',
            disabled: false,
          },
        ];
        for (let i = 0; i < 21; i += 1) {
          docs.push({
            _id: new Types.ObjectId(`65e302${String(i).padStart(18, '0')}`),
            brand_id: brandId,
            source: i % 2 === 0 ? 'accesstrade' : 'optimise',
            offer_id: 6000 + i,
            merchant_id: 60000 + i,
            offer_name: `Candidate ${i}`,
            status: 'approved',
            disabled: false,
          });
        }
        await offers.insertMany(docs as never);
      },
    );

    recordStep(
      '04-backup-brand-main-links',
      { fn: 'mongoBackupFindBrandMainLinks' },
      () => mongoBackupFindBrandMainLinks(brands, brandId, 500),
      async () => {
        await brands.create({
          _id: brandId,
          brand_name: 'Lazada',
          brand_slug: 'lazada',
          main_links: [{ country: 'TH', offer_id: backupId }],
        });
      },
    );

    recordStep(
      '05-backup-cashback-refused',
      { fn: 'mongoBackupCashbackRefusedExists' },
      () =>
        mongoBackupCashbackRefusedExists(
          offers,
          {
            source: 'involve',
            offer_id: 4648,
            merchant_id: 11,
            deeplink: '',
          },
          [4648],
          500,
        ),
      async () => {
        await offers.create({
          _id: cashbackRefusedId,
          source: 'involve',
          offer_id: 4648,
          merchant_id: 99,
          cashback_allowed: false,
          offer_name: 'Flagged',
        });
      },
    );

    recordStep(
      '06-tracking-find-active',
      { fn: 'mongoTrackingFindActiveOffer' },
      () =>
        mongoTrackingFindActiveOffer(offers, {
          source: 'involve',
          offer_id: 9001,
          merchant_id: 90,
        }),
      async () => {
        await offers.insertMany([
          {
            _id: trackingActiveId,
            source: 'involve',
            offer_id: 9001,
            merchant_id: 90,
            offer_name: 'Active',
            status: 'approved',
            disabled: false,
            cashback_allowed: true,
            tracking_link: 'https://example.test/shop',
          },
          {
            _id: new Types.ObjectId('65e3000000000000000000e3'),
            source: 'involve',
            offer_id: 9001,
            merchant_id: 91,
            offer_name: 'Decoy Disabled',
            status: 'approved',
            disabled: true,
            tracking_link: 'https://example.test/x',
          },
          {
            _id: new Types.ObjectId('65e3000000000000000000e4'),
            source: 'involve',
            offer_id: 9001,
            merchant_id: 92,
            offer_name: 'Decoy Unavailable',
            status: 'approved',
            disabled: false,
            partner_availability: 'unavailable',
            tracking_link: 'https://example.test/y',
          },
        ] as never);
      },
    );

    recordStep(
      '07-tracking-find-unmanaged',
      { fn: 'mongoTrackingFindUnmanagedOffer' },
      () =>
        mongoTrackingFindUnmanagedOffer(offers, {
          offer_id: 9002,
          merchant_id: 92,
        }),
      async () => {
        await offers.create({
          _id: trackingUnmanagedId,
          source: 'manual',
          offer_id: 9002,
          merchant_id: 92,
          offer_name: 'Manual',
          status: 'approved',
          disabled: false,
        });
      },
    );

    const returnRowId = new Types.ObjectId('65e3000000000000000000d1');

    recordStep(
      '08-auto-return-find-candidates',
      { fn: 'mongoAutoReturnFindCandidates' },
      () => mongoAutoReturnFindCandidates(offers, RETURN_FILTER, 200),
      async () => {
        const hop = new Date('2026-10-15T00:00:00.000Z');
        const docs: Record<string, unknown>[] = [];
        for (let i = 0; i < 201; i += 1) {
          docs.push({
            _id: new Types.ObjectId(`65e303${String(i).padStart(18, '0')}`),
            source: 'optimise',
            offer_id: 7001,
            merchant_id: 70010 + i,
            offer_name: `Return ${i}`,
            status: 'approved',
            disabled: false,
            partner_availability: 'unavailable',
            partner_hidden_reason: 'partner_dropped',
            tracking_link: `https://optimise.test/r/${i}`,
            tracking_hop_probed_at: hop,
          });
        }
        docs.push({
          _id: returnFindId,
          source: 'optimise',
          offer_id: 7002,
          merchant_id: 79999,
          offer_name: 'Decoy Wrong Offer',
          status: 'approved',
          disabled: false,
          partner_availability: 'unavailable',
          partner_hidden_reason: 'partner_dropped',
          tracking_link: 'https://optimise.test/decoy',
          tracking_hop_probed_at: new Date('2026-10-16T00:00:00.000Z'),
        });
        docs.push({
          _id: new Types.ObjectId('65e304000000000000000001'),
          source: 'optimise',
          offer_id: 7001,
          merchant_id: 79998,
          offer_name: 'Decoy No String Link',
          status: 'approved',
          disabled: false,
          partner_availability: 'unavailable',
          partner_hidden_reason: 'partner_dropped',
          tracking_link: null,
        });
        await offers.insertMany(docs as never);
      },
    );

    recordStep(
      '09-auto-return-compare-set',
      { fn: 'mongoAutoReturnCompareSetReturn' },
      () =>
        mongoAutoReturnCompareSetReturn(
          offers,
          {
            _id: returnRowId,
            partner_availability: 'unavailable',
            partner_hidden_reason: 'partner_dropped',
          },
          { $set: { partner_availability: 'available' } },
        ),
      async () => {
        await offers.create({
          _id: returnRowId,
          source: 'optimise',
          offer_id: 7002,
          merchant_id: 70020,
          offer_name: 'Return target',
          status: 'approved',
          disabled: false,
          partner_availability: 'unavailable',
          partner_hidden_reason: 'partner_dropped',
          tracking_link: 'https://optimise.test/y',
        });
      },
    );

    recordStep(
      '10-auto-return-hop-probe',
      { fn: 'mongoAutoReturnUpdateHopProbe' },
      () =>
        mongoAutoReturnUpdateHopProbe(offers, returnRowId, {
          $set: { tracking_hop_probed_at: new Date() },
        }),
      async () => {
        await offers.create({
          _id: returnRowId,
          source: 'optimise',
          offer_id: 7003,
          merchant_id: 70030,
          offer_name: 'Hop row',
          status: 'approved',
          disabled: false,
          partner_availability: 'unavailable',
          tracking_link: 'https://optimise.test/z',
        });
      },
    );

    recordStep(
      '11-auto-return-read-landed',
      { fn: 'mongoAutoReturnReadReturnLanded' },
      () => mongoAutoReturnReadReturnLanded(offers, returnRowId),
      async () => {
        await offers.create({
          _id: returnRowId,
          source: 'optimise',
          offer_id: 7004,
          merchant_id: 70040,
          offer_name: 'Landed',
          status: 'approved',
          disabled: false,
          partner_availability: 'available',
          tracking_liveness_applied_by_id: 'auto-return:test',
          tracking_liveness_applied_at: new Date(),
        });
      },
    );

    const WAITING_ROW = {
      source: 'involve',
      sync_mode: 'managed',
      status: 'pending_review',
      disabled: true,
      reviewed_at: null,
    };

    recordStep(
      '12-auto-live-find-waiting',
      { fn: 'mongoAutoLiveFindWaitingCandidates' },
      () =>
        mongoAutoLiveFindWaitingCandidates(
          offers,
          [8001],
          WAITING_ROW,
          '_id source offer_id brand_id',
        ),
      async () => {
        await offers.create({
          _id: waitingLiveId,
          ...WAITING_ROW,
          offer_id: 8001,
          merchant_id: 80010,
          offer_name: 'Waiting',
        } as never);
      },
    );

    recordStep(
      '13-auto-live-brand-logos',
      { fn: 'mongoAutoLiveFindBrandLogos' },
      () =>
        mongoAutoLiveFindBrandLogos(
          brands,
          [brandId],
          '_id disabled logo logo_asset logo_circle logo_circle_asset banner banner_asset',
        ),
      async () => {
        await brands.create({
          _id: brandId,
          brand_name: 'Brand',
          brand_slug: 'brand',
          logo: 'https://example.test/logo.png',
        });
      },
    );

    const waitingOid = new Types.ObjectId('65e3000000000000000000c1');

    recordStep(
      '14-auto-live-compare-set',
      { fn: 'mongoAutoLiveCompareSetLive' },
      () => mongoAutoLiveCompareSetLive(offers, waitingOid, WAITING_ROW),
      async () => {
        await offers.create({
          _id: waitingOid,
          ...WAITING_ROW,
          offer_id: 8002,
          merchant_id: 80020,
          offer_name: 'Go live',
        } as never);
      },
    );

    recordStep(
      '15-backup-resolver-find-backup',
      { fn: 'BackupPartnerResolver.findBackup' },
      async () => {
        const providers = {
          providerFor: () => ({
            source: 'accesstrade',
            isEnabled: () => true,
          }),
        } as unknown as AffiliateProviderRegistry;
        const lifecycle = new MongoAffiliateLifecycleAdapter(offers, brands);
        const resolver = new BackupPartnerResolver(lifecycle, providers);
        return resolver.findBackup(
          {
            source: 'involve',
            offer_id: 4648,
            merchant_id: 11,
            deeplink: '',
          },
          500,
        );
      },
      async () => {
        await offers.insertMany([
          {
            _id: primaryId,
            brand_id: brandId,
            source: 'involve',
            offer_id: 4648,
            merchant_id: 11,
            offer_name: 'Primary',
            countries_iso: ['TH'],
            status: 'approved',
            disabled: false,
          },
          {
            _id: backupId,
            brand_id: brandId,
            source: 'accesstrade',
            offer_id: 520,
            merchant_id: 22,
            offer_name: 'Backup',
            countries_iso: ['TH'],
            status: 'approved',
            disabled: false,
          },
        ]);
        await brands.create({
          _id: brandId,
          brand_name: 'Lazada',
          brand_slug: 'lazada',
        });
      },
    );

    recordStep(
      '16-backup-primary-missing',
      { fn: 'mongoBackupFindPrimaryRow', note: 'merchant mismatch' },
      () =>
        mongoBackupFindPrimaryRow(
          offers,
          {
            source: 'involve',
            offer_id: 4648,
            merchant_id: 11,
            deeplink: '',
          },
          500,
        ),
      async () => {
        await offers.create({
          _id: primaryId,
          brand_id: brandId,
          source: 'involve',
          offer_id: 4648,
          merchant_id: 77,
          offer_name: 'Other Merchant',
          status: 'approved',
          disabled: false,
        });
      },
    );

    recordStep(
      '17-backup-cashback-refused-false',
      { fn: 'mongoBackupCashbackRefusedExists', refused: false },
      () =>
        mongoBackupCashbackRefusedExists(
          offers,
          {
            source: 'involve',
            offer_id: 4648,
            merchant_id: 11,
            deeplink: '',
          },
          [4648],
          500,
        ),
      async () => {
        await offers.create({
          _id: primaryId,
          source: 'involve',
          offer_id: 4648,
          merchant_id: 11,
          cashback_allowed: true,
          offer_name: 'Allowed',
        });
      },
    );

    recordStep(
      '18-tracking-active-missing',
      { fn: 'mongoTrackingFindActiveOffer', missing: true },
      () =>
        mongoTrackingFindActiveOffer(offers, {
          source: 'involve',
          offer_id: 9001,
          merchant_id: 90,
        }),
    );

    recordStep(
      '19-auto-return-compare-no-match',
      { fn: 'mongoAutoReturnCompareSetReturn', matched: 0 },
      async () => {
        const returnRowId = new Types.ObjectId('65e3000000000000000000d2');
        const matched = await mongoAutoReturnCompareSetReturn(
          offers,
          {
            _id: returnRowId,
            partner_availability: 'available',
          },
          { $set: { partner_availability: 'unavailable' } },
        );
        return { matched: matched > 0 };
      },
      async () => {
        await offers.create({
          _id: new Types.ObjectId('65e3000000000000000000d2'),
          source: 'optimise',
          offer_id: 7010,
          merchant_id: 70100,
          offer_name: 'Mismatch',
          status: 'approved',
          disabled: false,
          partner_availability: 'unavailable',
        });
      },
    );

    recordStep(
      '20-auto-return-hop-update-fails',
      { fn: 'mongoAutoReturnUpdateHopProbe', broken: true },
      async () => {
        const id = new Types.ObjectId('65e3000000000000000000d3');
        const spy = jest
          .spyOn(offers, 'updateOne')
          .mockRejectedValueOnce(new Error('hop down'));
        try {
          await mongoAutoReturnUpdateHopProbe(offers, id, {
            $set: { tracking_hop_probed_at: new Date() },
          });
          return { ok: true };
        } catch (error) {
          return {
            ok: false,
            message: error instanceof Error ? error.message : String(error),
          };
        } finally {
          spy.mockRestore();
        }
      },
      async () => {
        await offers.create({
          _id: new Types.ObjectId('65e3000000000000000000d3'),
          source: 'optimise',
          offer_id: 7011,
          merchant_id: 70110,
          offer_name: 'Hop',
          status: 'approved',
          disabled: false,
        });
      },
    );

    recordStep(
      '21-auto-live-compare-no-match',
      { fn: 'mongoAutoLiveCompareSetLive', matched: 0 },
      async () => {
        const id = new Types.ObjectId('65e3000000000000000000c3');
        const matched = await mongoAutoLiveCompareSetLive(
          offers,
          id,
          WAITING_ROW,
        );
        return { matched };
      },
      async () => {
        await offers.create({
          _id: new Types.ObjectId('65e3000000000000000000c3'),
          source: 'involve',
          sync_mode: 'managed',
          status: 'approved',
          disabled: false,
          reviewed_at: new Date(),
          offer_id: 8010,
          merchant_id: 80100,
          offer_name: 'Not Waiting',
        } as never);
      },
    );
  },
);

function plainCommand(value: unknown): unknown {
  if (value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map(plainCommand);
  const out: Record<string, unknown> = {};
  for (const [key, inner] of Object.entries(value)) {
    out[key] = plainCommand(inner);
  }
  return out;
}

function commandLog(
  connection: () => Connection,
  collections: readonly string[],
): EffectSource {
  const seen: unknown[] = [];
  const names = new Set(collections);
  type Started = { commandName: string; command: Record<string, unknown> };
  let listener: ((event: Started) => void) | undefined;
  const client = () => connection().getClient();
  return {
    begin() {
      seen.length = 0;
      if (listener) client().off('commandStarted', listener);
      listener = (event) => {
        for (const row of summarizeMongoCommand(
          event.commandName,
          plainCommand(event.command) as Record<string, unknown>,
        )) {
          const collection = (row as { collection?: unknown }).collection;
          if (typeof collection === 'string' && names.has(collection)) {
            seen.push(row);
          }
        }
      };
      client().on('commandStarted', listener);
    },
    end() {
      if (listener) client().off('commandStarted', listener);
      listener = undefined;
      return seen.splice(0);
    },
  };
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
