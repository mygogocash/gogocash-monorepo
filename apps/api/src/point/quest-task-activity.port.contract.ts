import { inspect } from 'node:util';

import { expectPlainRow } from 'src/test-support/mongo-port-contract';

import type {
  QuestTaskActivityPort,
  QuestTaskEngagementRange,
  QuestTaskEngagementRow,
} from './quest-task-activity.port';

/**
 * The contract every `QuestTaskActivityPort` adapter keeps (#6403 Part 2a).
 * The MongoDB adapter runs it on a real replica set and on an in-memory fake
 * of the QuestTaskActivity model; a Postgres adapter runs the same suite.
 *
 * Each condition of the read has its own decoy, built as a counted row with
 * that one field changed: a row of another quest, a row a millisecond before
 * `from` and one a millisecond after `to` (and a row exactly on each end,
 * which counts). Each grouping key is shown by two rows that differ in it
 * alone: two task keys, the two event types, two actors, and one actor key
 * seen with two actor kinds. Rows come back in no promised order, so every
 * answer is sorted here before it is compared. A store failure rejects with
 * an error whose message is not the unbuilt-port sentinel, so the red run,
 * which points the port at a stub that throws it, fails on the assertion.
 * Data is synthetic.
 */
const UNBUILT_TASK_ACTIVITY_PORT = 'quest task activity port is not built';

export interface QuestTaskActivityContractHarness {
  port(): QuestTaskActivityPort;
  reset(): Promise<void>;
  /**
   * Activity rows, written outside the port. `quest_id` is given as a hex id
   * and stored the way the store keeps a quest id. A key a row lacks is
   * absent, never null.
   */
  storeActivities(rows: Array<Record<string, unknown>>): Promise<void>;
  /** A port over a store whose every read fails. */
  brokenPort(): QuestTaskActivityPort;
}

type Row = Record<string, unknown>;

const QUEST = '6403a2a0000000000000a001';
const OTHER_QUEST = '6403a2a0000000000000a002';

const FROM = new Date('2026-11-09T17:00:00.000Z');
const TO = new Date('2026-11-12T16:59:59.999Z');
const INSIDE = new Date('2026-11-11T03:00:00.000Z');
const LATER_INSIDE = new Date('2026-11-12T03:00:00.000Z');
const FAR_PAST = new Date('2020-01-01T00:00:00.000Z');
const FAR_FUTURE = new Date('2031-01-01T00:00:00.000Z');

const OPEN: QuestTaskEngagementRange = { from: null, to: null };

/** A member key on every row: the read returns counts, never a key. */
const MEMBER_KEY = 'u:member-never-read';

let serial = 0;

/** One stored activity row: the counted row, with `over` on top. */
function activity(over: Row = {}): Row {
  serial += 1;
  return {
    quest_id: QUEST,
    task_key: 'task_alpha',
    event_type: 'view',
    actor_key: MEMBER_KEY,
    actor_kind: 'user',
    day_bucket: '2026-11-11',
    dedupe_key: `contract-${serial}`,
    occurrences: 1,
    last_occurred_at: INSIDE,
    occurred_at: INSIDE,
    task_type: 'brand_purchase',
    ...over,
  };
}

/** The answer as data, in a fixed order, with a missing type read as null. */
function view(rows: QuestTaskEngagementRow[]) {
  return rows
    .map((row) => ({
      task_key: row._id.task_key,
      event_type: row._id.event_type,
      task_type: row.task_type ?? null,
      totalOccurrences: row.totalOccurrences,
      people: row.people,
      peopleAuthed: row.peopleAuthed,
    }))
    .sort(
      (left, right) =>
        left.task_key.localeCompare(right.task_key) ||
        left.event_type.localeCompare(right.event_type),
    );
}

const engagement = (
  task_key: string,
  event_type: 'view' | 'click',
  totalOccurrences: number,
  people: number,
  peopleAuthed: number,
  task_type: string | null = 'brand_purchase',
) => ({
  task_key,
  event_type,
  task_type,
  totalOccurrences,
  people,
  peopleAuthed,
});

