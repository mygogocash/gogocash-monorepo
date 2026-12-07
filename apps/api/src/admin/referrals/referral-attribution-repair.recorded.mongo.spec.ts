import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import mongoose, { type Connection, type Model, Types } from 'mongoose';

import { ADMIN_ACTIVITY_PORT_PROVIDER } from 'src/admin/activity/admin-activity.mongo.adapter';
import { AdminActivityService } from 'src/admin/activity/admin-activity.service';
import {
  AdminActivityEvent,
  AdminActivityEventSchema,
} from 'src/admin/activity/schemas/admin-activity-event.schema';
import { AuthAdminGuard } from 'src/admin/jwt-auth-admin.guard';
import { RolesGuard } from 'src/admin/roles.guard';
import { AdminScopeModule } from 'src/admin/scope/admin-scope.module';
import { everyLogEffect } from 'src/offer/testing/every-log-effect';
import { ReferralProgrammeService } from 'src/point/referral-programme.service';
import { resolveInviterRewardSettings } from 'src/point/referral-reward-settings';
import {
  ReferralPayout,
  ReferralPayoutSchema,
} from 'src/point/schemas/referral-payout.schema';
import { conversionLifecyclePayloadHash } from 'src/quest-task-engine/conversion-lifecycle.service';
import { canonicalConversionIdentity } from 'src/quest-task-engine/conversion-provider-identity';
import { referralScopeKey } from 'src/quest-task-engine/quest-task-progress.service';
import {
  QuestOutbox,
  QuestOutboxSchema,
} from 'src/quest-task-engine/schemas/quest-outbox.schema';
import {
  QuestTaskProgress,
  QuestTaskProgressSchema,
} from 'src/quest-task-engine/schemas/quest-task-progress.schema';
import { useAdminSlice } from 'src/test-support/admin-slice';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import {
  callLog,
  type EffectSource,
  type RecordedRequest,
} from 'src/test-support/recorded-response';
import { User, UserSchema } from 'src/user/schemas/user.schema';

import {
  RECORDING_ADMIN,
  pinObjectIds,
} from '../brand-grouping/testing/recorded-effects';
import {
  asCaller,
  atTheSeam,
  setStepClock,
} from '../brand-grouping/testing/recording-kit';
import { withEnv, without } from '../gogopass/testing/recorded-reads';
import {
  beforeExec,
  fixedId,
  warmPool,
  type Row,
} from '../money-operations/testing/recording-effects';
import { hashRepairRecord } from './referral-attribution-repair';
import { ReferralAttributionRepairController } from './referral-attribution-repair.controller';
import { ReferralAttributionRepairService } from './referral-attribution-repair.service';
import {
  ReferralAttributionRepair,
  ReferralAttributionRepairSchema,
} from './schemas/referral-attribution-repair.schema';

/**
 * #6405 Part Q1d-1, PR A: what the four inviter repair routes of
 * `ReferralAttributionRepairController` answer, which driver commands they
 * send, which rows they change and which log lines they write, recorded on
 * today's code before PR B moves `ReferralAttributionRepairService`'s data
 * access behind a port and its three transaction sites (the repair, the undo
 * and the chain retry that wraps both) onto `TransactionPort`:
 *
 * - `GET  /admin/referrals/:friendId/attribution-repairs` (`history`)
 * - `POST /admin/referrals/:friendId/attribution-repairs/preview` (`preview`)
 * - `POST /admin/referrals/:friendId/attribution-repairs` (`apply`)
 * - `POST /admin/referral-attribution-repairs/:repairId/undo` (`undo`)
 *
 * Nothing in this PR changes production code.
 *
 * THE APP. The folder has no module of its own (`admin.module.ts` lists the
 * controller and the service), so `RepairRoutesRecordedModule` wires what
 * production wires: the controller, the REAL service and its five models,
 * the activity service and the admin scope. `AuthAdminGuard` is replaced;
 * the real `RolesGuard` runs, so every role refusal is recorded.
 *
 * ONE STAND-IN: `ReferralProgrammeService` (`point/`, #6403). The service
 * reads one method of it, `rewardSettings`, for the per-friend ceiling a
 * preview prints. The stand-in answers the real resolver's output for what a
 * step scripts (`settings`), or fails, and keeps each call
 * (`programme_reads`).
 *
 * KEPT, per step: the request, the status, the headers and the body (byte for
 * byte); `commands`, every driver command the app sent to the six collections
 * below, whole and in its wire form, plus every `commitTransaction` and
 * `abortTransaction`; `rows`, every row change of those six collections, read
 * through a second connection; `programme_reads`; `failures`, the store
 * failures a step injected; and `logs`, every log line.
 *
 * THE WIRE FORM. A command is serialized, deserialized with
 * `promoteValues: false` and written as canonical Extended JSON
 * (`relaxed: false`), so an Int32, a Double and a Long stay three different
 * values and field order is kept. Only what the driver sets per run is left
 * out: `lsid`, `txnNumber`, `$clusterTime`, `$db`, `$readPreference`, and a
 * retried transaction's `readConcern.afterClusterTime` (written
 * `<server cluster time>`). `autocommit` and `startTransaction` stay, so a
 * line says whether it ran in a transaction and whether it opened one.
 * Commands that were in flight together (the preview's `Promise.all` of the
 * current inviter's read and the credited-bonus aggregate) are one entry,
 * `{ concurrent: [...] }`, sorted by text: the driver may send them in either
 * order. Every other command keeps the order it was sent in. Stored rows are
 * read with `promoteValues: false` too, with their fields in sorted order.
 * The one row the server itself names, the join-points row an upsert adds
 * to `quest_outbox`, has its `_id` written `<id made by the server>`.
 *
 * STORE FAILURES. A refused write is a `collMod` validator on its collection,
 * set for the step only, so the server itself refuses the write (code 121)
 * whatever sends it, before or after the move. Two failures cannot be made
 * that way and are injected on the model call instead, and kept in
 * `failures`: the credited-bonus aggregate failing inside the transaction,
 * and the repair insert answering a duplicate key (code 11000), which drives
 * the service's own chain retry (`CHAIN_RETRY_LIMIT`).
 *
 * RACES are forced at the seam inside the real call, through the second
 * connection (which records no command): another writer sets the friend's
 * inviter, or takes the next chain number, after the transaction read and
 * before its guarded write. On a replica set that is a write conflict: the
 * driver aborts and runs the transaction again, and the second attempt reads
 * the new state. The recording shows both attempts.
 *
 * THE SEEDS are synthetic: ids start `6405d`, invite codes are made up, no
 * address or phone number is stored. Every repair row is a real link of the
 * hash chain (`hashRepairRecord`), except the one step 102 tampers with.
 *
 * THE CLOCK. Every Date reads the frozen clock: 10:00 on 7 Dec 2026 in
 * Bangkok plus the step's number in minutes. Every step reseeds the six
 * collections, pins the id counter and sets its clock, so a step never starts
 * from what an earlier one left and a run narrowed to one step replays it.
 * Steps are numbered 1xx for history, 2xx for preview, 3xx for apply and 4xx
 * for undo; two steps may not share a number.
 *
 * Skipped unless QA_LOCAL_MONGO_URI is a loopback replica set URI:
 * `npm run test:mongo -w gogocash-api -- src/admin/referrals/referral-attribution-repair.recorded.mongo.spec.ts`.
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

/** 10:00 on 7 Dec 2026 in Bangkok; a step's clock adds its number in minutes. */
const STEP_BASE = new Date('2026-12-07T03:00:00.000Z');
/** When a seeded row was stored: a fortnight before the recorded day. */
const SEEDED_AT = new Date('2026-11-23T03:00:00.000Z');
const MINUTE = 60_000;
const seededAt = (minutes: number) =>
  new Date(SEEDED_AT.getTime() + minutes * MINUTE);

