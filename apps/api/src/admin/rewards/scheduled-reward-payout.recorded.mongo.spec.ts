import path from 'node:path';

import mongoose, { type Connection, type Model } from 'mongoose';

import { everyLogEffect } from 'src/offer/testing/every-log-effect';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import type { EffectSource } from 'src/test-support/recorded-response';
import { recordedServiceCalls } from 'src/test-support/recorded-service-call';
import { User, UserSchema } from 'src/user/schemas/user.schema';
import {
  PAYOUT_RECORDS_COLLECTION,
  PAYOUT_RECORD_INDEXES,
} from 'src/withdraw/payout-record';
import {
  Conversion,
  ConversionSchema,
  REWARD_CONVERSION_IDEMPOTENCY_INDEX,
} from 'src/withdraw/schemas/conversion.schema';

import { MongoAdminActivityAdapter } from '../activity/admin-activity.mongo.adapter';
import { AdminActivityService } from '../activity/admin-activity.service';
import {
  AdminActivityEvent,
  AdminActivityEventSchema,
} from '../activity/schemas/admin-activity-event.schema';
import { pinObjectIds } from '../brand-grouping/testing/recorded-effects';
import { rejectAtExec } from '../gogopass/testing/recorded-reads';
import {
  STEP_CLOCK,
  beforeExec,
  fixedId,
  replaceRows,
} from '../money-operations/testing/recording-effects';
import {
  WalletAdjustment,
  WalletAdjustmentSchema,
} from '../wallets/schemas/wallet-adjustment.schema';
import { ScheduledRewardPayoutService } from './scheduled-reward-payout.service';
import { MongoScheduledRewardPayoutAdapter } from './scheduled-reward-payout.mongo.adapter';
import {
  RewardKeyRefusal,
  RewardKeyRefusalSchema,
  RewardKeyRelease,
  RewardKeyReleaseSchema,
  ensureRewardKeyIndexes,
} from './schemas/reward-key.schema';
import {
  ScheduledReward,
  ScheduledRewardSchema,
  ensureScheduledRewardIndexes,
} from './schemas/scheduled-reward.schema';
import {
  ADMIN,
  REFUSALS,
  RELEASES,
  USERS,
  adjustment,
  listEffectHash,
  member,
  payout,
} from './testing/recorded-reward-rows';

