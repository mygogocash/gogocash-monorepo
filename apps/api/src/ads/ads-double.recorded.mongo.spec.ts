import { HttpException } from '@nestjs/common';
import type { CommandStartedEvent } from 'mongodb';
import mongoose, { Types, type ClientSession, type Connection } from 'mongoose';

import { mongoTokenFor } from 'src/data-access/transaction.mongo.adapter';
import { Point, PointSchema } from 'src/point/schemas/point.schema';
import {
  checkEveryStepReplayed,
  jestRunFilter,
} from 'src/test-support/recorded-boot';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { createFailingView } from 'src/test-support/mongo-port-contract';
import type { EffectSource } from 'src/test-support/recorded-response';
import {
  loggerWarningLog,
  recordedServiceCalls,
} from 'src/test-support/recorded-service-call';

import { MongoAdDoubleLedgerAdapter } from './ad-double-ledger.mongo.adapter';
import { reverseQuestTaskAdDouble } from './ad-double-reversal';
import { MongoRewardedAdPermitAdapter } from './rewarded-ad-permit.mongo.adapter';
import {
  dailyCheckinGrantLedgerKey,
  doubleRewardLedgerKey,
  questTaskGrantIdentity,
  type DoubleRewardGrantRef,
} from './rewarded-ads-double';
import { RewardedAdsDoubleService } from './rewarded-ads-double.service';
import {
  REWARDED_AD_PERMIT_COLLECTION,
  RewardedAdPermit,
  RewardedAdPermitSchema,
} from './schemas/rewarded-ad-permit.schema';

/**
 * #6403 Part 14, PR A: the rewarded-ad double and its reversal, recorded on a
 * real replica set before their Point ledger calls move behind the
 * data-access layer.
 *
 * Nine Point calls have not moved: five in `rewarded-ads-double.service.ts`
 * (`isDoubled`, the three reads of `listOffers` and the check-in grant read)
 * and four in `ad-double-reversal.ts` (the current-award read, the double
 * read, the reversal upsert and the winner read). Every step runs today's
 * code and records its answer, every command it sends to `points`,
 * `rewarded_ad_permits` and the failing view (whole, as the driver sends it,
 * with each command's transaction fields and every commit and abort), the
 * two collections' rows after the step, and the warnings it logged. The
 * move replays these files unchanged.
 *
 * Each step seeds both collections itself, through a second connection that
 * no log watches, and runs on its own frozen minute, so it replays alone.
 */
const uri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeMongo = uri ? describe : describe.skip;
const RECORDINGS = `${__dirname}/../test-support/recorded/ads-double`;

const POINTS = 'points';
const FAILING_VIEW = 'points_failing_view';
const WATCHED = [POINTS, REWARDED_AD_PERMIT_COLLECTION, FAILING_VIEW];

/** 12:00 in Bangkok on the recorded day; step n runs n minutes later. */
const NOON = Date.parse('2026-12-02T05:00:00.000Z');
const DAY = '2026-12-02';
const YESTERDAY = '2026-12-01';
/** The Bangkok day's bounds: 2026-12-02T00:00+07:00 and the next midnight. */
const DAY_START = new Date('2026-12-01T17:00:00.000Z');
const DAY_END = new Date('2026-12-02T17:00:00.000Z');
const MAX_POINTS = 50;

const MEMBER = new Types.ObjectId('6500000000000000000000a1');
const OTHER = new Types.ObjectId('6500000000000000000000b2');
const MEMBER_HEX = MEMBER.toHexString();
const OTHER_HEX = OTHER.toHexString();

const ENV_KEYS = [
  'REWARDED_ADS_ENABLED',
  'REWARDED_ADS_DOUBLE_ENABLED',
  'REWARDED_ADS_DOUBLE_MAX_POINTS',
  'REWARDED_ADS_DAILY_CAP',
] as const;

type Row = Record<string, unknown>;

/** Seeded row ids: `67…` plus a two-digit counter, the same on every run. */
function seededId(n: number): Types.ObjectId {
  return new Types.ObjectId(
    `670000000000000000000${String(n).padStart(3, '0')}`,
  );
}

/** A quest id of the recorded fixtures, `66…c` plus one digit. */
function questId(n: number): string {
  return `6600000000000000000000c${n}`;
}

function awardIdentity(quest: number, task: string, member = MEMBER_HEX) {
  return questTaskGrantIdentity(questId(quest), task, member);
}

function awardKey(
  quest: number,
  task: string,
  epoch: number,
  member = MEMBER_HEX,
) {
  return `${awardIdentity(quest, task, member)}:epoch:${epoch}`;
}

const at = (iso: string) => new Date(iso);
const TODAY_AT = (hhmm: string) => at(`2026-12-02T${hhmm}:00.000Z`);
const YESTERDAY_AT = (hhmm: string) => at(`2026-12-01T${hhmm}:00.000Z`);

/** A Point row as the ledger stores it, with an explicit id and timestamps. */
function point(
  n: number,
  fields: {
    key?: string;
    point: number;
    type?: string;
    action: string;
    user?: Types.ObjectId;
    createdAt: Date;
    conversion?: number;
  },
): Row {
  const row: Row = {
    _id: seededId(n),
    user_id: fields.user ?? MEMBER,
    conversion_id: fields.conversion ?? 0,
    point: fields.point,
    type: fields.type ?? 'add',
    action: fields.action,
    createdAt: fields.createdAt,
    updatedAt: fields.createdAt,
  };
  if (fields.key !== undefined) row.idempotency_key = fields.key;
  return row;
}

const checkinRow = (n: number, points: number, extra: Partial<Row> = {}) => ({
  ...point(n, {
    key: dailyCheckinGrantLedgerKey(MEMBER_HEX, DAY),
    point: points,
    action: 'daily_checkin',
    createdAt: TODAY_AT('02:30'),
  }),
  ...extra,
});

