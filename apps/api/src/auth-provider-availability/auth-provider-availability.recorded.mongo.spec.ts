import path from 'node:path';

import { Logger } from '@nestjs/common';
import mongoose, { type Connection, type Model } from 'mongoose';

import { AuthAdminGuard } from 'src/admin/jwt-auth-admin.guard';
import { RolesGuard } from 'src/admin/roles.guard';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import type { EffectSource } from 'src/test-support/recorded-response';
import {
  RECORDED_HQ_ADMIN,
  useRecordedApp,
  type RecordedRequest,
} from 'src/test-support/recorded-response';
import { changedRowsIn } from 'src/test-support/recorded-rows';
import {
  loggerWarningLog,
  mongoCommandLog,
  recordedServiceCalls,
} from 'src/test-support/recorded-service-call';

import { MongoTransactionAdapter } from 'src/data-access/transaction.mongo.adapter';

import { AuthProviderAvailabilityModule } from './auth-provider-availability.module';
import { MongoAuthProviderAvailabilityAdapter } from './auth-provider-availability.mongo.adapter';
import { AuthProviderAvailabilityService } from './auth-provider-availability.service';
import {
  AuthProviderAvailabilityEntry,
  AuthProviderAvailabilityEntrySchema,
  type AuthProviderAvailabilityEntryDocument,
} from './schemas/auth-provider-availability.schema';
import { AdminGuardAccountsModule } from 'src/admin/user-admin/admin-guard-accounts.module';

/**
 * #6396 Part 5. Records what the auth-provider-availability routes answer,
 * warn, change and send, on the code before the data-access move. The move
 * must leave the files under src/test-support/recorded/auth-provider-availability
 * unchanged. A second block records the boot index check and a store failure,
 * which are not route answers.
 *
 * 12:00 on 15 Nov 2026 in Bangkok, then one minute later per step. Commands
 * drop lsid, txnNumber and $db. Generated _ids are omitted from row effects.
 */
const RECORDED_AT = new Date('2026-11-15T05:00:00.000Z');
const COLLECTION = 'auth_provider_availability';
const AUDIT = 'admin_activity_events';
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

const ACTOR = {
  id: 'recorder-admin',
  label: 'recorder@gogocash.co',
  role: 'superadmin' as const,
};

/**
 * `value` as JSON text with the keys of every object in sorted order.
 *
 * `changedRowsIn` puts two inserted rows that have no `_id` in the order of
 * `JSON.stringify(row)`, which follows the key order each document was stored
 * in. For an upsert MongoDB builds the new document from the filter's
 * equality fields in an order of its own choosing, and once the connection
 * has served an earlier write it stores the two documents of one write in
 * different orders, so Google could come back before Apple with no value
 * different. With the keys sorted the text, and so the order, depends on the
 * values alone.
 */
function textWithSortedKeys(value: unknown): string {
  return JSON.stringify(value, (_key, inner: unknown) =>
    inner !== null && typeof inner === 'object' && !Array.isArray(inner)
      ? Object.fromEntries(
          Object.entries(inner as Record<string, unknown>).sort(([a], [b]) =>
            a < b ? -1 : a > b ? 1 : 0,
          ),
        )
      : inner,
  );
}

function rowsWithoutId(
  connection: () => Connection,
  collection: string,
): EffectSource {
  const inner = changedRowsIn(connection, collection, { omitInsertedId: true });
  return {
    begin: () => inner.begin(),
    end: async () => {
      const changes = (await inner.end()) as Array<{
        op: string;
        row: Record<string, unknown>;
      }>;
      // The inserted rows come first and carry no `_id`, so only their order
      // depends on stored key order: put them in the order of their text with
      // sorted keys. The updated and deleted rows keep the `_id` order they
      // were given.
      const inserted = changes
        .filter((change) => change.op === 'inserted')
        .map((change) => ({ change, text: textWithSortedKeys(change.row) }))
        .sort((a, b) => (a.text < b.text ? -1 : a.text > b.text ? 1 : 0))
        .map(({ change }) => change);
      const others = changes.filter((change) => change.op !== 'inserted');
      return [...inserted, ...others].map((change) => {
        const row = { ...change.row };
        delete row._id;
        return { op: change.op, row };
      });
    },
  };
}

