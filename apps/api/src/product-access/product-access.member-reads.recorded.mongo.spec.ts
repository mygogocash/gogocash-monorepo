import path from 'node:path';

import mongoose, { Types, type Connection, type Model } from 'mongoose';

import type { AdminActor } from 'src/admin/activity/admin-activity.actor';
import {
  HQ_ACCESS,
  type AdminGeoAccess,
} from 'src/admin/scope/admin-geo-scope';
import { MongoAppChromeAdapter } from 'src/app-chrome/app-chrome.mongo.adapter';
import { AppChromeService } from 'src/app-chrome/app-chrome.service';
import {
  AppChromeEntry,
  AppChromeEntrySchema,
} from 'src/app-chrome/schemas/app-chrome.schema';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { changedRowsIn } from 'src/test-support/recorded-rows';
import {
  loggerWarningLog,
  mongoCommandLog,
  recordedServiceCalls,
  summarizeMongoCommand,
} from 'src/test-support/recorded-service-call';
import { User, UserSchema } from 'src/user/schemas/user.schema';

import { ProductAccessSummaryService } from './product-access-summary.service';
import { MongoProductAccessAdapter } from './product-access.mongo.adapter';
import { ProductAccessService } from './product-access.service';
import {
  ProductAccessGrant,
  ProductAccessGrantSchema,
} from './schemas/product-access-grant.schema';
import {
  ProductAccess,
  ProductAccessSchema,
} from './schemas/product-access.schema';

/**
 * #6396 Part 10, PR A. Records the member (`User`) reads of the product
 * access module that main does not record yet, before they move behind the
 * data-access layer:
 *
 * - the reach summary's one `aggregate` on `users`
 *   (`ProductAccessSummaryService.summary`): its `$match`, its `$group` and
 *   its 5 s `maxTimeMS`, with members stored as decoys for each part of the
 *   match, and the refusals that send no count;
 * - the grants list, add and remove for an admin whose assignment resolved
 *   to no country, which read no member at all.
 *
 * The service's other member reads (the grants list contact read, the
 * country member filter, the listed-member count and the member check) are
 * already recorded by `product-access.services.recorded.mongo.spec.ts`
 * (#6396 Part 2). The move must leave every JSON file here unchanged.
 *
 * 12:00 on 15 Nov 2026 in Bangkok is the frozen clock. Commands drop `$db`,
 * `lsid` and `txnNumber`. The switches are stored rows read through the
 * real AppChromeService; the country registry is a fixed list, as in the
 * summary's unit spec.
 */
const RECORDED_AT = new Date('2026-11-15T05:00:00.000Z');
const ACCESS = 'product_access';
const GRANTS = 'product_access_grants';
const USERS = 'users';
const CHROME = 'market_app_chrome';
const REGISTERED = ['LA', 'PH', 'SG', 'TH', 'VN'];

const TH = '507f1f77bcf86cd799439011';

const ACTOR: AdminActor = { id: 'admin-1', label: 'Admin One' };
const countryAccess = (codes: string[]): AdminGeoAccess => ({
  scope: { kind: 'country', countryCodes: codes },
  countrySet: codes,
});
const TH_AND_VN = countryAccess(['TH', 'VN']);
// A region resolves to the union of its countries (`resolveCountrySet`).
const GULF: AdminGeoAccess = {
  scope: { kind: 'region', regionIds: ['gulf'] },
  countrySet: ['TH', 'KH'],
};
const NONE = countryAccess([]);

const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

function plain(value: unknown): unknown {
  if (value instanceof Date) return { $date: value.toISOString() };
  if (typeof value === 'bigint') return { $bigint: value.toString() };
  if (Array.isArray(value)) return value.map(plain);
  // The driver sends sort and index keys as Map. Object.entries drops them.
  if (value instanceof Map) {
    const mapped: Record<string, unknown> = {};
    for (const [key, inner] of value) mapped[String(key)] = plain(inner);
    return mapped;
  }
  if (value && typeof value === 'object') {
    const bson = value as { _bsontype?: string; toHexString?: () => string };
    if (
      bson._bsontype === 'ObjectId' &&
      typeof bson.toHexString === 'function'
    ) {
      return { $oid: bson.toHexString() };
    }
    const out: Record<string, unknown> = {};
    for (const [key, inner] of Object.entries(
      value as Record<string, unknown>,
    )) {
      out[key] = plain(inner);
    }
    return out;
  }
  return value;
}