/**
 * #6405 Part 17a, PR A: the scheduled reward payout tick recorded on main
 * before PR B moves its eight calls behind `ScheduledRewardPort` and its two
 * transactions onto `TransactionPort`. `rewards.recorded.mongo.spec.ts`
 * (#6405 Part 14) records the six reward routes and leaves this worker out:
 * it is a cron with no route. Each step calls
 * `ScheduledRewardPayoutService.payDue(RECORDED_NOW)` once, the tick
 * `ScheduledRewardPayoutCron.run()` calls (`run()` adds only the legacy-cron
 * switch and an in-process guard, and sends no command), and keeps the call,
 * the counts it answered, every driver command on the folder's collections
 * and on `payout_records` (with every commit and abort), every row change of
 * those collections, and every log line.
 *
 * WHICH CALLS. Together the steps reach all eight call sites of
 * `scheduled-reward-payout.service.ts` on main: the claim (`findOneAndUpdate`
 * on `scheduled_rewards`), the two key reads of `keyHeldElsewhere` (one on
 * `walletadjustments`, one on `conversions`), the conversion read inside the
 * credit's transaction (`refuseConversionKey`), `scheduled -> paid` inside
 * that transaction (`markPaid`), the read and the lease give-back after a
 * credit that threw (`afterFailedCredit`), and the close-out's
 * `findOneAndUpdate` in its own transaction (`closeOut`). The member lock,
 * the replay read, the reward record and the activity row the credit writes
 * are `commitWalletAdjustmentWithOutcome`'s (Part 13), recorded here as the
 * tick sends them.
 *
 * THE WIRE TEXT. A command is kept whole as the driver sends it, as
 * canonical Extended JSON after a BSON round trip with `promoteValues:
 * false`, so an Int32, a Double and a Long stay apart. Each command is kept
 * as one JSON text: a replay compares objects without their key order, so a
 * text is what makes the key order of a filter, an update and a sort (the
 * claim's `{ pay_at: 1, _id: 1 }`) part of the comparison. Only what the
 * driver sets per run is left out (`lsid`, `txnNumber`, `$db`,
 * `$clusterTime`, `$readPreference`, and a read concern's
 * `afterClusterTime`). `autocommit: false` and
 * `startTransaction` stay, so whether a command ran in a transaction, and
 * which command opened it, is part of the recording. The tick sends one
 * command at a time, so the commands keep the order they were sent in.
 *
 * THE CLOCK. `payDue` reads `now` moved on by the real time the tick has run
 * (`clock()`: `now` plus `Date.now()` minus the tick's start). Jest fakes
 * Date alone (every timer is in `doNotFake`, so the driver's timers run):
 * `Date.now()` stays at RECORDED_NOW, `clock()` adds nothing, and the
 * `updatedAt`, `createdAt`, `occurred_at` and `settled_at` the tick stamps
 * are fixed. A spy on `Date.now` alone would leave `new Date()` (the schemas'
 * timestamps, the activity row) on the real clock.
 *
 * THE IDS AND THE LEASE TOKENS. Every id this process mints (the reward
 * record's id the tick picks, the activity row's id) is pinned per step
 * (`pinObjectIds`), so a step's ids do not depend on the steps before it.
 * The id the server gives an upserted payout record is written
 * `<server-minted id>`. Each lease token the claim mints (`randomUUID`) is
 * written `<lease token N>`, numbered in the order the step first sent it,
 * in the commands and the rows alike: a filter that names another token
 * than the claim wrote shows a new number.
 *
 * THE INDEXES. The later payouts' index fence (`ensureScheduledRewardIndexes`,
 * once per model), the reward key stores' fences, the reward record's and
 * the reward conversions' unique indexes, and the payout records' origin
 * index are all built once before the first step, so no step records an
 * index build and no step's commands depend on the steps before it. With
 * the payout record dual write off (every step but 03) nothing reads that
 * index.
 *
 * THE RACE. Step 07's rival takes the payout over at the seam inside the
 * real call: right before `markPaid` runs, a write through a second
 * connection (which records no command) gives the payout another worker's
 * lease, once. Row changes are read through that second connection too, so
 * the harness's own reads are never in a step's commands. The two-worker
 * races stay in the contract specs (`scheduled-reward.mongo.spec.ts`, and
 * PR B's port contract).
 *
 * Skipped unless QA_LOCAL_MONGO_URI is a loopback replica set URI:
 * `npm run test:mongo -w gogocash-api -- src/admin/rewards/scheduled-reward-payout.recorded.mongo.spec.ts`.
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

const RECORDINGS_DIR = path.join(
  __dirname,
  '../../test-support/recorded/scheduled-reward-payout',
);

/** Untyped on purpose: tsc stays fast and the steps record plain values. */
type AnyModel = Model<any>;
type Row = Record<string, unknown>;

/** The tick's `now`: 12:00 on 15/11/2099 in Bangkok, the reward rows' clock. */
const RECORDED_NOW = STEP_CLOCK;
const MINUTE = 60_000;
const minutesFromNow = (minutes: number) =>
  new Date(RECORDED_NOW.getTime() + minutes * MINUTE);
/** Due two minutes before the tick: paid inside the 5 minutes, so not late. */
const DUE = minutesFromNow(-2);
const STORED = new Date('2099-11-01T00:00:00.000Z');

const SCHEDULE_SWITCH = 'REWARD_SCHEDULE_ENABLED';
const GRANT_SWITCH = 'REWARD_GRANT_WALLET_ADJUSTMENT_ENABLED';
const INDEX_READY = 'REWARD_CONVERSION_IDEMPOTENCY_INDEX_READY';
const DUAL_WRITE = 'PAYOUT_RECORD_DUAL_WRITE_ENABLED';
/** Every switch the tick reads, as each step runs unless it says otherwise. */
const SWITCHES: Record<string, string | undefined> = {
  [SCHEDULE_SWITCH]: '1',
  [GRANT_SWITCH]: '1',
  [INDEX_READY]: 'true',
  [DUAL_WRITE]: undefined,
};

/** The pseudo collection a commit or an abort is logged under. */
const TRANSACTION = '$transaction';

// --- rows ----------------------------------------------------------------

/** Rows only this file seeds: `6405`, group 0x1c, then a counter. */
const conversionId = (n: number) => fixedId(0x1c, n);

