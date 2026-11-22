import { Logger } from '@nestjs/common';
import mongoose, { Types, type Connection, type Model } from 'mongoose';

import { AffiliateProviderRegistry } from 'src/affiliate/affiliate-provider.registry';
import { Brand, BrandSchema } from 'src/brand/schemas/brand.schema';
import { Offer, OfferSchema } from 'src/offer/schemas/offer.schema';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import type { EffectSource } from 'src/test-support/recorded-response';
import {
  recordedServiceCalls,
  summarizeMongoCommand,
} from 'src/test-support/recorded-service-call';

import {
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

const RECORDED_NOW = new Date('2026-11-17T06:00:00.000Z');
const WATCHED = ['offers', 'brands'];

/**
 * #6398 Part 7b — store entry points for backup-partner, affiliate-tracking
 * reads, catalogue-auto-return, and programme-auto-live before port DI.
 */
describeLocalMongo(
  'affiliate lifecycle store entry points, recorded before the port (#6398 Part 7b)',
  () => {
    jest.setTimeout(120_000);
    let connection: Connection;
    let offers: Model<Offer>;
    let brands: Model<Brand>;

    const replay = recordedServiceCalls(
      `${__dirname}/../test-support/recorded/affiliate-p7b`,
      {
        effects: {
          logs: loggerLines(),
          commands: commandLog(() => connection, WATCHED),
        },
      },
    );

    const step = (
      name: string,
      call: unknown,
      run: () => Promise<unknown>,
      prepare?: () => Promise<void>,
    ) => replay(name, call, () => caught(run), prepare);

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
    });

    afterAll(async () => {
      await connection?.dropDatabase().catch(() => undefined);
      await connection?.close();
      jest.useRealTimers();
      const orphans = replay.unreplayed();
      if (orphans.length > 0) {
        throw new Error(`No step replayed ${orphans.join(', ')}`);
      }
    });

    beforeEach(async () => {
      await offers.deleteMany({});
      await brands.deleteMany({});
    });

    async function emptyCollections() {
      await offers.deleteMany({});
      await brands.deleteMany({});
    }

    const brandId = new Types.ObjectId('65e3000000000000000000b1');
    const primaryId = new Types.ObjectId('65e3000000000000000000a1');
    const backupId = new Types.ObjectId('65e3000000000000000000a2');
    const trackingActiveId = new Types.ObjectId('65e3000000000000000000e1');
    const trackingUnmanagedId = new Types.ObjectId('65e3000000000000000000e2');
    const returnFindId = new Types.ObjectId('65e3000000000000000000f1');
    const cashbackRefusedId = new Types.ObjectId('65e3000000000000000000f2');
    const waitingLiveId = new Types.ObjectId('65e3000000000000000000c2');

    it('records the Part 7b lifecycle store entry points', async () => {
      await step(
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
          await emptyCollections();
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
        },
      );

      await step(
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
          await emptyCollections();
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
        },
      );

      await step(
        '03-backup-brand-main-links',
        { fn: 'mongoBackupFindBrandMainLinks' },
        () => mongoBackupFindBrandMainLinks(brands, brandId, 500),
        async () => {
          await emptyCollections();
          await brands.create({
            _id: brandId,
            brand_name: 'Lazada',
            brand_slug: 'lazada',
            main_links: [{ country: 'TH', offer_id: String(backupId) }],
          });
        },
      );

      await step(
        '04-backup-cashback-refused',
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
          await emptyCollections();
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

      await step(
        '05-tracking-find-active',
        { fn: 'mongoTrackingFindActiveOffer' },
        () =>
          mongoTrackingFindActiveOffer(offers, {
            source: 'involve',
            offer_id: 9001,
            merchant_id: 90,
          }),
        async () => {
          await emptyCollections();
          await offers.create({
            _id: trackingActiveId,
            source: 'involve',
            offer_id: 9001,
            merchant_id: 90,
            offer_name: 'Active',
            status: 'approved',
            disabled: false,
            tracking_link: 'https://example.test/shop',
          });
        },
      );

      await step(
        '06-tracking-find-unmanaged',
        { fn: 'mongoTrackingFindUnmanagedOffer' },
        () =>
          mongoTrackingFindUnmanagedOffer(offers, {
            offer_id: 9002,
            merchant_id: 92,
          }),
        async () => {
          await emptyCollections();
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

      await step(
        '07-auto-return-find-candidates',
        { fn: 'mongoAutoReturnFindCandidates' },
        () =>
          mongoAutoReturnFindCandidates(
            offers,
            {
              source: 'optimise',
              disabled: { $ne: true },
              status: { $nin: ['pending_review', 'rejected'] },
              partner_availability: 'unavailable',
              tracking_link: { $type: 'string' },
              $and: [
                { $or: [{ offer_id: { $in: [7001] } }] },
                { partner_hidden_reason: { $in: ['partner_dropped'] } },
              ],
            },
            200,
          ),
        async () => {
          await emptyCollections();
          await offers.create({
            _id: returnFindId,
            source: 'optimise',
            offer_id: 7001,
            merchant_id: 70010,
            offer_name: 'Hidden',
            status: 'approved',
            disabled: false,
            partner_availability: 'unavailable',
            partner_hidden_reason: 'partner_dropped',
            tracking_link: 'https://optimise.test/x',
          });
        },
      );

      await step(
        '08-auto-return-compare-set',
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
          await emptyCollections();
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

      await step(
        '09-auto-return-hop-probe',
        { fn: 'mongoAutoReturnUpdateHopProbe' },
        () =>
          mongoAutoReturnUpdateHopProbe(offers, returnRowId, {
            $set: { tracking_hop_probed_at: RECORDED_NOW },
          }),
        async () => {
          await emptyCollections();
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

      await step(
        '10-auto-return-read-landed',
        { fn: 'mongoAutoReturnReadReturnLanded' },
        () => mongoAutoReturnReadReturnLanded(offers, returnRowId),
        async () => {
          await emptyCollections();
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
            tracking_liveness_applied_at: RECORDED_NOW,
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

      await step(
        '11-auto-live-find-waiting',
        { fn: 'mongoAutoLiveFindWaitingCandidates' },
        () =>
          mongoAutoLiveFindWaitingCandidates(
            offers,
            [8001],
            WAITING_ROW,
            '_id source offer_id brand_id',
          ),
        async () => {
          await emptyCollections();
          await offers.create({
            _id: waitingLiveId,
            ...WAITING_ROW,
            offer_id: 8001,
            merchant_id: 80010,
            offer_name: 'Waiting',
          } as never);
        },
      );

      await step(
        '12-auto-live-brand-logos',
        { fn: 'mongoAutoLiveFindBrandLogos' },
        () =>
          mongoAutoLiveFindBrandLogos(
            brands,
            [brandId],
            '_id disabled logo logo_asset logo_circle logo_circle_asset banner banner_asset',
          ),
        async () => {
          await emptyCollections();
          await brands.create({
            _id: brandId,
            brand_name: 'Brand',
            brand_slug: 'brand',
            logo: 'https://example.test/logo.png',
          });
        },
      );

      const waitingOid = new Types.ObjectId('65e3000000000000000000c1');

      await step(
        '13-auto-live-compare-set',
        { fn: 'mongoAutoLiveCompareSetLive' },
        () => mongoAutoLiveCompareSetLive(offers, waitingOid, WAITING_ROW),
        async () => {
          await emptyCollections();
          await offers.create({
            _id: waitingOid,
            ...WAITING_ROW,
            offer_id: 8002,
            merchant_id: 80020,
            offer_name: 'Go live',
          } as never);
        },
      );

      await step(
        '14-backup-resolver-find-backup',
        { fn: 'BackupPartnerResolver.findBackup' },
        async () => {
          const providers = {
            providerFor: () => ({
              source: 'accesstrade',
              isEnabled: () => true,
            }),
          } as unknown as AffiliateProviderRegistry;
          const resolver = new BackupPartnerResolver(offers, brands, providers);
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
          await emptyCollections();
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
    });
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
