import { Types } from 'mongoose';
import { expectPlainRow } from 'src/test-support/mongo-port-contract';
import type { TransactionToken } from 'src/data-access/transaction.port';

import { QUEST_TASK_V2_CANONICAL_FENCE_ID as FENCE_ID } from './quest-task-index.contract';
import type { QuestConfigFencePort } from './quest-config-fence.port';

const START = new Date('2026-08-01T00:00:00.000Z');
const END = new Date('2026-08-31T23:59:59.999Z');
const AFTER = new Date(END.getTime() + 1);
const QUEST = '68bf99fed9667685c163760a';
const OTHER = '68bf99fed9667685c163760b';
const DRAFT = '68bf99fed9667685c163760c';
const LEGACY = '68bf99fed9667685c163760d';
const FUTURE = '68bf99fed9667685c163760e';
const HELD = '68bf99fed9667685c163760f';

export function fenceFixtures() {
  const quest: {
    reward_model: string;
    publication_status: string;
    start_date: Date;
    end_date: Date;
    config_revision: number;
    task_v2_state_frozen_at?: Date;
    task_v2_state_frozen_revision?: number;
    task_v2_state_frozen_reason?: string;
  } = {
    reward_model: 'task_v2',
    publication_status: 'published',
    start_date: START,
    end_date: END,
    config_revision: 4,
  };
  return {
    fences: [
      { _id: 'decoy', fence_key: 'decoy', revision: 4 },
      { _id: FENCE_ID, fence_key: FENCE_ID, revision: 4 },
    ],
    quests: [
      { ...quest, _id: DRAFT, publication_status: 'draft' },
      { ...quest, _id: LEGACY, reward_model: 'legacy' },
      { ...quest, _id: FUTURE, start_date: AFTER, end_date: AFTER },
      {
        ...quest,
        _id: HELD,
        task_v2_state_frozen_at: START,
        task_v2_state_frozen_reason: 'award',
      },
      { ...quest, _id: QUEST },
      { ...quest, _id: OTHER, config_revision: 0 },
    ],
    progress: [{ quest_id: QUEST }],
    points: [{ idempotency_key: `quest:${QUEST}:task:synthetic` }],
    accounts: [{ occurred_at: END }],
    conversions: [
      { quarantined: true, current: { datetime_conversion: END } },
      { current: { datetime_conversion: START } },
    ],
  };
}

export type FenceFixtures = ReturnType<typeof fenceFixtures>;

interface Harness {
  reset(): Promise<void>;
  port(): QuestConfigFencePort;
  run<T>(work: (tx: TransactionToken) => Promise<T>): Promise<T>;
  stored(): Promise<{
    revision: number;
    frozenAt?: Date;
    frozenRevision?: number;
    frozenReason?: string;
  }>;
}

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
        expect(fence).toMatchObject({
          _id: FENCE_ID,
          fence_key: FENCE_ID,
          revision: 4,
        });
        await expect(port.advanceSourceFence(3, tx)).resolves.toBe(false);
        await expect(port.advanceSourceFence(4, tx)).resolves.toBe(true);
        await expect(port.advanceSourceFence(4, tx)).resolves.toBe(false);
      });
      expect(await store.stored()).toMatchObject({ revision: 5 });
    });

    it('finds inclusive live task windows and freezes only a matching, unfrozen revision', async () => {
      const store = harness();
      const port = store.port();
      await store.run(async (tx) => {
        for (const boundary of [START, END]) {
          const candidates = await port.findFreezeCandidates(boundary, tx);
          for (const row of candidates) expectPlainRow(row);
          expect(candidates.map((row) => String(row._id)).sort()).toEqual(
            [QUEST, OTHER, HELD].sort(),
          );
        }
        for (const id of [DRAFT, LEGACY, FUTURE, HELD]) {
          await expect(
            port.freezeQuest(new Types.ObjectId(id), 4, END, END, tx),
          ).resolves.toBe(false);
        }
        await expect(
          port.freezeQuest(new Types.ObjectId(QUEST), 3, END, END, tx),
        ).resolves.toBe(false);
        await expect(
          port.freezeQuest(new Types.ObjectId(QUEST), 4, AFTER, END, tx),
        ).resolves.toBe(false);
        await expect(
          port.freezeQuest(new Types.ObjectId(QUEST), 4, END, END, tx),
        ).resolves.toBe(true);
        await expect(
          port.freezeQuest(new Types.ObjectId(QUEST), 4, END, AFTER, tx),
        ).resolves.toBe(false);
      });
      expect(await store.stored()).toEqual({
        revision: 4,
        frozenAt: END,
        frozenRevision: 4,
        frozenReason: 'outbox',
      });
    });

    it('reads the config and checks each source independently with the caller’s boundaries', async () => {
      const store = harness();
      const port = store.port();
      await store.run(async (tx) => {
        const quest = await port.readConfigWindow(
          new Types.ObjectId(QUEST),
          tx,
        );
        expectPlainRow(quest!);
        expect(quest).toMatchObject({ start_date: START, end_date: END });
        await expect(
          port.readConfigWindow(
            new Types.ObjectId('68bf99fed9667685c1637600'),
            tx,
          ),
        ).resolves.toBeNull();
        await expect(
          port.hasProgress(new Types.ObjectId(QUEST.toUpperCase()), tx),
        ).resolves.toBe(true);
        await expect(
          port.hasProgress(new Types.ObjectId(OTHER), tx),
        ).resolves.toBe(false);
        await expect(port.hasAward(QUEST, tx)).resolves.toBe(true);
        await expect(port.hasAward(QUEST.toUpperCase(), tx)).resolves.toBe(
          false,
        );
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
      });
    });

    it('rolls back the fence and freeze together when the caller rejects', async () => {
      const store = harness();
      const abort = new Error('stop the caller after both writes');
      await expect(
        store.run(async (tx) => {
          const port = store.port();
          await expect(port.advanceSourceFence(4, tx)).resolves.toBe(true);
          await expect(
            port.freezeQuest(new Types.ObjectId(QUEST), 4, END, END, tx),
          ).resolves.toBe(true);
          throw abort;
        }),
      ).rejects.toBe(abort);
      expect(await store.stored()).toEqual({
        revision: 4,
        frozenAt: undefined,
        frozenRevision: undefined,
        frozenReason: undefined,
      });
    });
  });
}