/**
 * Later payout `n` of member `owner`, due at `payAt`, whose stored hash is
 * the one its fields hash to (as `RewardListService.planRow` stored it), so
 * the tick's own check of it passes. `over` may change only the status, the
 * lease and the tries; step 12 changes the hash on purpose.
 */
function scheduledRow(
  n: number,
  owner: number,
  over: Row = {},
  payAt: Date = DUE,
): Row {
  const amountMinor = 12_000 + n;
  const reason = `Scheduled payout ${n}`;
  const reference = `REF-P${n}`;
  return {
    _id: payout(n),
    user_id: member(owner),
    idempotency_key: `payout-key-${n}`,
    idempotency_effect_hash: listEffectHash({
      amountMinor,
      currency: 'THB',
      reason,
      reward_kind: 'prize',
      reference,
      payAtMs: payAt.getTime(),
    }),
    reward_kind: 'prize',
    reason,
    reference,
    amount_minor: amountMinor,
    currency: 'THB',
    pay_at: payAt,
    status: 'scheduled',
    admin_id: ADMIN.A,
    admin_name: 'alice@example.invalid',
    attempts: 0,
    createdAt: STORED,
    updatedAt: STORED,
    ...over,
  };
}

/** A reward record of member `owner` under `key`, another effect than any payout here. */
function rewardRecord(n: number, owner: number, key: string): Row {
  return {
    _id: adjustment(100 + n),
    user_id: member(owner),
    type: 'credit',
    amount: 77.5,
    currency: 'THB',
    reason: `Earlier reward ${n}`,
    reward_kind: 'giveaway',
    admin_id: ADMIN.B,
    admin_name: 'bob',
    idempotency_key: key,
    idempotency_effect_hash: 'e'.repeat(64),
    createdAt: STORED,
    updatedAt: STORED,
  };
}

/** A reward conversion of member `owner` under `key`. */
function rewardConversion(n: number, owner: number, key: string): Row {
  return {
    _id: conversionId(n),
    conversion_id: 6_405_170 + n,
    user_id: member(owner),
    offer_name: 'reward_conversion_quest',
    conversion_status: 'approved',
    reward_idempotency_key: key,
    datetime_conversion: STORED,
  };
}

/**
 * The key reads match on the member AND the key, or on the key alone: every
 * step that reads them also holds these rows, which a dropped or crossed
 * predicate would find. Member 2's record under payout 101's key and member
 * 1's record under another key must both miss the member-and-key read; a
 * conversion under another key must miss the key read.
 */
const DECOY_RECORDS = (key: string): Row[] => [
  rewardRecord(1, 2, key),
  rewardRecord(2, 1, 'another-reward-key'),
];
const DECOY_CONVERSIONS: Row[] = [
  rewardConversion(1, 3, 'another-conversion-key'),
];

type Seed = {
  scheduled?: Row[];
  adjustments?: Row[];
  conversions?: Row[];
};

type Step = {
  name: string;
  seed: Seed;
  env?: Record<string, string | undefined>;
  /** Installs a seam or a failure for this step only; answers its spies. */
  around?: (models: Models) => jest.SpyInstance[];
};

type Models = {
  scheduled: AnyModel;
  users: AnyModel;
  adjustments: AnyModel;
  conversions: AnyModel;
  rival: () => Connection;
};

const P = payout;

