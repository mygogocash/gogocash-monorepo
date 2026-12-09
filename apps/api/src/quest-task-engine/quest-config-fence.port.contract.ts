import { Types } from 'mongoose';
import { expectPlainRow } from 'src/test-support/mongo-port-contract';
import type { TransactionToken } from 'src/data-access/transaction.port';

import { QUEST_TASK_V2_CANONICAL_FENCE_ID as FENCE_ID } from './quest-task-index.contract';
import type { QuestConfigFencePort } from './quest-config-fence.port';

const START = new Date('2026-08-01T00:00:00.000Z');
const END = new Date('2026-08-31T23:59:59.999Z');
const BEFORE = new Date(START.getTime() - 1);
const AFTER = new Date(END.getTime() + 1);
const MID_WINDOW = new Date('2026-08-15T00:00:00.000Z');
export const FENCE_TEST_QUEST = '68bf99fed9667685c163760a';
const OTHER = '68bf99fed9667685c163760b';
const DRAFT = '68bf99fed9667685c163760c';
const LEGACY = '68bf99fed9667685c163760d';
const FUTURE = '68bf99fed9667685c163760e';
const HELD = '68bf99fed9667685c163760f';
const CLOSED = '68bf99fed9667685c1637601';
const EXPLICIT_NULL = '68bf99fed9667685c1637602';
const UNCOMMITTED = '68bf99fed9667685c1637603';
const MISSING_STATUS = '68bf99fed9667685c1637604';

type FenceRow = { _id: string; fence_key: string; revision: number };
type QuestRow = {
  _id: string;
  reward_model: string;
  publication_status?: string;
  start_date: Date;
  end_date: Date;
  config_revision?: number;
  task_v2_state_frozen_at?: Date | null;
  task_v2_state_frozen_revision?: number;
  task_v2_state_frozen_reason?: string;
};

export interface FenceFixtures {
  fences: FenceRow[];
  quests: QuestRow[];
  progress: { quest_id: string }[];
  points: { idempotency_key: string }[];
  accounts: { occurred_at: Date }[];
  conversions: {
    quarantined?: boolean;
    current: { datetime_conversion: Date };
  }[];
}

const taskWindow = {
  reward_model: 'task_v2',
  start_date: START,
  end_date: END,
};
const questWindow = { ...taskWindow, publication_status: 'published' };
const canonical = { _id: FENCE_ID, fence_key: FENCE_ID, revision: 4 };
const decoy = { _id: 'decoy', fence_key: 'decoy', revision: 4 };

export function fenceFixtures(): FenceFixtures {
  const quest = { ...questWindow, config_revision: 4 };
  return {
    fences: [{ ...decoy }, { ...canonical }],
    quests: [
      { ...quest, _id: DRAFT, publication_status: 'draft' },
      { ...quest, _id: LEGACY, reward_model: 'legacy' },
      { ...quest, _id: FUTURE, start_date: AFTER, end_date: AFTER },
      { ...quest, _id: CLOSED, start_date: BEFORE, end_date: BEFORE },
      {
        ...quest,
        _id: HELD,
        task_v2_state_frozen_at: START,
        task_v2_state_frozen_revision: 2,
        task_v2_state_frozen_reason: 'award',
      },
      { ...quest, _id: FENCE_TEST_QUEST },
      { ...quest, _id: EXPLICIT_NULL, task_v2_state_frozen_at: null },
      { ...questWindow, _id: OTHER },
      { ...taskWindow, _id: MISSING_STATUS, config_revision: 4 },
    ],
    progress: [{ quest_id: FENCE_TEST_QUEST }],
    points: [
      { idempotency_key: `quest:${FENCE_TEST_QUEST}:task:synthetic` },
      { idempotency_key: `old:quest:${OTHER}:task:synthetic` },
      { idempotency_key: `quest:${OTHER}:taskx:synthetic` },
    ],
    accounts: [{ occurred_at: END }],
    conversions: [
      { quarantined: true, current: { datetime_conversion: END } },
      { current: { datetime_conversion: START } },
      {
        quarantined: false,
        current: { datetime_conversion: MID_WINDOW },
      },
    ],
  };
}

export function storedFreeze(
  row: Pick<
    QuestRow,
    | 'task_v2_state_frozen_at'
    | 'task_v2_state_frozen_revision'
    | 'task_v2_state_frozen_reason'
  > | null,
) {
  if (!row) return null;
  return {
    frozenAt: row.task_v2_state_frozen_at,
    frozenRevision: row.task_v2_state_frozen_revision,
    frozenReason: row.task_v2_state_frozen_reason,
  };
}

