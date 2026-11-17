import path from 'node:path';

import { Logger } from '@nestjs/common';
import mongoose, { Types, type Connection, type Model } from 'mongoose';

import {
  HQ_ACCESS,
  type AdminGeoAccess,
} from 'src/admin/scope/admin-geo-scope';
import type { AdminActor } from 'src/admin/activity/admin-activity.actor';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import type { EffectSource } from 'src/test-support/recorded-response';
import { changedRowsIn } from 'src/test-support/recorded-rows';
import {
  loggerWarningLog,
  recordedServiceCalls,
  summarizeMongoCommand,
} from 'src/test-support/recorded-service-call';
import { User, UserSchema } from 'src/user/schemas/user.schema';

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
 * #6396 Part 2. Records what ProductAccessService returns, warns, logs and
 * writes on today's code, including the driver commands. The move behind
 * the port must leave the JSON files unchanged.
 *
 * 12:00 on 15 Nov 2026 in Bangkok is the frozen clock. Commands drop `$db`,
 * `lsid` and `txnNumber`. A generated `_id` on an insert is dropped so the
 * file does not change between runs.
 */
const RECORDED_AT = new Date('2026-11-15T05:00:00.000Z');
const ACCESS = 'product_access';
const GRANTS = 'product_access_grants';
const USERS = 'users';

const TH = '507f1f77bcf86cd799439011';
const VN = '507f1f77bcf86cd799439012';
const LEGACY = '507f1f77bcf86cd799439013';
const GONE = '507f1f77bcf86cd799439099';
const ALLOW = '507f1f77bcf86cd799439014';

const ACTOR: AdminActor = { id: 'admin-1', label: 'Admin One' };
const TH_ACCESS: AdminGeoAccess = {
  scope: { kind: 'country', countryCodes: ['TH'] },
  countrySet: ['TH'],
};
const NONE: AdminGeoAccess = {
  scope: { kind: 'country', countryCodes: [] },
  countrySet: [],
};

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

function summarize(commandName: string, command: Record<string, unknown>) {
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
  if (commandName === 'insert' && Array.isArray(command.documents)) {
    return [
      {
        op: 'insert',
        collection: command.insert,
        documents: command.documents.map((doc) => {
          const copy = { ...(doc as Record<string, unknown>) };
          delete copy._id;
          return plain(copy);
        }),
      },
    ];
  }
  if (commandName === 'aggregate') {
    return [
      {
        op: 'aggregate',
        collection: command.aggregate,
        pipeline: plain(command.pipeline),
        maxTimeMS: command.maxTimeMS ?? null,
      },
    ];
  }
  if (commandName === 'count') {
    return [
      {
        op: 'count',
        collection: command.count,
        query: plain(command.query ?? null),
        maxTimeMS: command.maxTimeMS ?? null,
      },
    ];
  }
  if (commandName === 'createIndexes') {
    return [
      {
        op: 'createIndexes',
        collection: command.createIndexes,
        indexes: plain(command.indexes),
      },
    ];
  }
  return summarizeMongoCommand(commandName, command);
}

function mongoCommandLog(
  connection: () => Connection,
  collections: readonly string[],
): EffectSource {
  const seen: unknown[] = [];
  const names = new Set(collections);
  let listener:
    | ((event: {
        commandName: string;
        command: Record<string, unknown>;
      }) => void)
    | undefined;
  const client = () => connection().getClient();
  return {
    begin() {
      seen.length = 0;
      if (listener) client().off('commandStarted', listener);
      listener = (event) => {
        for (const row of summarize(event.commandName, event.command)) {
          const collection = (row as { collection?: unknown }).collection;
          if (typeof collection === 'string' && names.has(collection)) {
            seen.push(row);
          }
        }
      };
      client().on('commandStarted', listener);
    },
    end() {
      if (listener) {
        client().off('commandStarted', listener);
        listener = undefined;
      }
      return seen.splice(0);
    },
  };
}

