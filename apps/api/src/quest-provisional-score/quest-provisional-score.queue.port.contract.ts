import { Types } from 'mongoose';

import type { TransactionPort } from 'src/data-access/transaction.port';
import { expectPlainRow } from 'src/test-support/mongo-port-contract';

import type { QuestProvisionalScoreQueuePort } from './quest-provisional-score.queue.port';

/**
 * The queue port's contract (#6403 Part 5), store-neutral: it reaches the
 * store only through the port and the harness. Run on MongoDB
 * (`*.queue.port.contract.mongo.spec.ts`, a replica set) and on the
 * stand-in (`*.queue.port.contract.fake.spec.ts`, which PR CI runs).
 *
 * Every read and write meets, for each predicate, a decoy that differs in
 * that predicate alone and is stored BEFORE its target, so a call that lost
 * the predicate reads or writes the decoy. Every predicate a missing field
 * changes meets a row stored without the field, and every update target
 * meets a row that lacks it. Where a stored null and a missing field can be
 * answered apart (`$exists: false` takes only the missing one; `{ f: null }`
 * and `$not` take both), the predicate also meets the field stored as null,
 * as its own row: the claim's availability and lease expiry, the window
 * end, the legacy source and id, and the gap scan's cursor time. A lease
 * key is unique (a missing key and a null one are the same key), so an
 * owner decoy is stored alone under the scan's key, while one keyless decoy
 * can be stored before the target. Every write is committed and read back,
 * with its miss case (another token, owner or status: nothing changes), and
 * the transaction writes are undone with their run. The clock is frozen, so
 * the timestamps a store writes are known.
 */

export type QueueCollection =
  'quests' | 'conversions' | 'jobs' | 'leases' | 'states';

export interface QueueContractHarnessCapabilities {
  /** PostgreSQL `quests` (0030_quests.sql) lacks `provisional_scoring_frozen_at_is_null` marker. */
  omitFrozenAtNull?: boolean;
}

export interface QueueContractHarness {
  port(): QuestProvisionalScoreQueuePort;
  transactions(): TransactionPort;
  reset(): Promise<void>;
  /** Stores rows as given (no defaults, no casts), in order. */
  seed(collection: QueueCollection, rows: Row[]): Promise<void>;
  /** Every row as stored, in stored order. */
  rows(collection: QueueCollection): Promise<Row[]>;
  /** The same port over a store whose every read fails and every write is refused. */
  brokenPort(): QuestProvisionalScoreQueuePort;
  isStoreFailure(error: unknown): boolean;
  capabilities?: QueueContractHarnessCapabilities;
}

type Row = Record<string, unknown>;

const oid = (n: number, group = 1) =>
  new Types.ObjectId(
    `6403c5${group.toString(16).padStart(2, '0')}${n.toString(16).padStart(16, '0')}`,
  );
const NOW = new Date('2026-11-15T05:00:00.000Z');
const at = (minutes: number) => new Date(NOW.getTime() + minutes * 60_000);
const hex = (id: Types.ObjectId) => id.toHexString();

const quest = (n: number) => oid(n, 1);
const member = (n: number) => oid(n, 2);
const order = (n: number) => oid(n, 3);
const jobId = (n: number) => oid(n, 4);
const leaseId = (n: number) => oid(n, 5);
const stateId = (n: number) => oid(n, 6);

const GAP_SCAN_KEY = 'quest-provisional-score:gap-scan:v1';
const OWNER = 'owner-this-scan';
const RIVAL = 'owner-another-scan';
const TOKEN = 'lease-token-this-worker';
const OTHER_TOKEN = 'lease-token-another-worker';

function without(row: Row, fields: string[]): Row {
  const copy = { ...row };
  for (const field of fields) delete copy[field];
  return copy;
}

function state(n: number, fields: Row = {}, drop: string[] = []): Row {
  return without(
    {
      _id: stateId(n),
      quest_id: quest(1),
      conversion_id: order(n),
      user_id: member(3),
      projection_version: 2,
      score_active: true,
      status: 'approved',
      ...fields,
    },
    drop,
  );
}

function conversion(n: number, fields: Row = {}, drop: string[] = []): Row {
  return without(
    {
      _id: order(n),
      conversion_id: 9000 + n,
      source: 'involve',
      provider_account: 'default',
      provider_conversion_id: `prov-${n}`,
      user_id: member(1),
      conversion_status: 'approved',
      updatedAt: at(-30),
      ...fields,
    },
    drop,
  );
}

const SCORING = {
  policy: 'tracked_pending_v1',
  state: 'shadow',
  projection_version: 2,
  window_start_at: at(-7 * 24 * 60),
  window_end_exclusive_at: at(5 * 24 * 60),
  arrival_grace_end_at: at(10 * 24 * 60),
  frozen_at: null,
};

function questRow(n: number, scoring: Row = {}, drop: string[] = []): Row {
  return {
    _id: quest(n),
    title: `Quest ${n}`,
    provisional_scoring: without({ ...SCORING, ...scoring }, drop),
  };
}

function job(n: number, fields: Row = {}, drop: string[] = []): Row {
  return without(
    {
      _id: jobId(n),
      job_key: `job-${n}`,
      quest_id: quest(1),
      conversion_id: order(n),
      source_payload_hash: `payload-${n}`,
      observed_at: at(-60),
      source_authoritative: false,
      status: 'pending',
      attempts: 0,
      available_at: at(-60),
      createdAt: at(-120 + n),
      updatedAt: at(-120 + n),
      ...fields,
    },
    drop,
  );
}

