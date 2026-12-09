import { Types } from 'mongoose';

import { DuplicateKeyError } from 'src/data-access/duplicate-key.error';
import type {
  TransactionPort,
  TransactionToken,
} from 'src/data-access/transaction.port';

import type { QuestProvisionalScoreEnginePort } from './quest-provisional-score.engine.port';
import {
  questReferralPointSourceFilter,
  questRefreshCandidateFilter,
} from './quest-provisional-score.point-source';
import { TRACKED_PENDING_POLICY } from './quest-provisional-score.policy';

/**
 * The contract every provisional-score engine store keeps (#6403 Part 6).
 * The MongoDB adapter runs it on a replica set. The fake store runs the same
 * suite in CI. A throwing stub fails these assertions: its message contains
 * {@link UNBUILT_ENGINE}, and a real store failure does not.
 *
 * Each list carries a row that misses the filter by one predicate, and one
 * row past the limit. A lease write names the row it may change and a second
 * key it must leave alone. A write that throws inside a transaction leaves
 * every earlier write of that transaction uncommitted.
 *
 * Since #6929's review: each read sends the filter the service sends, with
 * a decoy per predicate that a dropped predicate reaches first (in
 * insertion order and in every index), and rows stored without the fields a
 * predicate reads. Every id and date an answer carries is an ObjectId and a
 * Date. Each read the service makes inside a transaction reads through it:
 * a row committed outside after its first read stays unseen. Every score
 * and lease write commits and reads back.
 */

const UNBUILT_ENGINE = 'provisional-score store is not built';
export const ENGINE_STORE_DOWN = 'quest provisional score store down';

export type EngineCollection =
  | 'quests'
  | 'conversions'
  | 'points'
  | 'offers'
  | 'events'
  | 'states'
  | 'projections'
  | 'leases';

export type EngineStoreFault =
  'event' | 'state-update' | 'state-create' | 'projection' | 'acquire';

export interface EngineContractHarnessCapabilities {
  /** PostgreSQL `quests` (0030_quests.sql) has `name`, not `title`. */
  questNameField?: 'title' | 'name';
}

export interface EngineContractHarness {
  port(): QuestProvisionalScoreEnginePort;
  reset(): Promise<void>;
  seed(collection: EngineCollection, rows: Row[]): Promise<void>;
  rows(collection: EngineCollection): Promise<Row[]>;
  transactions(): TransactionPort;
  /** The same store, with one operation refusing. */
  broken(fault: EngineStoreFault): QuestProvisionalScoreEnginePort;
  isStoreFailure(error: unknown): boolean;
  capabilities?: EngineContractHarnessCapabilities;
}

type Row = Record<string, unknown>;

const NOW = new Date('2026-11-15T05:00:00.000Z');
const PAST = new Date('2026-11-15T04:00:00.000Z');
const FUTURE = new Date('2026-11-15T06:00:00.000Z');
const RENEWED = new Date('2026-11-15T06:30:00.000Z');

const QUEST = new Types.ObjectId('64b1000000000000000000a1');
const MEMBER = new Types.ObjectId('64b1000000000000000000b1');
const DECOY_USER = new Types.ObjectId('64b1000000000000000000b2');
// Decoys that sort before the member and the conversion, in insertion order
// and in every index the MongoDB leg builds (a dropped predicate then finds
// the decoy first, whichever plan the server picks).
const LOW_USER = new Types.ObjectId('64b1000000000000000000b0');
const CONVERSION = new Types.ObjectId('64b1000000000000000000c1');
const OTHER_CONVERSION = new Types.ObjectId('64b1000000000000000000c2');

const LEASE_KEY = 'quest-provisional-score:point-gap-scan:v1';
const OTHER_KEY = 'quest-provisional-score:point-gap-scan:other';

const POINT_EARLY = new Types.ObjectId('64b1000000000000000000d1');
const POINT_TIE = new Types.ObjectId('64b1000000000000000000d2');
const POINT_MID = new Types.ObjectId('64b1000000000000000000d3');
const POINT_LATE = new Types.ObjectId('64b1000000000000000000d4');
const POINT_REMOVE = new Types.ObjectId('64b1000000000000000000d5');
const POINT_OLD = new Types.ObjectId('64b1000000000000000000d6');

const PURCHASE_A = new Types.ObjectId('64b1000000000000000000d7');
const PURCHASE_B = new Types.ObjectId('64b1000000000000000000d8');
const PURCHASE_C = new Types.ObjectId('64b1000000000000000000d9');
const PURCHASE_REMOVE = new Types.ObjectId('64b1000000000000000000da');
const PURCHASE_OTHER = new Types.ObjectId('64b1000000000000000000db');
const PURCHASE_SIGNUP = new Types.ObjectId('64b1000000000000000000dc');

const OFFER_MATCH = new Types.ObjectId('64b1000000000000000000e1');
const OFFER_LOW = new Types.ObjectId('64b1000000000000000000e2');
const OFFER_DISABLED = new Types.ObjectId('64b1000000000000000000e3');
const OFFER_REJECTED = new Types.ObjectId('64b1000000000000000000e4');
const OFFER_PENDING = new Types.ObjectId('64b1000000000000000000e5');
const OFFER_OTHER_MERCHANT = new Types.ObjectId('64b1000000000000000000e6');
const OFFER_HIDDEN = new Types.ObjectId('64b1000000000000000000e7');

const QUEST_LIVE = new Types.ObjectId('64b1000000000000000000a3');
const QUEST_FROZEN = new Types.ObjectId('64b1000000000000000000a4');
const QUEST_LEGACY = new Types.ObjectId('64b1000000000000000000a5');

const STATE_ID = new Types.ObjectId('64b1000000000000000000f1');
const STATE_DECOY_ID = new Types.ObjectId('64b1000000000000000000f2');
const PROJECTION_OTHER_MEMBER = new Types.ObjectId('64b1000000000000000000f3');
const PROJECTION_OTHER_VERSION = new Types.ObjectId('64b1000000000000000000f4');
const PROJECTION_ID = new Types.ObjectId('64b1000000000000000000f5');

const HASH_STORED = 'a'.repeat(64);
const HASH_NEXT = 'd'.repeat(64);
const HASH_OTHER = 'c'.repeat(64);
const OBSERVED = new Date('2026-11-15T05:30:00.000Z');

let isStoreFailure: (error: unknown) => boolean = () => false;

async function answered<T>(pending: Promise<T>): Promise<T> {
  let failure: unknown;
  const value = await pending.catch((caught: unknown) => {
    failure = caught;
    return undefined;
  });
  expect(failure).toBeUndefined();
  return value as T;
}

async function expectStoreDown(run: () => Promise<unknown>): Promise<void> {
  const pending = run();
  await expect(pending).rejects.toBeInstanceOf(Error);
  await pending.catch((caught: unknown) => {
    const error = caught as Error;
    expect(error).toBeInstanceOf(Error);
    expect(error).not.toBeInstanceOf(TypeError);
    expect(error.message).not.toContain(UNBUILT_ENGINE);
    expect(isStoreFailure(caught)).toBe(true);
  });
}

function text(value: unknown): string {
  if (
    value !== null &&
    typeof value === 'object' &&
    'toHexString' in value &&
    typeof (value as { toHexString?: unknown }).toHexString === 'function'
  ) {
    return (value as { toHexString: () => string }).toHexString();
  }
  return String(value);
}

function when(value: unknown): number {
  if (value instanceof Date) return value.getTime();
  return new Date(String(value)).getTime();
}

/**
 * A stored value in a form two stores can be compared by: ids as `$oid`,
 * dates as `$date`, keys sorted. A string id or an ISO string stays a
 * string, so it never equals the typed value it replaced.
 */
function canonical(value: unknown): unknown {
  if (value instanceof Types.ObjectId) return { $oid: value.toHexString() };
  if (value instanceof Date) return { $date: value.toISOString() };
  if (Array.isArray(value)) return value.map(canonical);
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value as Row)
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([key, each]) => [key, canonical(each)]),
    );
  }
  return value;
}

async function keys(
  h: EngineContractHarness,
  collection: EngineCollection,
  field: string,
): Promise<string[]> {
  const stored = await h.rows(collection);
  return stored.map((row) => String(row[field]));
}