const USERS = 'users';
const PAYOUTS = 'referralpayouts';
const REPAIRS = 'referral_attribution_repairs';
const OUTBOX = 'quest_outbox';
const PROGRESS = 'quest_task_progress';
const ACTIVITY = 'admin_activity_events';
const WATCHED = [USERS, PAYOUTS, REPAIRS, OUTBOX, PROGRESS, ACTIVITY] as const;
/** Collections the routes add rows to by upsert (`queueJoinPoints`). */
const UPSERTED = new Set<string>([OUTBOX]);
/** The pseudo collection a commit or an abort is logged under. */
const TRANSACTION = '$transaction';

const BRAKE = 'REFERRAL_REPAIR_JOIN_POINTS_ENABLED';

// --- ids: `6405`, a group with a hexadecimal letter, a counter -------------

const memberId = (n: number) => fixedId(0xd1, n);
const repairId = (n: number) => fixedId(0xd2, n);
const payoutId = (n: number) => fixedId(0xd3, n);
const outboxId = (n: number) => fixedId(0xd4, n);
const progressId = (n: number) => fixedId(0xd5, n);
const hex = (id: Types.ObjectId) => id.toHexString();
const m = (n: number) => hex(memberId(n));

/** The members every step seeds. */
const FRIEND = 1;
const INVITER = 2;
const OTHER_INVITER = 3;
const VN_INVITER = 4;
const VN_FRIEND = 5;
/** A closed account whose invite code still resolves to INVITER. */
const MERGED_INVITER = 6;
/** A friend who already has OTHER_INVITER as inviter. */
const REFERRED_FRIEND = 7;
/** A friend whose stored inviter names no member. */
const ORPHANED_FRIEND = 8;
/** A friend whose `referred_by` is stored blank. */
const BLANK_FRIEND = 9;
/** A friend whose `referred_by` is stored null. */
const NULL_FRIEND = 10;
/** A friend with no market: only head office sees them. */
const MARKETLESS_FRIEND = 11;
/** Invited (two levels up) by FRIEND: proposing CHAIN_TOP closes a loop. */
const CHAIN_MIDDLE = 12;
const CHAIN_TOP = 13;
/** The head of a chain 26 members long: the walk runs out of reads. */
const DEEP_HEAD = 20;
const DEEP_LENGTH = 26;
/** A member never seeded. */
const NOBODY = 0xdead;

const INVITER_CODE = 'GGC7K2';
const OTHER_CODE = 'GGC9M4';
const MERGED_CODE = 'GGC5P8';

/** One `users` row, as stored (raw, so no schema default fills a field). */
function memberRow(n: number, fields: Row = {}): Row {
  return {
    _id: memberId(n),
    id_firebase: `synthetic-firebase-uid-${n}`,
    username: `Synthetic Member ${n}`,
    market: 'TH',
    createdAt: seededAt(n),
    updatedAt: seededAt(n),
    ...fields,
  };
}

function baseMembers(): Row[] {
  const deep = Array.from({ length: DEEP_LENGTH }, (_, i) =>
    memberRow(DEEP_HEAD + i, {
      username: `Synthetic Chain ${i + 1}`,
      // Each invited by the next; the last has no inviter.
      ...(i + 1 < DEEP_LENGTH ? { referred_by: m(DEEP_HEAD + i + 1) } : {}),
    }),
  );
  return [
    memberRow(FRIEND, { username: 'Synthetic Friend' }),
    memberRow(INVITER, {
      username: 'Synthetic Inviter',
      referral_code: INVITER_CODE,
    }),
    memberRow(OTHER_INVITER, {
      username: 'Synthetic Other Inviter',
      referral_code: OTHER_CODE,
    }),
    memberRow(VN_INVITER, { username: 'Synthetic Vn Inviter', market: 'VN' }),
    memberRow(VN_FRIEND, { username: 'Synthetic Vn Friend', market: 'VN' }),
    memberRow(MERGED_INVITER, {
      username: 'Synthetic Closed Inviter',
      referral_code: MERGED_CODE,
      merged_into_user_id: memberId(INVITER),
      disabled: true,
    }),
    memberRow(REFERRED_FRIEND, {
      username: 'Synthetic Referred Friend',
      referred_by: m(OTHER_INVITER),
    }),
    memberRow(ORPHANED_FRIEND, {
      username: 'Synthetic Orphaned Friend',
      referred_by: m(NOBODY),
    }),
    memberRow(BLANK_FRIEND, {
      username: 'Synthetic Blank Friend',
      referred_by: '',
    }),
    memberRow(NULL_FRIEND, {
      username: 'Synthetic Null Friend',
      referred_by: null,
    }),
    without(
      memberRow(MARKETLESS_FRIEND, { username: 'Synthetic Marketless' }),
      'market',
    ),
    memberRow(CHAIN_MIDDLE, {
      username: 'Synthetic Chain Middle',
      referred_by: m(FRIEND),
    }),
    memberRow(CHAIN_TOP, {
      username: 'Synthetic Chain Top',
      referred_by: m(CHAIN_MIDDLE),
    }),
    ...deep,
  ];
}

/** A referral bonus row: `referrer` earned on `referee`'s conversion. */
function payoutRow(
  n: number,
  referrer: number,
  referee: number,
  fields: Row = {},
): Row {
  return {
    _id: payoutId(n),
    referrer_id: memberId(referrer),
    referee_id: memberId(referee),
    source_conversion_id: 64_050_000 + n,
    source_payout_key: `synthetic-payout-key-${n}`,
    source_amount: 120.5,
    percent: 10,
    bonus_amount: 12.05,
    idempotency_key: `synthetic-referral-bonus-${n}`,
    createdAt: seededAt(100 + n),
    updatedAt: seededAt(100 + n),
    ...fields,
  };
}

type RepairFields = {
  action: 'set' | 'undo';
  friend: number;
  from: string | null;
  to: string | null;
  reverts?: Types.ObjectId | null;
  reason?: string;
};

/**
 * A chain of repair rows, each hashed over its predecessor as the service
 * writes them (`appendRecord`), numbered from seq 1 with ids `repairId(1..)`.
 */
function chain(...links: RepairFields[]): Row[] {
  const rows: Row[] = [];
  let prevHash: string | null = null;
  links.forEach((link, index) => {
    const body = {
      seq: index + 1,
      action: link.action,
      friend_id: m(link.friend),
      from_inviter: link.from,
      to_inviter: link.to,
      actor_id: 'earlier-admin',
      actor_label: 'earlier@example.test',
      reason: link.reason ?? `Synthetic earlier reason ${index + 1}`,
      occurred_at: seededAt(200 + index),
      reverts: link.reverts ? hex(link.reverts) : null,
      prev_hash: prevHash,
    };
    const hash = hashRepairRecord(body);
    rows.push({ _id: repairId(index + 1), ...body, hash });
    prevHash = hash;
  });
  return rows;
}

const setLink = (friend: number, to: string, from: string | null = null) =>
  ({ action: 'set', friend, from, to }) as RepairFields;
const undoLink = (
  friend: number,
  of: number,
  from: string,
  to: string | null,
) =>
  ({ action: 'undo', friend, from, to, reverts: repairId(of) }) as RepairFields;

/** The event id a repair's join points are queued under. */
const repairedEventId = (friend: number) =>
  `account:${m(friend)}:attribution_repaired:v1`;

/** An account event still waiting in the quest outbox for `friend`. */
function outboxRow(n: number, friend: number, fields: Row = {}): Row {
  return {
    _id: outboxId(n),
    source_type: 'account_registration',
    source_event_id: `synthetic-account-event-${n}`,
    aggregate_id: m(friend),
    event_type: 'account_created',
    transition_version: 1,
    occurred_at: seededAt(300 + n),
    payload: { user_id: m(friend) },
    status: 'pending',
    attempts: 0,
    available_at: seededAt(300 + n),
    createdAt: seededAt(300 + n),
    updatedAt: seededAt(300 + n),
    ...fields,
  };
}

