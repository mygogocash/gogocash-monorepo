jest.mock('src/auth/firebase-admin.provider', () => ({
  getAdminAuth: jest.fn(),
}));

import { MODULE_METADATA } from '@nestjs/common/constants';
import { getModelToken } from '@nestjs/mongoose';
import mongoose, { Types, type Connection, type Model } from 'mongoose';

import { NotificationService } from 'src/notification/notification.service';
import {
  ReferralProgramme,
  ReferralProgrammeSchema,
} from 'src/point/schemas/referral-programme.schema';
import {
  checkEveryStepReplayed,
  jestRunFilter,
} from 'src/test-support/recorded-boot';
import type { EffectSource } from 'src/test-support/recorded-response';
import {
  recordedServiceCalls,
  summarizeMongoCommand,
} from 'src/test-support/recorded-service-call';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { createFailingView } from 'src/test-support/mongo-port-contract';

import {
  REFERRAL_BONUS_SWITCH_PROVIDER,
  REFERRAL_FRIEND_JOINED_NOTIFY,
  REFERRAL_WINDOW_DAYS_PROVIDER,
  type ReferralFriendJoinedNotifyHook,
} from './account-registration.service';
import { MongoQuestReferralProgrammeAdapter } from './quest-referral-programme.mongo.adapter';
import { QuestReferralProgrammePort } from './quest-referral-programme.port';
import { QuestTaskEngineModule } from './quest-task-engine.module';
import { REFERRAL_V2_START_LINE_PROVIDER } from './referral-v2';

/**
 * #6403 Part 9d, PR A: the commands and answers of the four programme reads
 * in `QuestTaskEngineModule`'s provider factories, recorded on main's code
 * before the reads move behind the data-access layer (PR B).
 *
 * Each factory reads the programme singleton with
 * `programmeModel.findOne().lean()`: no filter, no projection, no sort, no
 * explicit session. What each one does with the row it gets:
 * - `REFERRAL_FRIEND_JOINED_NOTIFY` (C1): the friend-joined message hook,
 *   which reads the programme only for a friend stamped eligible, and
 *   promises a cash share only when the resolved hold is `false`. A failed
 *   read is caught by the hook and the message that promises nothing goes.
 * - `REFERRAL_WINDOW_DAYS_PROVIDER` (C2): the resolved purchase window.
 * - `REFERRAL_BONUS_SWITCH_PROVIDER` (C3): the resolved bonus switch.
 * - `REFERRAL_V2_START_LINE_PROVIDER` (C4): the stored start line through
 *   `readStoredDate`.
 *
 * The providers are taken from the module's own provider list by token, and
 * each `inject` entry is resolved from one map: the `ReferralProgramme` model
 * token to the real model on this connection, and `NotificationService` to a
 * stub that records each `dispatch` input. PR B adds one entry to the map
 * (its port token) and changes nothing else in this file.
 *
 * Every step is seeded through the raw collection, so Mongoose casts no
 * fixture. Wrong stored types are recorded as main answers them; the lean
 * read keeps each stored type for the resolver to judge. Two stored rows pin
 * the row main's unsorted read returns: the second row stored has the lower
 * `_id` and differs in all four fields. A refused store is a view whose
 * pipeline divides by zero, over a seeded backing collection.
 *
 * Commands on `referralprogrammes` keep the filter, the projection, the limit
 * and the sort; `lsid` and `$db` are not recorded. The `rows` effect shows no
 * collection changed (for a refused store, the backing collection is read
 * instead of the view). The harness's own row snapshot carries a comment and
 * is left out of the command log.
 */

const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

const COLLECTION = 'referralprogrammes';
const BASE = `${COLLECTION}_base`;
const RECORDINGS = `${__dirname}/../test-support/recorded/quest-referral-programme-p9d`;

/** The comment the row snapshot sends, so the command log can leave it out. */
const ROW_SNAPSHOT = 'p9d-row-snapshot';

const LINE = new Date('2026-10-01T03:00:00.000Z');
const OTHER_LINE = new Date('2026-11-15T09:30:00.000Z');

function oid(n: number): Types.ObjectId {
  return new Types.ObjectId(n.toString(16).padStart(24, '0'));
}

const PROGRAMME = oid(1);
const INVITER = oid(10);

type Which = 'C1' | 'C2' | 'C3' | 'C4';

