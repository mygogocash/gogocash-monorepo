import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

import { Test } from '@nestjs/testing';
import { getModelToken } from '@nestjs/mongoose';
import mongoose, { Types, type Connection, type Model } from 'mongoose';

import { MongoQuestOutboxAdapter } from 'src/quest-task-engine/quest-outbox.mongo.adapter';
import { QuestOutboxPort } from 'src/quest-task-engine/quest-outbox.port';
import {
  QuestOutbox,
  QuestOutboxSchema,
} from 'src/quest-task-engine/schemas/quest-outbox.schema';
import { StoredMediaService } from 'src/media/stored-media.service';
import { createFailingView } from 'src/test-support/mongo-port-contract';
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

import { GoGoPassAccountLifecycleService } from './gogopass-account-lifecycle.service';
import {
  ReferralFunnelDay,
  ReferralFunnelDaySchema,
} from './schemas/referral-funnel-day.schema';
import {
  ReferralVisit,
  ReferralVisitSchema,
} from './schemas/referral-visit.schema';
import { UserMyCashback } from './schemas/user-my-cashback.schema';
import { User, UserSchema } from './schemas/user.schema';
import { MongoUserAccountAdapter } from './user-account.mongo.adapter';
import { UserAccountPort } from './user-account.port';
import { UserService } from './user.service';
import { RETIRED_PASSWORD_UIDS_INDEX } from './retired-password-uids-index.migration';
import { QuestTaskActivity } from 'src/point/schemas/quest-task-activity.schema';
import { WithdrawMethod } from 'src/withdraw/schemas/withdrawMethod.schema';

/**
 * #6399 Part 7a. Records what the User-model paths in UserService return,
 * warn and write before they move behind the data-access layer.
 *
 * This pair is Part 7a only (member identity: credential claims, profile,
 * avatar, locale, country, session version, and the lookups those paths
 * use). Part 7b (referral User reads, findAll's pattern search, account
 * deletion and erasure) and Part 8 (notification, push, export, delete)
 * are not recorded here. The 8 referral-model calls stay for #6467.
 *
 * 12:00 on 16 Nov 2026 in Bangkok is the frozen clock. Each step sets that
 * clock before it seeds, and puts `process.env` back after a flag it set.
 * Commands drop `$db`, `lsid` and `txnNumber`. A find keeps `hint` when
 * the call sent one. ObjectIds minted during a step start from that
 * step's counter. Fixtures are synthetic.
 *
 * `users._id` and a visit's `converted_user_id` are ObjectIds, so those
 * seeds are ObjectIds. `referred_by` is a string, so that seed is the
 * hex text. None of these calls sort, and none return a list: `countBy`
 * is capped, so a capped step seeds limit + 1 matching rows plus one row
 * that fails the filter. Every other predicate has its own decoy row; the
 * retired uid's is another member who retired a different uid (99, 100).
 * With the retired index flag on, each Firebase lookup answers held when a
 * login field OR the retired list holds the uid, and each side has a row
 * that matches through it alone: the retired list at 37 and 41, a login
 * field at 107 and 108, where the other member holds the uid in `id_google`
 * and no retired uid. At 109 and 110 the retired lookup is down and that
 * row still answers held: the list is asked only after the login fields
 * miss. At 111 and 112 the caller narrows the fields as the link check
 * does for a member's own main login: the retired list is still asked
 * (111), and a copy in a field it did not name does not count (112).
 * The `$type: 'string'` beside each uid equality is the partial index's
 * shape: no row matches the equality and fails it. A field that a filter
 * or an update can find missing has a row lacking it: the replace filter's
 * `email` and `email_verified` (98, 97), the `$setOnInsert` defaults on a
 * matched row (101), `$inc` (49, 102), `$unset` (18, 20, 103, 104),
 * `$addToSet` (24, 27), and the caller's field in `findOne` and `countBy`
 * (105, 106).
 */
const RECORDED_AT = new Date('2026-11-16T05:00:00.000Z');
const REVOKED_AT = new Date('2026-11-16T06:00:00.000Z');

const MEMBER = new Types.ObjectId('639907a00000000000000001');
const OTHER = new Types.ObjectId('639907a00000000000000002');
const THIRD = new Types.ObjectId('639907a00000000000000003');
const FOURTH = new Types.ObjectId('639907a00000000000000004');
const VISIT_MEMBER = new Types.ObjectId('639907a00000000000000011');
const VISIT_OTHER = new Types.ObjectId('639907a00000000000000012');
const FIXTURE_IDS = new Set([
  MEMBER.toHexString(),
  OTHER.toHexString(),
  THIRD.toHexString(),
  FOURTH.toHexString(),
  VISIT_MEMBER.toHexString(),
  VISIT_OTHER.toHexString(),
]);

async function withEnv(
  vars: Record<string, string | null>,
  run: () => Promise<unknown>,
): Promise<unknown> {
  const before: Record<string, string | undefined> = { ...process.env };
  for (const [key, value] of Object.entries(vars)) {
    if (value === null) delete process.env[key];
    else process.env[key] = value;
  }
  try {
    return await run();
  } finally {
    for (const key of new Set([
      ...Object.keys(before),
      ...Object.keys(process.env),
    ])) {
      if (before[key] === undefined) delete process.env[key];
      else process.env[key] = before[key];
    }
  }
}

const USERS = 'users';
const VISITS = 'referralvisits';
const FUNNELS = 'referralfunneldays';
const OUTBOX = 'quest_outbox';
const USERS_BROKEN = 'users_broken';

const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

function pinObjectIds(step: number): void {
  const ctor = Types.ObjectId as unknown as {
    PROCESS_UNIQUE: Uint8Array;
    index: number;
  };
  ctor.PROCESS_UNIQUE = Uint8Array.from([0x63, 0x99, 0x07, step & 0xff, 0x0a]);
  ctor.index = 0;
}