/** The lifecycle's first pending conversion event for `friend`. */
function pendingConversionOutboxRow(n: number, friend: number): Row {
  const at = seededAt(300 + n);
  const conversionId = 64_050_000 + n;
  const address = {
    source: 'involve',
    provider_account: 'default',
    provider_conversion_id: String(conversionId),
  };
  const identity = canonicalConversionIdentity(address);
  const eventId = `conversion:${identity}:transition:v1`;
  const current = {
    ...address,
    conversion_id: conversionId,
    offer_id: 10,
    offer_name: 'Synthetic Offer',
    merchant_id: 20,
    user_id: m(friend),
    aff_sub1: m(friend),
    conversion_status: 'pending',
    datetime_conversion: at,
    currency: 'THB',
    sale_amount: 120,
    payout: 12,
    base_payout: 12,
    bonus_payout: 0,
    quest_synthetic_reward: false,
  };
  const hash = conversionLifecyclePayloadHash(current);
  return {
    _id: outboxId(n),
    source_type: 'affiliate_conversion',
    source_event_id: eventId,
    aggregate_id: identity,
    event_type: 'pending',
    transition_version: 1,
    occurred_at: at,
    payload: {
      transition_id: eventId,
      ...address,
      transition_version: 1,
      to_status: 'pending',
      event_type: 'pending',
      occurred_at: at,
      ordering_key: `${at.toISOString()}:${hash}`,
      payload_hash: hash,
      current,
      quarantined: false,
    },
    status: 'pending',
    attempts: 0,
    available_at: at,
    createdAt: at,
    updatedAt: at,
  };
}

/** A quest progress row of `inviter` for `friend` at `stage`. */
function progressRow(
  n: number,
  inviter: number,
  friend: number,
  stage: 'joined' | 'purchased',
  fields: Row = {},
): Row {
  return {
    _id: progressId(n),
    quest_id: fixedId(0xd6, 1),
    task_key: `synthetic-task-${stage}`,
    progress_scope_key: referralScopeKey(
      memberId(inviter),
      memberId(friend),
      stage,
    ),
    beneficiary_user_id: memberId(inviter),
    referee_user_id: memberId(friend),
    task_type: 'friend_referral',
    current_value: 0,
    target_value: 1,
    completed: false,
    active_award: false,
    award_epoch: 0,
    active_awarded_points: 0,
    active_gogopass_bonus_points: 0,
    cap_reached: false,
    config_revision: 1,
    createdAt: seededAt(400 + n),
    updatedAt: seededAt(400 + n),
    ...fields,
  };
}

type World = Partial<Record<(typeof WATCHED)[number], Row[]>>;

function baseWorld(): World {
  return {
    [USERS]: baseMembers(),
    [PAYOUTS]: [
      // Another friend's bonus: it never counts for the friend under test.
      payoutRow(1, VN_INVITER, VN_FRIEND),
    ],
    [REPAIRS]: [],
    [OUTBOX]: [
      // Another friend's account event: it never blocks FRIEND's undo.
      outboxRow(1, REFERRED_FRIEND),
    ],
    [PROGRESS]: [
      // OTHER_INVITER's points for REFERRED_FRIEND: never FRIEND's.
      progressRow(1, OTHER_INVITER, REFERRED_FRIEND, 'joined', {
        active_award: true,
      }),
    ],
    [ACTIVITY]: [],
  };
}

/** The base world with `extra` rows added and `members` fields changed. */
const world =
  (extra: World = {}, members: Record<number, Row> = {}) =>
  (): World => {
    const base = baseWorld();
    const out: World = { ...base };
    for (const [name, rows] of Object.entries(extra) as Array<
      [keyof World, Row[]]
    >) {
      out[name] = [...(base[name] ?? []), ...rows];
    }
    out[USERS] = (out[USERS] ?? []).map((row) => {
      const n = Number.parseInt(hex(row._id as Types.ObjectId).slice(6), 16);
      return members[n] ? { ...row, ...members[n] } : row;
    });
    return out;
  };

// --- the programme stand-in ---------------------------------------------

/** What `rewardSettings` answers for a step, or a failure. */
type Settings = { inviter_max_conversions: number } | 'fails';
const DEFAULT_SETTINGS: Settings = { inviter_max_conversions: 4 };
const programmeReads = callLog();
const script: { settings: Settings } = { settings: DEFAULT_SETTINGS };
const PROGRAMME_STAND_IN = {
  rewardSettings: async () => {
    programmeReads.record('rewardSettings');
    if (script.settings === 'fails') {
      throw new Error('synthetic programme settings read failure');
    }
    return resolveInviterRewardSettings({
      inviter_reward_percent: 10,
      ...script.settings,
    });
  },
};

@Module({
  imports: [
    AdminScopeModule,
    MongooseModule.forFeature([
      { name: AdminActivityEvent.name, schema: AdminActivityEventSchema },
      { name: User.name, schema: UserSchema },
      { name: ReferralPayout.name, schema: ReferralPayoutSchema },
      {
        name: ReferralAttributionRepair.name,
        schema: ReferralAttributionRepairSchema,
      },
      { name: QuestOutbox.name, schema: QuestOutboxSchema },
      { name: QuestTaskProgress.name, schema: QuestTaskProgressSchema },
    ]),
  ],
  controllers: [ReferralAttributionRepairController],
  providers: [
    ReferralAttributionRepairService,
    AdminActivityService,
    ADMIN_ACTIVITY_PORT_PROVIDER,
    RolesGuard,
    { provide: ReferralProgrammeService, useValue: PROGRAMME_STAND_IN },
  ],
})
class RepairRoutesRecordedModule {}

// --- the wire form ---------------------------------------------------------

/** Set per run by the driver, never by the code under record. */
const PER_RUN_FIELDS = new Set([
  'lsid',
  'txnNumber',
  '$clusterTime',
  '$db',
  '$readPreference',
]);

/** Canonical Extended JSON with no value promotion: BSON types stay. */
function canonical(value: Row): unknown {
  const { BSON } = mongoose.mongo;
  const bytes = BSON.serialize(value, { ignoreUndefined: false });
  const kept = BSON.deserialize(bytes, { promoteValues: false });
  return BSON.EJSON.serialize(kept, { relaxed: false });
}

/** A command body as sent, without the per-run fields. */
function wireBody(command: Row): unknown {
  const kept: Row = {};
  for (const [field, value] of Object.entries(command)) {
    if (PER_RUN_FIELDS.has(field)) continue;
    if (field === 'readConcern' && value && typeof value === 'object') {
      const concern = { ...(value as Row) };
      if ('afterClusterTime' in concern) {
        concern.afterClusterTime = '<server cluster time>';
      }
      kept.readConcern = concern;
      continue;
    }
    kept[field] = value;
  }
  return canonical(kept);
}

/** The database name a run picks, so no text recorded carries it. */
function scrubDatabase(text: string): string {
  return text.replace(/recorded_[a-z0-9_]+_\d+_\d+/g, '<database>');
}

type Entry = { collection: string; command: string; body: unknown };

/**
 * The driver commands a step sent to the watched collections, plus every
 * commit and abort, in the order the driver started them. Commands that
 * were in flight together (each started before an earlier one of the group
 * was answered) are one `{ concurrent: [...] }` entry sorted by text.
 * `end` waits until no command is running and none has started for a
 * moment, so a read still running when the request answered is kept.
 */