const awardRow = (
  n: number,
  quest: number,
  task: string,
  epoch: number,
  points: number,
  createdAt: Date,
  extra: Partial<Row> = {},
) => ({
  ...point(n, {
    key: awardKey(quest, task, epoch),
    point: points,
    action: 'quest_task_v2',
    createdAt,
  }),
  ...extra,
});

/** The `:compensation` row a reversed quest task award carries. */
const awardReversalRow = (
  n: number,
  quest: number,
  task: string,
  epoch: number,
  points: number,
  createdAt: Date,
) =>
  point(n, {
    key: `${awardKey(quest, task, epoch)}:compensation`,
    point: points,
    type: 'remove',
    action: 'quest_task_v2',
    createdAt,
  });

/** A minted double of a grant identity. */
const doubleRow = (
  n: number,
  identity: string,
  points: number,
  action = 'quest_task_ad_double',
) =>
  point(n, {
    key: doubleRewardLedgerKey(identity),
    point: points,
    action,
    createdAt: TODAY_AT('04:00'),
  });

/** The row a double's reversal writes, as `reverseQuestTaskAdDouble` books it. */
const doubleReversalRow = (n: number, identity: string, points: number) =>
  point(n, {
    key: `${doubleRewardLedgerKey(identity)}:compensation`,
    point: points,
    type: 'remove',
    action: 'quest_task_ad_double',
    createdAt: TODAY_AT('04:30'),
  });

/** A permit row; only `consumed` ones count as a double. */
function permit(
  n: number,
  fields: {
    status: 'issued' | 'consumed' | 'expired';
    user?: Types.ObjectId;
    dayKey?: string;
    grantSource?: string;
    grantKey?: string;
    rewardPoints?: number;
  },
): Row {
  const row: Row = {
    _id: seededId(200 + n),
    permit_id: `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`,
    user_id: fields.user ?? MEMBER,
    placement_id: fields.grantKey ? 'double_reward' : 'daily_bonus',
    status: fields.status,
    day_key: fields.dayKey ?? DAY,
    expires_at: TODAY_AT('03:15'),
    createdAt: TODAY_AT('03:00'),
    updatedAt: TODAY_AT('03:00'),
  };
  if (fields.grantSource !== undefined) row.grant_source = fields.grantSource;
  if (fields.grantKey !== undefined) row.grant_key = fields.grantKey;
  if (fields.rewardPoints !== undefined)
    row.reward_points = fields.rewardPoints;
  return row;
}

type World = { points?: Row[]; permits?: Row[] };

/** What one call answered, as the recordings hold it. */
async function outcome(
  run: () => Promise<unknown>,
  database: string,
): Promise<unknown> {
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
    const failure = error as {
      name?: unknown;
      code?: unknown;
      codeName?: unknown;
      message?: unknown;
    };
    return {
      ok: false,
      name: String(failure.name ?? 'unknown'),
      code: failure.code ?? null,
      codeName: failure.codeName ?? null,
      message: String(failure.message ?? '')
        .split(database)
        .join('<database>'),
    };
  }
}

/** Every key of every object in `value`, sorted, so a row's field order is fixed. */
function sortKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(
    Object.keys(value as Row)
      .sort()
      .map((key) => [key, sortKeys((value as Row)[key])]),
  );
}

/** What `dropAndClose` needs of a connection. */
type Closable = {
  dropDatabase(): Promise<unknown>;
  close(): Promise<unknown>;
};

/** Drops the database, and closes the connection even when the drop fails. */
async function dropAndClose(target: Closable): Promise<void> {
  try {
    await target.dropDatabase();
  } finally {
    await target.close();
  }
}

/**
 * Runs every teardown task, even after one fails, so each connection has its
 * own cleanup path. A single failure is rethrown as it is; several are
 * thrown together, so the run still reports each of them.
 */
async function runTeardown(tasks: ReadonlyArray<() => unknown>): Promise<void> {
  const failures: unknown[] = [];
  for (const task of tasks) {
    try {
      await task();
    } catch (error) {
      failures.push(error);
    }
  }
  if (failures.length === 1) throw failures[0];
  if (failures.length > 1) {
    throw new AggregateError(failures, 'The suite teardown failed.');
  }
}

/** What a `together` call saw on the wire, in the order it happened. */
type Moment =
  | { kind: 'asked' }
  | { kind: 'sent'; requestId: number }
  | { kind: 'answered'; requestId: number };

/**
 * Why the commands of a `together` call did not start together, or
 * `undefined` when they did. The commands are cut into `groups` in the order
 * they were sent. In each group, every read must have asked the pool for a
 * connection (`connectionCheckOutStarted`) before the group's first answer
 * came back, counting from the last answer of the group before it. A read
 * awaited after another one asks only after that answer, so no ordering of
 * the commands on the wire can pass for it.
 */
function notStartedTogether(
  moments: readonly Moment[],
  groups: readonly number[],
): string | undefined {
  const sent = moments.filter(
    (moment): moment is Extract<Moment, { kind: 'sent' }> =>
      moment.kind === 'sent',
  );
  let offset = 0;
  let from = 0;
  for (const size of groups) {
    const ids = new Set(
      sent.slice(offset, offset + size).map((moment) => moment.requestId),
    );
    offset += size;
    const answers = moments
      .map((moment, index) => ({ moment, index }))
      .filter(
        ({ moment, index }) =>
          index >= from &&
          moment.kind === 'answered' &&
          ids.has(moment.requestId),
      )
      .map(({ index }) => index);
    const first = answers.length > 0 ? answers[0] : moments.length;
    const asked = moments
      .slice(from, first)
      .filter((moment) => moment.kind === 'asked').length;
    if (asked < size) {
      return `a group of ${size} read(s) asked for ${asked} connection(s) before its first answer`;
    }
    from = answers.length > 0 ? answers[answers.length - 1] + 1 : first;
  }
  return undefined;
}