const STEPS: Step[] = [
  {
    // A payout due after the tick, a cancelled payout already due and a due
    // payout another worker holds a live lease on: the claim takes none.
    name: '01-nothing-due-leaves-a-later-a-cancelled-and-a-held-payout',
    seed: {
      scheduled: [
        scheduledRow(101, 1, {}, minutesFromNow(1)),
        scheduledRow(102, 1, { status: 'cancelled' }),
        scheduledRow(103, 2, {
          lease_token: 'another-worker-lease',
          lease_expires_at: minutesFromNow(1),
          attempts: 1,
        }),
      ],
      adjustments: DECOY_RECORDS('payout-key-101'),
      conversions: DECOY_CONVERSIONS,
    },
  },
  {
    name: '02-due-payout-pays-through-the-reward-record',
    seed: {
      scheduled: [scheduledRow(101, 1)],
      adjustments: DECOY_RECORDS('payout-key-101'),
      conversions: DECOY_CONVERSIONS,
    },
  },
  {
    name: '03-due-payout-pays-and-writes-its-payout-record-with-the-dual-write-on',
    seed: {
      scheduled: [scheduledRow(101, 1)],
      adjustments: DECOY_RECORDS('payout-key-101'),
      conversions: DECOY_CONVERSIONS,
    },
    env: { [DUAL_WRITE]: '1' },
  },
  {
    name: '04-key-held-by-a-wallet-record-is-not-given',
    seed: {
      scheduled: [scheduledRow(101, 1)],
      adjustments: [
        ...DECOY_RECORDS('payout-key-101'),
        rewardRecord(3, 1, 'payout-key-101'),
      ],
      conversions: DECOY_CONVERSIONS,
    },
  },
  {
    // The conversion is member 3's: the conversion read is on the key alone.
    name: '05-key-held-by-a-reward-conversion-is-not-given',
    seed: {
      scheduled: [scheduledRow(101, 1)],
      adjustments: DECOY_RECORDS('payout-key-101'),
      conversions: [
        ...DECOY_CONVERSIONS,
        rewardConversion(2, 3, 'payout-key-101'),
      ],
    },
  },
  {
    // Member 4's wallet is frozen (recorded-reward-rows.ts): `markPaid` runs
    // in the credit's transaction, then the writer's refusal aborts it.
    name: '06-frozen-wallet-is-not-given-and-the-credit-rolls-back',
    seed: {
      scheduled: [scheduledRow(104, 4)],
      adjustments: DECOY_RECORDS('payout-key-104'),
      conversions: DECOY_CONVERSIONS,
    },
  },
  {
    // Right before `markPaid`, another worker takes the payout over. Its
    // write lands after the credit's transaction began, so `markPaid` meets
    // a write conflict and the transaction runs again; this time the payout
    // holds the rival's lease, `markPaid` matches nothing and the credit
    // rolls back.
    name: '07-payout-another-worker-takes-during-the-credit-is-skipped',
    seed: {
      scheduled: [scheduledRow(101, 1)],
      adjustments: DECOY_RECORDS('payout-key-101'),
      conversions: DECOY_CONVERSIONS,
    },
    around: ({ scheduled, rival }) => [
      // The claim is the model's first findOneAndUpdate, markPaid its second.
      beforeExec(scheduled, 'findOneAndUpdate', 2, () =>
        rival()
          .collection('scheduled_rewards')
          .updateOne(
            { _id: P(101) },
            {
              $set: {
                lease_token: 'rival-worker-lease',
                lease_expires_at: minutesFromNow(1),
              },
            },
          ),
      ),
    ],
  },
  {
    // A lease that ran out exactly at the tick is free again (`$lte`).
    name: '08-lease-that-ran-out-at-the-tick-is-taken-again-and-pays',
    seed: {
      scheduled: [
        scheduledRow(101, 1, {
          lease_token: 'dead-worker-lease',
          lease_expires_at: RECORDED_NOW,
          attempts: 1,
        }),
      ],
      adjustments: DECOY_RECORDS('payout-key-101'),
      conversions: DECOY_CONVERSIONS,
    },
  },
  {
    // The credit's replay read (the reward record model's second findOne,
    // after keyHeldElsewhere's) fails after the member lock: not a refusal,
    // so the tick reads the payout again and gives its lease back. The next
    // claim of the same tick skips it (`_id: { $nin: tried }`).
    name: '09-credit-that-throws-is-retried-at-the-next-tick',
    seed: {
      scheduled: [scheduledRow(101, 1)],
      adjustments: DECOY_RECORDS('payout-key-101'),
      conversions: DECOY_CONVERSIONS,
    },
    around: ({ adjustments }) => [rejectAtExec(adjustments, 'findOne', [2])],
  },
  {
    // Four tries ran before: this claim is the fifth and last.
    name: '10-credit-that-throws-on-its-last-try-fails',
    seed: {
      scheduled: [scheduledRow(101, 1, { attempts: 4 })],
      adjustments: DECOY_RECORDS('payout-key-101'),
      conversions: DECOY_CONVERSIONS,
    },
    around: ({ adjustments }) => [rejectAtExec(adjustments, 'findOne', [2])],
  },
  {
    // Five claims ran before (workers that died holding it): failed, no try.
    name: '11-payout-taken-past-its-tries-fails-without-a-try',
    seed: {
      scheduled: [scheduledRow(101, 1, { attempts: 5 })],
      adjustments: DECOY_RECORDS('payout-key-101'),
      conversions: DECOY_CONVERSIONS,
    },
  },
  {
    name: '12-stored-effect-that-no-longer-matches-its-key-fails',
    seed: {
      scheduled: [
        scheduledRow(101, 1, { idempotency_effect_hash: 'f'.repeat(64) }),
      ],
      adjustments: DECOY_RECORDS('payout-key-101'),
      conversions: DECOY_CONVERSIONS,
    },
  },
  {
    name: '13-schedule-switch-off-sends-no-command',
    seed: { scheduled: [scheduledRow(101, 1)] },
    env: { [SCHEDULE_SWITCH]: undefined },
  },
  {
    name: '14-conversion-index-not-attested-sends-no-command',
    seed: { scheduled: [scheduledRow(101, 1)] },
    env: { [INDEX_READY]: undefined },
  },
];