function plain(value: unknown): unknown {
  if (value instanceof Date) return { $date: value.toISOString() };
  if (typeof value === 'bigint') return { $bigint: value.toString() };
  if (value instanceof RegExp) {
    return { $regex: value.source, $options: value.flags };
  }
  if (Array.isArray(value)) return Array.prototype.map.call(value, plain);
  if (value && typeof value === 'object') {
    const bson = value as {
      _bsontype?: string;
      toHexString?: () => string;
      pattern?: string;
      options?: string;
      toJSON?: () => unknown;
      $__?: unknown;
    };
    if (
      bson._bsontype === 'ObjectId' &&
      typeof bson.toHexString === 'function'
    ) {
      const hex = bson.toHexString();
      // An upsert that does not send `_id` gets one from the server. The
      // machine part changes every process, so a fixture id stays and any
      // other id is recorded as assigned by the server. Every seeded row
      // uses a fixture id, so a write that lands on the wrong seeded row
      // still prints that row's id.
      return {
        $oid: FIXTURE_IDS.has(hex) ? hex : 'assigned-by-the-server',
      };
    }
    if (bson._bsontype === 'BSONRegExp' || bson._bsontype === 'RegExp') {
      return { $regex: bson.pattern ?? '', $options: bson.options ?? '' };
    }
    if (bson.$__ && typeof bson.toJSON === 'function') {
      return plain(bson.toJSON());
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

/**
 * The command with each array copied by index and each cast sub-document read
 * through `toObject`, for the shared summary. That summary maps arrays with
 * `map`, and a cast Mongoose array (the referral trail's `$push`) replaces
 * `map` with one that calls back into its document until the stack
 * overflows. Thrown from the listener, as before the catch in `commandLog`,
 * that overflow failed the trail write, and the best-effort referral step
 * swallowed it, so steps 27 and 87 sent no trail and no funnel row. ObjectIds,
 * dates, regexps and maps stay as they are, so the shared summary prints them
 * as before, and the shared recorder stays as it is on main.
 */
function plainCommand(value: unknown): unknown {
  if (Array.isArray(value)) {
    const out: unknown[] = [];
    for (let i = 0; i < value.length; i += 1) out.push(plainCommand(value[i]));
    return out;
  }
  if (!value || typeof value !== 'object') return value;
  if (
    value instanceof Date ||
    value instanceof RegExp ||
    value instanceof Map ||
    (value as { _bsontype?: unknown })._bsontype
  ) {
    return value;
  }
  const cast = value as { $__?: unknown; toObject?: () => unknown };
  if (cast.$__ && typeof cast.toObject === 'function') {
    return plainCommand(cast.toObject());
  }
  const out: Record<string, unknown> = {};
  for (const [key, inner] of Object.entries(value)) {
    out[key] = plainCommand(inner);
  }
  return out;
}

function summarize(
  commandName: string,
  command: Record<string, unknown>,
): unknown[] {
  const rows = summarizeMongoCommand(
    commandName,
    plainCommand(command) as Record<string, unknown>,
  );
  if (commandName === 'find' && command.hint != null) {
    return rows.map((row) => ({
      ...(row as Record<string, unknown>),
      hint: plain(command.hint),
    }));
  }
  return rows;
}

function commandLog(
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
        // A listener that throws fails the write it watches. A summary that
        // fails is logged as a row instead, so the replay shows it.
        let rows: unknown[];
        try {
          rows = summarize(event.commandName, event.command);
        } catch (error) {
          rows = [
            {
              op: event.commandName,
              collection: event.command[event.commandName],
              summaryFailed:
                error instanceof Error ? error.message : String(error),
            },
          ];
        }
        for (const row of rows) {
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

function storeDown(): Error {
  return Object.assign(new Error('users store is down'), {
    name: 'MongoServerError',
  });
}

function thenable(run: () => Promise<unknown>) {
  const query = {
    lean: () => query,
    exec: () => run(),
    hint() {
      return query;
    },
    then: (
      onOk?: (value: unknown) => unknown,
      onErr?: (error: unknown) => unknown,
    ) => run().then(onOk, onErr),
  };
  return query;
}

function downModel(): Model<User> {
  const fail = () => Promise.reject(storeDown());
  return {
    findOne: () => thenable(fail),
    findById: () => thenable(fail),
    findByIdAndUpdate: () => thenable(fail),
    findOneAndUpdate: () => thenable(fail),
    countDocuments: () => ({ exec: fail }),
    exists: () => thenable(fail),
  } as never;
}

function avatarUpdateDown(real: Model<User>): Model<User> {
  const fail = () => Promise.reject(storeDown());
  return {
    findById: (id: unknown) => real.findById(id as never),
    findByIdAndUpdate: () => thenable(fail),
    findOne: (filter: unknown) => real.findOne(filter as never),
    findOneAndUpdate: () => thenable(fail),
    countDocuments: (filter: unknown, options?: unknown) =>
      real.countDocuments(filter as never, options as never),
    exists: (filter: unknown) => real.exists(filter as never),
  } as never;
}

function retiredLookupDownModel(): Model<User> {
  return {
    exists: () => {
      let hinted = false;
      const run = () =>
        hinted ? Promise.reject(storeDown()) : Promise.resolve(null);
      const query = {
        hint() {
          hinted = true;
          return query;
        },
        then: (
          onOk?: (value: unknown) => unknown,
          onErr?: (error: unknown) => unknown,
        ) => run().then(onOk, onErr),
      };
      return query;
    },
  } as never;
}

/**
 * The real store for every lookup that sends no hint, and a retired lookup
 * (the hinted one) that is down. A holder the login-field query finds must
 * answer before the retired list is asked.
 */
function retiredLookupDownOver(real: Model<User>): Model<User> {
  return {
    exists: (filter: unknown) => {
      let hinted = false;
      const run = (): Promise<unknown> =>
        hinted
          ? Promise.reject(storeDown())
          : real.exists(filter as never).exec();
      const query = {
        hint() {
          hinted = true;
          return query;
        },
        then: (
          onOk?: (value: unknown) => unknown,
          onErr?: (error: unknown) => unknown,
        ) => run().then(onOk, onErr),
      };
      return query;
    },
  } as never;
}

function thrownAnswer(error: unknown): unknown {
  if (
    error &&
    typeof error === 'object' &&
    'getResponse' in error &&
    typeof (error as { getResponse?: unknown }).getResponse === 'function'
  ) {
    const http = error as {
      name?: string;
      getStatus: () => number;
      getResponse: () => unknown;
    };
    return {
      threw: http.name ?? 'Error',
      status: http.getStatus(),
      response: plain(http.getResponse()),
    };
  }
  const err = error as { name?: string; message?: string; code?: unknown };
  return {
    threw: err.name ?? 'Error',
    message: err.message ?? '',
    code: err.code ?? null,
  };
}

function outboxDownModel(): Model<QuestOutbox> {
  return {
    updateOne: () =>
      Promise.reject(
        Object.assign(new Error('outbox store is down'), {
          name: 'MongoServerError',
        }),
      ),
  } as never;
}

/** Upserted rows lay their keys out differently each run. Sort them. */
function withSortedKeys(inner: EffectSource): EffectSource {
  const sorted = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(sorted);
    if (value && typeof value === 'object') {
      return Object.fromEntries(
        Object.entries(value as Record<string, unknown>)
          .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
          .map(([key, inside]) => [key, sorted(inside)]),
      );
    }
    return value;
  };
  return {
    begin: () => inner.begin(),
    end: async () => sorted(await inner.end()),
  };
}

async function settled(run: () => Promise<unknown>): Promise<unknown> {
  try {
    return { result: plain(await run()) };
  } catch (error) {
    return thrownAnswer(error);
  }
}

describeLocalMongo(
  'user.service User identity paths, recorded output and commands (#6399 Part 7a)',
  () => {
    jest.setTimeout(180_000);
    let connection: Connection;
    let users: Model<User>;
    let visits: Model<ReferralVisit>;
    let funnels: Model<ReferralFunnelDay>;
    let outbox: Model<QuestOutbox>;
    let service: UserService;
    let down: UserService;
    let retiredDown: UserService;
    let retiredOnlyDown: UserService;
    let avatarDown: UserService;
    let phoneOutboxDown: UserService;

    const conn = () => connection;
    const replay = recordedServiceCalls(
      path.join(__dirname, '../test-support/recorded/user-p7'),
      {
        effects: {
          warnings: loggerWarningLog(),
          users: changedRowsIn(conn, USERS, { omitInsertedId: true }),
          visits: changedRowsIn(conn, VISITS),
          funnels: withSortedKeys(
            changedRowsIn(conn, FUNNELS, { omitInsertedId: true }),
          ),
          outbox: withSortedKeys(
            changedRowsIn(conn, OUTBOX, { omitInsertedId: true }),
          ),
          commands: commandLog(conn, [
            USERS,
            VISITS,
            FUNNELS,
            OUTBOX,
            USERS_BROKEN,
          ]),
        },
      },
    );

    async function buildService(
      userModel: Model<User>,
      outboxModel: Model<QuestOutbox> = outbox,
    ): Promise<UserService> {
      const moduleRef = await Test.createTestingModule({
        providers: [
          UserService,
          { provide: getModelToken(User.name), useValue: userModel },
          { provide: getModelToken(UserMyCashback.name), useValue: {} },
          {
            provide: getModelToken(QuestTaskActivity.name),
            useValue: { deleteMany: jest.fn() },
          },
          {
            provide: getModelToken(WithdrawMethod.name),
            useValue: { deleteMany: jest.fn() },
          },
          {
            provide: StoredMediaService,
            useValue: {
              replace: async (
                _file: unknown,
                _folder: unknown,
                previous?: string,
              ) =>
                previous
                  ? 'local-media:avatar-p7a.jpg'
                  : 'local-media:avatar-p7a-fresh.jpg',
              getReadableStream: async () => ({
                contentType: 'image/jpeg',
                stream: { kind: 'stub-stream' },
              }),
              isStoredInFolder: (stored: unknown) =>
                typeof stored === 'string' && stored.startsWith('local-media:'),
            },
          },
          {
            provide: GoGoPassAccountLifecycleService,
            useValue: { prepareAnonymization: jest.fn() },
          },
          { provide: getModelToken(ReferralVisit.name), useValue: visits },
          {
            provide: getModelToken(ReferralFunnelDay.name),
            useValue: funnels,
          },
          { provide: getModelToken(QuestOutbox.name), useValue: outboxModel },
          {
            provide: QuestOutboxPort,
            useValue: new MongoQuestOutboxAdapter(outboxModel as never),
          },
          {
            provide: UserAccountPort,
            useValue: new MongoUserAccountAdapter(userModel),
          },
        ],
      }).compile();
      return moduleRef.get(UserService);
    }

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
      const database = `recorded_user_p7_${process.pid}_${Date.now()}`;
      connection = await mongoose
        .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
          autoIndex: false,
          autoCreate: false,
          monitorCommands: true,
          serverSelectionTimeoutMS: 10_000,
        })
        .asPromise();
      users = connection.model(User.name, UserSchema);
      visits = connection.model(ReferralVisit.name, ReferralVisitSchema);
      funnels = connection.model(
        ReferralFunnelDay.name,
        ReferralFunnelDaySchema,
      );
      outbox = connection.model(QuestOutbox.name, QuestOutboxSchema);
      await users.createCollection();
      await users.createIndexes();
      await users.collection.createIndex(
        { email: 1 },
        { name: 'email_1', unique: true, sparse: true },
      );
      await users.collection.createIndex(RETIRED_PASSWORD_UIDS_INDEX.key, {
        name: RETIRED_PASSWORD_UIDS_INDEX.name,
        partialFilterExpression:
          RETIRED_PASSWORD_UIDS_INDEX.partialFilterExpression,
      });
      await visits.createCollection();
      await funnels.createCollection();
      await outbox.createCollection();
      await createFailingView(connection, USERS, USERS_BROKEN);
      service = await buildService(users);
      down = await buildService(downModel());
      retiredDown = await buildService(retiredLookupDownModel());
      retiredOnlyDown = await buildService(retiredLookupDownOver(users));
      avatarDown = await buildService(avatarUpdateDown(users));
      phoneOutboxDown = await buildService(users, outboxDownModel());
    });

    afterAll(async () => {
      const left = replay.unreplayed();
      const total = readdirSync(
        path.join(__dirname, '../test-support/recorded/user-p7'),
      ).filter((name) => name.endsWith('.json')).length;
      // A step run on its own replays one file. The full suite replays all of them.
      if (total - left.length !== 1) expect(left).toEqual([]);
      jest.useRealTimers();
      if (connection) {
        await connection.dropDatabase();
        await connection.close();
      }
    });

    beforeEach(() => {
      delete process.env.QUEST_TASK_V2_ENABLED;
      delete process.env.RETIRED_PASSWORD_UIDS_INDEX_READY;
    });

    async function empty(): Promise<void> {
      await Promise.all([
        users.deleteMany({}),
        visits.deleteMany({}),
        funnels.deleteMany({}),
        outbox.deleteMany({}),
      ]);
    }

    async function seedUsers(
      member: Record<string, unknown> = {},
      other: Record<string, unknown> = {},
    ): Promise<void> {
      // The decoy goes in first. A dropped `_id` filter then hits this row.
      await users.create({
        _id: OTHER,
        id_firebase: 'firebase-other',
        email: 'other@example.test',
        username: 'other',
        ...other,
      });
      await users.create({
        _id: MEMBER,
        id_firebase: 'firebase-member',
        email: 'member@example.test',
        username: 'member',
        ...member,
      });
    }

    async function seedVisits(forMember: boolean): Promise<void> {
      await visits.create({
        _id: VISIT_OTHER,
        view_id: 'view-other',
        referral_code: 'CODEOTHER',
        device: 'android',
        consent_granted: false,
        first_seen_at: RECORDED_AT,
        last_seen_at: RECORDED_AT,
        converted_user_id: OTHER,
      });
      if (!forMember) return;
      await visits.create({
        _id: VISIT_MEMBER,
        view_id: 'view-member',
        referral_code: 'CODEMEMBER',
        device: 'iphone',
        consent_granted: true,
        first_seen_at: RECORDED_AT,
        last_seen_at: RECORDED_AT,
        converted_user_id: MEMBER,
        steps_reached: ['signup_completed'],
      });
    }

    function itStep(
      file: string,
      title: string,
      method: string,
      args: unknown,
      run: (step: number) => Promise<unknown>,
      prepare?: () => Promise<void>,
    ): void {
      const step = Number(file.split('-', 1)[0]);
      it(`${file} ${title}`, () =>
        replay(
          file,
          { service: 'UserService', method, args },
          async () => {
            pinObjectIds(step);
            return settled(() => run(step));
          },
          async () => {
            jest.setSystemTime(RECORDED_AT);
            pinObjectIds(step);
            await empty();
            if (prepare) await prepare();
          },
        ));
    }

    itStep(
      '01-create-insert',
      'v2 off inserts a new firebase account and leaves the other member',
      'createFromFirebase',
      { id_firebase: 'firebase-new', username: 'new-member' },
      () =>
        service.createFromFirebase({
          id_firebase: 'firebase-new',
          username: 'new-member',
        } as never),
      () => seedUsers(),
    );

    itStep(
      '02-create-upsert-same-firebase',
      'a second write for the same firebase id updates that row',
      'createFromFirebase',
      { id_firebase: 'firebase-member', username: 'renamed-member' },
      () =>
        service.createFromFirebase({
          id_firebase: 'firebase-member',
          username: 'renamed-member',
        } as never),
      () => seedUsers(),
    );

    itStep(
      '03-create-v2-refuses',
      'task v2 on refuses before any write',
      'createFromFirebase',
      { id_firebase: 'firebase-blocked', taskV2: true },
      () =>
        withEnv({ QUEST_TASK_V2_ENABLED: 'true' }, () =>
          service.createFromFirebase({
            id_firebase: 'firebase-blocked',
          } as never),
        ),
      () => seedUsers(),
    );

    itStep(
      '04-create-store-down',
      'a down user store rejects the insert',
      'createFromFirebase',
      { id_firebase: 'firebase-new' },
      () => down.createFromFirebase({ id_firebase: 'firebase-new' } as never),
    );

    itStep(
      '05-find-one-found',
      'finds the member by firebase id and not the other member',
      'findOne',
      { id_firebase: 'firebase-member' },
      () => service.findOne({ id_firebase: 'firebase-member' }),
      () => seedUsers(),
    );

    itStep(
      '06-find-one-missing',
      'a firebase id nobody holds is null',
      'findOne',
      { id_firebase: 'firebase-missing' },
      () => service.findOne({ id_firebase: 'firebase-missing' }),
      () => seedUsers(),
    );

    itStep(
      '07-find-one-bad-id',
      'a non-object id is rejected',
      'findOne',
      { _id: 'not-an-id' },
      () => service.findOne({ _id: 'not-an-id' }),
      () => seedUsers(),
    );

    itStep(
      '08-find-one-legacy-no-version',
      'a raw row with no __v still resolves',
      'findOne',
      { id_firebase: 'firebase-legacy' },
      () => service.findOne({ id_firebase: 'firebase-legacy' }),
      async () => {
        await connection.collection(USERS).insertOne({
          _id: MEMBER,
          id_firebase: 'firebase-legacy',
          email: 'legacy@example.test',
          username: 'legacy',
        });
        await users.create({
          _id: OTHER,
          id_firebase: 'firebase-other',
          email: 'other@example.test',
          username: 'other',
        });
      },
    );

    itStep(
      '09-find-one-store-down',
      'a down user store rejects the read',
      'findOne',
      { id_firebase: 'firebase-member' },
      () => down.findOne({ id_firebase: 'firebase-member' }),
    );

    itStep(
      '10-count-zero',
      'no row matches',
      'countBy',
      { id_firebase: 'firebase-missing', limit: 2 },
      () => service.countBy({ id_firebase: 'firebase-missing' }, 2),
      () => seedUsers(),
    );

    itStep(
      '11-count-one-decoy',
      'the other member does not count toward this firebase id',
      'countBy',
      { id_firebase: 'firebase-member', limit: 2 },
      () => service.countBy({ id_firebase: 'firebase-member' }, 2),
      () => seedUsers(),
    );

    itStep(
      '12-count-capped',
      'the count stops at the limit',
      'countBy',
      { username: 'twin', limit: 1 },
      () => service.countBy({ username: 'twin' }, 1),
      async () => {
        await seedUsers({ username: 'twin' }, { username: 'twin' });
        await users.create({
          _id: THIRD,
          id_firebase: 'firebase-third',
          email: 'third@example.test',
          username: 'not-twin',
        });
      },
    );

    itStep(
      '13-count-store-down',
      'a down user store rejects the count',
      'countBy',
      { id_firebase: 'firebase-member', limit: 2 },
      () => down.countBy({ id_firebase: 'firebase-member' }, 2),
    );

    itStep(
      '14-claim-email-success',
      "re-claims this member's own address and clears an undeliverable mark",
      'claimVerifiedEmail',
      { id: MEMBER.toHexString(), email: '  Member@Example.Test ' },
      () => service.claimVerifiedEmail(MEMBER, '  Member@Example.Test '),
      () =>
        seedUsers({
          email_undeliverable_at: RECORDED_AT,
          email_undeliverable_reason: 'hard_bounce',
        }),
    );

    itStep(
      '15-claim-email-blank',
      'a blank email is refused before the unique index',
      'claimVerifiedEmail',
      { id: MEMBER.toHexString(), email: '   ' },
      () => service.claimVerifiedEmail(MEMBER, '   '),
      () => seedUsers(),
    );

    itStep(
      '16-claim-email-missing',
      'a missing member claims nothing',
      'claimVerifiedEmail',
      {
        id: '639907a00000000000000099',
        email: 'free@example.test',
      },
      () =>
        service.claimVerifiedEmail(
          '639907a00000000000000099',
          'free@example.test',
        ),
      () => seedUsers(),
    );

    itStep(
      '17-claim-email-duplicate',
      'an email the other member holds is a conflict and writes nothing',
      'claimVerifiedEmail',
      { id: MEMBER.toHexString(), email: 'other@example.test' },
      () => service.claimVerifiedEmail(MEMBER, 'other@example.test'),
      () => seedUsers(),
    );

    itStep(
      '18-claim-email-password-uid',
      'a password uid is stored beside the verified email',
      'claimVerifiedEmail',
      {
        id: MEMBER.toHexString(),
        email: 'pass@example.test',
        passwordUid: 'password-uid-1',
        now: REVOKED_AT.toISOString(),
      },
      () =>
        service.claimVerifiedEmail(
          MEMBER,
          'pass@example.test',
          'password-uid-1',
          REVOKED_AT,
        ),
      () => seedUsers(),
    );

    itStep(
      '19-claim-email-store-down',
      'a down user store rejects the claim and is not a conflict',
      'claimVerifiedEmail',
      { id: MEMBER.toHexString(), email: 'free@example.test' },
      () => down.claimVerifiedEmail(MEMBER, 'free@example.test'),
    );

    itStep(
      '20-replace-email-success',
      'replaces the verified email while it is still the expected one',
      'replaceVerifiedEmail',
      {
        id: MEMBER.toHexString(),
        expected: 'member@example.test',
        next: 'next@example.test',
      },
      () =>
        service.replaceVerifiedEmail(
          MEMBER,
          'member@example.test',
          'next@example.test',
        ),
      () => seedUsers({ email_verified: true }),
    );

    itStep(
      '21-replace-email-mismatch',
      'a different current email matches nothing, including the other member',
      'replaceVerifiedEmail',
      {
        id: MEMBER.toHexString(),
        expected: 'stale@example.test',
        next: 'next@example.test',
      },
      () =>
        service.replaceVerifiedEmail(
          MEMBER,
          'stale@example.test',
          'next@example.test',
        ),
      () => seedUsers({ email_verified: true }, { email_verified: true }),
    );

    itStep(
      '22-replace-email-duplicate',
      'the other member already holds the new email',
      'replaceVerifiedEmail',
      {
        id: MEMBER.toHexString(),
        expected: 'member@example.test',
        next: 'other@example.test',
      },
      () =>
        service.replaceVerifiedEmail(
          MEMBER,
          'member@example.test',
          'other@example.test',
        ),
      () => seedUsers({ email_verified: true }),
    );

    itStep(
      '23-replace-email-blank',
      'a blank new email is refused before the write',
      'replaceVerifiedEmail',
      {
        id: MEMBER.toHexString(),
        expected: '',
        next: '   ',
      },
      () => service.replaceVerifiedEmail(MEMBER, '', '   '),
      () => seedUsers(),
    );

    itStep(
      '24-replace-email-revoke-sessions',
      'a session stamp and retired password uids ride on the same write',
      'replaceVerifiedEmail',
      {
        id: MEMBER.toHexString(),
        expected: 'member@example.test',
        next: 'moved@example.test',
        passwordUid: 'password-uid-2',
        endSessionsAt: REVOKED_AT.toISOString(),
      },
      () =>
        service.replaceVerifiedEmail(
          MEMBER,
          'member@example.test',
          'moved@example.test',
          'password-uid-2',
          { remove: ['old-password-uid'], retire: ['retired-password-uid'] },
          REVOKED_AT,
        ),
      () => seedUsers({ email_verified: true }),
    );

    itStep(
      '25-replace-email-store-down',
      'a down user store rejects the replace and is not a conflict',
      'replaceVerifiedEmail',
      {
        id: MEMBER.toHexString(),
        expected: 'member@example.test',
        next: 'next@example.test',
      },
      () =>
        down.replaceVerifiedEmail(
          MEMBER,
          'member@example.test',
          'next@example.test',
        ),
    );

    itStep(
      '26-claim-phone-success',
      'claims a free phone and does not touch the other member or their visit',
      'claimVerifiedPhone',
      { id: MEMBER.toHexString(), phone: '+66810000001' },
      () => service.claimVerifiedPhone(MEMBER, '+66810000001'),
      async () => {
        await seedUsers();
        await seedVisits(false);
      },
    );

    itStep(
      '27-claim-phone-referrer-and-visit',
      'a referred member with a visit also queues recovery and records the step',
      'claimVerifiedPhone',
      {
        id: MEMBER.toHexString(),
        phone: '+66810000003',
        phoneLoginUid: 'phone-uid-1',
        referredBy: OTHER.toHexString(),
      },
      () => service.claimVerifiedPhone(MEMBER, '+66810000003', 'phone-uid-1'),
      async () => {
        await seedUsers({ referred_by: OTHER.toHexString() });
        await seedVisits(true);
      },
    );

    itStep(
      '28-claim-phone-duplicate',
      'a phone the other member holds is a conflict',
      'claimVerifiedPhone',
      { id: MEMBER.toHexString(), phone: '+66810000002' },
      () => service.claimVerifiedPhone(MEMBER, '+66810000002'),
      () =>
        seedUsers(
          {},
          { mobile: '+66810000002', verified_phone_e164: '+66810000002' },
        ),
    );

    itStep(
      '29-claim-phone-missing',
      'a missing member claims no phone and skips the referral step',
      'claimVerifiedPhone',
      { id: '639907a00000000000000099', phone: '+66810000004' },
      () =>
        service.claimVerifiedPhone('639907a00000000000000099', '+66810000004'),
      () => seedUsers(),
    );

    itStep(
      '30-claim-phone-store-down',
      'a down user store rejects the phone claim',
      'claimVerifiedPhone',
      { id: MEMBER.toHexString(), phone: '+66810000005' },
      () => down.claimVerifiedPhone(MEMBER, '+66810000005'),
    );

    itStep(
      '31-firebase-other-holds',
      'another member holding the uid in a login field counts',
      'firebaseLoginHeldByAnotherAccount',
      { userId: MEMBER.toHexString(), uid: 'uid-shared' },
      () => service.firebaseLoginHeldByAnotherAccount(MEMBER, 'uid-shared'),
      () => seedUsers({}, { id_google: 'uid-shared' }),
    );

    itStep(
      '32-firebase-only-self',
      'the linking member alone does not count as another holder',
      'firebaseLoginHeldByAnotherAccount',
      { userId: MEMBER.toHexString(), uid: 'firebase-member' },
      () =>
        service.firebaseLoginHeldByAnotherAccount(MEMBER, 'firebase-member'),
      () => seedUsers(),
    );

    itStep(
      '33-firebase-fields-subset',
      'only the fields the caller names are searched',
      'firebaseLoginHeldByAnotherAccount',
      {
        userId: MEMBER.toHexString(),
        uid: 'uid-shared',
        fields: ['id_password'],
      },
      () =>
        service.firebaseLoginHeldByAnotherAccount(MEMBER, 'uid-shared', [
          'id_password',
        ]),
      () => seedUsers({}, { id_google: 'uid-shared' }),
    );

    itStep(
      '34-firebase-empty-uid',
      'an empty uid is refused before a read',
      'firebaseLoginHeldByAnotherAccount',
      { userId: MEMBER.toHexString(), uid: '   ' },
      () => service.firebaseLoginHeldByAnotherAccount(MEMBER, '   '),
      () => seedUsers(),
    );

    itStep(
      '35-firebase-store-down',
      'a down user store rejects the lookup instead of answering free',
      'firebaseLoginHeldByAnotherAccount',
      { userId: MEMBER.toHexString(), uid: 'uid-shared' },
      () => down.firebaseLoginHeldByAnotherAccount(MEMBER, 'uid-shared'),
    );

    itStep(
      '36-firebase-retired-off',
      'the retired list is not asked until the index flag is exactly true',
      'firebaseLoginHeldByAnotherAccount',
      { userId: MEMBER.toHexString(), uid: 'uid-retired', ready: false },
      () => service.firebaseLoginHeldByAnotherAccount(MEMBER, 'uid-retired'),
      () => seedUsers({}, { retired_password_uids: ['uid-retired'] }),
    );

    itStep(
      '37-firebase-retired-on',
      'with the index ready, a retired uid on the other member counts',
      'firebaseLoginHeldByAnotherAccount',
      { userId: MEMBER.toHexString(), uid: 'uid-retired', ready: true },
      () =>
        withEnv({ RETIRED_PASSWORD_UIDS_INDEX_READY: 'true' }, () =>
          service.firebaseLoginHeldByAnotherAccount(MEMBER, 'uid-retired'),
        ),
      () => seedUsers({}, { retired_password_uids: ['uid-retired'] }),
    );

    itStep(
      '38-firebase-retired-lookup-down',
      'a failed retired lookup is refused, not answered as free',
      'firebaseLoginHeldByAnotherAccount',
      { userId: MEMBER.toHexString(), uid: 'uid-retired', ready: true },
      () =>
        withEnv({ RETIRED_PASSWORD_UIDS_INDEX_READY: 'true' }, () =>
          retiredDown.firebaseLoginHeldByAnotherAccount(MEMBER, 'uid-retired'),
        ),
    );

    itStep(
      '39-firebase-any-holds',
      'any account holding the uid blocks a new registration',
      'firebaseLoginHeldByAnyAccount',
      { uid: 'uid-shared' },
      () => service.firebaseLoginHeldByAnyAccount('uid-shared'),
      () => seedUsers({}, { id_password: 'uid-shared' }),
    );

    itStep(
      '40-firebase-any-free',
      'a uid nobody holds is free',
      'firebaseLoginHeldByAnyAccount',
      { uid: 'uid-free' },
      () => service.firebaseLoginHeldByAnyAccount('uid-free'),
      () => seedUsers(),
    );

    itStep(
      '41-firebase-any-retired-on',
      'with the index ready, any account retired uid counts',
      'firebaseLoginHeldByAnyAccount',
      { uid: 'uid-retired', ready: true },
      () =>
        withEnv({ RETIRED_PASSWORD_UIDS_INDEX_READY: 'true' }, () =>
          service.firebaseLoginHeldByAnyAccount('uid-retired'),
        ),
      () => seedUsers({}, { retired_password_uids: ['uid-retired'] }),
    );

    itStep(
      '42-claim-google-success',
      'claims a free google identity and leaves the other member',
      'claimSocialIdentity',
      {
        id: MEMBER.toHexString(),
        field: 'id_google',
        value: 'google-uid-1',
      },
      () => service.claimSocialIdentity(MEMBER, 'id_google', 'google-uid-1'),
      () => seedUsers(),
    );

    itStep(
      '43-claim-line-duplicate',
      'a LINE handle the other member holds is a conflict',
      'claimSocialIdentity',
      { id: MEMBER.toHexString(), field: 'id_line', value: 'U-line-taken' },
      () => service.claimSocialIdentity(MEMBER, 'id_line', 'U-line-taken'),
      () => seedUsers({}, { id_line: 'U-line-taken' }),
    );

    itStep(
      '44-claim-social-store-down',
      'a down user store rejects the social claim and is not a conflict',
      'claimSocialIdentity',
      {
        id: MEMBER.toHexString(),
        field: 'id_facebook',
        value: 'facebook-uid-1',
      },
      () => down.claimSocialIdentity(MEMBER, 'id_facebook', 'facebook-uid-1'),
    );

    itStep(
      '45-release-line-success',
      'unsets the LINE handle so the partial index stops tracking it',
      'releaseSocialIdentity',
      { id: MEMBER.toHexString(), field: 'id_line' },
      () => service.releaseSocialIdentity(MEMBER, 'id_line'),
      () => seedUsers({ id_line: 'U-line-mine' }),
    );

    itStep(
      '46-release-line-missing',
      'releasing a missing member changes nothing',
      'releaseSocialIdentity',
      { id: '639907a00000000000000099', field: 'id_telegram' },
      () =>
        service.releaseSocialIdentity(
          '639907a00000000000000099',
          'id_telegram',
        ),
      () => seedUsers({ id_telegram: 'tg-mine' }),
    );

    itStep(
      '47-session-bump',
      'sign-out everywhere bumps the version and stamps the revocation time',
      'incrementSessionVersion',
      { id: MEMBER.toHexString(), revokedAt: REVOKED_AT.toISOString() },
      () => service.incrementSessionVersion(MEMBER, REVOKED_AT),
      () => seedUsers({ session_version: 4 }),
    );

    itStep(
      '48-session-missing',
      'a missing member bumps nothing',
      'incrementSessionVersion',
      {
        id: '639907a00000000000000099',
        revokedAt: REVOKED_AT.toISOString(),
      },
      () =>
        service.incrementSessionVersion(
          new Types.ObjectId('639907a00000000000000099'),
          REVOKED_AT,
        ),
      () => seedUsers(),
    );

    itStep(
      '49-session-legacy-no-version',
      'a legacy row with no session_version still bumps once',
      'incrementSessionVersion',
      { id: MEMBER.toHexString(), revokedAt: REVOKED_AT.toISOString() },
      () => service.incrementSessionVersion(MEMBER, REVOKED_AT),
      async () => {
        await users.create({
          _id: OTHER,
          id_firebase: 'firebase-other',
          email: 'other@example.test',
          username: 'other',
          session_version: 9,
        });
        await connection.collection(USERS).insertOne({
          _id: MEMBER,
          id_firebase: 'firebase-legacy',
          email: 'legacy@example.test',
        });
      },
    );

    itStep(
      '50-update-username-and-blank-email',
      'a blank email is unset, and the other member is untouched',
      'update',
      {
        id: MEMBER.toHexString(),
        username: 'member-handle',
        email: '',
      },
      () =>
        service.update(MEMBER, {
          username: 'member-handle',
          email: '',
        } as never),
      () => seedUsers(),
    );

    itStep(
      '51-update-missing',
      'updating a missing member writes nothing',
      'update',
      { id: '639907a00000000000000099', username: 'ghost' },
      () =>
        service.update(new Types.ObjectId('639907a00000000000000099'), {
          username: 'ghost',
        } as never),
      () => seedUsers(),
    );

    itStep(
      '52-update-profile-drops-server-fields',
      'a self-service profile write keeps the handle and drops email and privilege',
      'updateProfile',
      {
        id: MEMBER.toHexString(),
        username: 'self-handle',
        country: 'vn',
        email: 'nope@example.test',
        privilege: 'root',
      },
      () =>
        service.updateProfile(MEMBER, {
          username: 'self-handle',
          country: 'vn',
          email: 'nope@example.test',
          privilege: 'root',
        } as never),
      () => seedUsers(),
    );

    itStep(
      '53-avatar-upload',
      'stores the new avatar url on the member only',
      'uploadProfileAvatar',
      { id: MEMBER.toHexString() },
      () =>
        service.uploadProfileAvatar(MEMBER, {
          originalname: 'a.jpg',
        } as never),
      () => seedUsers({ avatar_url: 'local-media:old-avatar.jpg' }),
    );

    itStep(
      '54-avatar-missing-user',
      'a missing member is refused before the media write is stored',
      'uploadProfileAvatar',
      { id: '639907a00000000000000099' },
      () =>
        service.uploadProfileAvatar(
          new Types.ObjectId('639907a00000000000000099'),
          { originalname: 'a.jpg' } as never,
        ),
      () => seedUsers(),
    );

    itStep(
      '55-avatar-store-down',
      'a down user store rejects the avatar read',
      'uploadProfileAvatar',
      { id: MEMBER.toHexString() },
      () =>
        down.uploadProfileAvatar(MEMBER, { originalname: 'a.jpg' } as never),
    );

    itStep(
      '56-avatar-stream-match',
      'a matching avatar ref opens the stream',
      'streamProfileAvatar',
      { id: MEMBER.toHexString(), ref: 'local-media:avatar-p7a.jpg' },
      () => service.streamProfileAvatar(MEMBER, 'local-media:avatar-p7a.jpg'),
      () => seedUsers({ avatar_url: 'local-media:avatar-p7a.jpg' }),
    );

    itStep(
      '57-avatar-stream-mismatch',
      'a different ref is refused',
      'streamProfileAvatar',
      { id: MEMBER.toHexString(), ref: 'local-media:other.jpg' },
      () => service.streamProfileAvatar(MEMBER, 'local-media:other.jpg'),
      () => seedUsers({ avatar_url: 'local-media:avatar-p7a.jpg' }),
    );

    itStep(
      '58-locale-success',
      'sets only the locale and reads it back normalized',
      'updateLocale',
      { id: MEMBER.toHexString(), locale: 'th-TH' },
      () => service.updateLocale(MEMBER.toHexString(), 'th-TH'),
      () => seedUsers(),
    );

    itStep(
      '59-locale-bad-id',
      'a non-object id is refused before a write',
      'updateLocale',
      { id: 'not-an-id', locale: 'en' },
      () => service.updateLocale('not-an-id', 'en'),
      () => seedUsers(),
    );

    itStep(
      '60-locale-missing',
      'a missing member is unauthorized',
      'updateLocale',
      { id: '639907a00000000000000099', locale: 'en' },
      () => service.updateLocale('639907a00000000000000099', 'en'),
      () => seedUsers(),
    );

    itStep(
      '61-locale-store-down',
      'a down user store rejects the locale write',
      'updateLocale',
      { id: MEMBER.toHexString(), locale: 'en' },
      () => down.updateLocale(MEMBER.toHexString(), 'en'),
    );

    itStep(
      '62-country-success',
      'canonicalises the country onto the member only',
      'updateCountry',
      { id: MEMBER.toHexString(), country: 'vn' },
      () => service.updateCountry({ country: 'vn' }, MEMBER.toHexString()),
      () => seedUsers(),
    );

    itStep(
      '63-country-bad-id',
      'a non-object id is rejected before a write',
      'updateCountry',
      { id: 'not-an-id', country: 'vn' },
      () => service.updateCountry({ country: 'vn' }, 'not-an-id'),
      () => seedUsers(),
    );

    itStep(
      '64-country-store-down',
      'a down user store rejects the country write',
      'updateCountry',
      { id: MEMBER.toHexString(), country: 'vn' },
      () => down.updateCountry({ country: 'vn' }, MEMBER.toHexString()),
    );

    itStep(
      '65-create-flag-not-exactly-true',
      'a task-v2 flag that is not exactly true still inserts',
      'createFromFirebase',
      { id_firebase: 'firebase-new', username: 'new-member', taskV2: '1' },
      () =>
        withEnv({ QUEST_TASK_V2_ENABLED: '1' }, () =>
          service.createFromFirebase({
            id_firebase: 'firebase-new',
            username: 'new-member',
          } as never),
        ),
      () => seedUsers(),
    );

    itStep(
      '66-replace-email-unverified',
      'the expected email on an unverified row matches nothing',
      'replaceVerifiedEmail',
      {
        id: MEMBER.toHexString(),
        expected: 'member@example.test',
        next: 'next@example.test',
        emailVerified: false,
      },
      () =>
        service.replaceVerifiedEmail(
          MEMBER,
          'member@example.test',
          'next@example.test',
        ),
      () => seedUsers({ email_verified: false }, { email_verified: true }),
    );

    itStep(
      '67-firebase-only-facebook',
      'the uid counts when the other member holds it only in id_facebook',
      'firebaseLoginHeldByAnotherAccount',
      { userId: MEMBER.toHexString(), uid: 'uid-facebook' },
      () => service.firebaseLoginHeldByAnotherAccount(MEMBER, 'uid-facebook'),
      () => seedUsers({}, { id_facebook: 'uid-facebook' }),
    );

    itStep(
      '68-firebase-only-firebase-field',
      'the uid counts when the other member holds it only in id_firebase',
      'firebaseLoginHeldByAnotherAccount',
      { userId: MEMBER.toHexString(), uid: 'uid-only-firebase' },
      () =>
        service.firebaseLoginHeldByAnotherAccount(MEMBER, 'uid-only-firebase'),
      () => seedUsers({}, { id_firebase: 'uid-only-firebase' }),
    );

    itStep(
      '69-firebase-only-password',
      'the uid counts when the other member holds it only in id_password',
      'firebaseLoginHeldByAnotherAccount',
      { userId: MEMBER.toHexString(), uid: 'uid-password' },
      () => service.firebaseLoginHeldByAnotherAccount(MEMBER, 'uid-password'),
      () => seedUsers({}, { id_password: 'uid-password' }),
    );

    itStep(
      '70-firebase-any-retired-off',
      'the any-account check does not ask the retired list until the flag is exactly true',
      'firebaseLoginHeldByAnyAccount',
      { uid: 'uid-retired', ready: false },
      () => service.firebaseLoginHeldByAnyAccount('uid-retired'),
      () => seedUsers({}, { retired_password_uids: ['uid-retired'] }),
    );

    itStep(
      '71-claim-social-missing',
      'claiming a social id for a missing member writes nothing',
      'claimSocialIdentity',
      {
        id: '639907a00000000000000099',
        field: 'id_google',
        value: 'google-uid-missing',
      },
      () =>
        service.claimSocialIdentity(
          '639907a00000000000000099',
          'id_google',
          'google-uid-missing',
        ),
      () => seedUsers({}, { id_google: 'google-uid-other' }),
    );

    itStep(
      '72-country-missing',
      'a missing member gets no country write',
      'updateCountry',
      { id: '639907a00000000000000099', country: 'vn' },
      () =>
        service.updateCountry({ country: 'vn' }, '639907a00000000000000099'),
      () => seedUsers(),
    );

    itStep(
      '73-avatar-stream-missing',
      'streaming for a missing member is refused',
      'streamProfileAvatar',
      { id: '639907a00000000000000099', ref: 'local-media:avatar-p7a.jpg' },
      () =>
        service.streamProfileAvatar(
          new Types.ObjectId('639907a00000000000000099'),
          'local-media:avatar-p7a.jpg',
        ),
      () => seedUsers({ avatar_url: 'local-media:avatar-p7a.jpg' }),
    );

    itStep(
      '74-avatar-update-down',
      'a failed avatar update rejects after the read and leaves the row',
      'uploadProfileAvatar',
      { id: MEMBER.toHexString() },
      () =>
        avatarDown.uploadProfileAvatar(MEMBER, {
          originalname: 'a.jpg',
        } as never),
      () => seedUsers({ avatar_url: 'local-media:old-avatar.jpg' }),
    );

    itStep(
      '75-firebase-any-retired-lookup-down',
      'a failed any-account retired lookup is refused, not answered as free',
      'firebaseLoginHeldByAnyAccount',
      { uid: 'uid-retired', ready: true },
      () =>
        withEnv({ RETIRED_PASSWORD_UIDS_INDEX_READY: 'true' }, () =>
          retiredDown.firebaseLoginHeldByAnyAccount('uid-retired'),
        ),
    );

    itStep(
      '76-update-legacy-envelope',
      'a wrapped data envelope is unwrapped before the write',
      'update',
      { id: MEMBER.toHexString(), username: 'enveloped' },
      () =>
        service.update(MEMBER, {
          data: { username: 'enveloped' },
        } as never),
      () => seedUsers(),
    );

    itStep(
      '77-update-profile-legacy-envelope',
      'a self-service profile unwraps a data envelope and still drops privilege',
      'updateProfile',
      {
        id: MEMBER.toHexString(),
        username: 'enveloped-self',
        privilege: 'root',
      },
      () =>
        service.updateProfile(MEMBER, {
          data: { username: 'enveloped-self', privilege: 'root' },
        } as never),
      () => seedUsers(),
    );

    itStep(
      '78-avatar-foreign-ref',
      'a foreign avatar url is replaced without deleting that ref',
      'uploadProfileAvatar',
      { id: MEMBER.toHexString() },
      () =>
        service.uploadProfileAvatar(MEMBER, {
          originalname: 'a.jpg',
        } as never),
      () => seedUsers({ avatar_url: 'https://cdn.example.test/not-ours.jpg' }),
    );

    itStep(
      '79-update-profile-missing',
      'a missing member keeps every profile row',
      'updateProfile',
      { id: '639907a00000000000000099', username: 'ghost-name' },
      () =>
        service.updateProfile(new Types.ObjectId('639907a00000000000000099'), {
          username: 'ghost-name',
        }),
      () => seedUsers(),
    );

    itStep(
      '80-avatar-stream-held-by-other',
      'a ref held only by the other member is not this member avatar',
      'streamProfileAvatar',
      { id: MEMBER.toHexString(), ref: 'local-media:avatar-other.jpg' },
      () => service.streamProfileAvatar(MEMBER, 'local-media:avatar-other.jpg'),
      () =>
        seedUsers(
          { avatar_url: 'local-media:avatar-member.jpg' },
          { avatar_url: 'local-media:avatar-other.jpg' },
        ),
    );

    itStep(
      '81-firebase-any-only-facebook',
      'any account counts a uid held only in id_facebook',
      'firebaseLoginHeldByAnyAccount',
      { uid: 'uid-facebook' },
      () => service.firebaseLoginHeldByAnyAccount('uid-facebook'),
      () => seedUsers({}, { id_facebook: 'uid-facebook' }),
    );

    itStep(
      '82-firebase-any-only-firebase-field',
      'any account counts a uid held only in id_firebase',
      'firebaseLoginHeldByAnyAccount',
      { uid: 'uid-only-firebase' },
      () => service.firebaseLoginHeldByAnyAccount('uid-only-firebase'),
      () => seedUsers({}, { id_firebase: 'uid-only-firebase' }),
    );

    itStep(
      '83-firebase-retired-self',
      'a uid this member retired does not count as another account',
      'firebaseLoginHeldByAnotherAccount',
      { userId: MEMBER.toHexString(), uid: 'uid-self-retired', ready: true },
      () =>
        withEnv({ RETIRED_PASSWORD_UIDS_INDEX_READY: 'true' }, () =>
          service.firebaseLoginHeldByAnotherAccount(MEMBER, 'uid-self-retired'),
        ),
      () => seedUsers({ retired_password_uids: ['uid-self-retired'] }),
    );

    itStep(
      '84-firebase-retired-flag-not-exactly-true',
      'a truthy flag that is not the string true does not ask the retired list',
      'firebaseLoginHeldByAnyAccount',
      { uid: 'uid-retired', ready: '1' },
      () =>
        withEnv({ RETIRED_PASSWORD_UIDS_INDEX_READY: '1' }, () =>
          service.firebaseLoginHeldByAnyAccount('uid-retired'),
        ),
      () => seedUsers({}, { retired_password_uids: ['uid-retired'] }),
    );

    itStep(
      '85-count-default-limit',
      'omitting the limit counts two matches, which is the production default',
      'countBy',
      { username: 'twin' },
      () => service.countBy({ username: 'twin' }),
      async () => {
        await seedUsers({ username: 'member' }, { username: 'twin' });
        await users.create({
          _id: THIRD,
          id_firebase: 'firebase-third',
          email: 'third@example.test',
          username: 'twin',
        });
      },
    );

    itStep(
      '86-release-line-keeps-google',
      'releasing LINE leaves the Google login on the same member',
      'releaseSocialIdentity',
      { id: MEMBER.toHexString(), field: 'id_line' },
      () => service.releaseSocialIdentity(MEMBER, 'id_line'),
      () => seedUsers({ id_line: 'U-line-mine', id_google: 'google-kept' }),
    );

    itStep(
      '87-claim-phone-outbox-down',
      'a failed recovery outbox is logged and the phone claim still lands',
      'claimVerifiedPhone',
      {
        id: MEMBER.toHexString(),
        phone: '+66810000006',
        referredBy: OTHER.toHexString(),
      },
      () => phoneOutboxDown.claimVerifiedPhone(MEMBER, '+66810000006'),
      async () => {
        await seedUsers({ referred_by: OTHER.toHexString() });
        await seedVisits(true);
      },
    );

    itStep(
      '88-firebase-any-store-down',
      'a down user store rejects the any-account lookup',
      'firebaseLoginHeldByAnyAccount',
      { uid: 'uid-shared' },
      () => down.firebaseLoginHeldByAnyAccount('uid-shared'),
    );

    itStep(
      '89-release-store-down',
      'a down user store rejects releasing a login',
      'releaseSocialIdentity',
      { id: MEMBER.toHexString(), field: 'id_line' },
      () => down.releaseSocialIdentity(MEMBER, 'id_line'),
    );

    itStep(
      '90-session-store-down',
      'a down user store rejects the session bump',
      'incrementSessionVersion',
      { id: MEMBER.toHexString(), revokedAt: REVOKED_AT.toISOString() },
      () => down.incrementSessionVersion(MEMBER, REVOKED_AT),
    );

    itStep(
      '91-update-store-down',
      'a down user store rejects the account update',
      'update',
      { id: MEMBER.toHexString(), username: 'member-handle' },
      () => down.update(MEMBER, { username: 'member-handle' }),
    );

    itStep(
      '92-update-profile-store-down',
      'a down user store rejects the profile update',
      'updateProfile',
      { id: MEMBER.toHexString(), username: 'member-self' },
      () => down.updateProfile(MEMBER, { username: 'member-self' }),
    );

    itStep(
      '93-stream-store-down',
      'a down user store rejects the avatar stream',
      'streamProfileAvatar',
      { id: MEMBER.toHexString(), ref: 'local-media:avatar-p7a.jpg' },
      () => down.streamProfileAvatar(MEMBER, 'local-media:avatar-p7a.jpg'),
    );

    // The filter is `_id`, the expected email and `email_verified`. `email` is
    // unique, but the expected email comes from the caller: when it is the
    // other member's verified address, only `_id` keeps that row unwritten.
    itStep(
      '94-replace-email-expected-is-other-members',
      "the other member's verified address as the expected one changes no row",
      'replaceVerifiedEmail',
      {
        id: MEMBER.toHexString(),
        expected: 'other@example.test',
        next: 'next@example.test',
      },
      () =>
        service.replaceVerifiedEmail(
          MEMBER,
          'other@example.test',
          'next@example.test',
        ),
      () => seedUsers({ email_verified: true }, { email_verified: true }),
    );

    // Steps 31 and 67 to 69 hold the uid in each login field for the
    // another-account check. Steps 39, 81 and 82 do it for the any-account
    // check; this is its id_google row.
    itStep(
      '95-firebase-any-only-google',
      'any account counts a uid held only in id_google',
      'firebaseLoginHeldByAnyAccount',
      { uid: 'uid-google' },
      () => service.firebaseLoginHeldByAnyAccount('uid-google'),
      () => seedUsers({}, { id_google: 'uid-google' }),
    );

    // The default limit with limit + 1 matching rows, after a row that fails
    // the filter: a default of 1 answers 1, a default of 3 or none answers 3.
    itStep(
      '96-count-default-limit-three-matches',
      'three matches with no limit count as two, the production cap',
      'countBy',
      { username: 'twin' },
      () => service.countBy({ username: 'twin' }),
      async () => {
        await seedUsers({ username: 'twin' }, { username: 'not-twin' });
        await users.create({
          _id: THIRD,
          id_firebase: 'firebase-third',
          email: 'third@example.test',
          username: 'twin',
        });
        await users.create({
          _id: FOURTH,
          id_firebase: 'firebase-fourth',
          email: 'fourth@example.test',
          username: 'twin',
        });
      },
    );

    // Steps 97, 98 and 101 to 106 store a row lacking a field that a filter
    // or an update of these calls reads, and 99 and 100 give the retired uid
    // a decoy with another value. The other member goes in first, as
    // everywhere.
    //
    // The replace filter matches `email` and `email_verified`, and a member
    // row can lack either: `email` has no default (phone and LINE accounts,
    // or a blank email that `update` unset, step 50), and rows written before
    // its default have no `email_verified`. Each step stores a member row
    // lacking one of them, and the change matches nothing.
    itStep(
      '97-replace-email-legacy-no-verified-flag',
      'a legacy row with the expected address and no email_verified matches nothing',
      'replaceVerifiedEmail',
      {
        id: MEMBER.toHexString(),
        expected: 'member@example.test',
        next: 'next@example.test',
        memberLacks: 'email_verified',
      },
      () =>
        service.replaceVerifiedEmail(
          MEMBER,
          'member@example.test',
          'next@example.test',
        ),
      async () => {
        await users.create({
          _id: OTHER,
          id_firebase: 'firebase-other',
          email: 'other@example.test',
          username: 'other',
          email_verified: true,
        });
        await connection.collection(USERS).insertOne({
          _id: MEMBER,
          id_firebase: 'firebase-member',
          email: 'member@example.test',
          username: 'member',
        });
      },
    );

    itStep(
      '98-replace-email-verified-no-address',
      'a verified row with no email matches nothing',
      'replaceVerifiedEmail',
      {
        id: MEMBER.toHexString(),
        expected: 'member@example.test',
        next: 'next@example.test',
        memberLacks: 'email',
      },
      () =>
        service.replaceVerifiedEmail(
          MEMBER,
          'member@example.test',
          'next@example.test',
        ),
      async () => {
        await users.create({
          _id: OTHER,
          id_firebase: 'firebase-other',
          email: 'other@example.test',
          username: 'other',
          email_verified: true,
        });
        await users.create({
          _id: MEMBER,
          id_firebase: 'firebase-member',
          username: 'member',
          email_verified: true,
        });
      },
    );

    // With the index ready, the retired list is asked for this uid. The other
    // member retired a DIFFERENT uid, so only the uid keeps that row out, and
    // both lookups answer that the asked uid is free.
    itStep(
      '99-firebase-retired-on-other-uid',
      'with the index ready, another member who retired a different uid does not count',
      'firebaseLoginHeldByAnotherAccount',
      { userId: MEMBER.toHexString(), uid: 'uid-free', ready: true },
      () =>
        withEnv({ RETIRED_PASSWORD_UIDS_INDEX_READY: 'true' }, () =>
          service.firebaseLoginHeldByAnotherAccount(MEMBER, 'uid-free'),
        ),
      () => seedUsers({}, { retired_password_uids: ['uid-retired-other'] }),
    );

    itStep(
      '100-firebase-any-retired-on-free',
      'with the index ready, a uid no account retired is free for registration',
      'firebaseLoginHeldByAnyAccount',
      { uid: 'uid-free', ready: true },
      () =>
        withEnv({ RETIRED_PASSWORD_UIDS_INDEX_READY: 'true' }, () =>
          service.firebaseLoginHeldByAnyAccount('uid-free'),
        ),
      () => seedUsers({}, { retired_password_uids: ['uid-retired-other'] }),
    );

    // Mongoose sends the schema defaults as `$setOnInsert`, which a matched
    // row does not take, so a legacy row keeps lacking them.
    itStep(
      '101-create-upsert-legacy-row',
      'the upsert of a legacy row adds none of the insert defaults to it',
      'createFromFirebase',
      { id_firebase: 'firebase-legacy', username: 'legacy-renamed' },
      () =>
        service.createFromFirebase({
          id_firebase: 'firebase-legacy',
          username: 'legacy-renamed',
        } as never),
      async () => {
        await users.create({
          _id: OTHER,
          id_firebase: 'firebase-other',
          email: 'other@example.test',
          username: 'other',
        });
        await connection.collection(USERS).insertOne({
          _id: MEMBER,
          id_firebase: 'firebase-legacy',
          email: 'legacy@example.test',
          username: 'legacy',
        });
      },
    );

    // `$inc` on a missing session_version sets it to 1, as step 49 shows for
    // incrementSessionVersion.
    itStep(
      '102-replace-email-revoke-legacy-no-version',
      'ending sessions on a legacy row with no session_version sets it to 1',
      'replaceVerifiedEmail',
      {
        id: MEMBER.toHexString(),
        expected: 'member@example.test',
        next: 'moved@example.test',
        endSessionsAt: REVOKED_AT.toISOString(),
        memberLacks: 'session_version',
      },
      () =>
        service.replaceVerifiedEmail(
          MEMBER,
          'member@example.test',
          'moved@example.test',
          undefined,
          undefined,
          REVOKED_AT,
        ),
      async () => {
        await users.create({
          _id: OTHER,
          id_firebase: 'firebase-other',
          email: 'other@example.test',
          username: 'other',
          email_verified: true,
          session_version: 9,
        });
        await connection.collection(USERS).insertOne({
          _id: MEMBER,
          id_firebase: 'firebase-member',
          email: 'member@example.test',
          username: 'member',
          email_verified: true,
        });
      },
    );

    // `$unset` of a field the member does not hold is a no-op, and the write
    // still lands. The clock moves on first, so the update stamp shows it.
    itStep(
      '103-release-telegram-not-held',
      'releasing a Telegram login the member does not hold still writes the member',
      'releaseSocialIdentity',
      { id: MEMBER.toHexString(), field: 'id_telegram' },
      () => {
        jest.setSystemTime(REVOKED_AT);
        return service.releaseSocialIdentity(MEMBER, 'id_telegram');
      },
      () => seedUsers({}, { id_telegram: 'tg-other' }),
    );

    itStep(
      '104-update-blank-email-not-held',
      'a blank email for a member with no email still writes the username',
      'update',
      {
        id: MEMBER.toHexString(),
        username: 'member-handle',
        email: '',
        memberLacks: 'email',
      },
      () =>
        service.update(MEMBER, {
          username: 'member-handle',
          email: '',
        } as never),
      async () => {
        await users.create({
          _id: OTHER,
          id_firebase: 'firebase-other',
          email: 'other@example.test',
          username: 'other',
        });
        await users.create({
          _id: MEMBER,
          id_firebase: 'firebase-member',
          username: 'member',
        });
      },
    );

    // findOne and countBy pass the caller's filter through. Callers send
    // optional fields such as `email` and `id_telegram`, so the row lacking
    // the field goes in first and must not match.
    itStep(
      '105-find-one-by-email-skips-row-without-email',
      'a lookup by email skips the earlier row that has no email',
      'findOne',
      { email: 'member@example.test' },
      () => service.findOne({ email: 'member@example.test' }),
      async () => {
        await users.create({
          _id: OTHER,
          id_firebase: 'firebase-other',
          username: 'other',
        });
        await users.create({
          _id: MEMBER,
          id_firebase: 'firebase-member',
          email: 'member@example.test',
          username: 'member',
        });
      },
    );

    itStep(
      '106-count-by-telegram-skips-row-without-it',
      'a count by Telegram id leaves out the row that has none',
      'countBy',
      { id_telegram: 'tg-member' },
      () => service.countBy({ id_telegram: 'tg-member' }),
      () => seedUsers({ id_telegram: 'tg-member' }),
    );

    // With the index ready, each lookup answers held when a login field OR
    // the retired list holds the uid. Steps 37 and 41 hold it only in the
    // retired list. Here the other member, stored first, holds it only in
    // `id_google` and has no retired uid, so the hinted partial index has no
    // entry for that row: an answer taken from the retired list alone, or
    // from one lookup hinted to that index, says free. The login-field query
    // answers, and the retired list is not asked.
    itStep(
      '107-firebase-on-other-holds-google',
      'with the index ready, another member holding the uid only in id_google counts',
      'firebaseLoginHeldByAnotherAccount',
      { userId: MEMBER.toHexString(), uid: 'uid-google', ready: true },
      () =>
        withEnv({ RETIRED_PASSWORD_UIDS_INDEX_READY: 'true' }, () =>
          service.firebaseLoginHeldByAnotherAccount(MEMBER, 'uid-google'),
        ),
      () => seedUsers({}, { id_google: 'uid-google' }),
    );

    itStep(
      '108-firebase-any-on-holds-google',
      'with the index ready, any account holding the uid only in id_google counts',
      'firebaseLoginHeldByAnyAccount',
      { uid: 'uid-google', ready: true },
      () =>
        withEnv({ RETIRED_PASSWORD_UIDS_INDEX_READY: 'true' }, () =>
          service.firebaseLoginHeldByAnyAccount('uid-google'),
        ),
      () => seedUsers({}, { id_google: 'uid-google' }),
    );

    // The same row with the retired lookup down. The login-field query runs
    // on the real store and finds the holder, so both lookups answer held
    // and the retired list is not asked. A lookup that asks the list first,
    // or asks it as well, is refused here instead of answering.
    itStep(
      '109-firebase-on-other-holds-google-retired-down',
      'with the index ready, a holder in a login field answers before the retired list is asked',
      'firebaseLoginHeldByAnotherAccount',
      {
        userId: MEMBER.toHexString(),
        uid: 'uid-google',
        ready: true,
        retiredLookup: 'down',
      },
      () =>
        withEnv({ RETIRED_PASSWORD_UIDS_INDEX_READY: 'true' }, () =>
          retiredOnlyDown.firebaseLoginHeldByAnotherAccount(
            MEMBER,
            'uid-google',
          ),
        ),
      () => seedUsers({}, { id_google: 'uid-google' }),
    );

    itStep(
      '110-firebase-any-on-holds-google-retired-down',
      'with the index ready, any holder in a login field answers before the retired list is asked',
      'firebaseLoginHeldByAnyAccount',
      { uid: 'uid-google', ready: true, retiredLookup: 'down' },
      () =>
        withEnv({ RETIRED_PASSWORD_UIDS_INDEX_READY: 'true' }, () =>
          retiredOnlyDown.firebaseLoginHeldByAnyAccount('uid-google'),
        ),
      () => seedUsers({}, { id_google: 'uid-google' }),
    );

    // Every caller of the another-account lookup sends a field list. When the
    // uid is the member's own main login, that list is `id_firebase` and the
    // field being linked (`firebaseLoginFieldsToCheck` in auth.service.ts).
    // The retired list is not one of those fields: with the index ready it is
    // asked whatever the caller names, so the other member, who retired this
    // uid, counts at 111. At 112 the other member holds only a copy in
    // `id_password`, which the caller did not name, and the member's own row
    // is left out: the answer is free.
    itStep(
      '111-firebase-on-own-login-retired-by-other',
      'with the index ready and the fields narrowed, a uid another member retired still counts',
      'firebaseLoginHeldByAnotherAccount',
      {
        userId: MEMBER.toHexString(),
        uid: 'firebase-member',
        fields: ['id_firebase', 'id_google'],
        ready: true,
        otherHolds: 'retired_password_uids',
      },
      () =>
        withEnv({ RETIRED_PASSWORD_UIDS_INDEX_READY: 'true' }, () =>
          service.firebaseLoginHeldByAnotherAccount(MEMBER, 'firebase-member', [
            'id_firebase',
            'id_google',
          ]),
        ),
      () => seedUsers({}, { retired_password_uids: ['firebase-member'] }),
    );

    itStep(
      '112-firebase-on-own-login-copy-in-unnamed-field',
      'with the index ready and the fields narrowed, a copy in a field the caller did not name does not count',
      'firebaseLoginHeldByAnotherAccount',
      {
        userId: MEMBER.toHexString(),
        uid: 'firebase-member',
        fields: ['id_firebase', 'id_google'],
        ready: true,
        otherHolds: 'id_password',
      },
      () =>
        withEnv({ RETIRED_PASSWORD_UIDS_INDEX_READY: 'true' }, () =>
          service.firebaseLoginHeldByAnotherAccount(MEMBER, 'firebase-member', [
            'id_firebase',
            'id_google',
          ]),
        ),
      () => seedUsers({}, { id_password: 'firebase-member' }),
    );
  },
);