function lease(n: number, fields: Row = {}, drop: string[] = []): Row {
  return without(
    {
      _id: leaseId(n),
      lease_key: GAP_SCAN_KEY,
      owner_token: OWNER,
      expires_at: at(1),
      createdAt: at(-60),
      updatedAt: at(-60),
      ...fields,
    },
    drop,
  );
}

const byId = (rows: Row[]) =>
  [...rows].sort((a, b) => String(a._id).localeCompare(String(b._id)));

export function describeQueuePortContract(
  name: string,
  makeHarness: () => QueueContractHarness,
): void {
  describe(`${name}: the quest provisional-score queue port`, () => {
    const harness = makeHarness();
    const port = () => harness.port();
    const caps = harness.capabilities ?? {};

    beforeEach(async () => {
      jest.useFakeTimers({
        now: NOW,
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
      await harness.reset();
    });

    afterEach(() => {
      jest.useRealTimers();
    });

    async function expectStoreFailure(call: Promise<unknown>): Promise<void> {
      const error = await call.then(
        () => undefined,
        (reason: unknown) => reason,
      );
      expect(error).toBeDefined();
      expect(harness.isStoreFailure(error)).toBe(true);
    }

    const stored = async (collection: QueueCollection, id: Types.ObjectId) =>
      (await harness.rows(collection)).find(
        (row) => String(row._id) === hex(id),
      );

    // --- the prize check ------------------------------------------------------

    describe('findActiveScoreStates', () => {
      const query = (userIds: Types.ObjectId[]) => ({
        questId: hex(quest(1)),
        projectionVersion: 2,
        userIds: userIds.map(hex),
      });
      const decoys = [
        state(1, { quest_id: quest(2) }),
        state(2, { projection_version: 1 }),
        state(3, { user_id: member(4) }),
        state(4, { score_active: false }),
        state(5, {}, ['score_active']),
        state(6, {}, ['projection_version']),
        state(7, {}, ['quest_id']),
        state(8, {}, ['user_id']),
      ];

      it("answers the members' active states at the version with exactly their member and order, skipping a decoy for every predicate", async () => {
        await harness.seed('states', [...decoys, state(10), state(11)]);
        const rows = await port().findActiveScoreStates(query([member(3)]));
        expectPlainRow(rows);
        expect(byId(rows)).toStrictEqual([
          { _id: stateId(10), user_id: member(3), conversion_id: order(10) },
          { _id: stateId(11), user_id: member(3), conversion_id: order(11) },
        ]);
      });

      it('answers each member asked for', async () => {
        await harness.seed('states', [
          ...decoys,
          state(10),
          state(12, { user_id: member(5) }),
        ]);
        expect(
          byId(
            await port().findActiveScoreStates(query([member(3), member(5)])),
          ),
        ).toStrictEqual([
          { _id: stateId(10), user_id: member(3), conversion_id: order(10) },
          { _id: stateId(12), user_id: member(5), conversion_id: order(12) },
        ]);
      });

      it('answers a state without an order without the field', async () => {
        await harness.seed('states', [state(13, {}, ['conversion_id'])]);
        expect(
          await port().findActiveScoreStates(query([member(3)])),
        ).toStrictEqual([{ _id: stateId(13), user_id: member(3) }]);
      });

      it('answers no state when the members hold none', async () => {
        await harness.seed('states', decoys);
        expect(
          await port().findActiveScoreStates(query([member(3)])),
        ).toStrictEqual([]);
      });

      it('throws when the store fails', async () => {
        await expectStoreFailure(
          harness.brokenPort().findActiveScoreStates(query([member(3)])),
        );
      });
    });

    describe('findConversionStatuses', () => {
      it('answers exactly the id and status of each order asked for, after an order not asked for', async () => {
        await harness.seed('conversions', [
          conversion(1, { conversion_status: 'pending' }),
          conversion(2, { conversion_status: 'approved' }),
          conversion(3, {}, ['conversion_status']),
        ]);
        const rows = await port().findConversionStatuses([
          order(2),
          order(3),
          order(9),
        ]);
        expectPlainRow(rows);
        expect(byId(rows)).toStrictEqual([
          { _id: order(2), conversion_status: 'approved' },
          { _id: order(3) },
        ]);
      });

      it('answers no order for no id', async () => {
        await harness.seed('conversions', [conversion(1)]);
        expect(await port().findConversionStatuses([])).toStrictEqual([]);
      });

      it('throws when the store fails', async () => {
        await expectStoreFailure(
          harness.brokenPort().findConversionStatuses([order(1)]),
        );
      });
    });

    // --- the coordinator ------------------------------------------------------

    describe('findPersistedConversion', () => {
      const address = {
        source: 'involve',
        provider_account: 'default',
        provider_conversion_id: 'prov-10',
      };
      /** One field of the address off, or lacking, each with another numeric id. */
      const addressDecoys = [
        conversion(1, {
          source: 'accesstrade',
          provider_conversion_id: 'prov-10',
        }),
        conversion(2, {
          provider_account: 'other',
          provider_conversion_id: 'prov-10',
        }),
        conversion(3, { provider_conversion_id: 'prov-11' }),
        conversion(4, { provider_conversion_id: 'prov-10' }, ['source']),
        conversion(5, { provider_conversion_id: 'prov-10' }, [
          'provider_account',
        ]),
        conversion(6, {}, ['provider_conversion_id']),
      ];

      it('answers the conversion at the address, whole, after a decoy for each field of it', async () => {
        await harness.seed('conversions', [...addressDecoys, conversion(10)]);
        const row = await port().findPersistedConversion(address, null);
        expectPlainRow(row);
        expect(row).toStrictEqual(conversion(10));
      });

      /** The legacy branch's null twins: a source stored as null (only a missing one reads as Involve), and an id missing or null. */
      const nullSource = conversion(24, {
        conversion_id: 9100,
        source: null,
        provider_conversion_id: 'x-24',
      });
      const withoutId = conversion(25, { provider_conversion_id: 'x-25' }, [
        'conversion_id',
      ]);
      const nullId = conversion(26, {
        conversion_id: null,
        provider_conversion_id: 'x-26',
      });

      it('answers an Involve conversion with the legacy id stored as involve, after one of another source, one of another id, one without an id and one with a null id', async () => {
        await harness.seed('conversions', [
          conversion(20, {
            conversion_id: 9100,
            source: 'accesstrade',
            provider_conversion_id: 'x-20',
          }),
          conversion(21, {
            conversion_id: 9101,
            provider_conversion_id: 'x-21',
          }),
          withoutId,
          nullId,
          conversion(22, {
            conversion_id: 9100,
            provider_conversion_id: 'x-22',
          }),
        ]);
        expect(
          await port().findPersistedConversion(address, 9100),
        ).toStrictEqual(
          conversion(22, {
            conversion_id: 9100,
            provider_conversion_id: 'x-22',
          }),
        );
      });

      it('answers a conversion with the legacy id stored without a source, after one stored with a null source', async () => {
        await harness.seed('conversions', [
          conversion(20, {
            conversion_id: 9100,
            source: 'accesstrade',
            provider_conversion_id: 'x-20',
          }),
          nullSource,
          conversion(
            23,
            { conversion_id: 9100, provider_conversion_id: 'x-23' },
            ['source'],
          ),
        ]);
        expect(
          await port().findPersistedConversion(address, 9100),
        ).toStrictEqual(
          conversion(
            23,
            { conversion_id: 9100, provider_conversion_id: 'x-23' },
            ['source'],
          ),
        );
      });

      it.each([
        ['one of the legacy id stored with a null source', nullSource],
        ['an Involve one stored without an id', withoutId],
        ['an Involve one stored with a null id', nullId],
      ])(
        'answers null for the legacy id when the only conversion is %s',
        async (_case, row) => {
          await harness.seed('conversions', [row]);
          expect(
            await port().findPersistedConversion(address, 9100),
          ).toBeNull();
        },
      );

      it('does not read the legacy id when none is given', async () => {
        await harness.seed('conversions', [
          conversion(22, {
            conversion_id: 9100,
            provider_conversion_id: 'x-22',
          }),
        ]);
        expect(await port().findPersistedConversion(address, null)).toBeNull();
      });

      it('answers null when no conversion matches', async () => {
        await harness.seed('conversions', addressDecoys);
        expect(await port().findPersistedConversion(address, null)).toBeNull();
      });

      it('throws when the store fails', async () => {
        await expectStoreFailure(
          harness.brokenPort().findPersistedConversion(address, null),
        );
      });
    });

    describe('distinctScoredQuestIds', () => {
      // Quests 4 and 5 are listed, but only a decoy names each: another
      // order (5) and no order at all (4). A read that let either in answers
      // a quest that nothing else scores.
      const scored = () =>
        port().distinctScoredQuestIds(
          [hex(quest(1)), hex(quest(2)), hex(quest(4)), hex(quest(5))],
          hex(order(10)),
        );

      it('answers each listed quest that scored the conversion once, skipping another order, an unlisted quest, a state without an order and one without a quest', async () => {
        await harness.seed('states', [
          state(1, { quest_id: quest(5), conversion_id: order(11) }),
          state(2, { quest_id: quest(3), conversion_id: order(10) }),
          state(3, { quest_id: quest(4) }, ['conversion_id']),
          state(4, { conversion_id: order(10) }, ['quest_id']),
          state(5, { quest_id: quest(1), conversion_id: order(10) }),
          state(6, {
            quest_id: quest(1),
            conversion_id: order(10),
            projection_version: 1,
          }),
          state(7, { quest_id: quest(2), conversion_id: order(10) }),
        ]);
        const ids = (await scored()).map((id) => String(id)).sort();
        expect(ids).toStrictEqual([hex(quest(1)), hex(quest(2))].sort());
        for (const id of await scored())
          expect(id).toBeInstanceOf(Types.ObjectId);
      });

      it('answers no quest when none scored it', async () => {
        await harness.seed('states', [
          state(1, { quest_id: quest(1), conversion_id: order(11) }),
        ]);
        expect(await scored()).toStrictEqual([]);
      });

      it('throws when the store fails', async () => {
        await expectStoreFailure(
          harness
            .brokenPort()
            .distinctScoredQuestIds([hex(quest(1))], hex(order(10))),
        );
      });
    });

    describe('findEnqueueQuests', () => {
      const conversionAt = at(-24 * 60);
      const observedAt = at(-10);
      const listed = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14].map((n) =>
        hex(quest(n)),
      );
      const enqueue = (
        more: Partial<{
          conversionAt: Date | null;
          scoredQuestIds: unknown[];
        }> = {},
      ) =>
        port().findEnqueueQuests({
          questIds: listed,
          observedAt,
          conversionAt,
          scoredQuestIds: [],
          ...more,
        });
      const answered = (n: number, scoring: Row = {}, drop: string[] = []) => ({
        _id: quest(n),
        provisional_scoring: without(
          { ...SCORING, ...scoring },
          caps.omitFrozenAtNull ? [...drop, 'frozen_at'] : drop,
        ),
      });

      it('answers the listed quests on the policy, in shadow or live, with grace after the observation and a window holding the conversion, after a decoy for each', async () => {
        await harness.seed('quests', [
          questRow(20),
          questRow(1, { policy: 'tracked_pending_v2' }),
          questRow(2, { state: 'frozen', frozen_at: at(-5) }),
          questRow(3, { arrival_grace_end_at: observedAt }),
          questRow(4, { window_start_at: at(-60) }),
          questRow(5, { window_end_exclusive_at: conversionAt }),
          questRow(6, {}, ['policy']),
          questRow(7, {}, ['state']),
          questRow(8, {}, ['arrival_grace_end_at']),
          questRow(9, {}, ['window_start_at']),
          questRow(13, {}, ['window_end_exclusive_at']),
          questRow(14, { window_end_exclusive_at: null }),
          questRow(10),
          questRow(11, { state: 'live' }),
          questRow(12, {
            window_start_at: conversionAt,
            arrival_grace_end_at: new Date(observedAt.getTime() + 1),
          }),
        ]);
        const rows = await enqueue();
        expectPlainRow(rows);
        expect(byId(rows)).toStrictEqual([
          answered(10),
          answered(11, { state: 'live' }),
          answered(12, {
            window_start_at: conversionAt,
            arrival_grace_end_at: new Date(observedAt.getTime() + 1),
          }),
        ]);
      });

      it('answers a quest that scored the conversion whatever its window, when the conversion time is unknown', async () => {
        await harness.seed('quests', [
          questRow(1, {
            window_end_exclusive_at: at(-30 * 24 * 60),
            window_start_at: at(-40 * 24 * 60),
          }),
          questRow(2),
        ]);
        expect(
          await enqueue({ conversionAt: null, scoredQuestIds: [quest(1)] }),
        ).toStrictEqual([
          answered(1, {
            window_end_exclusive_at: at(-30 * 24 * 60),
            window_start_at: at(-40 * 24 * 60),
          }),
        ]);
      });

      it('answers by either scope: the window and the quests already scored', async () => {
        await harness.seed('quests', [
          questRow(1, { window_start_at: at(-60) }),
          questRow(2),
          questRow(3, { window_start_at: at(-60) }),
        ]);
        expect(
          byId(await enqueue({ scoredQuestIds: [quest(1)] })),
        ).toStrictEqual([
          answered(1, { window_start_at: at(-60) }),
          answered(2),
        ]);
      });

      it.each([
        [
          'without a window end',
          questRow(4, {}, ['window_end_exclusive_at']),
          answered(4, {}, ['window_end_exclusive_at']),
        ],
        [
          'with a null window end',
          questRow(4, { window_end_exclusive_at: null }),
          answered(4, { window_end_exclusive_at: null }),
        ],
      ])(
        'answers a quest %s through the quests already scored alone: the window never holds the conversion',
        async (_case, row, answer) => {
          await harness.seed('quests', [row]);
          expect(await enqueue()).toStrictEqual([]);
          expect(await enqueue({ scoredQuestIds: [quest(4)] })).toStrictEqual([
            answer,
          ]);
        },
      );

      it('answers no quest outside the list', async () => {
        await harness.seed('quests', [questRow(20), questRow(21)]);
        expect(await enqueue()).toStrictEqual([]);
      });

      it('throws when the store fails', async () => {
        await expectStoreFailure(
          harness.brokenPort().findEnqueueQuests({
            questIds: listed,
            observedAt,
            conversionAt,
            scoredQuestIds: [],
          }),
        );
      });
    });

    describe('upsertPendingJobs', () => {
      const pending = (
        n: number,
        more: Partial<{
          sourceTransitionVersion: number;
          sourceAuthoritative: boolean;
        }> = {},
      ) => ({
        jobKey: `job-${n}`,
        questId: hex(quest(1)),
        conversionId: hex(order(n)),
        sourcePayloadHash: `payload-new-${n}`,
        observedAt: at(-5),
        sourceAuthoritative: more.sourceAuthoritative ?? false,
        ...(more.sourceTransitionVersion !== undefined
          ? { sourceTransitionVersion: more.sourceTransitionVersion }
          : {}),
      });
      const created = (n: number, more: Row = {}) => ({
        job_key: `job-${n}`,
        quest_id: quest(1),
        conversion_id: order(n),
        source_payload_hash: `payload-new-${n}`,
        observed_at: at(-5),
        source_authoritative: false,
        status: 'pending',
        attempts: 0,
        available_at: at(-5),
        createdAt: NOW,
        updatedAt: NOW,
        __v: 0,
        ...more,
      });

      it('stores each new job as pending with exactly its fields, its transition version only when given, and leaves a job of another key alone', async () => {
        await harness.seed('jobs', [job(1)]);
        await port().upsertPendingJobs([
          pending(2),
          pending(3, { sourceTransitionVersion: 4, sourceAuthoritative: true }),
        ]);
        const rows = await harness.rows('jobs');
        expect(rows[0]).toStrictEqual(job(1));
        const fresh = rows.slice(1).map((row) => without(row, ['_id']));
        expect(
          fresh.sort((a, b) =>
            String(a.job_key).localeCompare(String(b.job_key)),
          ),
        ).toStrictEqual([
          created(2),
          created(3, {
            source_transition_version: 4,
            source_authoritative: true,
          }),
        ]);
        for (const row of rows.slice(1))
          expect(row._id).toBeInstanceOf(Types.ObjectId);
      });

      it('leaves a stored job of the key as it was, its update time aside, and does not fill a field it lacks', async () => {
        await harness.seed('jobs', [
          job(2, { status: 'completed', attempts: 3 }, ['source_payload_hash']),
        ]);
        await port().upsertPendingJobs([pending(2)]);
        expect(await harness.rows('jobs')).toStrictEqual([
          job(2, { status: 'completed', attempts: 3, updatedAt: NOW }, [
            'source_payload_hash',
          ]),
        ]);
      });

      it('throws when the store fails', async () => {
        await expectStoreFailure(
          harness.brokenPort().upsertPendingJobs([pending(2)]),
        );
      });
    });

    describe('findHeldGapScanLease', () => {
      // A hydrated read: the lease whole, as stored, and the schema default
      // a lease without a backoff count gets (`backoff_attempts: 0`).
      const held = (row: Row) => ({ backoff_attempts: 0, ...row });

      it("answers the scan's lease while this owner holds it, whole, after another lease the owner holds and one without a key", async () => {
        const target = lease(2, {
          last_completed_at: at(-2),
          last_completed_id: order(7),
          backoff_attempts: 2,
        });
        await harness.seed('leases', [
          lease(1, {
            lease_key: 'quest-provisional-score:point-gap-scan:v1',
            last_completed_at: at(-90),
            last_completed_id: order(90),
          }),
          lease(3, { last_completed_at: at(-80) }, ['lease_key']),
          target,
        ]);
        const row = await port().findHeldGapScanLease(GAP_SCAN_KEY, OWNER);
        expectPlainRow(row);
        expect(row).toStrictEqual(held(target));
        expect(row!.last_completed_id).toBeInstanceOf(Types.ObjectId);
        expect(row!.last_completed_at).toBeInstanceOf(Date);
      });

      it('answers a held lease without a checkpoint without one, and with the default backoff count', async () => {
        await harness.seed('leases', [lease(2)]);
        const row = await port().findHeldGapScanLease(GAP_SCAN_KEY, OWNER);
        expect(row).toStrictEqual(held(lease(2)));
        expect(row).not.toHaveProperty('last_completed_at');
        expect(row).not.toHaveProperty('last_completed_id');
      });

      it('answers null while another owner holds it, and for a lease without an owner', async () => {
        await harness.seed('leases', [lease(2, { owner_token: RIVAL })]);
        expect(
          await port().findHeldGapScanLease(GAP_SCAN_KEY, OWNER),
        ).toBeNull();
        await harness.reset();
        await harness.seed('leases', [lease(2, {}, ['owner_token'])]);
        expect(
          await port().findHeldGapScanLease(GAP_SCAN_KEY, OWNER),
        ).toBeNull();
      });

      it('throws when the store fails', async () => {
        await expectStoreFailure(
          harness.brokenPort().findHeldGapScanLease(GAP_SCAN_KEY, OWNER),
        );
      });
    });

    describe('findGapScanConversions', () => {
      const from = at(-10);
      const page = (more: Partial<{ cursorId: unknown; limit: number }> = {}) =>
        port().findGapScanConversions({ from, now: NOW, limit: 500, ...more });

      it('answers the conversions updated after the start and up to now, oldest update first then the lower id, whole', async () => {
        await harness.seed('conversions', [
          conversion(1, { updatedAt: from }),
          conversion(2, { updatedAt: at(1) }),
          conversion(3, {}, ['updatedAt']),
          conversion(9, { updatedAt: at(-5) }),
          conversion(8, { updatedAt: NOW }),
          conversion(7, { updatedAt: at(-5) }),
          conversion(6, { updatedAt: at(-8) }),
        ]);
        const rows = await page();
        expectPlainRow(rows);
        expect(rows).toStrictEqual([
          conversion(6, { updatedAt: at(-8) }),
          conversion(7, { updatedAt: at(-5) }),
          conversion(9, { updatedAt: at(-5) }),
          conversion(8, { updatedAt: NOW }),
        ]);
      });

      it('from a cursor, also answers the conversions updated exactly at the start with a greater id, skipping a greater id updated before the start, at no time or at a null one', async () => {
        await harness.seed('conversions', [
          conversion(4, { updatedAt: from }),
          conversion(5, { updatedAt: from }),
          conversion(2, { updatedAt: at(1) }),
          conversion(8, { updatedAt: at(-20) }),
          conversion(9, {}, ['updatedAt']),
          conversion(10, { updatedAt: null }),
          conversion(6, { updatedAt: from }),
          conversion(7, { updatedAt: at(-5) }),
        ]);
        expect(await page({ cursorId: order(5) })).toStrictEqual([
          conversion(6, { updatedAt: from }),
          conversion(7, { updatedAt: at(-5) }),
        ]);
      });

      it('answers at most the limit', async () => {
        await harness.seed('conversions', [
          conversion(3, { updatedAt: at(-3) }),
          conversion(1, { updatedAt: at(-6) }),
          conversion(2, { updatedAt: at(-4) }),
        ]);
        expect(await page({ limit: 2 })).toStrictEqual([
          conversion(1, { updatedAt: at(-6) }),
          conversion(2, { updatedAt: at(-4) }),
        ]);
      });

      it('throws when the store fails', async () => {
        await expectStoreFailure(
          harness
            .brokenPort()
            .findGapScanConversions({ from, now: NOW, limit: 500 }),
        );
      });
    });

    describe('checkpointGapScan', () => {
      const otherKey = lease(1, {
        lease_key: 'quest-provisional-score:point-gap-scan:v1',
        last_error_code: 'other_error',
        last_completed_id: order(90),
      });
      const keyless = lease(
        3,
        { last_error_code: 'other_error', last_completed_id: order(80) },
        ['lease_key'],
      );

      it('with more to scan, moves the checkpoint and the cursor and clears the error, after a lease of another key this owner holds and one without a key', async () => {
        await harness.seed('leases', [
          otherKey,
          keyless,
          lease(2, { last_error_code: 'conversion_gap_scan_failed' }),
        ]);
        await expect(
          port().checkpointGapScan({
            leaseKey: GAP_SCAN_KEY,
            ownerToken: OWNER,
            highWaterAt: at(-3),
            highWaterId: order(7),
            hasMore: true,
          }),
        ).resolves.toBe(true);
        expect(await harness.rows('leases')).toStrictEqual([
          otherKey,
          keyless,
          lease(2, {
            last_completed_at: at(-3),
            last_completed_id: order(7),
            updatedAt: NOW,
          }),
        ]);
      });

      it('with nothing more, moves the checkpoint and removes the cursor', async () => {
        await harness.seed('leases', [
          lease(2, { last_completed_at: at(-9), last_completed_id: order(6) }),
        ]);
        await expect(
          port().checkpointGapScan({
            leaseKey: GAP_SCAN_KEY,
            ownerToken: OWNER,
            highWaterAt: at(-2),
            hasMore: false,
          }),
        ).resolves.toBe(true);
        expect(await harness.rows('leases')).toStrictEqual([
          lease(2, { last_completed_at: at(-2), updatedAt: NOW }),
        ]);
      });

      it('changes nothing and answers false while another owner holds the lease, or it has no owner', async () => {
        const rows = [lease(2, { owner_token: RIVAL, last_error_code: 'x' })];
        await harness.seed('leases', rows);
        await expect(
          port().checkpointGapScan({
            leaseKey: GAP_SCAN_KEY,
            ownerToken: OWNER,
            highWaterAt: at(-2),
            highWaterId: order(7),
            hasMore: true,
          }),
        ).resolves.toBe(false);
        expect(await harness.rows('leases')).toStrictEqual(rows);
        await harness.reset();
        await harness.seed('leases', [lease(2, {}, ['owner_token'])]);
        await expect(
          port().checkpointGapScan({
            leaseKey: GAP_SCAN_KEY,
            ownerToken: OWNER,
            highWaterAt: at(-2),
            hasMore: false,
          }),
        ).resolves.toBe(false);
        expect(await harness.rows('leases')).toStrictEqual([
          lease(2, {}, ['owner_token']),
        ]);
      });

      it('throws when the store fails', async () => {
        await expectStoreFailure(
          harness.brokenPort().checkpointGapScan({
            leaseKey: GAP_SCAN_KEY,
            ownerToken: OWNER,
            highWaterAt: at(-2),
            hasMore: false,
          }),
        );
      });
    });

    describe('markGapScanFailed', () => {
      it("stamps the code on the scan's lease this owner holds, after a lease of another key the owner holds and one without a key", async () => {
        const other = lease(1, {
          lease_key: 'quest-provisional-score:point-gap-scan:v1',
        });
        const keyless = lease(3, {}, ['lease_key']);
        await harness.seed('leases', [other, keyless, lease(2)]);
        await port().markGapScanFailed(
          GAP_SCAN_KEY,
          OWNER,
          'conversion_gap_scan_failed',
        );
        expect(await harness.rows('leases')).toStrictEqual([
          other,
          keyless,
          lease(2, {
            last_error_code: 'conversion_gap_scan_failed',
            updatedAt: NOW,
          }),
        ]);
      });

      it('changes nothing while another owner holds the lease, or it has no owner', async () => {
        const rows = [lease(2, { owner_token: RIVAL })];
        await harness.seed('leases', rows);
        await port().markGapScanFailed(
          GAP_SCAN_KEY,
          OWNER,
          'conversion_gap_scan_failed',
        );
        expect(await harness.rows('leases')).toStrictEqual(rows);
        await harness.reset();
        const ownerless = [lease(2, {}, ['owner_token'])];
        await harness.seed('leases', ownerless);
        await port().markGapScanFailed(
          GAP_SCAN_KEY,
          OWNER,
          'conversion_gap_scan_failed',
        );
        expect(await harness.rows('leases')).toStrictEqual(ownerless);
      });

      it('throws when the store fails', async () => {
        await expectStoreFailure(
          harness
            .brokenPort()
            .markGapScanFailed(
              GAP_SCAN_KEY,
              OWNER,
              'conversion_gap_scan_failed',
            ),
        );
      });
    });

    // --- the worker -----------------------------------------------------------

    describe('claimNextJob', () => {
      const claim = () =>
        port().claimNextJob({
          now: NOW,
          leaseToken: TOKEN,
          leaseExpiresAt: at(0.5),
        });
      const claimed = (row: Row, attempts: number) => ({
        ...without(row, ['last_error_code']),
        status: 'leased',
        lease_token: TOKEN,
        lease_expires_at: at(0.5),
        attempts,
        updatedAt: NOW,
      });
      /**
       * Jobs no claim takes, each created before every due job. A stored
       * null availability is not a missing one (9, 10), and a null lease
       * expiry has not expired (11).
       */
      const notDue = [
        job(1, { status: 'pending', available_at: at(1), createdAt: at(-300) }),
        job(2, {
          status: 'retryable',
          available_at: at(1),
          createdAt: at(-299),
        }),
        job(3, {
          status: 'leased',
          lease_expires_at: at(1),
          createdAt: at(-298),
        }),
        job(4, { status: 'completed', createdAt: at(-297) }),
        job(5, { status: 'quarantined', createdAt: at(-296) }),
        job(6, { status: 'superseded', createdAt: at(-295) }),
        job(7, { createdAt: at(-294) }, ['status']),
        job(8, { status: 'leased', createdAt: at(-293) }),
        job(9, { status: 'pending', available_at: null, createdAt: at(-292) }),
        job(10, {
          status: 'retryable',
          available_at: null,
          createdAt: at(-291),
        }),
        job(11, {
          status: 'leased',
          lease_expires_at: null,
          createdAt: at(-290),
        }),
      ];

      it('claims the due job created first, the lower id on a tie, and answers it as stored after the claim', async () => {
        const due = [
          job(20, { createdAt: at(-30), last_error_code: 'earlier_error' }),
          job(19, {
            createdAt: at(-50),
            attempts: 2,
            last_error_code: 'earlier_error',
          }),
          job(18, { createdAt: at(-50) }),
        ];
        await harness.seed('jobs', [...notDue, ...due]);
        const row = await claim();
        expectPlainRow(row);
        expect(row).toStrictEqual(claimed(due[2], 1));
        expect(await stored('jobs', jobId(18))).toStrictEqual(
          claimed(due[2], 1),
        );
        expect(await stored('jobs', jobId(19))).toStrictEqual(due[1]);
      });

      it.each([
        [
          'a pending job without an availability',
          job(30, {}, ['available_at']),
        ],
        ['a pending job available exactly now', job(30, { available_at: NOW })],
        [
          'a retryable job available exactly now',
          job(30, {
            status: 'retryable',
            available_at: NOW,
            last_error_code: 'retry_me',
          }),
        ],
        [
          'a retryable job without an availability',
          job(30, { status: 'retryable' }, ['available_at']),
        ],
        [
          'a leased job whose lease expired exactly now',
          job(30, {
            status: 'leased',
            lease_token: OTHER_TOKEN,
            lease_expires_at: NOW,
          }),
        ],
      ])('claims %s', async (_case, row) => {
        await harness.seed('jobs', [...notDue, row]);
        expect(await claim()).toStrictEqual(claimed(row, 1));
        expect(await stored('jobs', jobId(30))).toStrictEqual(claimed(row, 1));
      });

      it.each([
        [
          'a pending job with a null availability',
          job(30, { available_at: null }),
        ],
        [
          'a retryable job with a null availability',
          job(30, { status: 'retryable', available_at: null }),
        ],
        [
          'a leased job without a lease expiry',
          job(30, { status: 'leased', lease_token: OTHER_TOKEN }),
        ],
        [
          'a leased job with a null lease expiry',
          job(30, {
            status: 'leased',
            lease_token: OTHER_TOKEN,
            lease_expires_at: null,
          }),
        ],
      ])('does not claim %s, and leaves it as stored', async (_case, row) => {
        await harness.seed('jobs', [row]);
        expect(await claim()).toBeNull();
        expect(await harness.rows('jobs')).toStrictEqual([row]);
      });

      it('counts the first attempt of a job stored without attempts', async () => {
        await harness.seed('jobs', [job(31, {}, ['attempts'])]);
        expect(await claim()).toStrictEqual(
          claimed(job(31, {}, ['attempts']), 1),
        );
      });

      it('claims nothing and answers null when no job is due', async () => {
        await harness.seed('jobs', notDue);
        expect(await claim()).toBeNull();
        expect(await harness.rows('jobs')).toStrictEqual(notDue);
      });

      it('throws when the store fails', async () => {
        await expectStoreFailure(
          harness.brokenPort().claimNextJob({
            now: NOW,
            leaseToken: TOKEN,
            leaseExpiresAt: at(0.5),
          }),
        );
      });
    });

    describe('findOwnedJob', () => {
      const owned = (id: Types.ObjectId) =>
        harness.transactions().run((tx) => port().findOwnedJob(id, TOKEN, tx));

      it('is true for a job leased to the token, false for another token, another status, no token, no status or no job', async () => {
        await harness.seed('jobs', [
          job(1, { status: 'leased', lease_token: OTHER_TOKEN }),
          job(2, { status: 'pending', lease_token: TOKEN }),
          job(3, { status: 'leased' }),
          job(4, { lease_token: TOKEN }, ['status']),
          job(5, { status: 'leased', lease_token: TOKEN }),
        ]);
        await expect(owned(jobId(5))).resolves.toBe(true);
        for (const n of [1, 2, 3, 4, 99])
          await expect(owned(jobId(n))).resolves.toBe(false);
      });

      it('reads in the transaction: a completion the run wrote is seen', async () => {
        await harness.seed('jobs', [
          job(5, { status: 'leased', lease_token: TOKEN }),
        ]);
        await expect(
          harness.transactions().run(async (tx) => {
            await port().completeJobInTransaction(jobId(5), TOKEN, NOW, tx);
            return port().findOwnedJob(jobId(5), TOKEN, tx);
          }),
        ).resolves.toBe(false);
      });

      it('throws when the store fails', async () => {
        await expectStoreFailure(
          harness
            .transactions()
            .run((tx) =>
              harness.brokenPort().findOwnedJob(jobId(5), TOKEN, tx),
            ),
        );
      });
    });

    describe.each([
      {
        name: 'completeJobInTransaction',
        answers: true,
        write: (id: Types.ObjectId, token: string) =>
          harness
            .transactions()
            .run((tx) => port().completeJobInTransaction(id, token, at(1), tx)),
        broken: () =>
          harness
            .transactions()
            .run((tx) =>
              harness
                .brokenPort()
                .completeJobInTransaction(jobId(5), TOKEN, at(1), tx),
            ),
        settled: (row: Row) => ({
          ...without(row, [
            'lease_token',
            'lease_expires_at',
            'last_error_code',
          ]),
          status: 'completed',
          completed_at: at(1),
          updatedAt: NOW,
        }),
      },
      {
        name: 'completeJob without a code',
        answers: true,
        write: (id: Types.ObjectId, token: string) =>
          port().completeJob(id, token, at(1)),
        broken: () => harness.brokenPort().completeJob(jobId(5), TOKEN, at(1)),
        settled: (row: Row) => ({
          ...without(row, [
            'lease_token',
            'lease_expires_at',
            'last_error_code',
          ]),
          status: 'completed',
          completed_at: at(1),
          updatedAt: NOW,
        }),
      },
      {
        name: 'completeJob with a code',
        answers: true,
        write: (id: Types.ObjectId, token: string) =>
          port().completeJob(id, token, at(1), 'post_freeze_observation'),
        broken: () =>
          harness
            .brokenPort()
            .completeJob(jobId(5), TOKEN, at(1), 'post_freeze_observation'),
        settled: (row: Row) => ({
          ...without(row, ['lease_token', 'lease_expires_at']),
          status: 'completed',
          completed_at: at(1),
          last_error_code: 'post_freeze_observation',
          updatedAt: NOW,
        }),
      },
      {
        name: 'markJobSuperseded',
        answers: false,
        write: (id: Types.ObjectId, token: string) =>
          port().markJobSuperseded(id, token, at(1)),
        broken: () =>
          harness.brokenPort().markJobSuperseded(jobId(5), TOKEN, at(1)),
        settled: (row: Row) => ({
          ...without(row, ['lease_token', 'lease_expires_at']),
          status: 'superseded',
          completed_at: at(1),
          last_error_code: 'source_snapshot_superseded',
          updatedAt: NOW,
        }),
      },
      {
        name: 'quarantineJob',
        answers: false,
        write: (id: Types.ObjectId, token: string) =>
          port().quarantineJob(id, token, 'quest_not_found', at(1)),
        broken: () =>
          harness
            .brokenPort()
            .quarantineJob(jobId(5), TOKEN, 'quest_not_found', at(1)),
        settled: (row: Row) => ({
          ...without(row, ['lease_token', 'lease_expires_at']),
          status: 'quarantined',
          completed_at: at(1),
          last_error_code: 'quest_not_found',
          updatedAt: NOW,
        }),
      },
      {
        name: 'retryJob',
        answers: false,
        write: (id: Types.ObjectId, token: string) =>
          port().retryJob(id, token, at(4)),
        broken: () => harness.brokenPort().retryJob(jobId(5), TOKEN, at(4)),
        settled: (row: Row) => ({
          ...without(row, ['lease_token', 'lease_expires_at']),
          status: 'retryable',
          available_at: at(4),
          last_error_code: 'internal_processing_error',
          updatedAt: NOW,
        }),
      },
    ])('$name', ({ answers, write, broken, settled }) => {
      /** Each differs from the target in one predicate (and 1 shares the token under another id). */
      const decoys = [
        job(1, {
          status: 'leased',
          lease_token: TOKEN,
          lease_expires_at: at(1),
          last_error_code: 'decoy',
        }),
        job(2, {
          status: 'leased',
          lease_token: OTHER_TOKEN,
          lease_expires_at: at(1),
        }),
      ];
      const target = job(5, {
        status: 'leased',
        lease_token: TOKEN,
        lease_expires_at: at(0.5),
        last_error_code: 'stale_code',
      });

      it('settles the job leased to the token, alone, after a job leased to the same token under another id', async () => {
        await harness.seed('jobs', [...decoys, target]);
        const result = await write(jobId(5), TOKEN);
        if (answers) expect(result).toBe(true);
        expect(await harness.rows('jobs')).toStrictEqual([
          ...decoys,
          settled(target),
        ]);
      });

      it('settles a job without a code or a lease expiry, and does not add them', async () => {
        const bare = job(5, { status: 'leased', lease_token: TOKEN });
        await harness.seed('jobs', [bare]);
        await write(jobId(5), TOKEN);
        expect(await harness.rows('jobs')).toStrictEqual([settled(bare)]);
      });

      it.each([
        [
          'another token',
          job(5, { status: 'leased', lease_token: OTHER_TOKEN }),
        ],
        ['another status', job(5, { status: 'pending', lease_token: TOKEN })],
        ['no token', job(5, { status: 'leased' })],
        ['no status', job(5, { lease_token: TOKEN }, ['status'])],
      ])('changes nothing for a job with %s', async (_case, row) => {
        await harness.seed('jobs', [row]);
        const result = await write(jobId(5), TOKEN);
        if (answers) expect(result).toBe(false);
        expect(await harness.rows('jobs')).toStrictEqual([row]);
      });

      it('changes nothing for an id no job holds', async () => {
        await harness.seed('jobs', [...decoys]);
        const result = await write(jobId(99), TOKEN);
        if (answers) expect(result).toBe(false);
        expect(await harness.rows('jobs')).toStrictEqual(decoys);
      });

      it('throws when the store fails', async () => {
        await expectStoreFailure(broken());
      });
    });

    describe('completeJobInTransaction, in its run', () => {
      it('is undone when the run fails after it', async () => {
        const row = job(5, {
          status: 'leased',
          lease_token: TOKEN,
          lease_expires_at: at(0.5),
        });
        await harness.seed('jobs', [row]);
        const failure = new Error('the run fails after the completion');
        await expect(
          harness.transactions().run(async (tx) => {
            await expect(
              port().completeJobInTransaction(jobId(5), TOKEN, at(1), tx),
            ).resolves.toBe(true);
            throw failure;
          }),
        ).rejects.toBe(failure);
        expect(await harness.rows('jobs')).toStrictEqual([row]);
      });
    });
  });
}