const getPublic = (query = ''): RecordedRequest => ({
  method: 'GET',
  path: `/auth/provider-availability${query}`,
});
const getAdmin = (query = ''): RecordedRequest => ({
  method: 'GET',
  path: `/admin/auth-provider-availability${query}`,
});
const patch = (body: unknown, query = ''): RecordedRequest => ({
  method: 'PATCH',
  path: `/admin/auth-provider-availability${query}`,
  body,
});

describeLocalMongo(
  'auth provider availability routes, recorded (#6396 Part 5)',
  () => {
    jest.setTimeout(120_000);
    const connRef = (): Connection => connection();
    const { replay, connection } = useRecordedApp(
      'auth-provider-availability',
      baseMongoUri!,
      {
        modules: [AdminGuardAccountsModule, AuthProviderAvailabilityModule],
        guards: [AuthAdminGuard, RolesGuard],
        user: { ...RECORDED_HQ_ADMIN },
        env: { JWT_ADMIN_SECRET: 'recorded-auth-provider-availability' },
        mongo: { monitorCommands: true },
        bootstrapWork: [
          [
            AuthProviderAvailabilityService.prototype,
            'reportMarketIndexReadiness',
          ],
        ],
        effects: {
          warnings: loggerWarningLog(),
          rows: rowsWithoutId(connRef, COLLECTION),
          audit: rowsWithoutId(connRef, AUDIT),
          commands: mongoCommandLog(connRef, [COLLECTION]),
        },
      },
    );

    let clockStep = 0;
    beforeEach(() => {
      clockStep += 1;
      jest.setSystemTime(new Date(RECORDED_AT.getTime() + clockStep * 60_000));
    });

    it('01 public empty matrix', () => replay('01-public-empty', getPublic()));

    it('02 admin empty matrix', () => replay('02-admin-empty', getAdmin()));

    it('03 an unknown platform is refused', () =>
      replay(
        '03-patch-unknown-platform',
        patch({ desktop: { google: true } }),
      ));

    it('04 a non-boolean cell is refused', () =>
      replay('04-patch-non-boolean', patch({ ios: { google: 'yes' } })));

    it('05 a market that is not two letters is refused and writes nothing', () =>
      replay(
        '05-patch-bad-market',
        patch({ web: { line: false } }, '?market=VNM'),
      ));

    it('06 iOS Google without Apple is refused', () =>
      replay('06-patch-ios-google-only', patch({ ios: { google: true } })));

    it('07 a legal base write stores Apple and Google', () =>
      replay(
        '07-patch-ios-apple-and-google',
        patch({ ios: { apple: true, google: true } }),
      ));

    it('08 the public base matrix is that write', () =>
      replay('08-public-base', getPublic()));

    it('09 a malformed public market still answers the base', () =>
      replay('09-public-bad-market', getPublic('?market=VNM')));

    it('10 a market with no overlay answers the base', () =>
      replay('10-public-ph', getPublic('?market=PH')));

    it('11 Android may offer Google with Apple off', () =>
      replay('11-patch-android-google', patch({ android: { google: true } })));

    it('12 a market overlay stores only that market', () =>
      replay(
        '12-patch-vn-line',
        patch({ web: { line: false } }, '?market=vn'),
      ));

    it('13 the public VN matrix overlays the base', () =>
      replay('13-public-vn', getPublic('?market=VN')));

    it('14 the public base matrix hides the overlay', () =>
      replay('14-public-base-again', getPublic()));

    it('15 writing the same overlay cell again updates it', () =>
      replay(
        '15-patch-vn-line-again',
        patch({ web: { line: false } }, '?market=VN'),
      ));

    it('16 a market edit that resolves iOS illegally is refused', () =>
      replay(
        '16-patch-vn-apple-off',
        patch({ ios: { apple: false } }, '?market=VN'),
      ));

    it('17 an empty patch writes nothing', () =>
      replay('17-patch-empty', patch({})));

    it('18 the admin VN read is the resolved matrix', () =>
      replay('18-admin-vn', getAdmin('?market=VN')));

    it('19 a base edit that breaks one market is refused', () =>
      replay('19-patch-base-breaks-vn', patch({ ios: { apple: false } })));

    it('20 a hand-edited unknown key is not part of the matrix', async () => {
      await connection().collection(COLLECTION).insertOne({
        platform: 'desktop',
        provider: 'google',
        enabled: true,
        updated_at: RECORDED_AT,
        updated_by: 'hand',
      });
      await connection().collection(COLLECTION).insertOne({
        platform: 'ios',
        provider: 'carrier',
        enabled: true,
        updated_at: RECORDED_AT,
        updated_by: 'hand',
      });
      await replay('20-public-drops-unknown', getPublic());
    });
  },
);