function commandLog(connection: () => Connection): EffectSource {
  const names = new Set<string>(WATCHED);
  let seen: Array<{ entry: Entry; group: number }> = [];
  const inFlight = new Set<number>();
  const allPending = new Set<number>();
  let group = 0;
  let started = 0;
  type Started = { commandName: string; command: Row; requestId: number };
  let onStarted: ((event: Started) => void) | undefined;
  let onDone: ((event: { requestId: number }) => void) | undefined;
  const client = () => connection().getClient();
  const detach = () => {
    if (onStarted) client().off('commandStarted', onStarted);
    if (onDone) {
      client().off('commandSucceeded', onDone);
      client().off('commandFailed', onDone);
    }
    onStarted = undefined;
    onDone = undefined;
  };
  // setTimeout is real here: the harness fakes Date only.
  const quiet = async () => {
    let calm = 0;
    for (let tick = 0; tick < 400 && calm < 2; tick += 1) {
      const before = started;
      await new Promise((resolve) => setTimeout(resolve, 15));
      calm = allPending.size === 0 && started === before ? calm + 1 : 0;
    }
  };
  return {
    begin() {
      detach();
      seen = [];
      inFlight.clear();
      allPending.clear();
      group = 0;
      started = 0;
      onStarted = (event) => {
        started += 1;
        allPending.add(event.requestId);
        const { commandName, command } = event;
        let entry: Entry | undefined;
        if (
          commandName === 'commitTransaction' ||
          commandName === 'abortTransaction'
        ) {
          entry = {
            collection: TRANSACTION,
            command: commandName,
            body: wireBody(command),
          };
        } else {
          const target = command[commandName];
          if (typeof target === 'string' && names.has(target)) {
            entry = {
              collection: target,
              command: commandName,
              body: wireBody(command),
            };
          }
        }
        if (!entry) return;
        if (inFlight.size === 0) group += 1;
        inFlight.add(event.requestId);
        seen.push({ entry, group });
      };
      onDone = (event) => {
        allPending.delete(event.requestId);
        inFlight.delete(event.requestId);
      };
      client().on('commandStarted', onStarted);
      client().on('commandSucceeded', onDone);
      client().on('commandFailed', onDone);
    },
    async end() {
      await quiet();
      detach();
      const out: unknown[] = [];
      let index = 0;
      while (index < seen.length) {
        const current = seen[index].group;
        const members: Entry[] = [];
        while (index < seen.length && seen[index].group === current) {
          members.push(seen[index].entry);
          index += 1;
        }
        if (members.length === 1) out.push(members[0]);
        else {
          out.push({
            concurrent: members
              .map((entry) => ({ entry, text: JSON.stringify(entry) }))
              .sort((a, b) => (a.text < b.text ? -1 : a.text > b.text ? 1 : 0))
              .map(({ entry }) => entry),
          });
        }
      }
      return JSON.parse(scrubDatabase(JSON.stringify(out)));
    },
  };
}

/** A stored row as canonical Extended JSON, its top-level fields sorted. */
function storedRow(row: Row): Row {
  const sorted: Row = {};
  for (const key of Object.keys(row).sort()) sorted[key] = row[key];
  return canonical(sorted) as Row;
}

/**
 * Every row change of the watched collections, read through `side` (which
 * records no command) with `promoteValues: false`: `inserted` and `deleted`
 * rows whole, an `updated` row with its stored form before and after.
 */
function rowChanges(side: () => Connection): EffectSource {
  let before = new Map<string, Map<string, string>>();
  const read = async (name: string) => {
    const rows = await side()
      .collection(name)
      .find({}, { sort: { _id: 1 }, promoteValues: false })
      .toArray();
    return new Map(
      rows.map((row) => [
        String(row._id),
        JSON.stringify(storedRow(row as Row)),
      ]),
    );
  };
  return {
    async begin() {
      before = new Map();
      for (const name of WATCHED) before.set(name, await read(name));
    },
    async end() {
      const out: Row = {};
      for (const name of WATCHED) {
        const after = await read(name);
        const was = before.get(name) ?? new Map<string, string>();
        const changes: unknown[] = [];
        for (const [id, text] of after) {
          const prior = was.get(id);
          if (prior === undefined) {
            const row = JSON.parse(text) as Row;
            // An upsert's id is made by the server from its own clock, so
            // no seed and no pinned counter can fix it.
            if (UPSERTED.has(name)) row._id = '<id made by the server>';
            changes.push({ op: 'inserted', row });
          } else if (prior !== text) {
            changes.push({
              op: 'updated',
              before: JSON.parse(prior),
              after: JSON.parse(text),
            });
          }
        }
        for (const [id, text] of was) {
          if (!after.has(id)) {
            changes.push({ op: 'deleted', row: JSON.parse(text) });
          }
        }
        if (changes.length > 0) out[name] = changes;
      }
      return out;
    },
  };
}

// --- callers -------------------------------------------------------------

const caller: Row = structuredClone(RECORDING_ADMIN);
const VIEWER = { role: 'viewer' };
const APPROVER = { role: 'approver' };
const CUSTOM_WITH_EVERY_MONEY_PERMISSION = {
  role: 'synthetic-custom-role',
  permissions: ['withdraw:approve', 'wallet:adjust', 'referral:manage'],
};
const THAILAND = { scope: { kind: 'country', countryCodes: ['TH'] } };
const NO_SUBJECT = { sub: undefined };

// --- requests ------------------------------------------------------------

const history = (friend: string): RecordedRequest => ({
  method: 'GET',
  path: `/admin/referrals/${friend}/attribution-repairs`,
});
const preview = (friend: string, body: unknown): RecordedRequest => ({
  method: 'POST',
  path: `/admin/referrals/${friend}/attribution-repairs/preview`,
  body,
});
const apply = (friend: string, body: unknown): RecordedRequest => ({
  method: 'POST',
  path: `/admin/referrals/${friend}/attribution-repairs`,
  body,
});
const undo = (repair: string, body: unknown): RecordedRequest => ({
  method: 'POST',
  path: `/admin/referral-attribution-repairs/${repair}/undo`,
  body,
});

const REASON = 'Support ticket 6405: the invite link was lost at sign-up.';
const UNDO_REASON = 'Wrong friend picked: putting it back as it was.';

// --- steps ---------------------------------------------------------------

/** A write the server refuses: `validator` must reject the written row. */
type Refusal = { collection: (typeof WATCHED)[number]; validator: Row };
/** A model call that fails (`nth` 1 is the first call). */
type Failure = {
  model: string;
  method: 'aggregate' | 'create';
  nth: number[];
  error: 'store' | 'duplicate';
};
/** Another writer, through the second connection, at a seam in the call. */
type Seam = {
  model: string;
  method: 'updateOne' | 'create';
  write: (side: Connection) => Promise<unknown>;
};

type StepOptions = {
  world?: () => World;
  as?: Row;
  env?: Record<string, string | undefined>;
  settings?: Settings;
  refuse?: Refusal;
  fail?: Failure;
  seam?: Seam;
};

type Step = [string, RecordedRequest, StepOptions?];

const theFriendsInviterIs = (inviter: string) => async (side: Connection) =>
  side
    .collection(USERS)
    .updateOne({ _id: memberId(FRIEND) }, { $set: { referred_by: inviter } });