/**
 * A command body as the driver sends it, as canonical Extended JSON. The
 * round trip through BSON keeps `undefined` fields, `promoteValues: false`
 * keeps Int32, Double and Long apart, and canonical form writes each number
 * with its type (`{ "$numberInt": "20" }` against `{ "$numberDouble":
 * "20.0" }`). With relaxed JSON, or with promoted values, a command that
 * changes a number's BSON type would replay as the same command.
 */
function wireJson(body: Row): unknown {
  const { BSON } = mongoose.mongo;
  return BSON.EJSON.serialize(
    BSON.deserialize(BSON.serialize(body, { ignoreUndefined: false }), {
      promoteValues: false,
    }),
    { relaxed: false },
  );
}

/**
 * The commands a step sends to the watched collections, whole, as the driver
 * sends them (`BSON` round trip, `undefined` kept), without the per-run
 * session fields. `autocommit` and `startTransaction` stay, so the file shows
 * which commands ran in a transaction; `commitTransaction` and
 * `abortTransaction` are kept too.
 *
 * `together(call, groups)` runs a call whose reads start in rounds (one read,
 * then a `Promise.all` of several). Its commands are split by `groups`, in
 * the order they started: a group of one stays in place, and a larger group
 * is listed as `{ concurrent: [...] }` sorted by JSON text, because the
 * driver sends concurrent reads in no fixed order. A call that sends another
 * number of commands is recorded as `{ ungrouped: [...] }`, which no
 * recording holds. So is a call whose reads did not all ask for their
 * connection before the group's first answer (`{ notTogether: [...] }`): the
 * log proves the reads started together, it does not assume it.
 */
function wireCommandLog(connection: () => Connection): EffectSource & {
  together<T>(call: () => Promise<T>, groups: readonly number[]): Promise<T>;
} {
  const names = new Set<string>(WATCHED);
  let seen: unknown[] = [];
  let grouped: unknown[] | undefined;
  let moments: Moment[] = [];

  function asked(): void {
    moments.push({ kind: 'asked' });
  }
  function answered({ requestId }: { requestId: number }): void {
    moments.push({ kind: 'answered', requestId });
  }

  function started({
    commandName,
    command,
    requestId,
  }: CommandStartedEvent): void {
    if (
      !names.has(command[commandName]) &&
      commandName !== 'commitTransaction' &&
      commandName !== 'abortTransaction'
    ) {
      return;
    }
    const {
      $db: _database,
      $clusterTime: _clusterTime,
      lsid: _session,
      txnNumber: _transactionNumber,
      ...body
    } = command;
    const entry = { command: commandName, body: wireJson(body) };
    if (grouped) moments.push({ kind: 'sent', requestId });
    (grouped ?? seen).push(entry);
  }

  return {
    begin() {
      seen = [];
      grouped = undefined;
      connection().getClient().on('commandStarted', started);
    },
    end() {
      connection().getClient().off('commandStarted', started);
      if (grouped) throw new Error('wireCommandLog: a together call is open.');
      return seen.splice(0);
    },
    async together<T>(
      call: () => Promise<T>,
      groups: readonly number[],
    ): Promise<T> {
      grouped = [];
      moments = [];
      const client = connection().getClient();
      client.on('connectionCheckOutStarted', asked);
      client.on('commandSucceeded', answered);
      client.on('commandFailed', answered);
      try {
        return await call();
      } finally {
        client.off('connectionCheckOutStarted', asked);
        client.off('commandSucceeded', answered);
        client.off('commandFailed', answered);
        const commands = grouped;
        grouped = undefined;
        const total = groups.reduce((sum, size) => sum + size, 0);
        if (commands.length !== total) {
          seen.push({ ungrouped: commands });
        } else if (notStartedTogether(moments, groups) !== undefined) {
          seen.push({ notTogether: commands });
        } else {
          let offset = 0;
          for (const size of groups) {
            const part = commands.slice(offset, offset + size);
            offset += size;
            if (size === 1) seen.push(part[0]);
            else
              seen.push({
                concurrent: part
                  .map((entry) => ({ entry, text: JSON.stringify(entry) }))
                  .sort((a, b) =>
                    a.text < b.text ? -1 : a.text > b.text ? 1 : 0,
                  )
                  .map(({ entry }) => entry),
              });
          }
        }
      }
    },
  };
}