const TOKENS: Record<Which, symbol> = {
  C1: REFERRAL_FRIEND_JOINED_NOTIFY,
  C2: REFERRAL_WINDOW_DAYS_PROVIDER,
  C3: REFERRAL_BONUS_SWITCH_PROVIDER,
  C4: REFERRAL_V2_START_LINE_PROVIDER,
};

type Call = { which: Which; friendBonusEligible?: boolean | null };

/** All four, in the order the module declares them, C1 for an eligible friend. */
const ALL_FOUR: readonly Call[] = [
  { which: 'C1', friendBonusEligible: true },
  { which: 'C2' },
  { which: 'C3' },
  { which: 'C4' },
];

type FactoryProvider = {
  provide?: unknown;
  useFactory?: (...deps: unknown[]) => unknown;
  inject?: unknown[];
};

function moduleProvider(token: symbol): FactoryProvider {
  const found = (
    Reflect.getMetadata(
      MODULE_METADATA.PROVIDERS,
      QuestTaskEngineModule,
    ) as FactoryProvider[]
  ).find((entry) => entry?.provide === token);
  if (!found?.useFactory) {
    throw new Error(
      `QuestTaskEngineModule has no factory for ${String(token)}`,
    );
  }
  return found;
}

function plain(value: unknown): unknown {
  if (value instanceof Date) return { $date: value.toISOString() };
  if (Array.isArray(value)) return value.map(plain);
  if (value && typeof value === 'object') {
    const bson = value as {
      _bsontype?: string;
      toHexString?: () => string;
    };
    if (
      bson._bsontype === 'ObjectId' &&
      typeof bson.toHexString === 'function'
    ) {
      return { $oid: bson.toHexString() };
    }
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      out[key] = plain((value as Record<string, unknown>)[key]);
    }
    return out;
  }
  return value;
}

/** An answer with its runtime type, so a text `"30"` never reads as `30`. */
function answer(value: unknown): Record<string, unknown> {
  const type =
    value === null ? 'null' : value instanceof Date ? 'date' : typeof value;
  return { type, value: plain(value) };
}

function thrown(error: unknown, database: string): Record<string, unknown> {
  const row = error as {
    name?: string;
    code?: number;
    codeName?: string;
    message?: string;
  };
  return {
    name: row.name ?? 'Error',
    code: typeof row.code === 'number' ? row.code : null,
    codeName: typeof row.codeName === 'string' ? row.codeName : null,
    message: String(row.message ?? error)
      .split(database)
      .join('<db>'),
  };
}

function callLabel(call: Call): string {
  const token = TOKENS[call.which].description ?? call.which;
  return call.which === 'C1'
    ? `${token}(friendBonusEligible=${String(call.friendBonusEligible)})`
    : `${token}()`;
}