function loggerLog(): EffectSource {
  let spy: jest.SpyInstance | undefined;
  return {
    begin() {
      spy?.mockRestore();
      spy = jest
        .spyOn(Logger.prototype, 'log')
        .mockImplementation(() => undefined);
    },
    end() {
      const lines = (spy?.mock.calls ?? []).map((call) =>
        call.map((part) => String(part)),
      );
      spy?.mockRestore();
      spy = undefined;
      return lines;
    },
  };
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

function throwingAccess() {
  const fail = async () => {
    throw new Error('mongo down');
  };
  return {
    findOne: () => ({ lean: fail }),
    findOneAndUpdate: fail,
    updateOne: fail,
    create: fail,
    createIndexes: fail,
  };
}

function throwingGrant() {
  const fail = async () => {
    throw new Error('mongo down');
  };
  const query = () => {
    const chain: Record<string, unknown> = {
      select: () => chain,
      sort: () => chain,
      limit: () => chain,
      maxTimeMS: () => chain,
      lean: fail,
    };
    return chain;
  };
  return {
    find: () => query(),
    updateOne: fail,
    deleteOne: fail,
    deleteMany: fail,
    createIndexes: fail,
  };
}

describeLocalMongo(
  'product access service, recorded output and row effects (#6396)',
  () => {
    jest.setTimeout(120_000);
    let connection: Connection;
    let access: Model<ProductAccess>;
    let grants: Model<ProductAccessGrant>;
    let users: Model<User>;

    const conn = () => connection;
    const replay = recordedServiceCalls(
      path.join(__dirname, '../test-support/recorded/product-access-services'),
      {
        effects: {
          warnings: loggerWarningLog(),
          logs: loggerLog(),
          access: changedRowsIn(conn, ACCESS, { omitInsertedId: true }),
          grants: changedRowsIn(conn, GRANTS, { omitInsertedId: true }),
          users: changedRowsIn(conn, USERS, { omitInsertedId: true }),
          commands: mongoCommandLog(conn, [ACCESS, GRANTS, USERS]),
        },
      },
    );

    const makeService = (
      accessModel: unknown,
      grantModel: unknown,
      userModel: unknown,
    ) =>
      new ProductAccessService(
        new MongoProductAccessAdapter(
          accessModel as never,
          grantModel as never,
        ),
        userModel as never,
      );

    const service = () => makeService(access, grants, users);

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
      const database = `recorded_product_access_${process.pid}_${Date.now()}`;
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
      await access.createCollection();
      await access.createIndexes();
      await grants.createCollection();
      await grants.createIndexes();
      await users.createCollection();
      if (access.collection.name !== ACCESS) {
        throw new Error(`access collection is ${access.collection.name}`);
      }
      if (grants.collection.name !== GRANTS) {
        throw new Error(`grant collection is ${grants.collection.name}`);
      }
      if (users.collection.name !== USERS) {
        throw new Error(`user collection is ${users.collection.name}`);
      }
    });

    afterAll(async () => {
      delete process.env.SPEND_ALLOWLIST_USER_IDS;
      delete process.env.COMPARE_ENABLED;
      await connection?.dropDatabase().catch(() => undefined);
      await connection?.close();
      jest.useRealTimers();
      const orphans = replay.unreplayed();
      if (orphans.length > 0) {
        throw new Error(`No step replayed ${orphans.join(', ')}`);
      }
    });

    beforeEach(async () => {
      delete process.env.SPEND_ALLOWLIST_USER_IDS;
      delete process.env.COMPARE_ENABLED;
      await access.deleteMany({});
      await grants.deleteMany({});
      await users.deleteMany({});
    });

    const oid = (id: string) => new Types.ObjectId(id);

    async function seedUser(id: string, fields: Record<string, unknown> = {}) {
      await connection.collection(USERS).insertOne({
        _id: oid(id),
        id_firebase: `fb-${id}`,
        ...fields,
      });
    }

    async function seedAccess(product: string, mode: string, id: string) {
      await connection.collection(ACCESS).insertOne({
        _id: oid(id),
        product,
        mode,
        updated_by: 'seed',
        createdAt: RECORDED_AT,
        updatedAt: RECORDED_AT,
      });
    }

    async function seedGrant(
      id: string,
      product: string,
      userId: string,
      at: Date,
    ) {
      await connection.collection(GRANTS).insertOne({
        _id: oid(id),
        product,
        user_id: oid(userId),
        granted_by: 'admin-seed',
        createdAt: at,
        updatedAt: at,
      });
    }

    async function seedMembers() {
      await seedUser(TH, {
        email: 'th@example.com',
        verified_phone_e164: '+66812345678',
        market: 'TH',
      });
      await seedUser(VN, { email: 'vn@example.com', market: 'VN' });
      await seedUser(LEGACY, { email: 'legacy@example.com' });
    }

    async function seedCatalog() {
      await seedAccess('spend', 'allowlist', '64b0000000000000000000b1');
      await seedAccess('compare', 'allowlist', '64b0000000000000000000b2');
      await seedMembers();
      await seedGrant(
        '64b0000000000000000000a1',
        'spend',
        TH,
        new Date('2026-11-01T00:00:00.000Z'),
      );
      await seedGrant(
        '64b0000000000000000000a2',
        'spend',
        LEGACY,
        new Date('2026-11-02T00:00:00.000Z'),
      );
      await seedGrant(
        '64b0000000000000000000a3',
        'spend',
        VN,
        new Date('2026-11-03T00:00:00.000Z'),
      );
      await seedGrant(
        '64b0000000000000000000a4',
        'spend',
        GONE,
        new Date('2026-11-04T00:00:00.000Z'),
      );
      await seedGrant(
        '64b0000000000000000000a5',
        'compare',
        TH,
        new Date('2026-11-01T00:00:00.000Z'),
      );
      await seedGrant(
        '64b0000000000000000000a6',
        'compare',
        VN,
        new Date('2026-11-02T00:00:00.000Z'),
      );
    }

    it('01 seeds Compare Off and Spend Off when nothing is stored', () =>
      replay('01-ensure-defaults-empty', { method: 'ensureDefaults' }, () =>
        service().ensureDefaults(),
      ));

    it('02 leaves an existing Spend mode in place', () =>
      replay(
        '02-ensure-defaults-keeps-spend',
        { method: 'ensureDefaults', spend: 'everyone' },
        () => service().ensureDefaults(),
        async () => {
          await seedAccess('spend', 'everyone', '64b0000000000000000000b1');
        },
      ));

    it('03 migrates a Spend allowlist from the environment', () => {
      process.env.SPEND_ALLOWLIST_USER_IDS = ALLOW;
      return replay(
        '03-ensure-defaults-allowlist',
        { method: 'ensureDefaults', allowlist: ALLOW },
        () => service().ensureDefaults(),
      );
    });

    it('04 a failed seed warns and writes nothing further', () =>
      replay(
        '04-ensure-defaults-store-fails',
        { method: 'ensureDefaults', store: 'down' },
        () =>
          makeService(
            throwingAccess(),
            throwingGrant(),
            users,
          ).ensureDefaults(),
      ));

    it('05 me denies guests and members when nothing is stored', () =>
      replay('05-me-empty', { method: 'me' }, async () => ({
        member: await service().me(TH),
        guest: await service().me(null),
      })));

    it('06 me follows allowlist and Compare everyone', () =>
      replay(
        '06-me-allowlist-and-everyone',
        { method: 'me', member: TH },
        async () => {
          const live = service();
          return {
            member: await live.me(TH),
            other: await live.me(VN),
            guest: await live.me(null),
          };
        },
        async () => {
          await seedAccess('spend', 'allowlist', '64b0000000000000000000b1');
          await seedAccess('compare', 'everyone', '64b0000000000000000000b2');
          await seedGrant('64b0000000000000000000a1', 'spend', TH, RECORDED_AT);
        },
      ));

    it('07 canUse lets a Compare guest in only when asked', () =>
      replay(
        '07-can-use-guest',
        { method: 'canUse' },
        async () => {
          const live = service();
          return {
            spendGuest: await live.canUse('spend', null, {
              allowGuestWhenEveryone: true,
            }),
            compareGuest: await live.canUse('compare', null, {
              allowGuestWhenEveryone: true,
            }),
            compareGuestDenied: await live.canUse('compare', null),
          };
        },
        async () => {
          await seedAccess('spend', 'everyone', '64b0000000000000000000b1');
          await seedAccess('compare', 'everyone', '64b0000000000000000000b2');
        },
      ));

    it('08 head office counts every grant, and the Compare brake is on', () => {
      process.env.COMPARE_ENABLED = '1';
      return replay(
        '08-admin-view-hq',
        { method: 'getAdminView', access: 'hq' },
        () => service().getAdminView(HQ_ACCESS),
        seedCatalog,
      );
    });

    it('09 a country admin counts members in those countries', () =>
      replay(
        '09-admin-view-th',
        { method: 'getAdminView', access: 'TH' },
        () => service().getAdminView(TH_ACCESS),
        seedCatalog,
      ));

    it('10 an empty assignment counts zero and still reads the modes', () =>
      replay(
        '10-admin-view-empty',
        { method: 'getAdminView', access: 'empty' },
        () => service().getAdminView(NONE),
        seedCatalog,
      ));

    it('11 setMode stores the mode', () =>
      replay(
        '11-set-mode',
        { method: 'setMode', product: 'spend', mode: 'everyone' },
        () => service().setMode('spend', 'everyone', ACTOR),
      ));

    it('12 setMode rejects a mode it does not know', () =>
      replay(
        '12-set-mode-bad',
        { method: 'setMode', product: 'spend', mode: 'sometimes' },
        () => capture(() => service().setMode('spend', 'sometimes', ACTOR)),
      ));

    it('13 setMode rejects an unknown product', () =>
      replay(
        '13-set-mode-unknown-product',
        { method: 'setMode', product: 'wallet' },
        () => capture(() => service().setMode('wallet', 'off', ACTOR)),
      ));

    it('14 setMode throws when the store fails', () =>
      replay(
        '14-set-mode-store-fails',
        { method: 'setMode', store: 'down' },
        () =>
          capture(() =>
            makeService(throwingAccess(), grants, users).setMode(
              'spend',
              'off',
              ACTOR,
            ),
          ),
      ));

    it('15 head office lists the newest grants, with a missing member blank', () =>
      replay(
        '15-list-grants-hq',
        { method: 'listGrants', product: 'spend', access: 'hq' },
        () => service().listGrants('spend', HQ_ACCESS),
        seedCatalog,
      ));

    it('16 a country admin lists only members in those countries', () =>
      replay(
        '16-list-grants-th',
        { method: 'listGrants', product: 'spend', access: 'TH' },
        () => service().listGrants('spend', TH_ACCESS),
        seedCatalog,
      ));

    it('17 a search keeps the grants whose id, email or phone matches', () =>
      replay(
        '17-list-grants-search',
        { method: 'listGrants', product: 'spend', q: '439011' },
        () => service().listGrants('spend', HQ_ACCESS, '439011'),
        seedCatalog,
      ));

    it('18 an empty grant list is an empty answer', () =>
      replay(
        '18-list-grants-empty',
        { method: 'listGrants', product: 'compare' },
        () => service().listGrants('compare', HQ_ACCESS),
      ));

    it('19 listGrants rejects an unknown product', () =>
      replay(
        '19-list-grants-unknown-product',
        { method: 'listGrants', product: 'wallet' },
        () => capture(() => service().listGrants('wallet', HQ_ACCESS)),
      ));

    it('20 listGrants throws when the store fails', () =>
      replay(
        '20-list-grants-store-fails',
        { method: 'listGrants', store: 'down' },
        () =>
          capture(() =>
            makeService(access, throwingGrant(), users).listGrants(
              'spend',
              HQ_ACCESS,
            ),
          ),
      ));

    it('21 head office adds a grant for a member who exists', () =>
      replay(
        '21-add-grant-hq',
        { method: 'addGrant', product: 'spend', user: TH },
        () => service().addGrant('spend', TH, ACTOR, HQ_ACCESS),
        () => seedUser(TH, { email: 'th@example.com', market: 'TH' }),
      ));

    it('22 addGrant rejects an id that is not an ObjectId', () =>
      replay('22-add-grant-bad-id', { method: 'addGrant', user: 'nope' }, () =>
        capture(() => service().addGrant('spend', 'nope', ACTOR, HQ_ACCESS)),
      ));

    it('23 addGrant answers not found when nobody holds the id', () =>
      replay('23-add-grant-missing', { method: 'addGrant', user: GONE }, () =>
        capture(() => service().addGrant('spend', GONE, ACTOR, HQ_ACCESS)),
      ));

    it('24 a country admin cannot add a member in another country', () =>
      replay(
        '24-add-grant-outside',
        { method: 'addGrant', user: VN, access: 'TH' },
        () => capture(() => service().addGrant('spend', VN, ACTOR, TH_ACCESS)),
        () => seedUser(VN, { email: 'vn@example.com', market: 'VN' }),
      ));

    it('25 addGrant throws when the grant write fails', () =>
      replay(
        '25-add-grant-store-fails',
        { method: 'addGrant', store: 'down' },
        () =>
          capture(() =>
            makeService(access, throwingGrant(), users).addGrant(
              'spend',
              TH,
              ACTOR,
              HQ_ACCESS,
            ),
          ),
        () => seedUser(TH, { email: 'th@example.com', market: 'TH' }),
      ));

    it('26 head office removes a grant whose member record is gone', () =>
      replay(
        '26-remove-grant-hq-gone',
        { method: 'removeGrant', user: GONE },
        () => service().removeGrant('spend', GONE, HQ_ACCESS),
        () => seedGrant('64b0000000000000000000a4', 'spend', GONE, RECORDED_AT),
      ));

    it('27 a country admin removes a member in those countries', () =>
      replay(
        '27-remove-grant-th',
        { method: 'removeGrant', user: TH, access: 'TH' },
        () => service().removeGrant('spend', TH, TH_ACCESS),
        async () => {
          await seedUser(TH, { email: 'th@example.com', market: 'TH' });
          await seedGrant('64b0000000000000000000a1', 'spend', TH, RECORDED_AT);
        },
      ));

    it('28 a country admin cannot remove a member elsewhere', () =>
      replay(
        '28-remove-grant-outside',
        { method: 'removeGrant', user: VN, access: 'TH' },
        () => capture(() => service().removeGrant('spend', VN, TH_ACCESS)),
        async () => {
          await seedUser(VN, { email: 'vn@example.com', market: 'VN' });
          await seedGrant('64b0000000000000000000a3', 'spend', VN, RECORDED_AT);
        },
      ));

    it('29 removeGrant rejects an id that is not an ObjectId', () =>
      replay(
        '29-remove-grant-bad-id',
        { method: 'removeGrant', user: 'nope' },
        () => capture(() => service().removeGrant('spend', 'nope', HQ_ACCESS)),
      ));

    it('30 purgeForUser removes that member on every product', () =>
      replay(
        '30-purge-for-user',
        { method: 'purgeForUser', user: TH },
        () => service().purgeForUser(oid(TH)),
        async () => {
          await seedGrant('64b0000000000000000000a1', 'spend', TH, RECORDED_AT);
          await seedGrant(
            '64b0000000000000000000a5',
            'compare',
            TH,
            RECORDED_AT,
          );
          await seedGrant('64b0000000000000000000a3', 'spend', VN, RECORDED_AT);
        },
      ));
  },
);