describeMongo(
  'the rewarded-ad double and its reversal before the data-access move (#6403 Part 14)',
  () => {
    jest.setTimeout(60_000);
    const database = `ads_double_p14_${process.pid}_${Date.now()}`;
    let connection: Connection;
    let rival: Connection;
    let pointModel: mongoose.Model<Point>;
    let failingPointModel: mongoose.Model<Point>;
    let service: RewardedAdsDoubleService;
    let failingService: RewardedAdsDoubleService;
    let duplicateError: unknown;
    const seededIds = new Set<string>();

    const rows = (name: string) => rival.db!.collection(name);

    const wire = wireCommandLog(() => connection);
    const replay = recordedServiceCalls(RECORDINGS, {
      // The commands end before the rows are read, and the rows are read
      // through the connection no log watches.
      effects: {
        commands: wire,
        rows: {
          async begin() {},
          async end() {
            const snapshot: Row = {};
            for (const name of [POINTS, REWARDED_AD_PERMIT_COLLECTION]) {
              const found = await rows(name)
                .find({}, { promoteValues: false })
                .sort({ _id: 1 })
                .toArray();
              snapshot[name] = found.map((row) => {
                const id = String(row._id);
                const labelled: Row = { ...row };
                // The server mints an upserted row's id; the file names it.
                labelled._id = seededIds.has(id) ? row._id : 'server-minted';
                return sortKeys(
                  mongoose.mongo.BSON.EJSON.serialize(labelled, {
                    relaxed: false,
                  }),
                );
              });
            }
            return snapshot;
          },
        },
        warnings: loggerWarningLog(),
      },
    });

    async function seed(world: World): Promise<void> {
      await rows(POINTS).deleteMany({});
      await rows(REWARDED_AD_PERMIT_COLLECTION).deleteMany({});
      seededIds.clear();
      const pointRows = world.points ?? [];
      const permitRows = world.permits ?? [];
      for (const row of [...pointRows, ...permitRows]) {
        seededIds.add(String(row._id));
      }
      if (pointRows.length > 0) await rows(POINTS).insertMany(pointRows);
      if (permitRows.length > 0) {
        await rows(REWARDED_AD_PERMIT_COLLECTION).insertMany(permitRows);
      }
    }

    /** One recorded step: its world, its minute, its env, its call. */
    async function step(
      name: string,
      call: unknown,
      world: World,
      run: () => Promise<unknown>,
      env: Partial<Record<(typeof ENV_KEYS)[number], string>> = {},
    ): Promise<void> {
      const minute = Number(name.slice(0, 2));
      await replay(
        name,
        call,
        () => outcome(run, database),
        async () => {
          jest.setSystemTime(NOON + minute * 60_000);
          for (const key of ENV_KEYS) delete process.env[key];
          Object.assign(process.env, env);
          await seed(world);
        },
      );
    }

    const resolve =
      (ref: DoubleRewardGrantRef, on = DAY) =>
      () =>
        service.resolve(MEMBER, ref, on, MAX_POINTS);
    const checkinRef: DoubleRewardGrantRef = { source: 'daily_checkin' };
    const questRef = (quest: number, task: string): DoubleRewardGrantRef => ({
      source: 'quest_task',
      questId: questId(quest),
      taskKey: task,
    });

    const BOOST_ON = {
      REWARDED_ADS_ENABLED: '1',
      REWARDED_ADS_DOUBLE_ENABLED: '1',
      REWARDED_ADS_DAILY_CAP: '3',
    };
    const boost =
      (claimedToday: boolean, via = () => service) =>
      () =>
        via().dailyCheckinBoost({
          userId: MEMBER,
          dayKey: DAY,
          claimedToday,
          basePoints: 35,
        });

    /** A quest task award that was reversed, and its double: what step 25 takes back. */
    const reversedAwardWithDouble = (): Row[] => [
      awardRow(1, 1, 'task_scan', 0, 20, TODAY_AT('02:00')),
      awardReversalRow(2, 1, 'task_scan', 0, 20, TODAY_AT('03:30')),
      doubleRow(3, awardIdentity(1, 'task_scan'), 20),
    ];
    const reverse =
      (identity = awardIdentity(1, 'task_scan')) =>
      () =>
        service.reverseDoubleIfAwardReversed(MEMBER, identity);

    /** `reverseQuestTaskAdDouble` in a transaction, as the quest awards adapter calls it. */
    async function inTransaction(
      work: (session: ClientSession) => Promise<unknown>,
    ): Promise<unknown> {
      const session = await connection.startSession();
      try {
        let answer: unknown;
        await session.withTransaction(async () => {
          answer = await work(session);
        });
        return answer;
      } finally {
        await session.endSession();
      }
    }

    beforeAll(async () => {
      const address = localMongoDatabaseUri(uri!, database);
      connection = await mongoose
        .createConnection(address, {
          autoIndex: false,
          autoCreate: false,
          monitorCommands: true,
        })
        .asPromise();
      rival = await mongoose
        .createConnection(address, { autoIndex: false, autoCreate: false })
        .asPromise();
      pointModel = connection.model(Point.name, PointSchema);
      const permitModel = connection.model(
        RewardedAdPermit.name,
        RewardedAdPermitSchema,
      );
      await pointModel.createCollection();
      await pointModel.createIndexes();
      await permitModel.createCollection();
      await permitModel.createIndexes();
      await createFailingView(connection, POINTS, FAILING_VIEW);
      failingPointModel = connection.model(
        'PointOnAFailingView',
        PointSchema,
        FAILING_VIEW,
      );
      const permits = new MongoRewardedAdPermitAdapter(permitModel as never);
      // The adapter wraps the same model object, so the steps that spy on
      // pointModel.updateOne (33 and 36) still reach the write.
      service = new RewardedAdsDoubleService(
        new MongoAdDoubleLedgerAdapter(pointModel as never),
        permits,
      );
      failingService = new RewardedAdsDoubleService(
        new MongoAdDoubleLedgerAdapter(failingPointModel as never),
        permits,
      );

      // The real error the unique index gives a second reversal row, for the
      // two steps where another writer wins between the read and the write.
      const reversal = doubleReversalRow(90, awardIdentity(1, 'task_scan'), 20);
      await rows(POINTS).insertOne(reversal);
      try {
        await rows(POINTS).insertOne({ ...reversal, _id: seededId(91) });
      } catch (error) {
        duplicateError = error;
      }
      await rows(POINTS).deleteMany({});
      if (!duplicateError) throw new Error('No duplicate key error to replay.');
    });

    beforeEach(() => {
      jest.useFakeTimers({
        now: NOON,
        doNotFake: [
          'nextTick',
          'queueMicrotask',
          'setImmediate',
          'setInterval',
          'setTimeout',
          'clearImmediate',
          'clearInterval',
          'clearTimeout',
          'hrtime',
          'performance',
        ],
      });
    });

    afterEach(() => {
      jest.restoreAllMocks();
      jest.useRealTimers();
    });

    afterAll(async () => {
      await runTeardown([
        () =>
          checkEveryStepReplayed(
            replay.unreplayed(),
            RECORDINGS,
            jestRunFilter(),
          ),
        () => (connection ? dropAndClose(connection) : undefined),
        () => rival?.close(),
      ]);
    });

    it('01 checkin grant resolves', async () => {
      await step(
        '01-checkin-grant-resolves',
        'resolve:daily_checkin',
        { points: [checkinRow(1, 35)] },
        resolve(checkinRef),
      );
    });

    it('02 checkin grant missing', async () => {
      await step(
        '02-checkin-grant-missing',
        'resolve:daily_checkin',
        {
          // Yesterday's grant and another member's grant today are not it.
          points: [
            point(1, {
              key: dailyCheckinGrantLedgerKey(MEMBER_HEX, YESTERDAY),
              point: 35,
              action: 'daily_checkin',
              createdAt: YESTERDAY_AT('02:30'),
            }),
            point(2, {
              key: dailyCheckinGrantLedgerKey(OTHER_HEX, DAY),
              point: 35,
              action: 'daily_checkin',
              user: OTHER,
              createdAt: TODAY_AT('02:30'),
            }),
          ],
        },
        resolve(checkinRef),
      );
    });

    it('03 checkin row owned by another member', async () => {
      await step(
        '03-checkin-row-owned-by-another-member',
        'resolve:daily_checkin',
        { points: [checkinRow(1, 35, { user_id: OTHER })] },
        resolve(checkinRef),
      );
    });

    it('04 checkin row is a removal', async () => {
      await step(
        '04-checkin-row-is-a-removal',
        'resolve:daily_checkin',
        { points: [checkinRow(1, 35, { type: 'remove' })] },
        resolve(checkinRef),
      );
    });

    it('05 checkin day at the ceiling has nothing to double', async () => {
      await step(
        '05-checkin-day-at-the-ceiling-has-nothing-to-double',
        'resolve:daily_checkin',
        { points: [checkinRow(1, 50)] },
        resolve(checkinRef),
      );
    });

    it('06 checkin already doubled by its row', async () => {
      const identity = dailyCheckinGrantLedgerKey(MEMBER_HEX, DAY);
      await step(
        '06-checkin-already-doubled-by-its-row',
        'resolve:daily_checkin',
        {
          points: [
            checkinRow(1, 35),
            doubleRow(2, identity, 15, 'daily_checkin_boost'),
          ],
        },
        resolve(checkinRef),
      );
    });

    it('07 checkin already doubled by a consumed permit', async () => {
      const identity = dailyCheckinGrantLedgerKey(MEMBER_HEX, DAY);
      await step(
        '07-checkin-already-doubled-by-a-consumed-permit',
        'resolve:daily_checkin',
        {
          points: [checkinRow(1, 35)],
          permits: [
            permit(1, {
              status: 'consumed',
              grantSource: 'daily_checkin',
              grantKey: identity,
              rewardPoints: 15,
            }),
          ],
        },
        resolve(checkinRef),
      );
    });

    it('08 checkin permit issued but not consumed', async () => {
      const identity = dailyCheckinGrantLedgerKey(MEMBER_HEX, DAY);
      await step(
        '08-checkin-permit-issued-but-not-consumed',
        'resolve:daily_checkin',
        {
          points: [checkinRow(1, 35)],
          permits: [
            permit(1, {
              status: 'issued',
              grantSource: 'daily_checkin',
              grantKey: identity,
            }),
            permit(2, {
              status: 'expired',
              grantSource: 'daily_checkin',
              grantKey: identity,
            }),
          ],
        },
        resolve(checkinRef),
      );
    });

    it('09 quest task grant resolves', async () => {
      await step(
        '09-quest-task-grant-resolves',
        'resolve:quest_task:1:task_scan',
        {
          points: [
            awardRow(1, 1, 'task_scan', 0, 20, TODAY_AT('02:00')),
            // Another task of the same quest, and the same task's
            // `:stage:purchased` half, are not this grant.
            awardRow(2, 1, 'task_share', 0, 40, TODAY_AT('02:10')),
            point(3, {
              key: `${awardKey(1, 'task_scan', 0)}:stage:purchased`,
              point: 90,
              action: 'quest_task_v2',
              createdAt: TODAY_AT('02:20'),
            }),
          ],
        },
        resolve(questRef(1, 'task_scan')),
      );
    });

    it('10 quest task current epoch reversed', async () => {
      await step(
        '10-quest-task-current-epoch-reversed',
        'resolve:quest_task:1:task_scan',
        {
          points: [
            awardRow(1, 1, 'task_scan', 0, 20, TODAY_AT('01:00')),
            awardRow(2, 1, 'task_scan', 1, 20, TODAY_AT('02:00')),
            awardReversalRow(3, 1, 'task_scan', 1, 20, TODAY_AT('03:00')),
          ],
        },
        resolve(questRef(1, 'task_scan')),
      );
    });

    it('11 quest task older epoch reversed and current live', async () => {
      await step(
        '11-quest-task-older-epoch-reversed-and-current-live',
        'resolve:quest_task:1:task_scan',
        {
          points: [
            awardRow(1, 1, 'task_scan', 0, 20, TODAY_AT('01:00')),
            awardReversalRow(2, 1, 'task_scan', 0, 20, TODAY_AT('01:30')),
            awardRow(3, 1, 'task_scan', 1, 30, TODAY_AT('02:00')),
          ],
        },
        resolve(questRef(1, 'task_scan')),
      );
    });

    it('12 quest task granted yesterday', async () => {
      await step(
        '12-quest-task-granted-yesterday',
        'resolve:quest_task:1:task_scan',
        {
          points: [
            awardRow(1, 1, 'task_scan', 0, 20, at('2026-12-01T16:59:59.000Z')),
          ],
        },
        resolve(questRef(1, 'task_scan')),
      );
    });

    it('13 quest task award missing', async () => {
      await step(
        '13-quest-task-award-missing',
        'resolve:quest_task:1:task_scan',
        {
          points: [
            // The same task for another member, and a removal row of the
            // member's own key, are not an award.
            point(1, {
              key: awardKey(1, 'task_scan', 0, OTHER_HEX),
              point: 20,
              action: 'quest_task_v2',
              user: OTHER,
              createdAt: TODAY_AT('02:00'),
            }),
            awardRow(2, 1, 'task_scan', 0, 20, TODAY_AT('02:00'), {
              type: 'remove',
            }),
          ],
        },
        resolve(questRef(1, 'task_scan')),
      );
    });

    it('14 quest task already doubled', async () => {
      await step(
        '14-quest-task-already-doubled',
        'resolve:quest_task:1:task_scan',
        {
          points: [
            awardRow(1, 1, 'task_scan', 0, 20, TODAY_AT('02:00')),
            doubleRow(2, awardIdentity(1, 'task_scan'), 20),
          ],
        },
        resolve(questRef(1, 'task_scan')),
      );
    });

    it('15 resolve store fails', async () => {
      await step(
        '15-resolve-store-fails',
        'resolve:daily_checkin:failing-store',
        { points: [checkinRow(1, 35)] },
        () => failingService.resolve(MEMBER, checkinRef, DAY, MAX_POINTS),
      );
    });

    it('16 offers none today', async () => {
      await step(
        '16-offers-none-today',
        'listOffers',
        {
          points: [
            point(1, {
              key: dailyCheckinGrantLedgerKey(MEMBER_HEX, YESTERDAY),
              point: 35,
              action: 'daily_checkin',
              createdAt: YESTERDAY_AT('02:30'),
            }),
            awardRow(2, 2, 'task_scan', 0, 20, DAY_END),
          ],
        },
        () =>
          wire.together(
            () =>
              service.listOffers(
                MEMBER,
                new Date(NOON + 16 * 60_000),
                MAX_POINTS,
              ),
            [1],
          ),
      );
    });

    it('17 offers leave out reversed and doubled grants, and keep one consumed but never paid (#9095)', async () => {
      const today = (hhmm: string) => TODAY_AT(hhmm);
      await step(
        '17-offers-leave-out-reversed-and-doubled-grants-keep-unpaid',
        'listOffers',
        {
          points: [
            checkinRow(1, 35),
            // A: a live award, offered.
            awardRow(2, 1, 'task_a', 0, 20, today('01:00')),
            // B: reversed.
            awardRow(3, 2, 'task_b', 0, 10, today('01:10')),
            awardReversalRow(4, 2, 'task_b', 0, 10, today('01:20')),
            // C: doubled already.
            awardRow(5, 3, 'task_c', 0, 30, today('01:30')),
            doubleRow(6, awardIdentity(3, 'task_c'), 30),
            // D: its double permit was consumed, but no double row was
            // written (a refused or unfinished double): still offered, by the
            // founder's server-only rule of 12 Dec 2026 (#9095).
            awardRow(7, 4, 'task_d', 0, 40, today('01:40')),
            // E: epoch 2 is current and pays the 50-point cap; epoch 0 was
            // reversed, which does not reverse epoch 2.
            awardRow(8, 5, 'task_e', 0, 25, today('01:50')),
            awardReversalRow(9, 5, 'task_e', 0, 25, today('01:55')),
            awardRow(10, 5, 'task_e', 2, 60, today('02:00')),
            // F: granted at the day's end, which is tomorrow.
            awardRow(11, 6, 'task_f', 0, 20, DAY_END),
            // G: granted at the day's first instant, offered.
            awardRow(12, 7, 'task_g', 0, 15, DAY_START),
            // Another member's award, a zero-point award, a removal, another
            // action and a key that is not a plain task award.
            point(13, {
              key: awardKey(8, 'task_h', 0, OTHER_HEX),
              point: 20,
              action: 'quest_task_v2',
              user: OTHER,
              createdAt: today('02:10'),
            }),
            awardRow(14, 9, 'task_i', 0, 0, today('02:20')),
            awardRow(15, 9, 'task_j', 0, 20, today('02:25'), {
              type: 'remove',
            }),
            awardRow(16, 9, 'task_k', 0, 20, today('02:35'), {
              action: 'purchase',
            }),
            point(17, {
              key: `${awardKey(9, 'task_l', 0)}:stage:purchased`,
              point: 20,
              action: 'quest_task_v2',
              createdAt: today('02:40'),
            }),
          ],
          permits: [
            permit(1, {
              status: 'consumed',
              grantSource: 'quest_task',
              grantKey: awardIdentity(4, 'task_d'),
              rewardPoints: 40,
            }),
            // An expired permit for A does not count as its double.
            permit(2, {
              status: 'expired',
              grantSource: 'quest_task',
              grantKey: awardIdentity(1, 'task_a'),
            }),
          ],
        },
        () =>
          wire.together(
            () =>
              service.listOffers(
                MEMBER,
                new Date(NOON + 17 * 60_000),
                MAX_POINTS,
              ),
            [1, 2],
          ),
      );
    });

    it('18 offers checkin only, doubled by its row', async () => {
      const identity = dailyCheckinGrantLedgerKey(MEMBER_HEX, DAY);
      await step(
        '18-offers-checkin-only-doubled-by-its-row',
        'listOffers',
        {
          points: [
            checkinRow(1, 35),
            doubleRow(2, identity, 15, 'daily_checkin_boost'),
          ],
        },
        () =>
          wire.together(
            () =>
              service.listOffers(
                MEMBER,
                new Date(NOON + 18 * 60_000),
                MAX_POINTS,
              ),
            // No quest grant, so no reversal read (an empty key list sends
            // nothing): the grant read, then the double-row read alone.
            [1, 1],
          ),
      );
    });

    it('19 boost switches off', async () => {
      await step(
        '19-boost-switches-off',
        'dailyCheckinBoost:claimed',
        { points: [checkinRow(1, 35)] },
        boost(true),
        { REWARDED_ADS_ENABLED: '1' },
      );
    });

    it('20 boost not claimed today', async () => {
      await step(
        '20-boost-not-claimed-today',
        'dailyCheckinBoost:unclaimed',
        {},
        boost(false),
        BOOST_ON,
      );
    });

    it('21 boost already doubled', async () => {
      const identity = dailyCheckinGrantLedgerKey(MEMBER_HEX, DAY);
      await step(
        '21-boost-already-doubled',
        'dailyCheckinBoost:claimed',
        {
          points: [
            checkinRow(1, 35),
            doubleRow(2, identity, 15, 'daily_checkin_boost'),
          ],
        },
        boost(true),
        BOOST_ON,
      );
    });

    it('22 boost offered under the cap', async () => {
      await step(
        '22-boost-offered-under-the-cap',
        'dailyCheckinBoost:claimed',
        {
          points: [checkinRow(1, 35)],
          permits: [
            permit(1, { status: 'consumed' }),
            permit(2, { status: 'consumed' }),
            // Yesterday's, an unspent one and another member's do not count.
            permit(3, { status: 'consumed', dayKey: YESTERDAY }),
            permit(4, { status: 'issued' }),
            permit(5, { status: 'consumed', user: OTHER }),
          ],
        },
        boost(true),
        BOOST_ON,
      );
    });

    it('23 boost cap reached', async () => {
      await step(
        '23-boost-cap-reached',
        'dailyCheckinBoost:claimed',
        {
          points: [checkinRow(1, 35)],
          permits: [
            permit(1, { status: 'consumed' }),
            permit(2, { status: 'consumed' }),
            permit(3, { status: 'consumed' }),
          ],
        },
        boost(true),
        BOOST_ON,
      );
    });

    it('24 boost store fails answers null', async () => {
      await step(
        '24-boost-store-fails-answers-null',
        'dailyCheckinBoost:claimed:failing-store',
        { points: [checkinRow(1, 35)] },
        boost(true, () => failingService),
        BOOST_ON,
      );
    });

    it('25 reversal takes the double back', async () => {
      await step(
        '25-reversal-takes-the-double-back',
        'reverseDoubleIfAwardReversed:1:task_scan',
        { points: reversedAwardWithDouble() },
        reverse(),
      );
    });

    it('26 reversal replayed writes no second row', async () => {
      await step(
        '26-reversal-replayed-writes-no-second-row',
        'reverseDoubleIfAwardReversed:1:task_scan',
        {
          points: [
            ...reversedAwardWithDouble(),
            doubleReversalRow(4, awardIdentity(1, 'task_scan'), 20),
          ],
        },
        reverse(),
      );
    });

    it('27 reversal with no award', async () => {
      await step(
        '27-reversal-with-no-award',
        'reverseDoubleIfAwardReversed:1:task_scan',
        { points: [doubleRow(1, awardIdentity(1, 'task_scan'), 20)] },
        reverse(),
      );
    });

    it('28 reversal of a live award', async () => {
      await step(
        '28-reversal-of-a-live-award',
        'reverseDoubleIfAwardReversed:1:task_scan',
        {
          points: [
            awardRow(1, 1, 'task_scan', 0, 20, TODAY_AT('02:00')),
            doubleRow(2, awardIdentity(1, 'task_scan'), 20),
          ],
        },
        reverse(),
      );
    });

    it('29 reversal of an older epoch leaves the live double', async () => {
      await step(
        '29-reversal-of-an-older-epoch-leaves-the-live-double',
        'reverseDoubleIfAwardReversed:1:task_scan',
        {
          points: [
            awardRow(1, 1, 'task_scan', 0, 20, TODAY_AT('01:00')),
            awardReversalRow(2, 1, 'task_scan', 0, 20, TODAY_AT('01:30')),
            awardRow(3, 1, 'task_scan', 1, 20, TODAY_AT('02:00')),
            doubleRow(4, awardIdentity(1, 'task_scan'), 20),
          ],
        },
        reverse(),
      );
    });

    it('30 reversal of a reversed award with no double', async () => {
      await step(
        '30-reversal-of-a-reversed-award-with-no-double',
        'reverseDoubleIfAwardReversed:1:task_scan',
        { points: reversedAwardWithDouble().slice(0, 2) },
        reverse(),
      );
    });

    it('31 reversal skips a row of another action at the double key', async () => {
      await step(
        '31-reversal-skips-a-row-of-another-action-at-the-double-key',
        'reverseDoubleIfAwardReversed:1:task_scan',
        {
          points: [
            ...reversedAwardWithDouble().slice(0, 2),
            doubleRow(
              3,
              awardIdentity(1, 'task_scan'),
              20,
              'daily_checkin_boost',
            ),
          ],
        },
        reverse(),
      );
    });

    it('32 reversal refuses a key bound to another amount', async () => {
      await step(
        '32-reversal-refuses-a-key-bound-to-another-amount',
        'reverseDoubleIfAwardReversed:1:task_scan',
        {
          points: [
            ...reversedAwardWithDouble(),
            doubleReversalRow(4, awardIdentity(1, 'task_scan'), 5),
          ],
        },
        reverse(),
      );
    });

    it('33 reversal loses the insert and reads the winner', async () => {
      await step(
        '33-reversal-loses-the-insert-and-reads-the-winner',
        'reverseDoubleIfAwardReversed:1:task_scan:rival-wins',
        { points: reversedAwardWithDouble() },
        () => {
          // Another writer books the same reversal between the double read
          // and this upsert; the index refuses this one with its real error.
          jest.spyOn(pointModel, 'updateOne').mockImplementationOnce((() =>
            (async () => {
              const winner = doubleReversalRow(
                4,
                awardIdentity(1, 'task_scan'),
                20,
              );
              seededIds.add(String(winner._id));
              await rows(POINTS).insertOne(winner);
              throw duplicateError;
            })()) as never);
          return reverse()();
        },
      );
    });

    it('34 reversal in a transaction commits with it', async () => {
      await step(
        '34-reversal-in-a-transaction-commits-with-it',
        'reverseQuestTaskAdDouble:1:task_scan:session',
        { points: reversedAwardWithDouble() },
        () =>
          inTransaction((session) =>
            reverseQuestTaskAdDouble({
              ledger: new MongoAdDoubleLedgerAdapter(pointModel as never),
              awardIdentity: awardIdentity(1, 'task_scan'),
              tx: mongoTokenFor(session),
            }),
          ),
      );
    });

    it('35 reversal in a transaction rolls back with it', async () => {
      await step(
        '35-reversal-in-a-transaction-rolls-back-with-it',
        'reverseQuestTaskAdDouble:1:task_scan:session:caller-fails',
        { points: reversedAwardWithDouble() },
        () =>
          inTransaction(async (session) => {
            await reverseQuestTaskAdDouble({
              ledger: new MongoAdDoubleLedgerAdapter(pointModel as never),
              awardIdentity: awardIdentity(1, 'task_scan'),
              tx: mongoTokenFor(session),
            });
            throw new Error('the caller failed after the reversal');
          }),
      );
    });

    it('36 reversal in a transaction rethrows a duplicate', async () => {
      await step(
        '36-reversal-in-a-transaction-rethrows-a-duplicate',
        'reverseQuestTaskAdDouble:1:task_scan:session:duplicate',
        { points: reversedAwardWithDouble() },
        () => {
          jest
            .spyOn(pointModel, 'updateOne')
            .mockImplementationOnce((() =>
              Promise.reject(duplicateError)) as never);
          return inTransaction((session) =>
            reverseQuestTaskAdDouble({
              ledger: new MongoAdDoubleLedgerAdapter(pointModel as never),
              awardIdentity: awardIdentity(1, 'task_scan'),
              tx: mongoTokenFor(session),
            }),
          );
        },
      );
    });

    it('two reversals at once write one row, and one of them reports it', async () => {
      for (let round = 0; round < 5; round += 1) {
        await seed({ points: reversedAwardWithDouble() });
        const answers = await Promise.all([reverse()(), reverse()()]);
        expect(answers.map((answer) => answer.reversed)).toEqual([true, true]);
        expect(answers.map((answer) => answer.points)).toEqual([20, 20]);
        expect(answers.filter((answer) => answer.created)).toHaveLength(1);
        const reversals = await rows(POINTS)
          .find({
            idempotency_key: `${doubleRewardLedgerKey(awardIdentity(1, 'task_scan'))}:compensation`,
          })
          .toArray();
        expect(reversals).toHaveLength(1);
        expect(reversals[0]).toMatchObject({
          user_id: MEMBER,
          conversion_id: 0,
          point: 20,
          type: 'remove',
          action: 'quest_task_ad_double',
        });
      }
    });
  },
);