async function expectStoreFailure(run: () => Promise<unknown>): Promise<void> {
  const pending = run();
  await expect(pending).rejects.toBeInstanceOf(Error);
  await pending.catch((caught: unknown) => {
    expect((caught as Error).message).not.toContain(UNBUILT_TASK_ACTIVITY_PORT);
  });
}

export function describeQuestTaskActivityPortContract(
  name: string,
  harness: () => QuestTaskActivityContractHarness,
): void {
  describe(`QuestTaskActivityPort contract: ${name}`, () => {
    let h: QuestTaskActivityContractHarness;
    beforeEach(async () => {
      serial = 0;
      h = harness();
      await h.reset();
    });

    const read = async (range: QuestTaskEngagementRange = OPEN) =>
      view(await h.port().engagementByTask(QUEST, range));

    it('answers an empty list when the quest has no activity', async () => {
      await h.storeActivities([activity({ quest_id: OTHER_QUEST })]);

      await expect(h.port().engagementByTask(QUEST, OPEN)).resolves.toEqual([]);
    });

    it('sums the occurrences of each task key and event type over its actors', async () => {
      await h.storeActivities([
        activity({ actor_key: 'u:A', occurrences: 3 }),
        activity({ actor_key: 'u:B', occurrences: 2 }),
        activity({ event_type: 'click', actor_key: 'u:A', occurrences: 4 }),
        activity({ task_key: 'task_beta', actor_key: 'u:A', occurrences: 6 }),
      ]);

      await expect(read()).resolves.toEqual([
        engagement('task_alpha', 'click', 4, 1, 1),
        engagement('task_alpha', 'view', 5, 2, 2),
        engagement('task_beta', 'view', 6, 1, 1),
      ]);
    });

    it('counts an actor once however many rows it has', async () => {
      await h.storeActivities([
        activity({ actor_key: 'u:A', occurrences: 1, occurred_at: INSIDE }),
        activity({
          actor_key: 'u:A',
          occurrences: 2,
          occurred_at: LATER_INSIDE,
        }),
        activity({ actor_key: 'u:A', occurrences: 4, occurred_at: FROM }),
      ]);

      await expect(read()).resolves.toEqual([
        engagement('task_alpha', 'view', 7, 1, 1),
      ]);
    });

    it('counts two actor keys of one kind as two actors', async () => {
      await h.storeActivities([
        activity({ actor_key: 'a:A', actor_kind: 'anonymous', occurrences: 1 }),
        activity({ actor_key: 'a:B', actor_kind: 'anonymous', occurrences: 1 }),
      ]);

      await expect(read()).resolves.toEqual([
        engagement('task_alpha', 'view', 2, 2, 0),
      ]);
    });

    it('counts one actor key seen with two kinds as two actors, one signed in', async () => {
      await h.storeActivities([
        activity({ actor_key: 'k:E', actor_kind: 'user', occurrences: 1 }),
        activity({
          actor_key: 'k:E',
          actor_kind: 'anonymous',
          occurrences: 3,
          occurred_at: LATER_INSIDE,
        }),
      ]);

      await expect(read()).resolves.toEqual([
        engagement('task_alpha', 'view', 4, 2, 1),
      ]);
    });

    it('counts only actors of kind user as signed in', async () => {
      await h.storeActivities([
        activity({ actor_key: 'u:A', actor_kind: 'user' }),
        activity({ actor_key: 'u:B', actor_kind: 'user' }),
        activity({ actor_key: 'a:C', actor_kind: 'anonymous' }),
      ]);

      await expect(read()).resolves.toEqual([
        engagement('task_alpha', 'view', 3, 3, 2),
      ]);
    });

    it('keeps the two event types of one task apart', async () => {
      await h.storeActivities([
        activity({ event_type: 'view', occurrences: 5 }),
        activity({ event_type: 'click', occurrences: 2 }),
      ]);

      await expect(read()).resolves.toEqual([
        engagement('task_alpha', 'click', 2, 1, 1),
        engagement('task_alpha', 'view', 5, 1, 1),
      ]);
    });

    it('keeps two task keys apart', async () => {
      await h.storeActivities([
        activity({ task_key: 'task_alpha', occurrences: 5 }),
        activity({ task_key: 'task_beta', occurrences: 2 }),
      ]);

      await expect(read()).resolves.toEqual([
        engagement('task_alpha', 'view', 5, 1, 1),
        engagement('task_beta', 'view', 2, 1, 1),
      ]);
    });

    it('leaves out the rows of another quest', async () => {
      await h.storeActivities([
        activity({ occurrences: 1 }),
        activity({ quest_id: OTHER_QUEST, occurrences: 50 }),
        activity({ quest_id: OTHER_QUEST, actor_key: 'u:Z', occurrences: 50 }),
      ]);

      await expect(read()).resolves.toEqual([
        engagement('task_alpha', 'view', 1, 1, 1),
      ]);
    });

    it('reads every row of the quest when both ends are open', async () => {
      await h.storeActivities([
        activity({ actor_key: 'u:A', occurred_at: FAR_PAST }),
        activity({ actor_key: 'u:B', occurred_at: INSIDE }),
        activity({ actor_key: 'u:C', occurred_at: FAR_FUTURE }),
      ]);

      await expect(read()).resolves.toEqual([
        engagement('task_alpha', 'view', 3, 3, 3),
      ]);
    });

    it('counts a row exactly at from and leaves out one a millisecond before', async () => {
      await h.storeActivities([
        activity({ actor_key: 'u:A', occurrences: 1, occurred_at: FROM }),
        activity({
          actor_key: 'u:B',
          occurrences: 20,
          occurred_at: new Date(FROM.getTime() - 1),
        }),
      ]);

      await expect(read({ from: FROM, to: TO })).resolves.toEqual([
        engagement('task_alpha', 'view', 1, 1, 1),
      ]);
    });

    it('counts a row exactly at to and leaves out one a millisecond after', async () => {
      await h.storeActivities([
        activity({ actor_key: 'u:A', occurrences: 1, occurred_at: TO }),
        activity({
          actor_key: 'u:B',
          occurrences: 20,
          occurred_at: new Date(TO.getTime() + 1),
        }),
      ]);

      await expect(read({ from: FROM, to: TO })).resolves.toEqual([
        engagement('task_alpha', 'view', 1, 1, 1),
      ]);
    });

    it('has no upper end when only from is given', async () => {
      await h.storeActivities([
        activity({ actor_key: 'u:A', occurred_at: FAR_FUTURE }),
        activity({
          actor_key: 'u:B',
          occurrences: 20,
          occurred_at: new Date(FROM.getTime() - 1),
        }),
      ]);

      await expect(read({ from: FROM, to: null })).resolves.toEqual([
        engagement('task_alpha', 'view', 1, 1, 1),
      ]);
    });

    it('has no lower end when only to is given', async () => {
      await h.storeActivities([
        activity({ actor_key: 'u:A', occurred_at: FAR_PAST }),
        activity({
          actor_key: 'u:B',
          occurrences: 20,
          occurred_at: new Date(TO.getTime() + 1),
        }),
      ]);

      await expect(read({ from: null, to: TO })).resolves.toEqual([
        engagement('task_alpha', 'view', 1, 1, 1),
      ]);
    });

    it('answers the task type the rows carry, and null when they carry none', async () => {
      const { task_type: _dropped, ...untyped } = activity({
        task_key: 'task_beta',
      });
      await h.storeActivities([
        activity({ actor_key: 'u:A', task_type: 'friend_referral' }),
        activity({ actor_key: 'u:B', task_type: 'friend_referral' }),
        untyped,
      ]);

      await expect(read()).resolves.toEqual([
        engagement('task_alpha', 'view', 2, 2, 2, 'friend_referral'),
        engagement('task_beta', 'view', 1, 1, 1, null),
      ]);
    });

    it('answers plain rows with counts and no actor key', async () => {
      await h.storeActivities([activity()]);

      const rows = await h.port().engagementByTask(QUEST, OPEN);
      expectPlainRow(rows);
      expect(inspect(rows, { depth: 10 })).not.toContain(MEMBER_KEY);
    });

    it('rejects when the store fails, never an empty list', async () => {
      await expectStoreFailure(() =>
        h.brokenPort().engagementByTask(QUEST, OPEN),
      );
    });
  });
}