/** Aggregate options a move must not add or drop, kept only when sent. */
const AGGREGATE_OPTIONS = ['hint', 'allowDiskUse', 'collation', 'comment'];

/**
 * The shared summary keeps an aggregate's pipeline only. This one also
 * keeps its `maxTimeMS` (null when none was sent), and any of
 * `AGGREGATE_OPTIONS` that was sent, so a dropped time limit or an added
 * hint changes the file. A find keeps its `maxTimeMS` as the Part 2 set
 * does.
 */
function summarize(commandName: string, command: Record<string, unknown>) {
  if (commandName === 'aggregate') {
    const row: Record<string, unknown> = {
      op: 'aggregate',
      collection: command.aggregate,
      pipeline: plain(command.pipeline),
      maxTimeMS: command.maxTimeMS ?? null,
    };
    for (const key of AGGREGATE_OPTIONS) {
      if (command[key] !== undefined) row[key] = plain(command[key]);
    }
    return [row];
  }
  if (commandName === 'find') {
    return [
      {
        op: 'find',
        collection: command.find,
        filter: plain(command.filter),
        limit: command.limit ?? null,
        sort: plain(command.sort ?? null),
        projection: plain(command.projection ?? null),
        maxTimeMS: command.maxTimeMS ?? null,
      },
    ];
  }
  return summarizeMongoCommand(commandName, command);
}

async function capture(run: () => Promise<unknown>): Promise<unknown> {
  try {
    return { result: await run() };
  } catch (error) {
    const http = error as {
      getStatus?: () => number;
      getResponse?: () => unknown;
    };
    return {
      threw: error instanceof Error ? error.name : 'unknown',
      message: error instanceof Error ? error.message : String(error),
      status: http.getStatus?.() ?? null,
      response: http.getResponse?.() ?? null,
    };
  }
}

/** A member store whose count fails, as a down database does. */
function throwingUsers() {
  return {
    aggregate: () => ({
      exec: async () => {
        throw new Error('mongo down');
      },
    }),
  };
}

