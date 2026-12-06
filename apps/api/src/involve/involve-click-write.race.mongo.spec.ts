import { createHash } from 'node:crypto';

import { CACHE_MANAGER } from '@nestjs/cache-manager';
import { getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import mongoose, { type Connection, type Model, Types } from 'mongoose';

import { AdminActivityService } from 'src/admin/activity/admin-activity.service';
import {
  InvolveShop,
  InvolveShopSchema,
} from 'src/involve-xtra/schemas/involve-shop.schema';
import { Category, CategorySchema } from 'src/offer/schemas/category.schema';
import { OpsAlertService } from 'src/ops-alert/ops-alert.service';
import { CategoryIntegrityService } from 'src/policy/category-integrity.service';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import {
  User,
  type UserDocument,
  UserSchema,
} from 'src/user/schemas/user.schema';
import { MongoUserReadAdapter } from 'src/user/user-read.mongo.adapter';
import { UserReadPort } from 'src/user/user-read.port';
import {
  Conversion,
  ConversionSchema,
} from 'src/withdraw/schemas/conversion.schema';
import { FeeRate, FeeRateSchema } from 'src/withdraw/schemas/feeRate.schema';

import { Offer, OfferSchema } from '../offer/schemas/offer.schema';
import { BRAND_MINT_CIRCUIT_FAILURE_THRESHOLD } from './brand-mint-circuit';
import { MongoInvolveClickWriteAdapter } from './involve-click-write.mongo.adapter';
import { InvolveClickWritePort } from './involve-click-write.port';
import { INVOLVE_GENERAL_DESTINATION_SENTINEL } from './involve-general-destination';
import { MongoInvolveReadAdapter } from './involve-read.mongo.adapter';
import { InvolveReadPort } from './involve-read.port';
import { MongoInvolveStorageIndexAdapter } from './involve-storage-index.mongo.adapter';
import { InvolveStorageIndexPort } from './involve-storage-index.port';
import { InvolveService } from './involve.service';
import { AFFILIATE_MINT_RESERVATION_COLLECTION } from './schemas/affiliate-mint-reservation.schema';
import { Deeplink, DeeplinkSchema } from './schemas/deeplink.schema';
import { AFFILIATE_CATALOGUE_PORT_PROVIDER } from 'src/affiliate/affiliate-catalogue.mongo.adapter';
import { INVOLVE_MINT_RESERVATION_PORT_PROVIDER } from './involve-mint-reservation.mongo.adapter';
import { INVOLVE_CATALOGUE_SYNC_PORT_PROVIDER } from './involve-catalogue-sync.mongo.adapter';
import { INVOLVE_TRACKING_LIVENESS_PORT_PROVIDER } from './involve-tracking-liveness.mongo.adapter';
import { InvolveTrackingLivenessRun } from './schemas/involve-tracking-liveness-run.schema';
import { PartnerFeedBaseline } from 'src/affiliate/schemas/partner-feed-baseline.schema';
import { Brand } from 'src/brand/schemas/brand.schema';

/**
 * #6465 Part 6: what two calls that meet on one row leave behind, on a real
 * replica set (`npm run test:mongo`; skipped in CI). The Plan asks for these
 * before the move: two simultaneous touches of one link, two simultaneous
 * failures counted on one card at the circuit's threshold, and the cache
 * insert the unique destination index refuses.
 *
 * Each case goes through `InvolveService` as a caller does, with the service
 * resolved by Nest from its tokens. So this file runs unchanged on the
 * service as it was before the move (which ignores the click write provider)
 * and on the moved one, and the outcome it pins is the same on both.
 *
 * A case runs `INVOLVE_RACE_REPEATS` times (3 by default) at each injected
 * delay of 0, 2 and 5 ms. Where two requests must be past one read before
 * either writes, a barrier holds the first until the second has read too;
 * the delay then moves one of the two writes. Nothing here sleeps to wait
 * for a state.
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

const REPEATS = Number(process.env.INVOLVE_RACE_REPEATS ?? 3);
const DELAYS_MS = [0, 2, 5] as const;

const OFFERS = 'offers';
const DEEPLINKS = 'deeplinks';
const USERS = 'users';
const RESERVATIONS = AFFILIATE_MINT_RESERVATION_COLLECTION;
const COLLECTIONS = [OFFERS, DEEPLINKS, USERS, RESERVATIONS];

type Row = Record<string, unknown>;

const oid = (group: string, n: number): Types.ObjectId =>
  new Types.ObjectId(`0f${group}${n.toString(16).padStart(20, '0')}`);
const sha256 = (text: string): string =>
  createHash('sha256').update(text, 'utf8').digest('hex');
const hashOf = (destination: string): string =>
  sha256(destination ? destination : INVOLVE_GENERAL_DESTINATION_SENTINEL);

const MEMBER = oid('a1', 1);
const CARD = oid('b1', 1);
const OFFER = 7001;
const MERCHANT = 8001;
const TARGET = 'https://shop.example.test/p/1';
const TRACKED = 'https://invol.co/minted-7001';
const STAMP = new Date('2026-11-18T05:00:00.000Z');

const card = (fields: Row = {}): Row => ({
  _id: CARD,
  source: 'involve',
  offer_id: OFFER,
  merchant_id: MERCHANT,
  offer_name: 'Race Shop',
  status: 'approved',
  disabled: false,
  partner_availability: 'available',
  cashback_allowed: true,
  ...fields,
});

const cachedLink = (): Row => ({
  _id: oid('d1', 1),
  offer_id: OFFER,
  merchant_id: MERCHANT,
  user_id: MEMBER,
  deeplink: 'https://invol.co/cached-race',
  click_date: [STAMP],
  source: 'involve',
  destination_url: TARGET,
  destination_hash: hashOf(TARGET),
  createdAt: STAMP,
  updatedAt: STAMP,
  __v: 0,
});

const request = { offer_id: OFFER, merchant_id: MERCHANT, deeplink: TARGET };

const wait = (ms: number) =>
  ms > 0
    ? new Promise<void>((resolve) => setTimeout(resolve, ms))
    : Promise.resolve();

/** Holds each arrival until `parties` have arrived, then lets all go on. */
function barrier(parties: number) {
  let arrived = 0;
  let open: () => void = () => undefined;
  const all = new Promise<void>((resolve) => {
    open = resolve;
  });
  return async (): Promise<void> => {
    arrived += 1;
    if (arrived >= parties) open();
    await all;
  };
}

/** Where a round holds or delays one of its two requests. */
type Hooks = {
  /** Before the index check of a cache hit, the last step before the touch. */
  beforeIndexCheck?: () => Promise<void>;
  /** After the n-th read of the exact link by this service. */
  afterExactRead?: (call: number) => Promise<void>;
};

describeLocalMongo(
  'InvolveService click writes that meet on one row (#6465 Part 6)',
  () => {
    jest.setTimeout(300_000);
    const database = `involve_click_race_${process.pid}_${Date.now()}`;
    let monitored: Connection;
    let plain: Connection;
    let offers: Model<Offer>;
    let deeplinks: Model<Deeplink>;
    let users: Model<UserDocument>;
    let categories: Model<Category>;
    let conversions: Model<Conversion>;
    let feeRates: Model<FeeRate>;
    let shops: Model<InvolveShop>;
    const audits: Row[] = [];
    const alerts: Row[] = [];
    const savedEnv = new Map<string, string | undefined>();
    const ENV: Record<string, string | undefined> = {
      INVOLVE_TRACKING_HOSTS: undefined,
      CATALOGUE_VISIBILITY_EMAILS_ENABLED: '1',
    };

    beforeAll(async () => {
      for (const [key, value] of Object.entries(ENV)) {
        savedEnv.set(key, process.env[key]);
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
      const uri = localMongoDatabaseUri(baseMongoUri!, database);
      monitored = await mongoose
        .createConnection(uri, {
          autoIndex: false,
          autoCreate: false,
          monitorCommands: true,
        })
        .asPromise();
      plain = await mongoose
        .createConnection(uri, { autoIndex: false, autoCreate: false })
        .asPromise();
      offers = monitored.model(Offer.name, OfferSchema);
      deeplinks = monitored.model(Deeplink.name, DeeplinkSchema);
      users = monitored.model<UserDocument>(User.name, UserSchema);
      categories = monitored.model(Category.name, CategorySchema);
      conversions = monitored.model(Conversion.name, ConversionSchema);
      feeRates = monitored.model(FeeRate.name, FeeRateSchema);
      shops = monitored.model(InvolveShop.name, InvolveShopSchema);
      for (const name of COLLECTIONS) {
        await plain.db!.createCollection(name);
      }
      // The unique destination index is the server's own.
      await deeplinks.createIndexes();
    });

    afterAll(async () => {
      for (const [key, value] of savedEnv) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
      await plain?.dropDatabase().catch(() => undefined);
      await monitored?.close();
      await plain?.close();
    });

    async function seed(rows: Partial<Record<string, Row[]>>): Promise<void> {
      audits.length = 0;
      alerts.length = 0;
      for (const name of COLLECTIONS) {
        await plain.db!.collection(name).deleteMany({});
      }
      for (const [name, list] of Object.entries(rows)) {
        if (list && list.length > 0) {
          await plain.db!.collection(name).insertMany(list);
        }
      }
    }

    /** One replica: a service of its own on the shared store. */
    async function replica(hooks: Hooks = {}): Promise<InvolveService> {
      const storageIndex = new MongoInvolveStorageIndexAdapter(
        offers,
        deeplinks,
      );
      if (hooks.beforeIndexCheck) {
        const has = storageIndex.hasDestinationIdentityIndex.bind(storageIndex);
        storageIndex.hasDestinationIdentityIndex = async () => {
          await hooks.beforeIndexCheck?.();
          return has();
        };
      }
      const reads = new MongoInvolveReadAdapter(
        offers,
        conversions,
        feeRates,
        shops,
        deeplinks,
      );
      if (hooks.afterExactRead) {
        const find = reads.findExactDestination.bind(reads);
        let call = 0;
        reads.findExactDestination = async (read) => {
          const found = await find(read);
          call += 1;
          await hooks.afterExactRead?.(call);
          return found;
        };
      }
      const moduleRef = await Test.createTestingModule({
        providers: [
          InvolveService,
          // #6398 Part 7a: InvolveService takes the catalogue port.
          AFFILIATE_CATALOGUE_PORT_PROVIDER,
          // #6465 Part 8: InvolveService takes the mint reservation port.
          INVOLVE_MINT_RESERVATION_PORT_PROVIDER,
          INVOLVE_CATALOGUE_SYNC_PORT_PROVIDER,
          // #6465 Part 11: and the tracking-hop writes.
          INVOLVE_TRACKING_LIVENESS_PORT_PROVIDER,
          {
            provide: getModelToken(InvolveTrackingLivenessRun.name),
            useValue: {},
          },
          { provide: CACHE_MANAGER, useValue: { get: async () => 'token' } },
          { provide: getModelToken(Offer.name), useValue: offers },
          { provide: getModelToken(PartnerFeedBaseline.name), useValue: {} },
          { provide: getModelToken(Brand.name), useValue: {} },
          { provide: getModelToken(Deeplink.name), useValue: deeplinks },
          { provide: getModelToken(User.name), useValue: users },
          { provide: getModelToken(Category.name), useValue: categories },
          { provide: getModelToken(Conversion.name), useValue: conversions },
          { provide: getModelToken(FeeRate.name), useValue: feeRates },
          { provide: getModelToken(InvolveShop.name), useValue: shops },
          { provide: CategoryIntegrityService, useValue: {} },
          { provide: InvolveStorageIndexPort, useValue: storageIndex },
          { provide: InvolveReadPort, useValue: reads },
          { provide: UserReadPort, useValue: new MongoUserReadAdapter(users) },
          // Ignored by the service as it was before the move.
          {
            provide: InvolveClickWritePort,
            useValue: new MongoInvolveClickWriteAdapter(
              offers,
              deeplinks,
              users,
            ),
          },
          {
            provide: AdminActivityService,
            useValue: {
              append: async (entry: Row) => {
                audits.push(entry);
              },
            },
          },
          {
            provide: OpsAlertService,
            useValue: {
              dispatch: async (input: Row) => {
                alerts.push(input);
                return { status: 'sent' };
              },
            },
          },
        ],
      }).compile();
      return moduleRef.get(InvolveService);
    }

    /** Every round of a case: each delay, `REPEATS` times. */
    const rounds = DELAYS_MS.flatMap((delayMs) =>
      Array.from({ length: REPEATS }, (_unused, round) => ({ delayMs, round })),
    );

    const storedLinks = () =>
      plain.db!.collection(DEEPLINKS).find({}).toArray();
    const storedCard = () =>
      plain.db!.collection(OFFERS).findOne({ _id: CARD });

    /** The inserts the driver sent to the links while `run` ran. */
    async function linkInsertsDuring(
      run: () => Promise<void>,
    ): Promise<number> {
      let inserts = 0;
      const listener = (event: { commandName: string; command: Row }) => {
        if (
          event.commandName === 'insert' &&
          event.command.insert === DEEPLINKS
        ) {
          inserts += 1;
        }
      };
      const client = monitored.getClient();
      client.on('commandStarted', listener);
      try {
        await run();
      } finally {
        client.off('commandStarted', listener);
      }
      return inserts;
    }

    it(`keeps both tap times when two requests touch one cached link at once (${rounds.length} rounds)`, async () => {
      for (const { delayMs, round } of rounds) {
        await seed({
          [USERS]: [{ _id: MEMBER, id_firebase: 'race-member' }],
          [OFFERS]: [card()],
          [DEEPLINKS]: [cachedLink()],
        });
        // Both requests have read the link before either touches it.
        const bothRead = barrier(2);
        const first = await replica({ beforeIndexCheck: bothRead });
        const second = await replica({
          beforeIndexCheck: async () => {
            await bothRead();
            await wait(delayMs);
          },
        });

        const answers = (await Promise.all([
          first.createAffiliate(request, MEMBER.toHexString()),
          second.createAffiliate(request, MEMBER.toHexString()),
        ])) as Array<{ _id: unknown; click_date: Date[] }>;

        const where = `delay ${delayMs} ms, round ${round}`;
        const links = await storedLinks();
        expect({ where, rows: links.length }).toEqual({ where, rows: 1 });
        expect({ where, taps: links[0].click_date.length }).toEqual({
          where,
          taps: 3,
        });
        expect(links[0].click_date[0]).toEqual(STAMP);
        // Each caller is answered the one row, as it was after its own tap.
        expect(answers.map((answer) => String(answer._id))).toEqual([
          String(links[0]._id),
          String(links[0]._id),
        ]);
        // The earlier touch answers the row with its own tap, the later one
        // with both.
        expect({
          where,
          tapsAnswered: answers
            .map((answer) => answer.click_date.length)
            .sort(),
        }).toEqual({ where, tapsAnswered: [2, 3] });
      }
    });

    it(`counts both of two failures at once and hides the card once when one of them reaches the threshold (${rounds.length} rounds)`, async () => {
      const before = BRAND_MINT_CIRCUIT_FAILURE_THRESHOLD - 2;
      for (const { delayMs, round } of rounds) {
        await seed({
          [OFFERS]: [card({ consecutive_mint_failures: before })],
        });
        const service = (await replica()) as unknown as {
          recordBrandMintCircuitFailure(id: Types.ObjectId): Promise<void>;
        };

        await Promise.all([
          service.recordBrandMintCircuitFailure(CARD),
          wait(delayMs).then(() => service.recordBrandMintCircuitFailure(CARD)),
        ]);

        const where = `delay ${delayMs} ms, round ${round}`;
        const stored = await storedCard();
        expect({
          where,
          failures: stored?.consecutive_mint_failures,
          availability: stored?.partner_availability,
          reason: stored?.partner_hidden_reason,
          wasLive: stored?.partner_hidden_was_live,
          audits: audits.length,
          alerts: alerts.length,
        }).toEqual({
          where,
          failures: BRAND_MINT_CIRCUIT_FAILURE_THRESHOLD,
          availability: 'unavailable',
          reason: 'mint_failures',
          wasLive: true,
          audits: 1,
          alerts: 1,
        });
      }
    });

    it(`hides the card once, as live, when two failures at once both pass the threshold (${rounds.length} rounds)`, async () => {
      const before = BRAND_MINT_CIRCUIT_FAILURE_THRESHOLD - 1;
      for (const { delayMs, round } of rounds) {
        await seed({
          [OFFERS]: [card({ consecutive_mint_failures: before })],
        });
        const service = (await replica()) as unknown as {
          recordBrandMintCircuitFailure(id: Types.ObjectId): Promise<void>;
        };

        await Promise.all([
          service.recordBrandMintCircuitFailure(CARD),
          wait(delayMs).then(() => service.recordBrandMintCircuitFailure(CARD)),
        ]);

        const where = `delay ${delayMs} ms, round ${round}`;
        const stored = await storedCard();
        expect({
          where,
          failures: stored?.consecutive_mint_failures,
          availability: stored?.partner_availability,
          reason: stored?.partner_hidden_reason,
          wasLive: stored?.partner_hidden_was_live,
          audits: audits.length,
          auditedLive: audits.map(
            (entry) => (entry.metadata as Row | undefined)?.was_live,
          ),
          alerts: alerts.length,
        }).toEqual({
          where,
          failures: BRAND_MINT_CIRCUIT_FAILURE_THRESHOLD + 1,
          availability: 'unavailable',
          reason: 'mint_failures',
          wasLive: true,
          // The second caller finds the card hidden: its hides match nothing.
          audits: 1,
          auditedLive: [true],
          alerts: 1,
        });
      }
    });

    it(`serves both replicas the one row when their cache inserts of one link collide (${rounds.length} rounds)`, async () => {
      for (const { delayMs, round } of rounds) {
        const now = new Date();
        const reservationId = sha256(
          [
            'involve',
            MEMBER.toHexString(),
            OFFER,
            MERCHANT,
            hashOf(TARGET),
          ].join(':'),
        );
        await seed({
          [USERS]: [{ _id: MEMBER, id_firebase: 'race-member' }],
          [OFFERS]: [card()],
          [RESERVATIONS]: [
            {
              _id: reservationId as never,
              source: 'involve',
              user_id: MEMBER,
              offer_id: OFFER,
              merchant_id: MERCHANT,
              destination_hash: hashOf(TARGET),
              destination_url: TARGET,
              status: 'provider_succeeded',
              owner_token: 'seeded-owner',
              attempt_token: 'seeded-attempt',
              tracked_deeplink: TRACKED,
              lease_expires_at: new Date(now.getTime() + 120_000),
              created_at: now,
              updated_at: now,
            },
          ],
        });
        // Read 1 is each request's cache read; read 2 is the one that decides
        // to insert. Both replicas have made read 2 before either inserts.
        const bothDecided = barrier(2);
        const first = await replica({
          afterExactRead: async (call) => {
            if (call === 2) await bothDecided();
          },
        });
        const second = await replica({
          afterExactRead: async (call) => {
            if (call === 2) {
              await bothDecided();
              await wait(delayMs);
            }
          },
        });

        let answers: Array<{ _id: unknown; deeplink?: string }> = [];
        const inserts = await linkInsertsDuring(async () => {
          answers = (await Promise.all([
            first.createAffiliate(request, MEMBER.toHexString()),
            second.createAffiliate(request, MEMBER.toHexString()),
          ])) as typeof answers;
        });

        const where = `delay ${delayMs} ms, round ${round}`;
        const links = await storedLinks();
        const held = await plain
          .db!.collection<{ _id: string; status?: string }>(RESERVATIONS)
          .findOne({ _id: reservationId });
        expect({
          where,
          // Both replicas sent their insert; the unique index refused one.
          inserts,
          rows: links.length,
          served: answers.map((answer) => String(answer._id)),
          links: answers.map((answer) => answer.deeplink),
          reservation: held?.status,
        }).toEqual({
          where,
          inserts: 2,
          rows: 1,
          served: [String(links[0]?._id), String(links[0]?._id)],
          links: [TRACKED, TRACKED],
          reservation: 'committed',
        });
      }
    });
  },
);