describeLocalMongo(
  'quest-task-engine module programme reads recorded before the data-access move (#6403 Part 9d, PR A)',
  () => {
    jest.setTimeout(120_000);
    const database = `quest_referral_programme_p9d_${process.pid}_${Date.now()}`;
    let connection: Connection;
    let programmes: Model<ReferralProgramme>;
    const dispatched: unknown[] = [];

    const notifications = {
      dispatch: async (input: unknown) => {
        dispatched.push(input);
        return 'stub-dispatch-result';
      },
    };

    const recorded = recordedServiceCalls(RECORDINGS, {
      effects: {
        commands: commandLog(() => connection),
        rows: rowChanges(() => connection),
      },
    });

    /**
     * Each `inject` entry of a provider, resolved from this one map. PR B
     * adds its port token here and nothing else.
     */
    function dependencies(): Map<unknown, unknown> {
      return new Map<unknown, unknown>([
        [getModelToken(ReferralProgramme.name), programmes],
        [NotificationService, notifications],
        [
          QuestReferralProgrammePort,
          new MongoQuestReferralProgrammeAdapter(programmes),
        ],
      ]);
    }

    function build(which: Which): unknown {
      const provider = moduleProvider(TOKENS[which]);
      const map = dependencies();
      const deps = (provider.inject ?? []).map((token) => {
        if (!map.has(token)) {
          throw new Error(
            `${String(TOKENS[which].description)} injects ${String(
              (token as { name?: string })?.name ?? token,
            )}, which this spec does not resolve`,
          );
        }
        return map.get(token);
      });
      return provider.useFactory!(...deps);
    }

    /**
     * Calls one provider. Each provider is built once per step and the same
     * function answers every call of that step, so a cache kept inside the
     * factory's closure would show as a missing second read.
     */
    async function invoke(
      call: Call,
      built: Map<Which, unknown>,
    ): Promise<Record<string, unknown>> {
      const label = callLabel(call);
      const sentBefore = dispatched.length;
      try {
        if (!built.has(call.which)) built.set(call.which, build(call.which));
        if (call.which === 'C1') {
          const hook = built.get('C1') as ReferralFriendJoinedNotifyHook;
          const returned = await hook({
            userId: INVITER.toHexString(),
            idempotencyKey: 'friend-joined:000000000000000000000014',
            friendBonusEligible: call.friendBonusEligible ?? null,
          });
          return {
            call: label,
            ok: plain(returned),
            dispatched: plain(dispatched.slice(sentBefore)),
          };
        }
        const read = built.get(call.which) as () => Promise<unknown>;
        return { call: label, ok: answer(await read()) };
      } catch (error) {
        return { call: label, threw: thrown(error, database) };
      }
    }

    beforeAll(async () => {
      connection = await mongoose
        .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
          autoIndex: false,
          autoCreate: false,
          monitorCommands: true,
        })
        .asPromise();
      programmes = connection.model(
        ReferralProgramme.name,
        ReferralProgrammeSchema,
      );
      await programmes.createCollection();
      await programmes.createIndexes();
    });

    afterAll(async () => {
      checkEveryStepReplayed(
        recorded.unreplayed(),
        RECORDINGS,
        jestRunFilter(),
      );
      if (connection) {
        await connection.dropDatabase();
        await connection.close();
      }
    });

    async function resetStore(): Promise<void> {
      const db = connection.db!;
      const listed = await db.listCollections({ name: COLLECTION }).toArray();
      const wasView = listed[0]?.type === 'view';
      if (wasView) await db.dropCollection(COLLECTION);
      if (
        (await db.listCollections({ name: COLLECTION }).toArray()).length === 0
      ) {
        await db.createCollection(COLLECTION);
        // A refusal step turns the collection into a failing view. Put the
        // singleton index back, so a later step runs on the store beforeAll
        // built.
        await programmes.createIndexes();
      }
      await db.collection(COLLECTION).deleteMany({});
      if ((await db.listCollections({ name: BASE }).toArray()).length) {
        await db.dropCollection(BASE);
      }
    }

    /** Store raw rows, so Mongoose casts nothing and fills no default. */
    async function store(...rows: Record<string, unknown>[]): Promise<void> {
      await connection.db!.collection(COLLECTION).insertMany(rows);
    }

    /** Replace the collection with a view whose every read fails. */
    async function refuseReads(): Promise<void> {
      const db = connection.db!;
      await db.collection(BASE).insertOne({
        _id: oid(9999),
        singleton_key: 'referral-programme',
        friend_purchase_window_days: 30,
        referral_bonus_enabled: true,
        referral_bonus_paused: false,
        referral_v2_started_at: LINE,
      });
      await db.dropCollection(COLLECTION);
      await createFailingView(connection, BASE, COLLECTION);
    }

    function step(
      name: string,
      seedNote: string,
      calls: readonly Call[],
      seed?: () => Promise<void>,
    ) {
      return recorded(
        name,
        {
          method: 'QuestTaskEngineModule provider factories',
          store: seedNote,
          calls: calls.map(callLabel),
        },
        async () => {
          const out: unknown[] = [];
          const built = new Map<Which, unknown>();
          // One at a time, in order, so the command log follows the calls.
          for (const call of calls) out.push(await invoke(call, built));
          return out;
        },
        async () => {
          await resetStore();
          dispatched.length = 0;
          if (seed) await seed();
        },
      );
    }

    /** A programme row holding all four fields, as an operator saved them. */
    function storedRow(
      extra: Record<string, unknown> = {},
    ): Record<string, unknown> {
      return {
        _id: PROGRAMME,
        singleton_key: 'referral-programme',
        inviter_reward_percent: 20,
        friend_purchase_window_days: 30,
        referral_bonus_enabled: true,
        referral_bonus_paused: false,
        referral_v2_started_at: LINE,
        ...extra,
      };
    }

    it('01-an-empty-collection-answers-the-defaults', () =>
      step('01-an-empty-collection-answers-the-defaults', 'empty', ALL_FOUR));

    it('02-a-stored-record-answers-as-stored', () =>
      step(
        '02-a-stored-record-answers-as-stored',
        'one row: window 30, switch on, hold off, start line 2026-10-01',
        ALL_FOUR,
        () => store(storedRow()),
      ));

    it('03-a-programme-on-hold-promises-nothing', () =>
      step(
        '03-a-programme-on-hold-promises-nothing',
        'one row: window 45, switch on, hold on, start line 2026-11-15',
        ALL_FOUR,
        () =>
          store(
            storedRow({
              friend_purchase_window_days: 45,
              referral_bonus_paused: true,
              referral_v2_started_at: OTHER_LINE,
            }),
          ),
      ));

    it('04-a-half-filled-record-gets-no-schema-default', () =>
      step(
        '04-a-half-filled-record-gets-no-schema-default',
        'one row with only singleton_key and inviter_reward_percent',
        ALL_FOUR,
        () =>
          store({
            _id: PROGRAMME,
            singleton_key: 'referral-programme',
            inviter_reward_percent: 20,
          }),
      ));

    it('05-a-window-stored-as-text-falls-back', () =>
      step(
        '05-a-window-stored-as-text-falls-back',
        'one row: window stored as the text "30"',
        ALL_FOUR,
        () => store(storedRow({ friend_purchase_window_days: '30' })),
      ));

    it('06-a-window-stored-as-zero-falls-back', () =>
      step(
        '06-a-window-stored-as-zero-falls-back',
        'one row: window stored as 0',
        ALL_FOUR,
        () => store(storedRow({ friend_purchase_window_days: 0 })),
      ));

    it('07-a-window-stored-as-a-fraction-falls-back', () =>
      step(
        '07-a-window-stored-as-a-fraction-falls-back',
        'one row: window stored as 2.5',
        ALL_FOUR,
        () => store(storedRow({ friend_purchase_window_days: 2.5 })),
      ));

    it('08-a-switch-stored-as-text-stays-off', () =>
      step(
        '08-a-switch-stored-as-text-stays-off',
        'one row: switch stored as the text "true"',
        ALL_FOUR,
        () => store(storedRow({ referral_bonus_enabled: 'true' })),
      ));

    it('09-a-hold-stored-as-text-is-not-a-hold', () =>
      step(
        '09-a-hold-stored-as-text-is-not-a-hold',
        'one row: hold stored as the text "true"',
        ALL_FOUR,
        () => store(storedRow({ referral_bonus_paused: 'true' })),
      ));

    it('10-a-start-line-stored-as-iso-text-reads-as-a-date', () =>
      step(
        '10-a-start-line-stored-as-iso-text-reads-as-a-date',
        'one row: start line stored as the text "2026-10-01T03:00:00.000Z"',
        ALL_FOUR,
        () => store(storedRow({ referral_v2_started_at: LINE.toISOString() })),
      ));

    it('11-a-start-line-stored-as-a-number-reads-as-a-date', () =>
      step(
        '11-a-start-line-stored-as-a-number-reads-as-a-date',
        'one row: start line stored as the number of milliseconds',
        ALL_FOUR,
        () => store(storedRow({ referral_v2_started_at: LINE.getTime() })),
      ));

    it('12-a-start-line-stored-as-unreadable-text-is-no-line', () =>
      step(
        '12-a-start-line-stored-as-unreadable-text-is-no-line',
        'one row: start line stored as the text "not a date"',
        ALL_FOUR,
        () => store(storedRow({ referral_v2_started_at: 'not a date' })),
      ));

    it('13-a-start-line-stored-as-an-object-is-no-line', () =>
      step(
        '13-a-start-line-stored-as-an-object-is-no-line',
        'one row: start line stored as an object holding a date',
        ALL_FOUR,
        () => store(storedRow({ referral_v2_started_at: { at: LINE } })),
      ));

    it('14-two-stored-rows-the-unsorted-read-takes-the-first-stored', () =>
      step(
        '14-two-stored-rows-the-unsorted-read-takes-the-first-stored',
        'two legacy rows without singleton_key; the second stored has the lower _id and differs in all four fields',
        ALL_FOUR,
        () =>
          store(
            {
              _id: oid(0x20),
              inviter_reward_percent: 20,
              friend_purchase_window_days: 30,
              referral_bonus_enabled: true,
              referral_bonus_paused: false,
              referral_v2_started_at: LINE,
            },
            {
              _id: oid(0x10),
              inviter_reward_percent: 15,
              friend_purchase_window_days: 60,
              referral_bonus_enabled: false,
              referral_bonus_paused: true,
              referral_v2_started_at: OTHER_LINE,
            },
          ),
      ));

    it('15-a-friend-stamped-not-eligible-reads-nothing', () =>
      step(
        '15-a-friend-stamped-not-eligible-reads-nothing',
        'one row: window 30, switch on, hold off, start line 2026-10-01',
        [{ which: 'C1', friendBonusEligible: false }],
        () => store(storedRow()),
      ));

    it('16-an-unstamped-friend-reads-nothing', () =>
      step(
        '16-an-unstamped-friend-reads-nothing',
        'one row: window 30, switch on, hold off, start line 2026-10-01',
        [{ which: 'C1', friendBonusEligible: null }],
        () => store(storedRow()),
      ));

    it('17-a-friend-stamped-eligible-reads-once', () =>
      step(
        '17-a-friend-stamped-eligible-reads-once',
        'one row: window 30, switch on, hold off, start line 2026-10-01',
        [{ which: 'C1', friendBonusEligible: true }],
        () => store(storedRow()),
      ));

    it('18-a-refused-store-sends-the-message-that-promises-nothing', () =>
      step(
        '18-a-refused-store-sends-the-message-that-promises-nothing',
        'the collection is a view that refuses every read',
        [{ which: 'C1', friendBonusEligible: true }],
        refuseReads,
      ));

    it('19-a-refused-store-rejects-the-window', () =>
      step(
        '19-a-refused-store-rejects-the-window',
        'the collection is a view that refuses every read',
        [{ which: 'C2' }],
        refuseReads,
      ));

    it('20-a-refused-store-rejects-the-switch', () =>
      step(
        '20-a-refused-store-rejects-the-switch',
        'the collection is a view that refuses every read',
        [{ which: 'C3' }],
        refuseReads,
      ));

    it('21-a-refused-store-rejects-the-start-line', () =>
      step(
        '21-a-refused-store-rejects-the-start-line',
        'the collection is a view that refuses every read',
        [{ which: 'C4' }],
        refuseReads,
      ));

    it('22-each-provider-called-twice-reads-twice', () =>
      step(
        '22-each-provider-called-twice-reads-twice',
        'one row: window 30, switch on, hold off, start line 2026-10-01',
        ALL_FOUR.flatMap((call) => [call, call]),
        () => store(storedRow()),
      ));
  },
);

