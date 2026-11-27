import { Types } from 'mongoose';

import { DuplicateKeyError } from 'src/data-access/duplicate-key.error';
import type { TransactionPort } from 'src/data-access/transaction.port';

import type { QuestProvisionalScoreEnginePort } from './quest-provisional-score.engine.port';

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

export interface EngineContractHarness {
  port(): QuestProvisionalScoreEnginePort;
  reset(): Promise<void>;
  seed(collection: EngineCollection, rows: Row[]): Promise<void>;
  rows(collection: EngineCollection): Promise<Row[]>;
  transactions(): TransactionPort;
  /** The same store, with one operation refusing. */
  broken(fault: EngineStoreFault): QuestProvisionalScoreEnginePort;
  isStoreFailure(error: unknown): boolean;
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
      await h.seed('quests', [
        { _id: QUEST, title: 'June' },
        { _id: QUEST_LEGACY, title: 'legacy' },
      ]);
      const found = (await answered(h.port().findQuestById(QUEST))) as Row;
      expect(found.title).toBe('June');
      expect(await answered(h.port().findQuestById(QUEST_FROZEN))).toBeNull();
    });

    it('returns a legacy quest row that has no version field', async () => {
      await h.seed('quests', [{ _id: QUEST_LEGACY, title: 'legacy' }]);
      const found = (await answered(
        h.port().findQuestById(QUEST_LEGACY),
      )) as Row;
      expect(found.title).toBe('legacy');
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
    });

    it('an empty lease is taken, and another key stays put', async () => {
      await h.seed('leases', [lease(OTHER_KEY, 'decoy', FUTURE)]);
      const won = await answered(
        h.port().acquirePointGapLease(LEASE_KEY, NOW, 'owner-a', RENEWED),
      );
      expect(won).not.toBeNull();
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
      expect(won).not.toBeNull();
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
      expect(won).not.toBeNull();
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
      expect(won).not.toBeNull();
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
  });
}