describe('user-p7 recordings keep a changed row in the effects', () => {
  const dir = path.join(__dirname, '../test-support/recorded/user-p7');
  const reads = new Set([
    'findOne',
    'countBy',
    'firebaseLoginHeldByAnotherAccount',
    'firebaseLoginHeldByAnyAccount',
    'streamProfileAvatar',
  ]);

  it('a write whose answer is the stored row records that row', () => {
    for (const file of readdirSync(dir).filter((name) =>
      name.endsWith('.json'),
    )) {
      const data = JSON.parse(readFileSync(path.join(dir, file), 'utf8')) as {
        call: { method: string };
        output: { result?: unknown; threw?: string };
        effects: { users?: unknown[] };
      };
      const result = data.output.result;
      const users = data.effects.users ?? [];
      const answerIsRow =
        result !== null &&
        typeof result === 'object' &&
        !Array.isArray(result) &&
        ('_id' in result || 'locale' in result);
      if (!reads.has(data.call.method) && answerIsRow && !data.output.threw) {
        expect({ file, rows: users.length > 0 }).toEqual({ file, rows: true });
      }
      if (
        data.call.method === 'incrementSessionVersion' &&
        typeof result === 'number'
      ) {
        expect({ file, rows: users.length > 0 }).toEqual({ file, rows: true });
      }
    }
  });
});