function eventDoc(eventKey: string): Row {
  return {
    event_key: eventKey,
    quest_id: QUEST,
    conversion_id: CONVERSION,
    canonical_provider_identity: 'involve:default:640301',
    user_id: MEMBER,
    status: 'tracked',
    classification: 'tracked',
    reason: 'tracked',
    frozen_score: 10,
    delta: 10,
    epoch: 1,
    fx_currency: 'THB',
    fx_rate_to_thb: 1,
    fx_source: 'identity',
    fx_as_of: NOW,
    source_payload_hash: 'a'.repeat(64),
    score_input_hash: 'b'.repeat(64),
    score_conversion_at: NOW,
    observed_at: NOW,
    projection_version: 1,
  };
}

function stateDoc(status: string): Row {
  return {
    quest_id: QUEST,
    conversion_id: CONVERSION,
    canonical_provider_identity: 'involve:default:640301',
    user_id: MEMBER,
    projection_version: 1,
    status,
    classification: 'tracked',
    reason: 'tracked',
    score_active: true,
    frozen_score: 10,
    fx_currency: 'THB',
    fx_rate_to_thb: 1,
    fx_source: 'identity',
    fx_as_of: NOW,
    epoch: 1,
    merchant_id: 8,
    source_payload_hash: 'a'.repeat(64),
    last_observed_at: NOW,
  };
}

function projectionUpdate(score: number): Row {
  return {
    $set: {
      quest_id: QUEST,
      user_id: MEMBER,
      projection_version: 1,
      conversion_points: score,
      merchant_bonus_points: 0,
      threshold_bonus_points: 0,
      referral_points: 0,
      social_points: 0,
      score,
      active_merchant_ids: [],
      source_high_water: '0',
      point_source_high_water: '0',
      projected_at: NOW,
    },
  };
}

const projectionFilter = {
  quest_id: QUEST,
  projection_version: 1,
  user_id: MEMBER,
};

/**
 * The state applyPreparedInSession writes after a transition: every field
 * of its `nextState`, each different from stateDoc's.
 */
function nextStateDoc(): Row {
  return {
    canonical_provider_identity: 'involve:default:640302',
    user_id: MEMBER,
    projection_version: 1,
    status: 'approved',
    classification: 'tracked_approved',
    reason: 'provider_approved',
    score_active: false,
    frozen_score: 37.5,
    fx_currency: 'USD',
    fx_rate_to_thb: 35.25,
    fx_source: 'bot_reference',
    fx_as_of: OBSERVED,
    epoch: 2,
    merchant_id: 9,
    source_payload_hash: HASH_NEXT,
    score_input_hash: 'e'.repeat(64),
    score_conversion_at: PAST,
    last_observed_at: OBSERVED,
    source_transition_version: 3,
  };
}

/** The update rebuildInToken sends: its `$set` and its `$setOnInsert`. */
function projectionWrite(score: number): { $set: Row; $setOnInsert: Row } {
  return {
    $set: {
      conversion_points: 290,
      merchant_bonus_points: 12,
      threshold_bonus_points: 50,
      referral_points: 5,
      social_points: 7,
      score,
      active_merchant_ids: [8, 9],
      source_high_water: 'f'.repeat(64),
      point_source_high_water: '9'.repeat(64),
      projected_at: OBSERVED,
    },
    $setOnInsert: { quest_id: QUEST, user_id: MEMBER, projection_version: 1 },
  };
}

/** The filter rebuildInToken sends, in its key order. */
const memberProjection = {
  quest_id: QUEST,
  user_id: MEMBER,
  projection_version: 1,
};

function projectionRow(
  id: Types.ObjectId,
  userId: Types.ObjectId,
  version: number,
  score: number,
): Row {
  return {
    _id: id,
    quest_id: QUEST,
    user_id: userId,
    projection_version: version,
    conversion_points: score,
    merchant_bonus_points: 0,
    threshold_bonus_points: 0,
    referral_points: 0,
    social_points: 0,
    score,
    active_merchant_ids: [],
    source_high_water: '0',
    point_source_high_water: '0',
    projected_at: PAST,
  };
}

/** A fixed id for a case's own rows: `64b1`, sixteen zeros, four hex digits. */
function oid(suffix: number): Types.ObjectId {
  return new Types.ObjectId(
    `64b10000000000000000${suffix.toString(16).padStart(4, '0')}`,
  );
}

/** A row stored without the named fields (the driver inserts it as is). */
function without(row: Row, ...names: string[]): Row {
  const copy = { ...row };
  for (const name of names) delete copy[name];
  return copy;
}

/** A field by its dotted path. */
function at(row: unknown, path: string): unknown {
  return path
    .split('.')
    .reduce<unknown>(
      (value, key) =>
        value !== null && typeof value === 'object'
          ? (value as Row)[key]
          : undefined,
      row,
    );
}

/**
 * Every id and date an answer carries keeps main's type, an ObjectId and a
 * Date, never the string another store might return (#6929 review M2).
 */
function expectTyped(
  row: unknown,
  typed: { ids?: string[]; dates?: string[] },
): void {
  for (const path of typed.ids ?? []) {
    expect([path, at(row, path)]).toEqual([path, expect.any(Types.ObjectId)]);
  }
  for (const path of typed.dates ?? []) {
    expect([path, at(row, path)]).toEqual([path, expect.any(Date)]);
  }
}

const LOW_CONVERSION = new Types.ObjectId('64b1000000000000000000c0');
const WINDOW = {
  window_start_at: new Date('2026-11-01T00:00:00.000Z'),
  window_end_exclusive_at: new Date('2026-12-01T00:00:00.000Z'),
};
const IN_WINDOW = new Date('2026-11-10T00:00:00.000Z');
const BEFORE_WINDOW = new Date('2026-10-31T23:59:59.000Z');

/** The count applyPreparedInSession runs before it picks a replay key. */
const compensationFilter = {
  quest_id: QUEST,
  conversion_id: CONVERSION,
  projection_version: 1,
  source_payload_hash: HASH_STORED,
  event_kind: 'operator_compensation',
};

function compensationEvent(eventKey: string, extra: Row = {}): Row {
  return {
    ...eventDoc(eventKey),
    event_kind: 'operator_compensation',
    ...extra,
  };
}

/** The filter merchantBonuses sends when no brand is hidden. */
function offerFilter(merchantIds: number[]): Row {
  return {
    merchant_id: { $in: merchantIds },
    extra_point: { $gt: 1 },
    disabled: { $ne: true },
    status: { $nin: ['pending_review', 'rejected'] },
  };
}

/** The social filter pointSourcesInToken sends. */
function socialFilter(userId: Types.ObjectId): Row {
  return {
    user_id: userId,
    action: { $regex: '^reward_quest_social' },
    type: 'add',
    updatedAt: {
      $gte: WINDOW.window_start_at,
      $lt: WINDOW.window_end_exclusive_at,
    },
  };
}

/** The filter refreshPointDerivedProjection sends for its candidate quests. */
function refreshQuestFilter(
  allowlist: Types.ObjectId[],
  sourceAt: Date,
  awardQuestId: string | null,
  graceAfter: Date,
): Row {
  return {
    ...questRefreshCandidateFilter(allowlist, sourceAt, awardQuestId),
    'provisional_scoring.policy': TRACKED_PENDING_POLICY,
    'provisional_scoring.state': { $in: ['shadow', 'live'] },
    'provisional_scoring.arrival_grace_end_at': { $gt: graceAfter },
  };
}

/** The scanner's page filter after a page that stopped at `cursorId`. */
function scanFilterAfter(from: Date, now: Date, cursorId: Types.ObjectId): Row {
  return {
    $and: [
      {
        $or: [
          { action: 'referral', type: 'add' },
          { action: { $regex: '^reward_quest_social' }, type: 'add' },
          {
            action: 'quest_task_v2',
            type: { $in: ['add', 'remove'] },
            idempotency_key: { $regex: ':referrer:' },
          },
        ],
      },
      {
        $or: [
          { updatedAt: { $gt: from, $lte: now } },
          { updatedAt: from, _id: { $gt: cursorId } },
        ],
      },
    ],
  };
}

/**
 * What an acquire answers: the lease as written, held by owner-a until
 * RENEWED (the row after the write, never the one before).
 */
function expectWonLease(won: unknown): void {
  expect(won).not.toBeNull();
  const row = won as Row;
  expect(row.owner_token).toBe('owner-a');
  expect(when(row.expires_at)).toBe(RENEWED.getTime());
  expectTyped(row, { ids: ['_id'], dates: ['expires_at'] });
}

/** The named fields of a row, in `canonical` form. */
function fields(row: unknown, names: string[]): unknown {
  const value = (row ?? {}) as Row;
  return canonical(
    Object.fromEntries(names.map((name) => [name, value[name]])),
  );
}