// --- recorded values -----------------------------------------------------

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/**
 * `value` with each lease token the claim minted written `<lease token N>`,
 * numbered by `labels` in the order first seen. Reset per step.
 */
function labelLeaseTokens(
  value: unknown,
  labels: Map<string, string>,
): unknown {
  if (typeof value === 'string' && UUID.test(value)) {
    let label = labels.get(value);
    if (!label) {
      label = `<lease token ${labels.size + 1}>`;
      labels.set(value, label);
    }
    return label;
  }
  if (Array.isArray(value)) {
    return value.map((inner) => labelLeaseTokens(inner, labels));
  }
  if (value && typeof value === 'object') {
    const out: Row = {};
    for (const [key, inner] of Object.entries(value as Row)) {
      out[key] = labelLeaseTokens(inner, labels);
    }
    return out;
  }
  return value;
}

/**
 * A document as canonical Extended JSON, read unpromoted, so a number keeps
 * its BSON type (`{ "$numberInt": "1" }` against `{ "$numberDouble": "1.0" }`).
 */
function canonical(document: Row): Row {
  return mongoose.mongo.BSON.EJSON.serialize(document, {
    relaxed: false,
  }) as Row;
}

/** A command body as the driver sends it: a BSON round trip, unpromoted. */
function wireJson(body: Row): Row {
  const { BSON } = mongoose.mongo;
  return canonical(
    BSON.deserialize(BSON.serialize(body, { ignoreUndefined: false }), {
      promoteValues: false,
    }) as Row,
  );
}

/** Set per run by the driver, never by the code under record. */
const RUN_FIELDS = new Set([
  'lsid',
  'txnNumber',
  '$db',
  '$clusterTime',
  '$readPreference',
]);

function withoutRunFields(command: Row): Row {
  const kept: Row = {};
  for (const [key, value] of Object.entries(command)) {
    if (RUN_FIELDS.has(key)) continue;
    if (key === 'readConcern' && value && typeof value === 'object') {
      const { afterClusterTime: _run, ...concern } = value as Row;
      if (Object.keys(concern).length > 0) kept[key] = concern;
      continue;
    }
    kept[key] = value;
  }
  return kept;
}

type CommandEvent = { commandName: string; command: Row };

/**
 * The commands a step sent to `collections()`, whole and in the order sent,
 * plus every `commitTransaction` and `abortTransaction`. Each body is one
 * JSON text, its lease tokens labelled first, so its key order is compared.
 */
function commandLog(
  connection: () => Connection,
  collections: () => ReadonlySet<string>,
  labels: Map<string, string>,
): EffectSource {
  let sent: Row[] = [];
  let listener: ((event: CommandEvent) => void) | undefined;
  const client = () => connection().getClient();
  const detach = () => {
    if (listener) client().off('commandStarted', listener);
    listener = undefined;
  };
  return {
    begin() {
      detach();
      sent = [];
      const names = collections();
      listener = ({ commandName, command }) => {
        const transaction =
          commandName === 'commitTransaction' ||
          commandName === 'abortTransaction';
        const target = transaction ? TRANSACTION : command[commandName];
        if (typeof target !== 'string') return;
        if (!transaction && !names.has(target)) return;
        sent.push({
          collection: target,
          command: wireJson(withoutRunFields(command)),
        });
      };
      client().on('commandStarted', listener);
    },
    end() {
      detach();
      return sent.splice(0).map((entry) => {
        const labelled = labelLeaseTokens(entry, labels) as Row;
        return {
          collection: labelled.collection,
          command: JSON.stringify(labelled.command),
        };
      });
    },
  };
}