describeLocalMongo(
  'auth provider availability service calls, recorded (#6396 Part 5)',
  () => {
    jest.setTimeout(120_000);
    let connection: Connection;
    let transactions: MongoTransactionAdapter;
    let readyModel: Model<AuthProviderAvailabilityEntryDocument>;
    let legacyModel: Model<AuthProviderAvailabilityEntryDocument>;
    const activityCalls: unknown[] = [];
    const activity = {
      append: async (input: unknown) => {
        activityCalls.push(input);
      },
    };
    const activityLog = (): EffectSource => ({
      begin() {
        activityCalls.length = 0;
      },
      end: () => activityCalls.splice(0),
    });
    const logLines = (): EffectSource => {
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
    };

    const conn = () => connection;
    const replay = recordedServiceCalls(
      path.join(
        __dirname,
        '../test-support/recorded/auth-provider-availability-calls',
      ),
      {
        effects: {
          warnings: loggerWarningLog(),
          logs: logLines(),
          audit: activityLog(),
          rows: rowsWithoutId(conn, COLLECTION),
          commands: mongoCommandLog(conn, [COLLECTION]),
        },
      },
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
      const database = `recorded_auth_provider_calls_${process.pid}_${Date.now()}`;
      connection = await mongoose
        .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
          autoIndex: false,
          autoCreate: false,
          monitorCommands: true,
        })
        .asPromise();
      transactions = new MongoTransactionAdapter(connection as never);
      readyModel = connection.model(
        AuthProviderAvailabilityEntry.name,
        AuthProviderAvailabilityEntrySchema,
      ) as never;
      legacyModel = connection.model(
        `${AuthProviderAvailabilityEntry.name}Legacy`,
        AuthProviderAvailabilityEntrySchema,
        'auth_provider_availability_legacy',
      ) as never;
      await readyModel.createCollection();
      await readyModel.createIndexes();
      await legacyModel.createCollection();
      await legacyModel.collection.createIndex(
        { platform: 1, provider: 1 },
        { unique: true, name: 'platform_1_provider_1' },
      );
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

    async function capture(run: () => Promise<unknown>): Promise<unknown> {
      try {
        return { outcome: 'returned', value: await run() };
      } catch (error) {
        return {
          outcome: 'threw',
          name: error instanceof Error ? error.name : 'unknown',
          message: error instanceof Error ? error.message : String(error),
        };
      }
    }

    const call = (method: string, input: unknown) => ({
      service: 'AuthProviderAvailabilityService',
      method,
      input,
    });

    const serviceFor = (model: unknown) =>
      new AuthProviderAvailabilityService(
        new MongoAuthProviderAvailabilityAdapter(model as never),
        activity as never,
        transactions,
      );

    it('21 the migrated index logs ready and does not warn', () =>
      replay(
        '21-index-ready',
        call('reportMarketIndexReadiness', { index: 'migrated' }),
        () =>
          capture(() => serviceFor(readyModel).reportMarketIndexReadiness()),
      ));

    it('22 the legacy unique index warns and names the migration', () =>
      replay(
        '22-index-legacy',
        call('reportMarketIndexReadiness', { index: 'legacy' }),
        () =>
          capture(() => serviceFor(legacyModel).reportMarketIndexReadiness()),
      ));

    it('23 a failed index read warns and does not throw', () => {
      const failing = {
        collection: {
          indexes: async () => {
            throw new Error('no perms');
          },
        },
      };
      return replay(
        '23-index-store-throws',
        call('reportMarketIndexReadiness', { index: 'down' }),
        () => capture(() => serviceFor(failing).reportMarketIndexReadiness()),
      );
    });

    it('24 a failed read throws and writes nothing', () => {
      const failing = {
        find: () => ({
          lean: () => ({
            exec: async () => {
              throw new Error('mongo down');
            },
          }),
        }),
        bulkWrite: async () => {
          throw new Error('bulk should not run');
        },
        db: { startSession: async () => ({}) },
      };
      return replay('24-read-store-throws', call('getMatrix', {}), () =>
        capture(() => serviceFor(failing).getMatrix()),
      );
    });

    it('25 a failed cell write throws and records no audit', () => {
      const session = {
        withTransaction: async (work: () => Promise<void>) => work(),
        endSession: async () => undefined,
      };
      const failing = {
        find: () => ({
          lean: () => ({ exec: async () => [] }),
        }),
        bulkWrite: async () => {
          throw new Error('mongo down');
        },
        db: { startSession: async () => session },
      };
      return replay(
        '25-write-store-throws',
        call('applyPatch', { web: { line: false } }),
        () =>
          capture(() =>
            serviceFor(failing).applyPatch({ web: { line: false } }, ACTOR),
          ),
      );
    });
  },
);