function byId(rows: Row[], id: Types.ObjectId): Row | undefined {
  return rows.find((row) => text(row._id) === id.toHexString());
}

function lease(key: string, owner: string, expiresAt: Date | undefined): Row {
  const row: Row = { lease_key: key, owner_token: owner };
  if (expiresAt) row.expires_at = expiresAt;
  return row;
}

function point(id: Types.ObjectId, updatedAt: Date, extra: Row = {}): Row {
  return {
    _id: id,
    user_id: MEMBER,
    point: 1,
    action: 'referral',
    type: 'add',
    updatedAt,
    createdAt: updatedAt,
    idempotency_key: `referral:add:${id.toHexString()}`,
    note: 'secret',
    ...extra,
  };
}

function offer(id: Types.ObjectId, extra: Row): Row {
  return {
    _id: id,
    merchant_id: 8,
    extra_point: 4,
    disabled: false,
    status: 'approved',
    offer_name: 'Shop',
    source: 'involve',
    offer_id: Number.parseInt(id.toHexString().slice(-4), 16),
    ...extra,
  };
}

export function describeEnginePortContract(
  name: string,
  harness: () => EngineContractHarness,
): void {
  describe(`QuestProvisionalScoreEnginePort contract (${name})`, () => {
    let h: EngineContractHarness;

    beforeAll(() => {
      h = harness();
      isStoreFailure = (error) => h.isStoreFailure(error);
    });

    beforeEach(async () => {
      await h.reset();
    });

    it('returns the quest it was asked for, and null when there is none', async () => {
      const questNameKey = h.capabilities?.questNameField ?? 'title';
      await h.seed('quests', [
        { _id: QUEST, [questNameKey]: 'June' },
        { _id: QUEST_LEGACY, [questNameKey]: 'legacy' },
      ]);
      const found = (await answered(h.port().findQuestById(QUEST))) as Row;
      expect(found[questNameKey]).toBe('June');
      expectTyped(found, { ids: ['_id'] });
      expect(await answered(h.port().findQuestById(QUEST_FROZEN))).toBeNull();
    });

    it('returns a legacy quest row that has no version field', async () => {
      const questNameKey = h.capabilities?.questNameField ?? 'title';
      await h.seed('quests', [{ _id: QUEST_LEGACY, [questNameKey]: 'legacy' }]);
      const found = (await answered(
        h.port().findQuestById(QUEST_LEGACY),
      )) as Row;
      expect(found[questNameKey]).toBe('legacy');
      expect(found.__v).toBeUndefined();
    });

    it('a bad quest id is the model cast error', async () => {
      await expect(
        Promise.resolve().then(() =>
          h.port().findQuestById('not-an-object-id'),
        ),
      ).rejects.toThrow(/Cast to ObjectId/);
    });

    it('the state read keeps the conversion it was asked for', async () => {
      await h.seed('states', [
        stateDoc('member'),
        {
          ...stateDoc('decoy'),
          conversion_id: OTHER_CONVERSION,
          user_id: DECOY_USER,
        },
      ]);
      const found = (await answered(
        h.port().findState({
          quest_id: QUEST,
          projection_version: 1,
          conversion_id: CONVERSION,
        }),
      )) as Row;
      expect(found.status).toBe('member');
    });

    it('purchase points keep every predicate and stop at two', async () => {
      await h.seed('points', [
        // A purchase point stored without a conversion (the field is
        // optional on Point).
        point(oid(0x1081), NOW, { action: 'purchase' }),
        point(PURCHASE_REMOVE, NOW, {
          type: 'remove',
          conversion_id: 640301,
          action: 'purchase',
        }),
        point(PURCHASE_SIGNUP, NOW, {
          conversion_id: 640301,
          action: 'signup',
        }),
        point(PURCHASE_OTHER, NOW, {
          conversion_id: 640302,
          action: 'purchase',
        }),
        point(PURCHASE_A, NOW, { conversion_id: 640301, action: 'purchase' }),
        point(PURCHASE_B, NOW, { conversion_id: 640301, action: 'purchase' }),
        point(PURCHASE_C, NOW, { conversion_id: 640301, action: 'purchase' }),
      ]);
      const rows = (await answered(
        h.port().findPurchasePoints(640301),
      )) as Row[];
      expect(rows.map((row) => text(row._id))).toEqual([
        PURCHASE_A.toHexString(),
        PURCHASE_B.toHexString(),
      ]);
      expect(rows.every((row) => row.action === undefined)).toBe(true);
      expect(rows.every((row) => row.note === undefined)).toBe(true);
      expect(rows.map((row) => row.point)).toEqual([1, 1]);
      for (const row of rows) expectTyped(row, { ids: ['_id', 'user_id'] });
    });

    it('offer reads honour every predicate and omit the unselected fields', async () => {
      await h.seed('offers', [
        offer(OFFER_MATCH, {}),
        offer(OFFER_LOW, { extra_point: 1 }),
        offer(OFFER_DISABLED, { disabled: true }),
        offer(OFFER_REJECTED, { status: 'rejected' }),
        offer(OFFER_PENDING, { status: 'pending_review' }),
        offer(OFFER_OTHER_MERCHANT, { merchant_id: 9 }),
        offer(OFFER_HIDDEN, {}),
      ]);
      const rows = (await answered(
        h.port().findOffers({
          merchant_id: { $in: [8] },
          extra_point: { $gt: 1 },
          disabled: { $ne: true },
          status: { $nin: ['pending_review', 'rejected'] },
          _id: { $nin: [OFFER_HIDDEN] },
        }),
      )) as Row[];
      expect(rows.map((row) => text(row._id))).toEqual([
        OFFER_MATCH.toHexString(),
      ]);
      expect(rows[0]?.offer_name).toBeUndefined();
      expect(rows[0]?.extra_point).toBe(4);
      expectTyped(rows[0], { ids: ['_id'] });
    });

    it('point reads keep the member and omit the unselected fields', async () => {
      await h.seed('points', [
        point(POINT_EARLY, NOW, { type: 'add', action: 'referral' }),
        point(POINT_REMOVE, NOW, { type: 'remove', action: 'referral' }),
        point(POINT_MID, NOW, { user_id: DECOY_USER }),
      ]);
      const rows = (await answered(
        h
          .port()
          .findPoints({ user_id: MEMBER, type: 'add', action: 'referral' }),
      )) as Row[];
      expect(rows.map((row) => text(row._id))).toEqual([
        POINT_EARLY.toHexString(),
      ]);
      expect(rows[0]?.note).toBeUndefined();
      expect(text(rows[0]?.user_id)).toBe(MEMBER.toHexString());
      expectTyped(rows[0], {
        ids: ['_id', 'user_id'],
        dates: ['createdAt', 'updatedAt'],
      });
    });

    it('quest reads keep the live window and omit the unselected fields', async () => {
      await h.seed('quests', [
        {
          _id: QUEST_LIVE,
          internal_note: 'secret',
          provisional_scoring: { state: 'live', policy: 'tracked_pending' },
        },
        {
          _id: QUEST_FROZEN,
          internal_note: 'secret',
          provisional_scoring: { state: 'frozen', policy: 'tracked_pending' },
        },
      ]);
      const rows = (await answered(
        h.port().findQuests({
          'provisional_scoring.state': { $in: ['shadow', 'live'] },
        }),
      )) as Row[];
      expect(rows.map((row) => text(row._id))).toEqual([
        QUEST_LIVE.toHexString(),
      ]);
      const live = rows[0];
      if (!live) throw new Error('missing live quest');
      expectTyped(live, { ids: ['_id'] });
      expect(live.internal_note).toBeUndefined();
      expect((live.provisional_scoring as Row).state).toBe('live');
    });

    const scanFilter = {
      $and: [
        {
          $or: [
            { action: 'referral', type: 'add' },
            { action: { $regex: '^reward_quest_social' }, type: 'add' },
            {
              action: 'quest_task_v2',
              type: { $in: ['add', 'remove'] },
              idempotency_key: { $regex: ':referrer:' },
            },
          ],
        },
        {
          updatedAt: {
            $gt: new Date('2026-11-15T04:30:00.000Z'),
            $lte: NOW,
          },
        },
      ],
    };

    async function seedScanRows(): Promise<void> {
      const early = new Date('2026-11-15T04:58:00.000Z');
      const mid = new Date('2026-11-15T04:59:00.000Z');
      const late = new Date('2026-11-15T04:59:30.000Z');
      await h.seed('points', [
        point(POINT_REMOVE, early, { type: 'remove' }),
        point(POINT_LATE, late),
        point(POINT_EARLY, early),
        point(POINT_OLD, PAST),
        point(POINT_TIE, early),
        point(POINT_MID, mid),
      ]);
    }

    it('the scan stops at the limit', async () => {
      await seedScanRows();
      const limited = (await answered(
        h.port().scanPointGap(scanFilter, 2),
      )) as Row[];
      expect(limited.map((row) => text(row._id))).toEqual([
        POINT_EARLY.toHexString(),
        POINT_TIE.toHexString(),
      ]);
    });

    it('the scan returns the earliest rows, including a tied id', async () => {
      await seedScanRows();
      const ordered = (await answered(
        h.port().scanPointGap(scanFilter, 10),
      )) as Row[];
      expect(ordered.map((row) => text(row._id))).toEqual([
        POINT_EARLY.toHexString(),
        POINT_TIE.toHexString(),
        POINT_MID.toHexString(),
        POINT_LATE.toHexString(),
      ]);
      for (const row of ordered) {
        expectTyped(row, {
          ids: ['_id', 'user_id'],
          dates: ['updatedAt', 'createdAt'],
        });
      }
    });

    it('an empty lease is taken, and another key stays put', async () => {
      await h.seed('leases', [lease(OTHER_KEY, 'decoy', FUTURE)]);
      const won = await answered(
        h.port().acquirePointGapLease(LEASE_KEY, NOW, 'owner-a', RENEWED),
      );
      expectWonLease(won);
      const stored = await h.rows('leases');
      const mine = stored.find((row) => row.lease_key === LEASE_KEY);
      const other = stored.find((row) => row.lease_key === OTHER_KEY);
      expect(mine?.owner_token).toBe('owner-a');
      expect(when(mine?.expires_at)).toBe(RENEWED.getTime());
      expect(other?.owner_token).toBe('decoy');
      expect(when(other?.expires_at)).toBe(FUTURE.getTime());
    });

    it('a held lease is left with its owner', async () => {
      await h.seed('leases', [
        lease(OTHER_KEY, 'decoy', FUTURE),
        lease(LEASE_KEY, 'owner-held', FUTURE),
      ]);
      const answer = await answered(
        h.port().acquirePointGapLease(LEASE_KEY, NOW, 'owner-a', RENEWED),
      );
      expect(answer).toBeNull();
      const stored = await h.rows('leases');
      const mine = stored.find((row) => row.lease_key === LEASE_KEY);
      expect(mine?.owner_token).toBe('owner-held');
      expect(when(mine?.expires_at)).toBe(FUTURE.getTime());
      expect(
        stored.find((row) => row.lease_key === OTHER_KEY)?.owner_token,
      ).toBe('decoy');
    });

    it('an expired lease is taken and another expired key stays', async () => {
      await h.seed('leases', [
        lease(OTHER_KEY, 'decoy', PAST),
        lease(LEASE_KEY, 'owner-old', PAST),
      ]);
      const won = await answered(
        h.port().acquirePointGapLease(LEASE_KEY, NOW, 'owner-a', RENEWED),
      );
      expectWonLease(won);
      const stored = await h.rows('leases');
      const mine = stored.find((row) => row.lease_key === LEASE_KEY);
      const other = stored.find((row) => row.lease_key === OTHER_KEY);
      expect(mine?.owner_token).toBe('owner-a');
      expect(when(mine?.expires_at)).toBe(RENEWED.getTime());
      expect(other?.owner_token).toBe('decoy');
      expect(when(other?.expires_at)).toBe(PAST.getTime());
    });

    it('a lease with no expiry is taken and another key with no expiry stays', async () => {
      await h.seed('leases', [
        lease(OTHER_KEY, 'decoy', undefined),
        lease(LEASE_KEY, 'owner-open', undefined),
      ]);
      const won = await answered(
        h.port().acquirePointGapLease(LEASE_KEY, NOW, 'owner-a', RENEWED),
      );
      expectWonLease(won);
      const stored = await h.rows('leases');
      expect(
        stored.find((row) => row.lease_key === LEASE_KEY)?.owner_token,
      ).toBe('owner-a');
      expect(
        stored.find((row) => row.lease_key === OTHER_KEY)?.owner_token,
      ).toBe('decoy');
    });

    it('the same owner takes the lease before it expires', async () => {
      await h.seed('leases', [lease(LEASE_KEY, 'owner-a', FUTURE)]);
      const won = await answered(
        h.port().acquirePointGapLease(LEASE_KEY, NOW, 'owner-a', RENEWED),
      );
      expectWonLease(won);
      const mine = (await h.rows('leases')).find(
        (row) => row.lease_key === LEASE_KEY,
      );
      expect(mine?.owner_token).toBe('owner-a');
      expect(when(mine?.expires_at)).toBe(RENEWED.getTime());
    });

    it('two acquires at once: one wins, the other is null, and the expiry is the winner', async () => {
      await h.seed('leases', [lease(OTHER_KEY, 'decoy', FUTURE)]);
      const expiryA = new Date('2026-11-15T06:10:00.000Z');
      const expiryB = new Date('2026-11-15T06:20:00.000Z');
      const [a, b] = await answered(
        Promise.all([
          h.port().acquirePointGapLease(LEASE_KEY, NOW, 'owner-a', expiryA),
          h.port().acquirePointGapLease(LEASE_KEY, NOW, 'owner-b', expiryB),
        ]),
      );
      const results = [a, b];
      expect(results.filter((row) => row === null)).toHaveLength(1);
      expect(results.filter((row) => row !== null)).toHaveLength(1);
      const stored = (await h.rows('leases')).filter(
        (row) => row.lease_key === LEASE_KEY,
      );
      expect(stored).toHaveLength(1);
      const owner = stored[0]?.owner_token;
      expect(owner === 'owner-a' || owner === 'owner-b').toBe(true);
      expect(when(stored[0]?.expires_at)).toBe(
        (owner === 'owner-a' ? expiryA : expiryB).getTime(),
      );
      expect(
        (await h.rows('leases')).find((row) => row.lease_key === OTHER_KEY)
          ?.owner_token,
      ).toBe('decoy');
    });

    it('a store error other than a duplicate key is rethrown', async () => {
      await expectStoreDown(() =>
        h
          .broken('acquire')
          .acquirePointGapLease(LEASE_KEY, NOW, 'owner-a', RENEWED),
      );
      expect(await h.rows('leases')).toEqual([]);
    });

    it('another owner does not renew the lease', async () => {
      await h.seed('leases', [
        lease(LEASE_KEY, 'owner-a', FUTURE),
        lease(OTHER_KEY, 'decoy', FUTURE),
      ]);
      const renewed = await answered(
        h.port().renewPointGapLease(LEASE_KEY, 'owner-b', RENEWED),
      );
      expect(renewed.matchedCount).toBe(0);
      const stored = await h.rows('leases');
      expect(
        when(stored.find((row) => row.lease_key === LEASE_KEY)?.expires_at),
      ).toBe(FUTURE.getTime());
      expect(
        stored.find((row) => row.lease_key === OTHER_KEY)?.owner_token,
      ).toBe('decoy');
    });

    it('the owner renews only its own lease', async () => {
      await h.seed('leases', [
        lease(LEASE_KEY, 'owner-a', FUTURE),
        lease(OTHER_KEY, 'owner-a', FUTURE),
      ]);
      const renewed = await answered(
        h.port().renewPointGapLease(LEASE_KEY, 'owner-a', RENEWED),
      );
      expect(renewed.matchedCount).toBe(1);
      const stored = await h.rows('leases');
      expect(
        when(stored.find((row) => row.lease_key === LEASE_KEY)?.expires_at),
      ).toBe(RENEWED.getTime());
      expect(
        when(stored.find((row) => row.lease_key === OTHER_KEY)?.expires_at),
      ).toBe(FUTURE.getTime());
    });

    it('a checkpoint clears the error on that lease only', async () => {
      await h.seed('leases', [
        {
          ...lease(LEASE_KEY, 'owner-a', FUTURE),
          last_error_code: 'point_gap_scan_failed',
        },
        {
          ...lease(OTHER_KEY, 'owner-a', FUTURE),
          last_error_code: 'leave-me',
        },
      ]);
      await answered(
        h.port().updatePointGapLease(
          { lease_key: LEASE_KEY, owner_token: 'owner-a' },
          {
            $set: { expires_at: NOW, last_completed_at: NOW },
            $unset: { last_error_code: 1 },
          },
        ),
      );
      const stored = await h.rows('leases');
      const mine = stored.find((row) => row.lease_key === LEASE_KEY);
      expect(mine?.last_error_code).toBeUndefined();
      expect(when(mine?.last_completed_at)).toBe(NOW.getTime());
      expect(
        stored.find((row) => row.lease_key === OTHER_KEY)?.last_error_code,
      ).toBe('leave-me');
    });

    // The scanner's checkpoint and failure release name the lease and its
    // holder (#6929 review H2). A scanner whose lease expired mid-page and
    // was taken by another must not move the new holder's expiry or cursor.
    it('a checkpoint leaves the lease another owner holds unchanged', async () => {
      await h.seed('leases', [
        lease(OTHER_KEY, 'owner-a', FUTURE),
        {
          ...lease(LEASE_KEY, 'owner-b', FUTURE),
          last_completed_at: PAST,
          last_completed_id: POINT_EARLY,
          last_error_code: 'held-by-b',
        },
      ]);
      const before = canonical(await h.rows('leases'));
      await answered(
        h.port().updatePointGapLease(
          { lease_key: LEASE_KEY, owner_token: 'owner-a' },
          {
            $set: {
              last_completed_at: NOW,
              point_scan_completed_at: NOW,
              expires_at: NOW,
            },
            $unset: { last_error_code: 1, last_completed_id: 1 },
          },
        ),
      );
      expect(canonical(await h.rows('leases'))).toEqual(before);
    });

    it('a failure release leaves the lease another owner holds unchanged', async () => {
      await h.seed('leases', [
        lease(OTHER_KEY, 'owner-a', FUTURE),
        { ...lease(LEASE_KEY, 'owner-b', FUTURE), last_completed_at: PAST },
      ]);
      const before = canonical(await h.rows('leases'));
      await answered(
        h.port().updatePointGapLease(
          { lease_key: LEASE_KEY, owner_token: 'owner-a' },
          {
            $set: { expires_at: NOW, last_error_code: 'point_gap_scan_failed' },
          },
        ),
      );
      expect(canonical(await h.rows('leases'))).toEqual(before);
    });

    it("the holder's checkpoint unsets fields the lease lacks and keeps the other key", async () => {
      await h.seed('leases', [
        {
          ...lease(OTHER_KEY, 'owner-a', FUTURE),
          point_scan_completed_at: PAST,
        },
        { ...lease(LEASE_KEY, 'owner-a', FUTURE), last_completed_at: PAST },
      ]);
      await answered(
        h.port().updatePointGapLease(
          { lease_key: LEASE_KEY, owner_token: 'owner-a' },
          {
            $set: {
              last_completed_at: NOW,
              last_completed_id: POINT_LATE,
              expires_at: NOW,
            },
            $unset: { last_error_code: 1, point_scan_completed_at: 1 },
          },
        ),
      );
      const stored = await h.rows('leases');
      const mine = stored.find((row) => row.lease_key === LEASE_KEY) ?? {};
      expect(mine.owner_token).toBe('owner-a');
      expect(mine.last_completed_id).toBeInstanceOf(Types.ObjectId);
      expect(text(mine.last_completed_id)).toBe(POINT_LATE.toHexString());
      expect(mine.last_completed_at).toBeInstanceOf(Date);
      expect(when(mine.last_completed_at)).toBe(NOW.getTime());
      expect(when(mine.expires_at)).toBe(NOW.getTime());
      expect('last_error_code' in mine).toBe(false);
      expect('point_scan_completed_at' in mine).toBe(false);
      const other = stored.find((row) => row.lease_key === OTHER_KEY) ?? {};
      expect(when(other.point_scan_completed_at)).toBe(PAST.getTime());
      expect(when(other.expires_at)).toBe(FUTURE.getTime());
    });

    it('a read inside the transaction sees the uncommitted event', async () => {
      let seen = '';
      let counted = -1;
      await expect(
        h.transactions().run(async (tx) => {
          await h.port().createEvent(eventDoc('fresh'), tx);
          const found = (await h
            .port()
            .findEvent({ event_key: 'fresh' }, tx)) as Row | null;
          seen = String(found?.event_key ?? '');
          counted = await h.port().countEvents({ event_key: 'fresh' }, tx);
          throw new Error(ENGINE_STORE_DOWN);
        }),
      ).rejects.toThrow(ENGINE_STORE_DOWN);
      expect(seen).toBe('fresh');
      expect(counted).toBe(1);
      expect(await keys(h, 'events', 'event_key')).toEqual([]);
    });

    it('a refused projection write rolls the event and the state back', async () => {
      let after = false;
      await expect(
        h.transactions().run(async (tx) => {
          await h.port().createEvent(eventDoc('fresh'), tx);
          await h.port().createState(stateDoc('tracked'), tx);
          await h
            .broken('projection')
            .upsertProjection(projectionFilter, projectionUpdate(15), tx);
          after = true;
        }),
      ).rejects.toThrow(ENGINE_STORE_DOWN);
      expect(after).toBe(false);
      expect(await keys(h, 'events', 'event_key')).toEqual([]);
      expect(await keys(h, 'states', 'status')).toEqual([]);
      expect(await h.rows('projections')).toEqual([]);
    });

    it('a refused event write rolls the state change back', async () => {
      await h.seed('states', [stateDoc('tracked')]);
      let after = false;
      await expect(
        h.transactions().run(async (tx) => {
          await h.port().updateState(
            {
              quest_id: QUEST,
              projection_version: 1,
              conversion_id: CONVERSION,
            },
            { $set: { status: 'changed' } },
            tx,
          );
          await h.broken('event').createEvent(eventDoc('fresh'), tx);
          after = true;
        }),
      ).rejects.toThrow(ENGINE_STORE_DOWN);
      expect(after).toBe(false);
      expect(await keys(h, 'states', 'status')).toEqual(['tracked']);
      expect(await keys(h, 'events', 'event_key')).toEqual([]);
    });

    it('a refused event write rolls the new state back', async () => {
      let after = false;
      await expect(
        h.transactions().run(async (tx) => {
          await h.port().createState(stateDoc('tracked'), tx);
          await h.broken('event').createEvent(eventDoc('fresh'), tx);
          after = true;
        }),
      ).rejects.toThrow(ENGINE_STORE_DOWN);
      expect(after).toBe(false);
      expect(await keys(h, 'states', 'status')).toEqual([]);
    });

    it('a refused event write rolls the projection back', async () => {
      let after = false;
      await expect(
        h.transactions().run(async (tx) => {
          await h
            .port()
            .upsertProjection(projectionFilter, projectionUpdate(15), tx);
          await h.broken('event').createEvent(eventDoc('fresh'), tx);
          after = true;
        }),
      ).rejects.toThrow(ENGINE_STORE_DOWN);
      expect(after).toBe(false);
      expect(await h.rows('projections')).toEqual([]);
    });

    it('a duplicate event inside the transaction rolls every write back', async () => {
      await h.seed('events', [eventDoc('kept')]);
      await expect(
        h.transactions().run(async (tx) => {
          await h.port().createEvent(eventDoc('fresh'), tx);
          await h
            .port()
            .updateState(
              { quest_id: QUEST, conversion_id: CONVERSION },
              { $set: { status: 'changed' } },
              tx,
            );
          await h.port().createEvent(eventDoc('fresh'), tx);
        }),
      ).rejects.toBeInstanceOf(DuplicateKeyError);
      expect(await keys(h, 'events', 'event_key')).toEqual(['kept']);
    });

    it('a committed event stays, and the decoy event stays', async () => {
      await h.seed('events', [eventDoc('kept')]);
      await answered(
        h.transactions().run(async (tx) => {
          await h.port().createEvent(eventDoc('fresh'), tx);
        }),
      );
      const stored = await keys(h, 'events', 'event_key');
      expect(stored).toEqual(expect.arrayContaining(['kept', 'fresh']));
      expect(stored).toHaveLength(2);
    });

    // The score writes commit and read back (#6929 review H3): the state's
    // compare-and-swap and the board's projection upsert, each with the
    // update document the service sends.
    it('a committed state update writes the next state on the compare-and-swap row only', async () => {
      await h.seed('states', [
        {
          ...stateDoc('decoy'),
          _id: STATE_DECOY_ID,
          conversion_id: OTHER_CONVERSION,
        },
        { ...stateDoc('tracked'), _id: STATE_ID },
      ]);
      const decoy = canonical(byId(await h.rows('states'), STATE_DECOY_ID));
      const next = nextStateDoc();
      const result = await answered(
        h
          .transactions()
          .run((tx) =>
            h
              .port()
              .updateState(
                { _id: STATE_ID, source_payload_hash: HASH_STORED },
                { $set: next },
                tx,
              ),
          ),
      );
      expect(result).toEqual({ matchedCount: 1 });
      const stored = await h.rows('states');
      const target = byId(stored, STATE_ID);
      expect(fields(target, Object.keys(next))).toEqual(canonical(next));
      expect(fields(target, ['quest_id', 'conversion_id'])).toEqual(
        canonical({ quest_id: QUEST, conversion_id: CONVERSION }),
      );
      expect(canonical(byId(stored, STATE_DECOY_ID))).toEqual(decoy);
    });

    it('a state update under another stored hash changes nothing', async () => {
      await h.seed('states', [
        {
          ...stateDoc('tracked'),
          _id: STATE_ID,
          source_payload_hash: HASH_OTHER,
        },
      ]);
      const before = canonical(await h.rows('states'));
      const result = await answered(
        h
          .transactions()
          .run((tx) =>
            h
              .port()
              .updateState(
                { _id: STATE_ID, source_payload_hash: HASH_STORED },
                { $set: nextStateDoc() },
                tx,
              ),
          ),
      );
      expect(result).toEqual({ matchedCount: 0 });
      expect(canonical(await h.rows('states'))).toEqual(before);
    });

    it('a committed new state is stored as sent, beside the other conversion', async () => {
      await h.seed('states', [
        {
          ...stateDoc('decoy'),
          _id: STATE_DECOY_ID,
          conversion_id: OTHER_CONVERSION,
        },
      ]);
      const decoy = canonical(await h.rows('states'));
      const doc = {
        quest_id: QUEST,
        conversion_id: CONVERSION,
        ...nextStateDoc(),
      };
      await answered(
        h.transactions().run((tx) => h.port().createState(doc, tx)),
      );
      const stored = await h.rows('states');
      expect(stored).toHaveLength(2);
      const created = stored.find(
        (row) => text(row.conversion_id) === CONVERSION.toHexString(),
      );
      expect(fields(created, Object.keys(doc))).toEqual(canonical(doc));
      expect(canonical(stored.filter((row) => row !== created))).toEqual(decoy);
    });

    it('a committed projection upsert inserts the member row and leaves the other member and version', async () => {
      await h.seed('projections', [
        projectionRow(PROJECTION_OTHER_MEMBER, LOW_USER, 1, 900),
        projectionRow(PROJECTION_OTHER_VERSION, MEMBER, 2, 60),
      ]);
      const decoys = canonical(await h.rows('projections'));
      const write = projectionWrite(364);
      const names = [
        ...Object.keys(write.$set),
        ...Object.keys(write.$setOnInsert),
      ];
      const expected = canonical({ ...write.$set, ...write.$setOnInsert });
      const returned = await answered(
        h
          .transactions()
          .run((tx) =>
            h.port().upsertProjection({ ...memberProjection }, write, tx),
          ),
      );
      expect(fields(returned, names)).toEqual(expected);
      const stored = await h.rows('projections');
      expect(stored).toHaveLength(3);
      const mine = stored.find(
        (row) =>
          text(row.user_id) === MEMBER.toHexString() &&
          row.projection_version === 1,
      );
      expect(fields(mine, names)).toEqual(expected);
      expect(canonical(stored.filter((row) => row !== mine))).toEqual(decoys);
    });

    it('a committed projection upsert updates the member row in place and returns it as written', async () => {
      await h.seed('projections', [
        projectionRow(PROJECTION_OTHER_MEMBER, LOW_USER, 1, 900),
        projectionRow(PROJECTION_OTHER_VERSION, MEMBER, 2, 60),
        projectionRow(PROJECTION_ID, MEMBER, 1, 15),
      ]);
      const seeded = await h.rows('projections');
      const otherMember = canonical(byId(seeded, PROJECTION_OTHER_MEMBER));
      const otherVersion = canonical(byId(seeded, PROJECTION_OTHER_VERSION));
      const write = projectionWrite(364);
      const names = [
        ...Object.keys(write.$set),
        ...Object.keys(write.$setOnInsert),
      ];
      const expected = canonical({ ...write.$set, ...write.$setOnInsert });
      const returned = (await answered(
        h
          .transactions()
          .run((tx) =>
            h.port().upsertProjection({ ...memberProjection }, write, tx),
          ),
      )) as Row | null;
      expect(text(returned?._id)).toBe(PROJECTION_ID.toHexString());
      expect(fields(returned, names)).toEqual(expected);
      const stored = await h.rows('projections');
      expect(stored).toHaveLength(3);
      expect(fields(byId(stored, PROJECTION_ID), names)).toEqual(expected);
      expect(canonical(byId(stored, PROJECTION_OTHER_MEMBER))).toEqual(
        otherMember,
      );
      expect(canonical(byId(stored, PROJECTION_OTHER_VERSION))).toEqual(
        otherVersion,
      );
    });

    // Each read with the filter the service sends (#6929 review M1 and M2).
    it('the conversion read returns the conversion asked for, typed', async () => {
      await h.seed('conversions', [
        {
          _id: LOW_CONVERSION,
          user_id: LOW_USER,
          conversion_status: 'decoy',
          datetime_conversion: PAST,
        },
        {
          _id: CONVERSION,
          user_id: MEMBER,
          conversion_status: 'pending',
          datetime_conversion: NOW,
          sale_amount: 250,
          currency: 'THB',
        },
      ]);
      const found = (await answered(
        h.port().findConversionById(CONVERSION),
      )) as Row | null;
      expect(found?.conversion_status).toBe('pending');
      expect(found?.sale_amount).toBe(250);
      expectTyped(found, {
        ids: ['_id', 'user_id'],
        dates: ['datetime_conversion'],
      });
      expect(
        await answered(h.port().findConversionById(OTHER_CONVERSION)),
      ).toBeNull();
    });

    it('the state read keeps every predicate of the service filter, typed', async () => {
      const target = {
        ...stateDoc('member'),
        _id: STATE_ID,
        projection_version: 2,
        score_conversion_at: PAST,
      };
      await h.seed('states', [
        {
          ...target,
          _id: oid(0x1001),
          status: 'other-conversion',
          conversion_id: LOW_CONVERSION,
          user_id: LOW_USER,
        },
        {
          ...target,
          _id: oid(0x1002),
          status: 'other-quest',
          quest_id: QUEST_LIVE,
        },
        {
          ...target,
          _id: oid(0x1003),
          status: 'other-version',
          projection_version: 1,
        },
        target,
      ]);
      const ask = async (
        questId: Types.ObjectId,
        conversionId: Types.ObjectId,
        version: number,
      ) =>
        (await answered(
          h.port().findState({
            quest_id: questId,
            conversion_id: conversionId,
            projection_version: version,
          }),
        )) as Row | null;
      const found = await ask(QUEST, CONVERSION, 2);
      expect(found?.status).toBe('member');
      expectTyped(found, {
        ids: ['_id', 'quest_id', 'conversion_id', 'user_id'],
        dates: ['fx_as_of', 'last_observed_at', 'score_conversion_at'],
      });
      // Each decoy misses by one predicate, and answers when asked for.
      expect([
        (await ask(QUEST, LOW_CONVERSION, 2))?.status,
        (await ask(QUEST_LIVE, CONVERSION, 2))?.status,
        (await ask(QUEST, CONVERSION, 1))?.status,
        await ask(QUEST, CONVERSION, 3),
      ]).toEqual(['other-conversion', 'other-quest', 'other-version', null]);
    });

    it('the projection read keeps every predicate of the service filter, typed', async () => {
      await h.seed('projections', [
        projectionRow(oid(0x1011), LOW_USER, 2, 900),
        { ...projectionRow(oid(0x1012), MEMBER, 2, 70), quest_id: QUEST_LIVE },
        projectionRow(oid(0x1013), MEMBER, 1, 60),
        projectionRow(PROJECTION_ID, MEMBER, 2, 15),
      ]);
      const ask = async (
        questId: Types.ObjectId,
        userId: Types.ObjectId,
        version: number,
      ) =>
        (await answered(
          h.port().findProjection({
            quest_id: questId,
            user_id: userId,
            projection_version: version,
          }),
        )) as Row | null;
      const found = await ask(QUEST, MEMBER, 2);
      expect(text(found?._id)).toBe(PROJECTION_ID.toHexString());
      expect(found?.score).toBe(15);
      expectTyped(found, {
        ids: ['_id', 'quest_id', 'user_id'],
        dates: ['projected_at'],
      });
      expect([
        (await ask(QUEST, LOW_USER, 2))?.score,
        (await ask(QUEST_LIVE, MEMBER, 2))?.score,
        (await ask(QUEST, MEMBER, 1))?.score,
        await ask(QUEST, MEMBER, 3),
      ]).toEqual([900, 70, 60, null]);
    });

    it('the event read keeps its key, and the compensation count keeps every predicate', async () => {
      await h.seed('events', [
        // A natural event carries no event_kind.
        eventDoc('decoy-natural'),
        {
          ...eventDoc('decoy-replay'),
          event_kind: 'score_transition_replay',
          replay_generation: 1,
        },
        compensationEvent('decoy-quest', { quest_id: QUEST_LIVE }),
        compensationEvent('decoy-conversion', {
          conversion_id: OTHER_CONVERSION,
        }),
        compensationEvent('decoy-version', { projection_version: 2 }),
        compensationEvent('decoy-hash', { source_payload_hash: HASH_OTHER }),
        compensationEvent('compensation-1'),
        compensationEvent('compensation-2'),
        eventDoc('natural'),
      ]);
      const found = (await answered(
        h.port().findEvent({ event_key: 'natural' }),
      )) as Row | null;
      expect(found?.event_key).toBe('natural');
      expectTyped(found, {
        ids: ['_id', 'quest_id', 'conversion_id', 'user_id'],
        dates: ['fx_as_of', 'score_conversion_at', 'observed_at'],
      });
      expect(
        await answered(h.port().findEvent({ event_key: 'missing' })),
      ).toBeNull();
      const count = (extra: Row) =>
        answered(h.port().countEvents({ ...compensationFilter, ...extra }));
      expect([
        await count({}),
        await count({ quest_id: QUEST_LIVE }),
        await count({ conversion_id: OTHER_CONVERSION }),
        await count({ projection_version: 2 }),
        await count({ source_payload_hash: HASH_OTHER }),
        await count({ event_kind: 'score_transition_replay' }),
      ]).toEqual([2, 1, 1, 1, 1, 1]);
    });

    it('the active-state list keeps every predicate of the service filter, typed', async () => {
      const state = (status: string, suffix: number, extra: Row = {}) => ({
        ...stateDoc(status),
        _id: oid(suffix),
        conversion_id: oid(0x2000 + suffix),
        projection_version: 2,
        ...extra,
      });
      await h.seed('states', [
        state('inactive', 0x1021, { score_active: false }),
        without(state('no-flag', 0x1022), 'score_active'),
        state('other-member', 0x1023, { user_id: LOW_USER }),
        state('other-quest', 0x1024, { quest_id: QUEST_LIVE }),
        state('other-version', 0x1025, { projection_version: 1 }),
        state('active-a', 0x1026),
        state('active-b', 0x1027, { frozen_score: 25 }),
      ]);
      const ask = async (extra: Row) =>
        (await answered(
          h.port().findStates({
            quest_id: QUEST,
            user_id: MEMBER,
            projection_version: 2,
            score_active: true,
            ...extra,
          }),
        )) as Row[];
      const rows = await ask({});
      expect(rows.map((row) => row.status).sort()).toEqual([
        'active-a',
        'active-b',
      ]);
      for (const row of rows) {
        expectTyped(row, {
          ids: ['_id', 'quest_id', 'conversion_id', 'user_id'],
          dates: ['fx_as_of', 'last_observed_at'],
        });
      }
      const statuses = async (extra: Row) =>
        (await ask(extra)).map((row) => row.status).sort();
      expect([
        await statuses({ score_active: false }),
        await statuses({ user_id: LOW_USER }),
        await statuses({ quest_id: QUEST_LIVE }),
        await statuses({ projection_version: 1 }),
      ]).toEqual([
        ['inactive'],
        ['other-member'],
        ['other-quest'],
        ['other-version'],
      ]);
    });

    it('offer reads match an offer stored without disabled or status, for every merchant asked for', async () => {
      await h.seed('offers', [
        offer(oid(0x1031), { merchant_id: 10 }),
        offer(oid(0x1032), { merchant_id: 9, disabled: true }),
        offer(oid(0x1033), { merchant_id: 9, status: 'rejected' }),
        without(offer(oid(0x1034), {}), 'disabled'),
        without(offer(oid(0x1035), { merchant_id: 9 }), 'status'),
      ]);
      const rows = (await answered(
        h.port().findOffers(offerFilter([8, 9])),
      )) as Row[];
      expect(rows.map((row) => text(row._id)).sort()).toEqual([
        oid(0x1034).toHexString(),
        oid(0x1035).toHexString(),
      ]);
      for (const row of rows) expectTyped(row, { ids: ['_id'] });
    });

    it('the point sources keep every predicate of the referral and social filters, typed', async () => {
      const start = WINDOW.window_start_at;
      const end = WINDOW.window_end_exclusive_at;
      const referrer = (questId: Types.ObjectId, taskId: string) =>
        `quest:${questId.toHexString()}:task:${taskId}:referrer:${LOW_USER.toHexString()}`;
      const task = (suffix: number, key: string, extra: Row = {}) =>
        point(oid(suffix), IN_WINDOW, {
          action: 'quest_task_v2',
          idempotency_key: key,
          ...extra,
        });
      await h.seed('points', [
        point(oid(0x1041), IN_WINDOW, { user_id: LOW_USER }),
        point(oid(0x1042), IN_WINDOW, { type: 'remove' }),
        point(oid(0x1043), BEFORE_WINDOW),
        point(oid(0x1044), end),
        without(point(oid(0x1045), IN_WINDOW), 'createdAt'),
        task(0x1046, referrer(QUEST_LIVE, 't1')),
        task(
          0x1047,
          `quest:${QUEST.toHexString()}:task:t1:referee:${LOW_USER.toHexString()}`,
        ),
        without(task(0x1048, 'none'), 'idempotency_key'),
        point(oid(0x1049), IN_WINDOW, {
          action: 'reward_quest_social_follow',
          type: 'remove',
        }),
        point(oid(0x104a), IN_WINDOW, { action: 'x_reward_quest_social' }),
        point(oid(0x104b), BEFORE_WINDOW, { action: 'reward_quest_social' }),
        point(oid(0x104c), end, { action: 'reward_quest_social' }),
        point(oid(0x104d), IN_WINDOW, {
          action: 'reward_quest_social',
          user_id: LOW_USER,
        }),
        without(
          point(oid(0x104e), IN_WINDOW, { action: 'reward_quest_social' }),
          'updatedAt',
        ),
        point(oid(0x1051), IN_WINDOW),
        point(oid(0x1052), start),
        task(0x1053, referrer(QUEST, 't1')),
        task(0x1054, referrer(QUEST, 't2'), { type: 'remove' }),
        point(oid(0x1055), IN_WINDOW, { action: 'reward_quest_social_follow' }),
        point(oid(0x1056), start, { action: 'reward_quest_social' }),
      ]);
      const ids = (rows: Row[]) => rows.map((row) => text(row._id)).sort();
      const referral = (await answered(
        h
          .port()
          .findPoints(
            questReferralPointSourceFilter(MEMBER, QUEST.toHexString(), WINDOW),
          ),
      )) as Row[];
      expect(ids(referral)).toEqual(
        [0x1051, 0x1052, 0x1053, 0x1054].map((n) => oid(n).toHexString()),
      );
      const social = (await answered(
        h.port().findPoints(socialFilter(MEMBER)),
      )) as Row[];
      expect(ids(social)).toEqual(
        [0x1055, 0x1056].map((n) => oid(n).toHexString()),
      );
      for (const row of [...referral, ...social]) {
        expect(row.note).toBeUndefined();
        expectTyped(row, {
          ids: ['_id', 'user_id'],
          dates: ['createdAt', 'updatedAt'],
        });
      }
    });

    it('the point read by id returns that point, typed', async () => {
      await h.seed('points', [
        point(POINT_EARLY, PAST),
        point(POINT_LATE, NOW, { point: 7 }),
      ]);
      const found = (await answered(
        h.port().findPointById(POINT_LATE),
      )) as Row | null;
      expect(found?.point).toBe(7);
      expectTyped(found, {
        ids: ['_id', 'user_id'],
        dates: ['createdAt', 'updatedAt'],
      });
      expect(await answered(h.port().findPointById(POINT_MID))).toBeNull();
    });

    it('the refresh quest list keeps every predicate of the service filter, typed', async () => {
      const scoring = (extra: Row = {}): Row => ({
        policy: TRACKED_PENDING_POLICY,
        state: 'live',
        projection_version: 1,
        window_start_at: WINDOW.window_start_at,
        window_end_exclusive_at: WINDOW.window_end_exclusive_at,
        arrival_grace_end_at: new Date('2026-12-15T00:00:00.000Z'),
        frozen_at: null,
        economics_epoch: 1,
        ...extra,
      });
      const quest = (suffix: number, provisional?: Row): Row => ({
        _id: oid(suffix),
        internal_note: 'secret',
        ...(provisional ? { provisional_scoring: provisional } : {}),
      });
      await h.seed('quests', [
        quest(0x1061, scoring()),
        quest(
          0x1062,
          scoring({ window_start_at: new Date('2026-11-11T00:00:00.000Z') }),
        ),
        quest(0x1063, scoring({ window_end_exclusive_at: IN_WINDOW })),
        quest(0x1064, scoring({ policy: 'tracked_pending_v0' })),
        quest(0x1065, scoring({ state: 'frozen', frozen_at: PAST })),
        quest(0x1066, scoring({ arrival_grace_end_at: NOW })),
        quest(0x1067),
        quest(0x1068, without(scoring(), 'arrival_grace_end_at')),
        quest(0x1069, scoring({ state: 'shadow' })),
        quest(0x106a, scoring()),
      ]);
      // Every quest but the first is on the allowlist.
      const allowlist = [
        0x1062, 0x1063, 0x1064, 0x1065, 0x1066, 0x1067, 0x1068, 0x1069, 0x106a,
      ].map(oid);
      const rows = (await answered(
        h
          .port()
          .findQuests(refreshQuestFilter(allowlist, IN_WINDOW, null, NOW)),
      )) as Row[];
      expect(rows.map((row) => text(row._id)).sort()).toEqual([
        oid(0x1069).toHexString(),
        oid(0x106a).toHexString(),
      ]);
      for (const row of rows) {
        expect(row.internal_note).toBeUndefined();
        expectTyped(row, {
          ids: ['_id'],
          dates: [
            'provisional_scoring.window_start_at',
            'provisional_scoring.window_end_exclusive_at',
            'provisional_scoring.arrival_grace_end_at',
          ],
        });
      }
      // A quest task award names its quest: that quest only, by the same
      // policy, state and grace.
      const award = (await answered(
        h
          .port()
          .findQuests(
            refreshQuestFilter(
              allowlist,
              IN_WINDOW,
              oid(0x106a).toHexString(),
              NOW,
            ),
          ),
      )) as Row[];
      expect(award.map((row) => text(row._id))).toEqual([
        oid(0x106a).toHexString(),
      ]);
    });

    it('the scan keeps the cursor and every source branch of the scanner filter, typed', async () => {
      const from = new Date('2026-11-15T04:58:00.000Z');
      const mid = new Date('2026-11-15T04:59:00.000Z');
      const late = new Date('2026-11-15T04:59:30.000Z');
      const cursor = oid(0x1072);
      // Points keep idempotency keys unique, so each award has its own.
      const referrerKey = (taskId: string) =>
        `quest:${QUEST.toHexString()}:task:${taskId}:referrer:${LOW_USER.toHexString()}`;
      const task = (suffix: number, time: Date, key: string, extra = {}) =>
        point(oid(suffix), time, {
          action: 'quest_task_v2',
          idempotency_key: key,
          ...extra,
        });
      await h.seed('points', [
        point(oid(0x1071), from),
        point(cursor, from),
        point(oid(0x1074), mid, {
          action: 'reward_quest_social_follow',
          type: 'remove',
        }),
        task(0x1075, mid, `quest:${QUEST.toHexString()}:task:t1:referee:x`),
        without(task(0x1076, mid, 'none'), 'idempotency_key'),
        without(point(oid(0x1077), mid), 'updatedAt'),
        point(oid(0x1078), FUTURE),
        point(oid(0x1079), PAST),
        point(oid(0x107a), mid, { action: 'signup' }),
        point(oid(0x1073), from),
        point(oid(0x107b), mid, { action: 'reward_quest_social_follow' }),
        task(0x107c, late, referrerKey('t1'), { type: 'remove' }),
        task(0x107d, NOW, referrerKey('t2')),
      ]);
      const rows = (await answered(
        h.port().scanPointGap(scanFilterAfter(from, NOW, cursor), 10),
      )) as Row[];
      expect(rows.map((row) => text(row._id))).toEqual(
        [0x1073, 0x107b, 0x107c, 0x107d].map((n) => oid(n).toHexString()),
      );
      for (const row of rows) {
        expectTyped(row, { ids: ['_id', 'user_id'], dates: ['updatedAt'] });
      }
    });

    // Each read the service makes inside a transaction reads through it
    // (#6929 review M1): the first read fixes what the transaction sees, so a
    // row committed outside afterwards stays unseen. A read that left the
    // transaction would see it.
    const SNAPSHOT_READS: Array<{
      method: string;
      collection: EngineCollection;
      row: () => Row;
      read: (
        port: QuestProvisionalScoreEnginePort,
        tx?: TransactionToken,
      ) => Promise<unknown>;
      absent: unknown;
    }> = [
      {
        method: 'findQuestById',
        collection: 'quests',
        row: () => ({
          _id: QUEST,
          [h.capabilities?.questNameField ?? 'title']: 'June',
        }),
        read: (port, tx) => port.findQuestById(QUEST, tx),
        absent: null,
      },
      {
        method: 'findConversionById',
        collection: 'conversions',
        row: () => ({ _id: CONVERSION, user_id: MEMBER, sale_amount: 250 }),
        read: (port, tx) => port.findConversionById(CONVERSION, tx),
        absent: null,
      },
      {
        method: 'findState',
        collection: 'states',
        row: () => ({ ...stateDoc('member'), _id: STATE_ID }),
        read: (port, tx) =>
          port.findState(
            {
              quest_id: QUEST,
              conversion_id: CONVERSION,
              projection_version: 1,
            },
            tx,
          ),
        absent: null,
      },
      {
        method: 'findPointById',
        collection: 'points',
        row: () => point(POINT_LATE, NOW),
        read: (port, tx) => port.findPointById(POINT_LATE, tx),
        absent: null,
      },
      {
        method: 'findProjection',
        collection: 'projections',
        row: () => projectionRow(PROJECTION_ID, MEMBER, 1, 15),
        read: (port, tx) => port.findProjection({ ...memberProjection }, tx),
        absent: null,
      },
      {
        method: 'findEvent',
        collection: 'events',
        row: () => eventDoc('natural'),
        read: (port, tx) => port.findEvent({ event_key: 'natural' }, tx),
        absent: null,
      },
      {
        method: 'countEvents',
        collection: 'events',
        row: () => compensationEvent('compensation'),
        read: (port, tx) => port.countEvents({ ...compensationFilter }, tx),
        absent: 0,
      },
      {
        method: 'findStates',
        collection: 'states',
        row: () => ({ ...stateDoc('active'), _id: STATE_ID }),
        read: (port, tx) =>
          port.findStates(
            {
              quest_id: QUEST,
              user_id: MEMBER,
              projection_version: 1,
              score_active: true,
            },
            tx,
          ),
        absent: [],
      },
      {
        method: 'findOffers',
        collection: 'offers',
        row: () => offer(OFFER_MATCH, {}),
        read: (port, tx) => port.findOffers(offerFilter([8]), tx),
        absent: [],
      },
      {
        method: 'findPoints',
        collection: 'points',
        row: () => point(POINT_LATE, NOW),
        read: (port, tx) =>
          port.findPoints(
            { user_id: MEMBER, type: 'add', action: 'referral' },
            tx,
          ),
        absent: [],
      },
    ];

    for (const each of SNAPSHOT_READS) {
      it(`${each.method} reads through the transaction: a row committed outside after its first read stays unseen`, async () => {
        const answers: unknown[] = [];
        await answered(
          h.transactions().run(async (tx) => {
            answers.push(await each.read(h.port(), tx));
            await h.seed(each.collection, [each.row()]);
            answers.push(await each.read(h.port(), tx));
          }),
        );
        expect(answers).toEqual([each.absent, each.absent]);
        // Outside the transaction the row answers, so the reads above missed
        // it by the transaction, not by the filter.
        expect(await answered(each.read(h.port()))).not.toEqual(each.absent);
      });
    }
  });
}