describe('the spec helpers (no MongoDB needed)', () => {
  const asked: Moment = { kind: 'asked' };
  const sent = (requestId: number): Moment => ({ kind: 'sent', requestId });
  const answered = (requestId: number): Moment => ({
    kind: 'answered',
    requestId,
  });

  describe('dropAndClose', () => {
    it('closes the connection when the drop fails, and reports the drop', async () => {
      const close = jest.fn(() => Promise.resolve());
      const dropError = new Error('drop failed');
      await expect(
        dropAndClose({
          dropDatabase: () => Promise.reject(dropError),
          close,
        }),
      ).rejects.toBe(dropError);
      expect(close).toHaveBeenCalledTimes(1);
    });

    it('drops, then closes, when nothing fails', async () => {
      const order: string[] = [];
      await dropAndClose({
        dropDatabase: async () => {
          order.push('drop');
        },
        close: async () => {
          order.push('close');
        },
      });
      expect(order).toEqual(['drop', 'close']);
    });
  });

  describe('runTeardown', () => {
    it('runs a later task after an earlier one rejects, and reports the error', async () => {
      const later = jest.fn();
      const failure = new Error('rival.close failed');
      await expect(
        runTeardown([() => Promise.reject(failure), later]),
      ).rejects.toBe(failure);
      expect(later).toHaveBeenCalledTimes(1);
    });

    it('reports every failure when several tasks fail', async () => {
      const first = new Error('first');
      const second = new Error('second');
      const error = await runTeardown([
        () => Promise.reject(first),
        () => {
          throw second;
        },
      ]).catch((caught: unknown) => caught);
      expect(error).toBeInstanceOf(AggregateError);
      expect((error as AggregateError).errors).toEqual([first, second]);
    });

    it('resolves when every task resolves', async () => {
      await expect(
        runTeardown([() => undefined, () => Promise.resolve()]),
      ).resolves.toBeUndefined();
    });
  });

  describe('wireJson', () => {
    const { Int32, Double, Long } = mongoose.mongo;

    it('tells a BSON Int32 from a Double and a Long of the same value', () => {
      const encoded = [new Int32(20), new Double(20), Long.fromNumber(20)].map(
        (point) => JSON.stringify(wireJson({ $set: { point } })),
      );
      expect(new Set(encoded).size).toBe(3);
    });

    it('writes the integer a driver sends for a JavaScript 20 as an Int32', () => {
      expect(wireJson({ point: 20 })).toEqual({ point: { $numberInt: '20' } });
    });
  });

  describe('notStartedTogether', () => {
    it('accepts a group whose reads all asked before the first answer', () => {
      // One read, then three at once.
      expect(
        notStartedTogether(
          [
            asked,
            sent(1),
            answered(1),
            asked,
            asked,
            sent(2),
            asked,
            sent(3),
            sent(4),
            answered(3),
            answered(2),
            answered(4),
          ],
          [1, 3],
        ),
      ).toBeUndefined();
    });

    it('refuses three reads awaited one after another', () => {
      expect(
        notStartedTogether(
          [
            asked,
            sent(1),
            answered(1),
            asked,
            sent(2),
            answered(2),
            asked,
            sent(3),
            answered(3),
            asked,
            sent(4),
            answered(4),
          ],
          [1, 3],
        ),
      ).toMatch(/group of 3 read\(s\) asked for 1 connection\(s\)/);
    });

    it('refuses a group whose last read asked after the first answer', () => {
      expect(
        notStartedTogether(
          [
            asked,
            sent(1),
            asked,
            sent(2),
            answered(1),
            asked,
            sent(3),
            answered(2),
            answered(3),
          ],
          [3],
        ),
      ).toMatch(/group of 3 read\(s\) asked for 2 connection\(s\)/);
    });
  });
});