/** Keys in sorted order, so a stored document's field order never shows. */
function sortedKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortedKeys);
  if (value && typeof value === 'object') {
    const out: Row = {};
    for (const key of Object.keys(value as Row).sort()) {
      out[key] = sortedKeys((value as Row)[key]);
    }
    return out;
  }
  return value;
}

/** Ids this file seeds start `6405`; ids this process mints carry the pinned part. */
function mintedHere(hex: string): boolean {
  return hex.startsWith('6405') || hex.slice(8, 18) === '0305060402';
}

/**
 * The rows each of `collections()` gained, changed or lost during one step,
 * by `_id`, read unpromoted through `side` (a connection that records no
 * command). A collection with no change is left out of the answer.
 */
function rowChanges(
  side: () => Connection,
  collections: () => readonly string[],
  labels: Map<string, string>,
): EffectSource {
  let before = new Map<string, Map<string, string>>();
  const read = async () => {
    const all = new Map<string, Map<string, Row>>();
    for (const name of collections()) {
      const docs = await side()
        .collection(name)
        .find({}, { promoteValues: false })
        .sort({ _id: 1 })
        .toArray();
      all.set(
        name,
        new Map(
          docs.map((doc) => [
            String(doc._id),
            sortedKeys(canonical(doc as Row)) as Row,
          ]),
        ),
      );
    }
    return all;
  };
  return {
    async begin() {
      before = new Map();
      for (const [name, rows] of await read()) {
        before.set(
          name,
          new Map(
            [...rows].map(([id, row]) => [id, JSON.stringify(row)] as const),
          ),
        );
      }
    },
    async end() {
      const out: Row = {};
      for (const [name, rows] of await read()) {
        const was = before.get(name) ?? new Map<string, string>();
        const changes: Row[] = [];
        for (const [id, row] of rows) {
          const text = JSON.stringify(row);
          if (!was.has(id)) {
            changes.push({
              op: 'inserted',
              row: mintedHere(id) ? row : { ...row, _id: '<server-minted id>' },
            });
          } else if (was.get(id) !== text) {
            changes.push({ op: 'updated', row });
          }
        }
        for (const [id, text] of was) {
          if (!rows.has(id)) {
            changes.push({ op: 'deleted', row: JSON.parse(text) });
          }
        }
        if (changes.length > 0) out[name] = changes;
      }
      return labelLeaseTokens(out, labels);
    },
  };
}