const STEPS: Step[] = [
  // ============================================================ history
  ['100-a-friend-with-no-repairs-lists-none', history(m(FRIEND))],
  [
    '101-a-set-its-undo-and-a-second-set-are-listed-oldest-first-with-names',
    history(m(FRIEND)),
    {
      world: world({
        [REPAIRS]: chain(
          setLink(FRIEND, m(OTHER_INVITER)),
          undoLink(FRIEND, 1, m(OTHER_INVITER), null),
          // Another friend's repair between them is not listed.
          setLink(REFERRED_FRIEND, m(INVITER)),
          setLink(FRIEND, m(INVITER)),
        ),
      }),
    },
  ],
  [
    '102-a-record-edited-after-it-was-written-shows-its-hash-broken',
    history(m(FRIEND)),
    {
      world: () => {
        const rows = chain(
          setLink(FRIEND, m(INVITER)),
          undoLink(FRIEND, 1, m(INVITER), null),
        );
        rows[0] = { ...rows[0], reason: 'Edited after it was written' };
        return world({ [REPAIRS]: rows })();
      },
    },
  ],
  [
    '103-an-inviter-stored-in-capitals-is-named',
    history(m(FRIEND)),
    {
      world: world({
        [REPAIRS]: chain(setLink(FRIEND, m(INVITER).toUpperCase())),
      }),
    },
  ],
  [
    '104-an-inviter-naming-nobody-is-read-and-left-unnamed-and-a-non-id-is-not-read',
    history(m(FRIEND)),
    {
      world: world({
        [REPAIRS]: chain(
          setLink(FRIEND, m(NOBODY)),
          setLink(FRIEND, 'not-a-member-id', m(NOBODY)),
        ),
      }),
    },
  ],
  [
    '105-a-country-admin-sees-their-friend-and-no-name-outside-their-markets',
    history(m(FRIEND)),
    {
      as: THAILAND,
      world: world({
        [REPAIRS]: chain(
          setLink(FRIEND, m(VN_INVITER)),
          undoLink(FRIEND, 1, m(VN_INVITER), null),
          setLink(FRIEND, m(INVITER)),
        ),
      }),
    },
  ],
  [
    '106-a-friend-outside-the-admins-markets-is-refused',
    history(m(VN_FRIEND)),
    { as: THAILAND },
  ],
  [
    '107-a-friend-with-no-market-is-refused-to-a-country-admin',
    history(m(MARKETLESS_FRIEND)),
    { as: THAILAND },
  ],
  ['108-an-unknown-friend-is-not-found', history(m(NOBODY))],
  ['109-a-friend-id-that-is-no-member-id-is-refused', history('not-an-id')],
  [
    '110-a-viewer-reads-the-history',
    history(m(FRIEND)),
    {
      as: VIEWER,
      world: world({ [REPAIRS]: chain(setLink(FRIEND, m(INVITER))) }),
    },
  ],

  // ============================================================ preview
  [
    '200-an-inviter-by-id-for-a-friend-with-none-is-allowed',
    preview(m(FRIEND), { inviter: m(INVITER) }),
  ],
  [
    '201-an-inviter-by-invite-code-typed-loosely-is-allowed',
    preview(m(FRIEND), { inviter: ' ggc-7k2 ' }),
  ],
  [
    '202-a-closed-accounts-code-resolves-to-the-account-it-was-merged-into',
    preview(m(FRIEND), { inviter: MERGED_CODE }),
  ],
  [
    '203-an-unknown-invite-code-finds-no-inviter',
    preview(m(FRIEND), { inviter: 'GGCZZZ' }),
  ],
  [
    '204-a-member-id-of-nobody-finds-no-inviter',
    preview(m(FRIEND), { inviter: m(NOBODY) }),
  ],
  [
    '205-the-friend-as-their-own-inviter-is-refused',
    preview(m(FRIEND), { inviter: m(FRIEND) }),
  ],
  [
    '206-the-inviter-the-friend-already-has-is-no-change',
    preview(m(REFERRED_FRIEND), { inviter: m(OTHER_INVITER) }),
  ],
  [
    '207-a-friend-with-another-inviter-is-refused-and-the-inviter-named',
    preview(m(REFERRED_FRIEND), { inviter: m(INVITER) }),
  ],
  [
    '208-a-stored-inviter-that-names-nobody-is-shown-without-a-name',
    preview(m(ORPHANED_FRIEND), { inviter: m(INVITER) }),
  ],
  [
    '209-a-bonus-already-credited-for-the-friend-blocks-before-the-inviter-check',
    preview(m(REFERRED_FRIEND), { inviter: m(INVITER) }),
    {
      world: world({
        // Two bonuses on the friend, one voided: both count.
        [PAYOUTS]: [
          payoutRow(2, OTHER_INVITER, REFERRED_FRIEND),
          payoutRow(3, OTHER_INVITER, REFERRED_FRIEND, {
            bonus_amount: 3.5,
            voided_at: seededAt(150),
          }),
        ],
      }),
    },
  ],
  [
    '210-a-bonus-credited-to-another-inviter-blocks-a-friend-with-none',
    preview(m(FRIEND), { inviter: m(INVITER) }),
    { world: world({ [PAYOUTS]: [payoutRow(2, VN_INVITER, FRIEND)] }) },
  ],
  [
    '211-a-blank-stored-inviter-counts-as-none',
    preview(m(BLANK_FRIEND), { inviter: m(INVITER) }),
  ],
  [
    '212-a-null-stored-inviter-counts-as-none',
    preview(m(NULL_FRIEND), { inviter: m(INVITER) }),
  ],
  [
    '213-an-inviter-invited-by-the-friend-two-levels-up-is-a-loop',
    preview(m(FRIEND), { inviter: m(CHAIN_TOP) }),
  ],
  [
    '214-an-inviter-whose-chain-runs-past-the-walk-limit-is-refused',
    preview(m(FRIEND), { inviter: m(DEEP_HEAD) }),
  ],
  [
    '215-an-inviter-whose-chain-ends-inside-the-walk-limit-is-allowed',
    preview(m(FRIEND), { inviter: m(DEEP_HEAD + 2) }),
  ],
  [
    '216-the-join-points-brake-changes-one-line-of-the-summary',
    preview(m(FRIEND), { inviter: m(INVITER) }),
    { env: { [BRAKE]: 'false' } },
  ],
  [
    '217-the-brake-set-to-anything-but-false-stays-on',
    preview(m(FRIEND), { inviter: m(INVITER) }),
    { env: { [BRAKE]: 'FALSE' } },
  ],
  [
    '218-the-ceiling-is-read-per-request',
    preview(m(FRIEND), { inviter: m(INVITER) }),
    { settings: { inviter_max_conversions: 7 } },
  ],
  [
    '219-the-programme-settings-read-failing-is-a-server-error',
    preview(m(FRIEND), { inviter: m(INVITER) }),
    { settings: 'fails' },
  ],
  [
    '220-an-unknown-friend-is-not-found',
    preview(m(NOBODY), { inviter: m(INVITER) }),
  ],
  [
    '221-a-friend-id-that-is-no-member-id-is-refused',
    preview('not-an-id', { inviter: m(INVITER) }),
  ],
  [
    '222-a-friend-outside-the-admins-markets-is-refused-before-any-inviter-read',
    preview(m(VN_FRIEND), { inviter: m(VN_INVITER) }),
    { as: THAILAND },
  ],
  [
    '223-a-country-admin-may-propose-an-inviter-from-another-market',
    preview(m(FRIEND), { inviter: m(VN_INVITER) }),
    { as: THAILAND },
  ],
  ['224-a-body-with-no-inviter-is-refused', preview(m(FRIEND), {})],
  [
    '225-an-inviter-longer-than-64-characters-is-refused',
    preview(m(FRIEND), { inviter: 'G'.repeat(65) }),
  ],
  [
    '226-a-viewer-previews-and-nothing-is-written',
    preview(m(FRIEND), { inviter: m(INVITER) }),
    { as: VIEWER },
  ],

  // ============================================================== apply
  [
    '300-a-repair-records-the-inviter-queues-join-points-and-starts-the-chain',
    apply(m(FRIEND), { inviter: m(INVITER), reason: REASON }),
  ],
  [
    '301-a-repair-chains-after-the-last-record-of-any-friend',
    apply(m(FRIEND), { inviter: m(INVITER), reason: REASON }),
    {
      world: world({
        [REPAIRS]: chain(
          setLink(REFERRED_FRIEND, m(OTHER_INVITER)),
          setLink(FRIEND, m(OTHER_INVITER)),
          undoLink(FRIEND, 2, m(OTHER_INVITER), null),
        ),
      }),
    },
  ],
  [
    '302-a-repair-by-invite-code-records-the-resolved-member',
    apply(m(FRIEND), { inviter: INVITER_CODE.toLowerCase(), reason: REASON }),
  ],
  [
    '303-a-repair-through-a-closed-accounts-code-records-the-kept-account',
    apply(m(FRIEND), { inviter: MERGED_CODE, reason: REASON }),
  ],
  [
    '304-join-points-already-queued-are-not-queued-again-the-row-only-gets-a-new-update-time',
    apply(m(FRIEND), { inviter: m(INVITER), reason: REASON }),
    {
      world: world({
        [OUTBOX]: [
          outboxRow(2, FRIEND, {
            source_event_id: repairedEventId(FRIEND),
            event_type: 'attribution_repaired',
            status: 'completed',
          }),
        ],
      }),
    },
  ],
  [
    '305-the-brake-off-records-the-inviter-and-queues-nothing',
    apply(m(FRIEND), { inviter: m(INVITER), reason: REASON }),
    { env: { [BRAKE]: 'false' } },
  ],
  [
    '306-a-blank-stored-inviter-is-replaced',
    apply(m(BLANK_FRIEND), { inviter: m(INVITER), reason: REASON }),
  ],
  [
    '307-a-null-stored-inviter-is-replaced',
    apply(m(NULL_FRIEND), { inviter: m(INVITER), reason: REASON }),
  ],
  [
    '308-the-same-repair-again-answers-the-standing-record-and-writes-nothing',
    apply(m(FRIEND), { inviter: m(INVITER), reason: 'Sent a second time.' }),
    {
      world: world(
        { [REPAIRS]: chain(setLink(FRIEND, m(INVITER))) },
        { [FRIEND]: { referred_by: m(INVITER) } },
      ),
    },
  ],
  [
    '309-the-inviter-already-held-without-a-standing-set-record-is-no-change',
    apply(m(FRIEND), { inviter: m(INVITER), reason: REASON }),
    {
      world: world(
        {
          [REPAIRS]: chain(
            setLink(FRIEND, m(OTHER_INVITER)),
            // The latest record is an undo, so nothing stands to answer.
            undoLink(FRIEND, 1, m(OTHER_INVITER), null),
          ),
        },
        { [FRIEND]: { referred_by: m(INVITER) } },
      ),
    },
  ],
  [
    '310-the-same-inviter-held-after-a-set-to-another-is-no-change',
    apply(m(FRIEND), { inviter: m(INVITER), reason: REASON }),
    {
      world: world(
        { [REPAIRS]: chain(setLink(FRIEND, m(OTHER_INVITER))) },
        { [FRIEND]: { referred_by: m(INVITER) } },
      ),
    },
  ],
  [
    '311-a-friend-with-another-inviter-is-refused-and-nothing-is-written',
    apply(m(REFERRED_FRIEND), { inviter: m(INVITER), reason: REASON }),
  ],
  [
    '312-a-bonus-already-credited-is-refused-and-nothing-is-written',
    apply(m(FRIEND), { inviter: m(INVITER), reason: REASON }),
    { world: world({ [PAYOUTS]: [payoutRow(2, VN_INVITER, FRIEND)] }) },
  ],
  [
    '313-a-loop-is-refused-and-nothing-is-written',
    apply(m(FRIEND), { inviter: m(CHAIN_TOP), reason: REASON }),
  ],
  [
    '314-an-unknown-inviter-is-refused-and-nothing-is-written',
    apply(m(FRIEND), { inviter: 'GGCZZZ', reason: REASON }),
  ],
  [
    '315-a-reason-of-blanks-around-four-characters-is-refused-before-any-write',
    apply(m(FRIEND), { inviter: m(INVITER), reason: '   abcd   ' }),
  ],
  [
    '316-a-reason-under-five-characters-is-refused-by-the-body-check',
    apply(m(FRIEND), { inviter: m(INVITER), reason: 'abcd' }),
  ],
  [
    '317-a-reason-over-500-characters-is-refused-by-the-body-check',
    apply(m(FRIEND), { inviter: m(INVITER), reason: 'r'.repeat(501) }),
  ],
  [
    '318-a-reason-of-500-characters-is-accepted',
    apply(m(FRIEND), { inviter: m(INVITER), reason: 'r'.repeat(500) }),
  ],
  [
    '319-an-approver-is-refused',
    apply(m(FRIEND), { inviter: m(INVITER), reason: REASON }),
    { as: APPROVER },
  ],
  [
    '320-a-custom-role-with-money-permissions-is-refused',
    apply(m(FRIEND), { inviter: m(INVITER), reason: REASON }),
    { as: CUSTOM_WITH_EVERY_MONEY_PERMISSION },
  ],
  [
    '321-a-session-with-no-subject-is-refused',
    apply(m(FRIEND), { inviter: m(INVITER), reason: REASON }),
    { as: NO_SUBJECT },
  ],
  [
    '322-a-country-super-admin-repairs-a-friend-in-their-market',
    apply(m(FRIEND), { inviter: m(INVITER), reason: REASON }),
    { as: THAILAND },
  ],
  [
    '323-a-friend-outside-the-admins-markets-is-refused-before-any-write',
    apply(m(VN_FRIEND), { inviter: m(VN_INVITER), reason: REASON }),
    { as: THAILAND },
  ],
  [
    '324-an-unknown-friend-is-not-found',
    apply(m(NOBODY), { inviter: m(INVITER), reason: REASON }),
  ],
  [
    '325-another-writer-sets-the-inviter-first-and-the-retry-refuses',
    apply(m(FRIEND), { inviter: m(INVITER), reason: REASON }),
    {
      seam: {
        model: User.name,
        method: 'updateOne',
        write: theFriendsInviterIs(m(OTHER_INVITER)),
      },
    },
  ],
  [
    '326-another-writer-sets-the-same-inviter-first-and-the-retry-is-no-change',
    apply(m(FRIEND), { inviter: m(INVITER), reason: REASON }),
    {
      seam: {
        model: User.name,
        method: 'updateOne',
        write: theFriendsInviterIs(m(INVITER)),
      },
    },
  ],
  [
    '327-another-repair-takes-the-next-chain-number-first-and-the-retry-chains-after-it',
    apply(m(FRIEND), { inviter: m(INVITER), reason: REASON }),
    {
      world: world({
        [REPAIRS]: chain(setLink(REFERRED_FRIEND, m(OTHER_INVITER))),
      }),
      seam: {
        model: ReferralAttributionRepair.name,
        method: 'create',
        write: async (side) => {
          const [rival] = chain(
            setLink(REFERRED_FRIEND, m(OTHER_INVITER)),
            setLink(VN_FRIEND, m(VN_INVITER)),
          ).slice(1);
          await side
            .collection(REPAIRS)
            .insertOne({ ...rival, _id: repairId(0xc2) });
        },
      },
    },
  ],
  [
    '328-a-duplicate-chain-number-once-retries-in-a-new-transaction',
    apply(m(FRIEND), { inviter: m(INVITER), reason: REASON }),
    {
      fail: {
        model: ReferralAttributionRepair.name,
        method: 'create',
        nth: [1],
        error: 'duplicate',
      },
    },
  ],
  [
    '329-a-duplicate-chain-number-three-times-is-a-server-error',
    apply(m(FRIEND), { inviter: m(INVITER), reason: REASON }),
    {
      fail: {
        model: ReferralAttributionRepair.name,
        method: 'create',
        nth: [1, 2, 3],
        error: 'duplicate',
      },
    },
  ],
  [
    '330-the-member-write-refused-rolls-back-and-is-a-server-error',
    apply(m(FRIEND), { inviter: m(INVITER), reason: REASON }),
    {
      refuse: {
        collection: USERS,
        validator: { referred_by: { $ne: m(INVITER) } },
      },
    },
  ],
  [
    '331-the-join-points-write-refused-rolls-back-the-inviter',
    apply(m(FRIEND), { inviter: m(INVITER), reason: REASON }),
    {
      refuse: {
        collection: OUTBOX,
        validator: { event_type: { $ne: 'attribution_repaired' } },
      },
    },
  ],
  [
    '332-the-repair-record-refused-rolls-back-the-inviter-and-the-join-points',
    apply(m(FRIEND), { inviter: m(INVITER), reason: REASON }),
    { refuse: { collection: REPAIRS, validator: { seq: { $lt: 0 } } } },
  ],
  [
    '333-the-activity-entry-refused-rolls-back-every-write',
    apply(m(FRIEND), { inviter: m(INVITER), reason: REASON }),
    {
      refuse: {
        collection: ACTIVITY,
        validator: { action: { $ne: 'referral.attribution_repaired' } },
      },
    },
  ],
  [
    '334-the-credited-bonus-read-failing-inside-the-transaction-aborts-it',
    apply(m(FRIEND), { inviter: m(INVITER), reason: REASON }),
    {
      fail: {
        model: ReferralPayout.name,
        method: 'aggregate',
        nth: [1],
        error: 'store',
      },
    },
  ],

  // =============================================================== undo
  [
    '400-an-undo-removes-the-inviter-a-repair-added-and-chains-after-the-last-record',
    undo(hex(repairId(4)), { reason: UNDO_REASON }),
    {
      world: world(
        {
          [REPAIRS]: chain(
            setLink(REFERRED_FRIEND, m(OTHER_INVITER)),
            // An earlier repair of the friend, already undone: that undo is
            // not one of the record being undone now.
            setLink(FRIEND, m(OTHER_INVITER)),
            undoLink(FRIEND, 2, m(OTHER_INVITER), null),
            setLink(FRIEND, m(INVITER)),
          ),
        },
        { [FRIEND]: { referred_by: m(INVITER) } },
      ),
    },
  ],
  [
    '401-an-undo-of-a-record-that-replaced-an-inviter-puts-that-inviter-back',
    undo(hex(repairId(1)), { reason: UNDO_REASON }),
    {
      world: world(
        {
          [REPAIRS]: chain(setLink(FRIEND, m(INVITER), m(OTHER_INVITER))),
        },
        { [FRIEND]: { referred_by: m(INVITER) } },
      ),
    },
  ],
  [
    '402-a-second-undo-answers-the-standing-undo-and-writes-nothing',
    undo(hex(repairId(1)), { reason: UNDO_REASON }),
    {
      world: world({
        [REPAIRS]: chain(
          setLink(FRIEND, m(INVITER)),
          undoLink(FRIEND, 1, m(INVITER), null),
        ),
      }),
    },
  ],
  [
    '403-an-undo-of-an-undo-is-refused',
    undo(hex(repairId(2)), { reason: UNDO_REASON }),
    {
      world: world({
        [REPAIRS]: chain(
          setLink(FRIEND, m(INVITER)),
          undoLink(FRIEND, 1, m(INVITER), null),
        ),
      }),
    },
  ],
  [
    '404-an-unknown-repair-is-not-found',
    undo(hex(repairId(0x99)), { reason: UNDO_REASON }),
  ],
  [
    '405-a-repair-id-that-is-no-id-is-not-found',
    undo('not-a-repair-id', { reason: UNDO_REASON }),
  ],
  [
    '406-a-bonus-to-the-repaired-inviter-blocks-the-undo',
    undo(hex(repairId(1)), { reason: UNDO_REASON }),
    {
      world: world(
        {
          [REPAIRS]: chain(setLink(FRIEND, m(INVITER))),
          [PAYOUTS]: [
            payoutRow(2, INVITER, FRIEND, { voided_at: seededAt(160) }),
          ],
        },
        { [FRIEND]: { referred_by: m(INVITER) } },
      ),
    },
  ],
  [
    '407-a-bonus-to-another-inviter-does-not-block-the-undo',
    undo(hex(repairId(1)), { reason: UNDO_REASON }),
    {
      world: world(
        {
          [REPAIRS]: chain(setLink(FRIEND, m(INVITER))),
          [PAYOUTS]: [
            // Another inviter on this friend, and this inviter on another
            // friend: neither is the repaired pair.
            payoutRow(2, OTHER_INVITER, FRIEND),
            payoutRow(3, INVITER, REFERRED_FRIEND),
          ],
        },
        { [FRIEND]: { referred_by: m(INVITER) } },
      ),
    },
  ],
  [
    '408-join-points-awarded-to-the-repaired-inviter-block-the-undo',
    undo(hex(repairId(1)), { reason: UNDO_REASON }),
    {
      world: world(
        {
          [REPAIRS]: chain(setLink(FRIEND, m(INVITER))),
          [PROGRESS]: [
            progressRow(2, INVITER, FRIEND, 'joined', { active_award: true }),
          ],
        },
        { [FRIEND]: { referred_by: m(INVITER) } },
      ),
    },
  ],
  [
    '409-purchase-points-completed-for-the-repaired-inviter-block-the-undo',
    undo(hex(repairId(1)), { reason: UNDO_REASON }),
    {
      world: world(
        {
          [REPAIRS]: chain(setLink(FRIEND, m(INVITER))),
          [PROGRESS]: [
            progressRow(2, INVITER, FRIEND, 'purchased', { completed: true }),
          ],
        },
        { [FRIEND]: { referred_by: m(INVITER) } },
      ),
    },
  ],
  [
    '410-points-awarded-in-an-earlier-epoch-block-the-undo',
    undo(hex(repairId(1)), { reason: UNDO_REASON }),
    {
      world: world(
        {
          [REPAIRS]: chain(setLink(FRIEND, m(INVITER))),
          [PROGRESS]: [
            progressRow(2, INVITER, FRIEND, 'joined', { award_epoch: 2 }),
          ],
        },
        { [FRIEND]: { referred_by: m(INVITER) } },
      ),
    },
  ],
  [
    '411-progress-never-awarded-and-another-inviters-points-do-not-block',
    undo(hex(repairId(1)), { reason: UNDO_REASON }),
    {
      world: world(
        {
          [REPAIRS]: chain(setLink(FRIEND, m(INVITER))),
          [PROGRESS]: [
            progressRow(2, INVITER, FRIEND, 'joined'),
            progressRow(3, OTHER_INVITER, FRIEND, 'joined', {
              completed: true,
            }),
            progressRow(4, INVITER, REFERRED_FRIEND, 'joined', {
              active_award: true,
            }),
          ],
        },
        { [FRIEND]: { referred_by: m(INVITER) } },
      ),
    },
  ],
  [
    '412-an-account-event-still-waiting-blocks-the-undo',
    undo(hex(repairId(1)), { reason: UNDO_REASON }),
    {
      world: world(
        {
          [REPAIRS]: chain(setLink(FRIEND, m(INVITER))),
          [OUTBOX]: [outboxRow(2, FRIEND, { status: 'retryable' })],
        },
        { [FRIEND]: { referred_by: m(INVITER) } },
      ),
    },
  ],
  [
    '413-a-leased-account-event-blocks-the-undo',
    undo(hex(repairId(1)), { reason: UNDO_REASON }),
    {
      world: world(
        {
          [REPAIRS]: chain(setLink(FRIEND, m(INVITER))),
          [OUTBOX]: [outboxRow(2, FRIEND, { status: 'leased' })],
        },
        { [FRIEND]: { referred_by: m(INVITER) } },
      ),
    },
  ],
  [
    '414-a-settled-account-event-and-another-kind-of-event-do-not-block',
    undo(hex(repairId(1)), { reason: UNDO_REASON }),
    {
      world: world(
        {
          [REPAIRS]: chain(setLink(FRIEND, m(INVITER))),
          [OUTBOX]: [
            outboxRow(2, FRIEND, { status: 'completed' }),
            pendingConversionOutboxRow(3, FRIEND),
          ],
        },
        { [FRIEND]: { referred_by: m(INVITER) } },
      ),
    },
  ],
  [
    '415-a-friend-whose-inviter-changed-since-is-refused',
    undo(hex(repairId(1)), { reason: UNDO_REASON }),
    {
      world: world(
        { [REPAIRS]: chain(setLink(FRIEND, m(INVITER))) },
        { [FRIEND]: { referred_by: m(OTHER_INVITER) } },
      ),
    },
  ],
  [
    '416-the-join-points-a-repair-just-queued-make-its-undo-wait',
    undo(hex(repairId(1)), { reason: UNDO_REASON }),
    {
      world: world(
        {
          [REPAIRS]: chain(setLink(FRIEND, m(INVITER))),
          [OUTBOX]: [
            outboxRow(2, FRIEND, {
              source_event_id: repairedEventId(FRIEND),
              event_type: 'attribution_repaired',
            }),
          ],
        },
        { [FRIEND]: { referred_by: m(INVITER) } },
      ),
    },
  ],
  [
    '417-a-friend-outside-the-admins-markets-is-refused-before-the-transaction',
    undo(hex(repairId(1)), { reason: UNDO_REASON }),
    {
      as: THAILAND,
      world: world(
        { [REPAIRS]: chain(setLink(VN_FRIEND, m(VN_INVITER))) },
        { [VN_FRIEND]: { referred_by: m(VN_INVITER) } },
      ),
    },
  ],
  [
    '418-a-reason-of-blanks-around-four-characters-is-refused',
    undo(hex(repairId(1)), { reason: '  abcd  ' }),
    {
      world: world(
        { [REPAIRS]: chain(setLink(FRIEND, m(INVITER))) },
        { [FRIEND]: { referred_by: m(INVITER) } },
      ),
    },
  ],
  [
    '419-a-body-with-no-reason-is-refused',
    undo(hex(repairId(1)), {}),
    {
      world: world(
        { [REPAIRS]: chain(setLink(FRIEND, m(INVITER))) },
        { [FRIEND]: { referred_by: m(INVITER) } },
      ),
    },
  ],
  [
    '420-a-viewer-is-refused',
    undo(hex(repairId(1)), { reason: UNDO_REASON }),
    {
      as: VIEWER,
      world: world(
        { [REPAIRS]: chain(setLink(FRIEND, m(INVITER))) },
        { [FRIEND]: { referred_by: m(INVITER) } },
      ),
    },
  ],
  [
    '421-another-writer-moves-the-inviter-first-and-the-retry-refuses',
    undo(hex(repairId(1)), { reason: UNDO_REASON }),
    {
      world: world(
        { [REPAIRS]: chain(setLink(FRIEND, m(INVITER))) },
        { [FRIEND]: { referred_by: m(INVITER) } },
      ),
      seam: {
        model: User.name,
        method: 'updateOne',
        write: theFriendsInviterIs(m(OTHER_INVITER)),
      },
    },
  ],
  [
    '422-the-activity-entry-refused-rolls-back-the-undo',
    undo(hex(repairId(1)), { reason: UNDO_REASON }),
    {
      world: world(
        { [REPAIRS]: chain(setLink(FRIEND, m(INVITER))) },
        { [FRIEND]: { referred_by: m(INVITER) } },
      ),
      refuse: {
        collection: ACTIVITY,
        validator: { action: { $ne: 'referral.attribution_repair_undone' } },
      },
    },
  ],
  [
    '423-the-undo-record-refused-rolls-back-the-restored-inviter',
    undo(hex(repairId(1)), { reason: UNDO_REASON }),
    {
      world: world(
        { [REPAIRS]: chain(setLink(FRIEND, m(INVITER))) },
        { [FRIEND]: { referred_by: m(INVITER) } },
      ),
      refuse: {
        collection: REPAIRS,
        validator: { action: { $ne: 'undo' } },
      },
    },
  ],
];