/**
 * Step 07 stores Apple and Google with one upserting write. For an upsert
 * MongoDB builds each new document from the filter's equality fields in an
 * order of its own choosing (the filter reads platform, provider, market; the
 * recording holds platform, market, provider), and it can store the two
 * documents of one write in different orders. The recorder breaks a tie
 * between two inserted rows that have no `_id` by their JSON text, which
 * follows the stored key order, so a pair stored in different orders could
 * come back Google first with no value different. Here every combination of
 * stored key orders and of write orders is made on purpose, and the rows must
 * come back Apple first each time.
 */
describeLocalMongo(
  'auth provider availability recorded rows, stored key order (#6396 Part 5)',
  () => {
    jest.setTimeout(120_000);
    let connection: Connection;
    let collections = 0;

    beforeAll(async () => {
      const database = `recorded_auth_provider_row_order_${process.pid}_${Date.now()}`;
      connection = await mongoose
        .createConnection(localMongoDatabaseUri(baseMongoUri!, database))
        .asPromise();
    });

    afterAll(async () => {
      await connection?.dropDatabase().catch(() => undefined);
      await connection?.close();
    });

    const PLATFORM_FIRST = [
      'platform',
      'market',
      'provider',
      'enabled',
      'updated_at',
      'updated_by',
    ];
    const PROVIDER_FIRST = [
      'provider',
      'market',
      'platform',
      'enabled',
      'updated_at',
      'updated_by',
    ];

    const storedCell = (provider: string, keys: string[]) => {
      const values: Record<string, unknown> = {
        platform: 'ios',
        market: null,
        provider,
        enabled: true,
        updated_at: RECORDED_AT,
        updated_by: ACTOR.id,
      };
      return Object.fromEntries(keys.map((key) => [key, values[key]]));
    };

    const cases = [PLATFORM_FIRST, PROVIDER_FIRST].flatMap((apple) =>
      [PLATFORM_FIRST, PROVIDER_FIRST].flatMap((google) =>
        [false, true].map((googleFirst) => ({
          name: `Apple stored ${apple[0]} first, Google stored ${google[0]} first, ${googleFirst ? 'Google' : 'Apple'} written first`,
          apple,
          google,
          googleFirst,
        })),
      ),
    );

    it.each(cases)(
      'returns Apple before Google: $name',
      async ({ apple, google, googleFirst }) => {
        collections += 1;
        const collection = `row_order_${collections}`;
        const source = rowsWithoutId(() => connection, collection);
        await source.begin();

        const documents = [
          { provider: 'apple', keys: apple },
          { provider: 'google', keys: google },
        ];
        for (const { provider, keys } of googleFirst
          ? [...documents].reverse()
          : documents) {
          await connection
            .collection(collection)
            .insertOne(storedCell(provider, keys));
        }

        // The premise: each document is stored in the key order this case asks for.
        const stored = await connection
          .collection(collection)
          .find({})
          .toArray();
        expect(
          Object.fromEntries(
            stored.map((doc) => [
              doc.provider,
              Object.keys(doc).filter((key) => key !== '_id'),
            ]),
          ),
        ).toEqual({ apple, google });

        const changes = (await source.end()) as Array<{
          op: string;
          row: { provider: string };
        }>;
        expect(
          changes.map((change) => [change.op, change.row.provider]),
        ).toEqual([
          ['inserted', 'apple'],
          ['inserted', 'google'],
        ]);
      },
    );
  },
);