/**
 * Commands against `referralprogrammes`, in the order the driver started
 * them. Only the row snapshot of `rowChanges`, which carries the
 * `ROW_SNAPSHOT` comment, is left out.
 */
function commandLog(connection: () => Connection): EffectSource {
  const seen: unknown[] = [];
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
        if (event.command.comment === ROW_SNAPSHOT) return;
        for (const row of summarizeMongoCommand(
          event.commandName,
          event.command,
        )) {
          const summary = row as Record<string, unknown>;
          if (summary.collection !== COLLECTION) continue;
          seen.push(summary);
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

/**
 * Whether the stored rows changed during the step; the reads change none.
 * When a refusal step has made the collection a failing view, the seeded
 * backing collection is read instead, so the snapshot never queries the view.
 */
function rowChanges(connection: () => Connection): EffectSource {
  let before = '';
  const read = async (): Promise<string> => {
    const db = connection().db!;
    const info = await db.listCollections({ name: COLLECTION }).toArray();
    const source = info[0]?.type === 'view' ? BASE : COLLECTION;
    const listed = await db
      .collection(source)
      .find({}, { comment: ROW_SNAPSHOT })
      .sort({ _id: 1 })
      .toArray();
    return JSON.stringify(listed.map((row) => plain(row)));
  };
  return {
    begin: async () => {
      before = await read();
    },
    end: async () => {
      const after = await read();
      return before === after ? {} : { [COLLECTION]: JSON.parse(after) };
    },
  };
}