describeLocalMongo(
  '#6405 Part 17a PR A: the scheduled reward payout tick, recorded at service level',
  () => {
    jest.setTimeout(120_000);
    let connection: Connection;
    /** A second client: seeds, the rival and row reads that record no command. */
    let side: Connection;
    let database = '';
    let models: Models;
    let service: ScheduledRewardPayoutService;
    let collections: string[] = [];
    const saved = new Map<string, string | undefined>();
    /** Lease token labels, shared by the commands and the rows of one step. */
    const labels = new Map<string, string>();

    const replay = recordedServiceCalls(RECORDINGS_DIR, {
      effects: {
        commands: commandLog(
          () => connection,
          () => new Set(collections),
          labels,
        ),
        rows: rowChanges(
          () => side,
          () => collections,
          labels,
        ),
        logs: everyLogEffect(),
      },
    });

    beforeAll(async () => {
      for (const [key, value] of Object.entries(SWITCHES)) {
        saved.set(key, process.env[key]);
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
      database = `recorded_reward_payout_${process.pid}_${Date.now()}`;
      const uri = localMongoDatabaseUri(baseMongoUri!, database);
      connection = await mongoose
        .createConnection(uri, {
          autoIndex: false,
          autoCreate: false,
          monitorCommands: true,
        })
        .asPromise();
      side = await mongoose
        .createConnection(uri, { autoIndex: false, autoCreate: false })
        .asPromise();
      const hello = await connection.db!.admin().command({ hello: 1 });
      if (connection.db!.databaseName !== database || !hello.setName) {
        throw new Error('This suite needs a loopback replica set.');
      }
      const scheduled = connection.model(
        ScheduledReward.name,
        ScheduledRewardSchema,
      ) as AnyModel;
      const users = connection.model(User.name, UserSchema) as AnyModel;
      const adjustments = connection.model(
        WalletAdjustment.name,
        WalletAdjustmentSchema,
      ) as AnyModel;
      const conversions = connection.model(
        Conversion.name,
        ConversionSchema,
      ) as AnyModel;
      const activity = connection.model(
        AdminActivityEvent.name,
        AdminActivityEventSchema,
      ) as AnyModel;
      const refusals = connection.model(
        RewardKeyRefusal.name,
        RewardKeyRefusalSchema,
      ) as AnyModel;
      const releases = connection.model(
        RewardKeyRelease.name,
        RewardKeyReleaseSchema,
      ) as AnyModel;
      for (const model of Object.values(connection.models)) {
        await model.createCollection();
      }
      await side.createCollection(PAYOUT_RECORDS_COLLECTION);
      // Every unique index a step's rows meet exists before the first seed,
      // so a row the real collections could not hold is refused, and every
      // index fence the tick runs is built here, outside any step.
      await ensureScheduledRewardIndexes(scheduled);
      await ensureRewardKeyIndexes(refusals);
      await ensureRewardKeyIndexes(releases);
      await adjustments.createIndexes();
      const { collection, key, ...rewardIndex } =
        REWARD_CONVERSION_IDEMPOTENCY_INDEX;
      await side
        .collection(collection)
        .createIndex(key, { ...rewardIndex, unique: true });
      for (const index of PAYOUT_RECORD_INDEXES) {
        const { key: fields, ...options } = index;
        await side
          .collection(PAYOUT_RECORDS_COLLECTION)
          .createIndex(fields as never, options as never);
      }
      collections = [
        ...Object.values(connection.models).map(
          (model) => model.collection.collectionName,
        ),
        PAYOUT_RECORDS_COLLECTION,
      ].sort();
      models = {
        scheduled,
        users,
        adjustments,
        conversions,
        rival: () => side,
      };
      service = new ScheduledRewardPayoutService(
        new MongoScheduledRewardPayoutAdapter(
          scheduled as never,
          users as never,
          adjustments as never,
          conversions as never,
          connection as never,
          new AdminActivityService(
            new MongoAdminActivityAdapter(activity as never),
          ),
          releases as never,
        ),
      );
    });

    afterAll(async () => {
      jest.useRealTimers();
      for (const [key, value] of saved) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
      try {
        await connection?.dropDatabase();
      } finally {
        await connection?.close();
        await side?.close();
      }
      const orphans = replay.unreplayed();
      if (orphans.length > 0) {
        throw new Error(`No step replayed ${orphans.join(', ')}`);
      }
    });

    afterEach(() => {
      jest.useRealTimers();
    });

    /** Only Date is faked: the driver's timers run as usual. */
    function freezeDate(): void {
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
    }

    /** Every watched collection holds only this step's rows (and the shared members and key stores). */
    async function seed(rows: Seed): Promise<void> {
      const of = (model: string) =>
        connection.model(model).collection.collectionName;
      const fill: Array<[string, readonly Row[]]> = [
        [of(ScheduledReward.name), rows.scheduled ?? []],
        [of(User.name), USERS],
        [of(WalletAdjustment.name), rows.adjustments ?? []],
        [of(Conversion.name), rows.conversions ?? []],
        [of(AdminActivityEvent.name), []],
        [of(RewardKeyRefusal.name), REFUSALS],
        [of(RewardKeyRelease.name), RELEASES],
        [PAYOUT_RECORDS_COLLECTION, []],
      ];
      for (const [name, docs] of fill) await replaceRows(side, name, docs);
    }

    it('lists each step once, with its own number', () => {
      const numbers = STEPS.map((step) => /^\d+/.exec(step.name)?.[0]);
      expect(numbers.every(Boolean)).toBe(true);
      expect(new Set(numbers).size).toBe(STEPS.length);
    });

    it.each(STEPS.map((step) => [step.name, step] as const))(
      '%s',
      async (name, step) => {
        const env = { ...SWITCHES, ...step.env };
        let spies: jest.SpyInstance[] = [];
        try {
          await replay(
            name,
            {
              call: 'ScheduledRewardPayoutService.payDue',
              now: RECORDED_NOW.toISOString(),
              env,
            },
            () => service.payDue(RECORDED_NOW),
            async () => {
              freezeDate();
              labels.clear();
              await seed(step.seed);
              for (const [key, value] of Object.entries(env)) {
                if (value === undefined) delete process.env[key];
                else process.env[key] = value;
              }
              spies = step.around?.(models) ?? [];
              pinObjectIds();
            },
          );
        } finally {
          for (const spy of spies) spy.mockRestore();
        }
      },
    );
  },
);