describeLocalMongo(
  'product access member reads, recorded output and effects (#6396 Part 10)',
  () => {
    jest.setTimeout(120_000);
    let connection: Connection;
    let access: Model<ProductAccess>;
    let grants: Model<ProductAccessGrant>;
    let users: Model<User>;
    let chrome: Model<AppChromeEntry>;

    const conn = () => connection;
    const commands = mongoCommandLog(
      conn,
      [ACCESS, GRANTS, USERS, CHROME],
      summarize,
    );
    const replay = recordedServiceCalls(
      path.join(
        __dirname,
        '../test-support/recorded/product-access-member-reads',
      ),
      {
        effects: {
          warnings: loggerWarningLog(),
          grants: changedRowsIn(conn, GRANTS, { omitInsertedId: true }),
          users: changedRowsIn(conn, USERS, { omitInsertedId: true }),
          commands,
        },
      },
    );

    const countries = {
      list: async () => ({
        countries: REGISTERED.map((iso2) => ({ iso2 })),
      }),
    };

    const summaryService = (userModel: unknown = users) =>
      new ProductAccessSummaryService(
        new AppChromeService(
          new MongoAppChromeAdapter(chrome as never),
          {} as never,
          countries as never,
        ),
        new MongoProductAccessAdapter(
          access as never,
          grants as never,
          userModel as never,
        ),
      );

    const accessService = () =>
      new ProductAccessService(
        new MongoProductAccessAdapter(
          access as never,
          grants as never,
          users as never,
        ),
      );

    beforeAll(async () => {
      jest.useFakeTimers({
        now: RECORDED_AT,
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
      const database = `recorded_product_access_p10_${process.pid}_${Date.now()}`;
      connection = await mongoose
        .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
          autoIndex: false,
          autoCreate: false,
          monitorCommands: true,
        })
        .asPromise();
      access = connection.model(ProductAccess.name, ProductAccessSchema);
      grants = connection.model(
        ProductAccessGrant.name,
        ProductAccessGrantSchema,
      );
      users = connection.model(User.name, UserSchema);
      chrome = connection.model(AppChromeEntry.name, AppChromeEntrySchema);
      await access.createCollection();
      await access.createIndexes();
      await grants.createCollection();
      await grants.createIndexes();
      await users.createCollection();
      await chrome.createCollection();
      const names = [
        [access.collection.name, ACCESS],
        [grants.collection.name, GRANTS],
        [users.collection.name, USERS],
        [chrome.collection.name, CHROME],
      ];
      for (const [actual, expected] of names) {
        if (actual !== expected) {
          throw new Error(`collection is ${actual}, expected ${expected}`);
        }
      }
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
      await access.deleteMany({});
      await grants.deleteMany({});
      await users.deleteMany({});
      await chrome.deleteMany({});
    });

    const oid = (id: string) => new Types.ObjectId(id);

    /** Switch rows, in the order given (the adapter reads natural order). */
    async function seedSwitches(
      rows: Array<{ market: string; slot: string; destination: string }>,
    ) {
      await connection.collection(CHROME).insertMany(
        rows.map((row, index) => ({
          _id: oid(`64c0000000000000000000${String(index).padStart(2, '0')}`),
          ...row,
        })),
      );
    }

    const on = (market: string, product: 'spend' | 'compare') => ({
      market,
      slot: `feature.${product}`,
      destination: 'live',
    });
    const off = (market: string, product: 'spend' | 'compare') => ({
      market,
      slot: `feature.${product}`,
      destination: 'hidden',
    });

    /**
     * GoGoSpend on in TH; GoGoCompare on in TH and VN. PH has GoGoSpend
     * recorded off, LA a value the switch does not know and SG another
     * product's switch on: none of them is a country in reach.
     */
    const SWITCHES = [
      on('TH', 'spend'),
      on('TH', 'compare'),
      on('VN', 'compare'),
      off('PH', 'spend'),
      { market: 'LA', slot: 'feature.spend', destination: 'coming_soon' },
      { market: 'SG', slot: 'feature.golink', destination: 'live' },
    ];

    /**
     * One decoy per part of the count's `$match` and of the fold after it.
     * Each id is fixed so a re-record writes the same file. Every member
     * carries `id_firebase`, as the Part 2 set's members do.
     */
    async function seedMembers() {
      const members: Array<Record<string, unknown>> = [
        // TH members: stored 'TH', null market, no market key, disabled
        // false or null, and a phone country that is not the placement.
        { market: 'TH', disabled: false },
        {},
        { market: null },
        { market: 'TH', disabled: null },
        { market: 'TH', country: 'VN' },
        // TH accounts switched off: left out by `disabled: { $ne: true }`.
        { market: 'TH', disabled: true },
        { market: null, disabled: true },
        // VN.
        { market: 'VN' },
        { market: 'VN', country: 'TH' },
        { market: 'VN', disabled: true },
        // Countries where neither product is on: outside the `$in`.
        { market: 'PH' },
        { market: 'LA' },
        { market: 'SG', country: 'TH' },
        // Not folded: a lower-case, padded, blank or unknown market.
        { market: 'th' },
        { market: ' TH' },
        { market: '' },
        { market: 'XX' },
      ];
      await connection.collection(USERS).insertMany(
        members.map((fields, index) => {
          const id = `64d0000000000000000000${String(index).padStart(2, '0')}`;
          return { _id: oid(id), id_firebase: `fb-${id}`, ...fields };
        }),
      );
    }

    async function seedTargets() {
      await seedSwitches(SWITCHES);
      await seedMembers();
    }

    it('01 head office: per product, the members placed where it is on, in one bounded count', () =>
      replay(
        '01-summary-hq-counts-members-where-each-product-is-on',
        { method: 'summary', access: 'HQ' },
        () => summaryService().summary(HQ_ACCESS, RECORDED_AT),
        seedTargets,
      ));

    it('02 an admin whose countries hold every live country sends the same count', () =>
      replay(
        '02-summary-admin-seeing-every-live-country-sends-the-same-count',
        { method: 'summary', access: 'TH,VN' },
        () => summaryService().summary(TH_AND_VN, RECORDED_AT),
        seedTargets,
      ));

    it('03 a region missing a live country is refused before any member count', () =>
      replay(
        '03-summary-region-missing-a-live-country-sends-no-count',
        { method: 'summary', access: 'region:TH,KH' },
        () => capture(() => summaryService().summary(GULF, RECORDED_AT)),
        seedTargets,
      ));

    it('04 an assignment with no country is refused before any read', () =>
      replay(
        '04-summary-empty-assignment-sends-no-read',
        { method: 'summary', access: 'none' },
        () => capture(() => summaryService().summary(NONE, RECORDED_AT)),
        seedTargets,
      ));

    it('05 with neither product on anywhere, no member count is sent', () =>
      replay(
        '05-summary-nothing-live-sends-no-count',
        { method: 'summary', access: 'HQ', live: 'none' },
        () => summaryService().summary(HQ_ACCESS, RECORDED_AT),
        async () => {
          await seedSwitches([off('TH', 'spend'), off('TH', 'compare')]);
          await seedMembers();
        },
      ));

    it('06 with only VN live, a member with no market is not counted', () =>
      replay(
        '06-summary-vn-only-folds-no-missing-market',
        { method: 'summary', access: 'HQ', live: 'VN' },
        () => summaryService().summary(HQ_ACCESS, RECORDED_AT),
        async () => {
          await seedSwitches([on('VN', 'compare'), off('TH', 'spend')]);
          await seedMembers();
        },
      ));

    it('07 a failed member count throws, never zeros', () =>
      replay(
        '07-summary-member-count-failure-throws',
        { method: 'summary', access: 'HQ', store: 'down' },
        () =>
          capture(() =>
            summaryService(throwingUsers()).summary(HQ_ACCESS, RECORDED_AT),
          ),
        seedTargets,
      ));

    it('08 the grants list for an assignment with no country reads no member', () =>
      replay(
        '08-list-grants-empty-assignment-reads-no-member',
        { method: 'listGrants', product: 'spend', access: 'none' },
        () => accessService().listGrants('spend', NONE),
        async () => {
          await connection.collection(USERS).insertOne({
            _id: oid(TH),
            id_firebase: `fb-${TH}`,
            email: 'th@example.com',
            market: 'TH',
          });
          await connection.collection(GRANTS).insertOne({
            _id: oid('64b0000000000000000000a1'),
            product: 'spend',
            user_id: oid(TH),
            granted_by: 'admin-seed',
            createdAt: RECORDED_AT,
            updatedAt: RECORDED_AT,
          });
        },
      ));

    it('09 an add for an assignment with no country reads no member and adds nothing', () =>
      replay(
        '09-add-grant-empty-assignment-reads-no-member',
        { method: 'addGrant', user: TH, access: 'none' },
        () => capture(() => accessService().addGrant('spend', TH, ACTOR, NONE)),
        async () => {
          await connection.collection(USERS).insertOne({
            _id: oid(TH),
            id_firebase: `fb-${TH}`,
            market: 'TH',
          });
        },
      ));

    it('10 a remove for an assignment with no country reads no member and removes nothing', () =>
      replay(
        '10-remove-grant-empty-assignment-reads-no-member',
        { method: 'removeGrant', user: TH, access: 'none' },
        () => capture(() => accessService().removeGrant('spend', TH, NONE)),
        async () => {
          await connection.collection(USERS).insertOne({
            _id: oid(TH),
            id_firebase: `fb-${TH}`,
            market: 'TH',
          });
          await connection.collection(GRANTS).insertOne({
            _id: oid('64b0000000000000000000a1'),
            product: 'spend',
            user_id: oid(TH),
            granted_by: 'admin-seed',
            createdAt: RECORDED_AT,
            updatedAt: RECORDED_AT,
          });
        },
      ));
  },
);