/** The error a store failure answers. */
function storeError(kind: Failure['error']): Error {
  if (kind === 'duplicate') {
    return Object.assign(
      new Error('E11000 duplicate key error (synthetic): seq'),
      { code: 11000 },
    );
  }
  return new Error('synthetic store failure');
}

describeLocalMongo(
  'admin referral inviter repair routes, recorded on real MongoDB (#6405 Part Q1d-1)',
  () => {
    jest.setTimeout(120_000);
    let side: Connection;
    const sideConnection = (): Connection => side;
    const failures = callLog();

    const { replay, connection } = useAdminSlice(
      'admin-referral-attribution-repair',
      baseMongoUri!,
      {
        module: RepairRoutesRecordedModule,
        guards: [AuthAdminGuard],
        user: caller,
        mongo: { monitorCommands: true, autoIndex: false },
        // Unset, so join points are queued unless a step says otherwise.
        env: { [BRAKE]: undefined },
        // Row changes are read through the second connection.
        newRowsIn: [],
        effects: {
          commands: commandLog(() => connection()),
          rows: rowChanges(sideConnection),
          programme_reads: programmeReads.source,
          failures: failures.source,
          logs: everyLogEffect(),
        },
      },
    );

    beforeAll(async () => {
      side = await mongoose
        .createConnection(
          localMongoDatabaseUri(baseMongoUri!, connection().db!.databaseName),
          {
            autoIndex: false,
            autoCreate: false,
            serverSelectionTimeoutMS: 10_000,
          },
        )
        .asPromise();
      // Every collection and index exists before a seed, so a row the real
      // collection could not hold is refused here, no collection is first
      // made inside a transaction, and a `collMod` always finds its target.
      for (const model of Object.values(connection().models)) {
        await (model as Model<unknown>).createCollection();
        await (model as Model<unknown>).createIndexes();
      }
      await warmPool(connection());
    });

    afterAll(async () => {
      await side?.close();
    });

    it('uses each step number once', () => {
      const numbers = STEPS.map(([name]) => /^\d+/.exec(name)?.[0]);
      expect(numbers.every(Boolean)).toBe(true);
      expect(new Set(numbers).size).toBe(numbers.length);
    });

    async function seed(rows: World): Promise<void> {
      for (const name of WATCHED) {
        const target = side.collection(name);
        await target.deleteMany({});
        const docs = rows[name] ?? [];
        if (docs.length > 0) {
          await target.insertMany(docs.map((row) => ({ ...row })));
        }
      }
    }

    async function refusing(refusal: Refusal, go: () => Promise<void>) {
      await side.db!.command({
        collMod: refusal.collection,
        validator: refusal.validator,
        validationLevel: 'strict',
        validationAction: 'error',
      });
      try {
        await go();
      } finally {
        await side.db!.command({
          collMod: refusal.collection,
          validator: {},
          validationLevel: 'off',
        });
      }
    }

    /** The listed calls of `model[method]` reject when they run. */
    function failing(failure: Failure): jest.SpyInstance {
      const target = connection().model(failure.model) as unknown as Record<
        string,
        (...args: unknown[]) => unknown
      >;
      const original = target[failure.method];
      let calls = 0;
      return jest.spyOn(target, failure.method).mockImplementation(function (
        this: unknown,
        ...args: unknown[]
      ) {
        calls += 1;
        if (!failure.nth.includes(calls)) return original.apply(this, args);
        failures.record(`${failure.model}.${failure.method}`, {
          call: calls,
          error: failure.error,
        });
        if (failure.method === 'create') {
          return Promise.reject(storeError(failure.error));
        }
        const built = original.apply(this, args) as {
          exec: () => Promise<unknown>;
          session: (...a: unknown[]) => unknown;
        };
        built.exec = () => Promise.reject(storeError(failure.error));
        return built;
      });
    }

    it.each(STEPS)('%s', async (name, req, opts = {}) => {
      setStepClock(name, STEP_BASE);
      await seed((opts.world ?? baseWorld)());
      script.settings = opts.settings ?? DEFAULT_SETTINGS;
      pinObjectIds();
      const spies: jest.SpyInstance[] = [];
      if (opts.fail) spies.push(failing(opts.fail));
      const run = async () => {
        if (opts.seam?.method === 'create') {
          const seam = opts.seam;
          await atTheSeam(
            connection().model(seam.model),
            'create',
            () => seam.write(side),
            () => replay(name, req),
          );
          return;
        }
        if (opts.seam) {
          const seam = opts.seam;
          spies.push(
            beforeExec(connection().model(seam.model), seam.method, 1, () =>
              seam.write(side),
            ),
          );
        }
        await replay(name, req);
      };
      try {
        await withEnv(opts.env ?? {}, () =>
          asCaller(caller, opts.as ?? {}, () =>
            opts.refuse ? refusing(opts.refuse, run) : run(),
          ),
        );
      } finally {
        for (const spy of spies) spy.mockRestore();
      }
    });
  },
);