interface Harness {
  reset(overrides?: Partial<FenceFixtures>): Promise<void>;
  port(): QuestConfigFencePort;
  run<T>(work: (tx: TransactionToken) => Promise<T>): Promise<T>;
  insert(rows: Partial<FenceFixtures>, tx: TransactionToken): Promise<void>;
  storedFences(): Promise<FenceRow[]>;
  storedFreeze(id: string): Promise<ReturnType<typeof storedFreeze>>;
  capabilities?: {
    /** PostgreSQL `quests` stores absent and explicit-null frozen_at identically as SQL NULL. */
    omitFrozenAtNull?: boolean;
  };
}

const wrongIdentities = [
  { field: '_id', row: { ...canonical, _id: 'decoy' } },
  { field: 'fence_key', row: { ...canonical, fence_key: 'decoy' } },
];

export function describeQuestConfigFencePortContract(
  name: string,
  harness: () => Harness,
) {
  describe(name, () => {
    beforeEach(async () => harness().reset());

    it('reads the singleton and advances just the expected revision', async () => {
      const store = harness();
      const port = store.port();
      await store.run(async (tx) => {
        const fence = await port.readSourceFence(tx);
        expectPlainRow(fence!);
        expect(fence).toEqual(canonical);
        await expect(port.advanceSourceFence(3, tx)).resolves.toBe(false);
        await expect(port.advanceSourceFence(4, tx)).resolves.toBe(true);
        await expect(port.advanceSourceFence(4, tx)).resolves.toBe(false);
      });
      expect(await store.storedFences()).toMatchObject([
        decoy,
        { ...canonical, revision: 5 },
      ]);
    });

    it.each(wrongIdentities)(
      'requires canonical $field when reading the fence',
      async ({ row }) => {
        const store = harness();
        await store.reset({ fences: [row] });
        await expect(
          store.run((tx) => store.port().readSourceFence(tx)),
        ).resolves.toBeNull();
        expect(await store.storedFences()).toEqual([row]);
      },
    );

    it.each(wrongIdentities)(
      'requires canonical $field when advancing the fence',
      async ({ row }) => {
        const store = harness();
        await store.reset({ fences: [row] });
        await expect(
          store.run((tx) => store.port().advanceSourceFence(row.revision, tx)),
        ).resolves.toBe(false);
        expect(await store.storedFences()).toEqual([row]);
      },
    );

    it('returns exact typed candidates for inclusive live windows', async () => {
      const store = harness();
      const port = store.port();
      const expected = [
        {
          _id: new Types.ObjectId(FENCE_TEST_QUEST),
          config_revision: 4,
          task_v2_state_frozen_at: undefined,
        },
        {
          _id: new Types.ObjectId(OTHER),
          config_revision: 0,
          task_v2_state_frozen_at: undefined,
        },
        {
          _id: new Types.ObjectId(HELD),
          config_revision: 4,
          task_v2_state_frozen_at: START,
        },
        {
          _id: new Types.ObjectId(EXPLICIT_NULL),
          config_revision: 4,
          task_v2_state_frozen_at: store.capabilities?.omitFrozenAtNull
            ? undefined
            : null,
        },
        {
          _id: new Types.ObjectId(MISSING_STATUS),
          config_revision: 4,
          task_v2_state_frozen_at: undefined,
        },
      ].sort((a, b) => String(a._id).localeCompare(String(b._id)));
      await store.run(async (tx) => {
        for (const boundary of [START, END]) {
          const rows = await port.findFreezeCandidates(boundary, tx);
          for (const row of rows) {
            expectPlainRow(row);
            expect(row._id).toBeInstanceOf(Types.ObjectId);
          }
          expect(
            rows.sort((a, b) => String(a._id).localeCompare(String(b._id))),
          ).toStrictEqual(expected);
        }
      });
    });

    it('freezes missing and explicit-null stamps only on the matching eligible revision', async () => {
      const store = harness();
      const port = store.port();
      const ids = fenceFixtures().quests.map((row) => row._id);
      const freeze = (id: string, revision: number, at = END, stamp = END) =>
        store.run((tx) =>
          port.freezeQuest(new Types.ObjectId(id), revision, at, stamp, tx),
        );
      const readStamps = async () =>
        new Map(
          await Promise.all(
            ids.map(async (id) => [id, await store.storedFreeze(id)] as const),
          ),
        );
      const stamps = await readStamps();

      for (const id of [DRAFT, LEGACY, FUTURE, CLOSED, HELD]) {
        await expect(freeze(id, 4)).resolves.toBe(false);
        expect(await readStamps()).toEqual(stamps);
      }
      await expect(freeze(FENCE_TEST_QUEST, 3)).resolves.toBe(false);
      expect(await readStamps()).toEqual(stamps);
      await expect(freeze(FENCE_TEST_QUEST, 4, AFTER)).resolves.toBe(false);
      expect(await readStamps()).toEqual(stamps);

      for (const id of [FENCE_TEST_QUEST, EXPLICIT_NULL]) {
        await expect(freeze(id, 4, END, AFTER)).resolves.toBe(true);
        stamps.set(id, {
          frozenAt: AFTER,
          frozenRevision: 4,
          frozenReason: 'outbox',
        });
        expect(await readStamps()).toEqual(stamps);
        await expect(freeze(id, 4)).resolves.toBe(false);
        expect(await readStamps()).toEqual(stamps);
      }
    });

    it.each([
      { eligibility: 'at the exact start', id: FENCE_TEST_QUEST, at: START },
      {
        eligibility: 'with no publication status',
        id: MISSING_STATUS,
        at: END,
      },
    ])('commits and reads back a freeze $eligibility', async ({ id, at }) => {
      const store = harness();
      await expect(
        store.run((tx) =>
          store.port().freezeQuest(new Types.ObjectId(id), 4, at, AFTER, tx),
        ),
      ).resolves.toBe(true);
      expect(await store.storedFreeze(id)).toStrictEqual({
        frozenAt: AFTER,
        frozenRevision: 4,
        frozenReason: 'outbox',
      });
    });

    it('reads the config including its freeze reason and checks each source independently', async () => {
      const store = harness();
      const port = store.port();
      await store.run(async (tx) => {
        const quest = await port.readConfigWindow(new Types.ObjectId(HELD), tx);
        expectPlainRow(quest!);
        expect(quest).toStrictEqual({
          start_date: START,
          end_date: END,
          task_v2_state_frozen_at: START,
          task_v2_state_frozen_reason: 'award',
        });
        await expect(
          port.readConfigWindow(new Types.ObjectId(UNCOMMITTED), tx),
        ).resolves.toBeNull();
        await expect(
          port.hasProgress(
            new Types.ObjectId(FENCE_TEST_QUEST.toUpperCase()),
            tx,
          ),
        ).resolves.toBe(true);
        await expect(
          port.hasProgress(new Types.ObjectId(OTHER), tx),
        ).resolves.toBe(false);
        await expect(port.hasAward(FENCE_TEST_QUEST, tx)).resolves.toBe(true);
        await expect(port.hasAward(OTHER, tx)).resolves.toBe(false);
        await expect(
          port.hasAward(FENCE_TEST_QUEST.toUpperCase(), tx),
        ).resolves.toBe(false);
        await expect(port.hasAccountSource(END, END, tx)).resolves.toBe(true);
        await expect(port.hasAccountSource(START, START, tx)).resolves.toBe(
          false,
        );
        await expect(port.hasConversionSource(START, START, tx)).resolves.toBe(
          true,
        );
        await expect(port.hasConversionSource(END, END, tx)).resolves.toBe(
          false,
        );
        await expect(
          port.hasConversionSource(MID_WINDOW, MID_WINDOW, tx),
        ).resolves.toBe(true);
      });
    });

    it.each([
      { boundary: 'just before start', at: BEFORE, matches: false },
      { boundary: 'at start', at: START, matches: true },
      { boundary: 'at end', at: END, matches: true },
      { boundary: 'just after end', at: AFTER, matches: false },
    ])(
      'checks account and conversion evidence $boundary',
      async ({ at, matches }) => {
        const store = harness();
        await store.reset({
          accounts: [{ occurred_at: at }],
          conversions: [{ current: { datetime_conversion: at } }],
        });
        const port = store.port();
        await store.run(async (tx) => {
          await expect(port.hasAccountSource(START, END, tx)).resolves.toBe(
            matches,
          );
          await expect(port.hasConversionSource(START, END, tx)).resolves.toBe(
            matches,
          );
        });
      },
    );

    it('reads the caller’s uncommitted singleton revision and discards it on abort', async () => {
      const store = harness();
      const port = store.port();
      const abort = new Error('abort after reading the advanced fence');
      await expect(
        store.run(async (tx) => {
          await expect(port.advanceSourceFence(4, tx)).resolves.toBe(true);
          await expect(port.readSourceFence(tx)).resolves.toMatchObject({
            ...canonical,
            revision: 5,
          });
          throw abort;
        }),
      ).rejects.toBe(abort);
      expect(await store.storedFences()).toEqual([decoy, canonical]);
    });

    const pendingQuest = new Types.ObjectId(UNCOMMITTED);
    const pendingAt = new Date(AFTER.getTime() + 1);
    const pendingWindow = {
      ...questWindow,
      start_date: pendingAt,
      end_date: pendingAt,
    };
    const pendingCandidate = {
      _id: pendingQuest,
      config_revision: 9,
      task_v2_state_frozen_at: undefined,
    };
    it.each([
      {
        method: 'findFreezeCandidates',
        insert: {
          quests: [{ ...pendingWindow, _id: UNCOMMITTED, config_revision: 9 }],
        },
        read: (port: QuestConfigFencePort, tx: TransactionToken) =>
          port.findFreezeCandidates(pendingAt, tx),
        before: [],
        inside: [pendingCandidate],
      },
      {
        method: 'readConfigWindow',
        insert: { quests: [{ ...pendingWindow, _id: UNCOMMITTED }] },
        read: (port: QuestConfigFencePort, tx: TransactionToken) =>
          port.readConfigWindow(pendingQuest, tx),
        before: null,
        inside: {
          start_date: pendingAt,
          end_date: pendingAt,
          task_v2_state_frozen_at: undefined,
          task_v2_state_frozen_reason: undefined,
        },
      },
      {
        method: 'hasProgress',
        insert: { progress: [{ quest_id: UNCOMMITTED }] },
        read: (port: QuestConfigFencePort, tx: TransactionToken) =>
          port.hasProgress(pendingQuest, tx),
        before: false,
        inside: true,
      },
      {
        method: 'hasAward',
        insert: {
          points: [{ idempotency_key: `quest:${UNCOMMITTED}:task:synthetic` }],
        },
        read: (port: QuestConfigFencePort, tx: TransactionToken) =>
          port.hasAward(UNCOMMITTED, tx),
        before: false,
        inside: true,
      },
      {
        method: 'hasAccountSource',
        insert: { accounts: [{ occurred_at: pendingAt }] },
        read: (port: QuestConfigFencePort, tx: TransactionToken) =>
          port.hasAccountSource(pendingAt, pendingAt, tx),
        before: false,
        inside: true,
      },
      {
        method: 'hasConversionSource',
        insert: {
          conversions: [{ current: { datetime_conversion: pendingAt } }],
        },
        read: (port: QuestConfigFencePort, tx: TransactionToken) =>
          port.hasConversionSource(pendingAt, pendingAt, tx),
        before: false,
        inside: true,
      },
    ])(
      '$method sees only the caller’s uncommitted insert until abort',
      async ({ insert, read, before, inside }) => {
        const store = harness();
        const port = store.port();
        const abort = new Error('abort after reading the pending insert');
        const readCommitted = () => store.run<unknown>((tx) => read(port, tx));
        await expect(readCommitted()).resolves.toStrictEqual(before);
        await expect(
          store.run(async (tx) => {
            await store.insert(insert, tx);
            await expect(read(port, tx)).resolves.toStrictEqual(inside);
            throw abort;
          }),
        ).rejects.toBe(abort);
        await expect(readCommitted()).resolves.toStrictEqual(before);
      },
    );

    it('rolls back the fence and freeze together when the caller rejects', async () => {
      const store = harness();
      const abort = new Error('stop the caller after both writes');
      await expect(
        store.run(async (tx) => {
          const port = store.port();
          await expect(port.advanceSourceFence(4, tx)).resolves.toBe(true);
          await expect(
            port.freezeQuest(
              new Types.ObjectId(FENCE_TEST_QUEST),
              4,
              END,
              END,
              tx,
            ),
          ).resolves.toBe(true);
          throw abort;
        }),
      ).rejects.toBe(abort);
      expect(await store.storedFences()).toEqual([decoy, canonical]);
      expect(await store.storedFreeze(FENCE_TEST_QUEST)).toStrictEqual(
        storedFreeze(
          fenceFixtures().quests.find((row) => row._id === FENCE_TEST_QUEST)!,
        ),
      );
    });
  });
}
