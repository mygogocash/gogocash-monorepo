import { Types } from 'mongoose';

import { DuplicateKeyError } from 'src/data-access/duplicate-key.error';
import type { TransactionToken } from 'src/data-access/transaction.port';
import type { TransactionPort } from 'src/data-access/transaction.port';
import { expectPlainRow } from 'src/test-support/mongo-port-contract';

import type { QuestTaskAwardsPort } from './quest-task-awards.port';

function isAwardStoreFailure(error: unknown): boolean {
  const code = (error as { code?: number } | null)?.code;
  const message = (error as { message?: string } | null)?.message ?? '';
  return code === 2 || message === 'store down' || message.includes('$divide');
}

export type AwardTable =
  | 'users'
  | 'ingestions'
  | 'progress'
  | 'points'
  | 'contributions'
  | 'conversions'
  | 'quests'
  | 'memberships'
  | 'claims';

/**
 * The contract every `QuestTaskAwardsPort` keeps (#6403 Part 9a). The MongoDB
 * adapter runs it on a replica set; the fake runs the same suite.
 */
export interface QuestTaskAwardsContractHarness {
  port(): QuestTaskAwardsPort;
  transactions(): TransactionPort;
  reset(): Promise<void>;
  seed(table: AwardTable, row: Record<string, unknown>): Promise<void>;
  stored(table: AwardTable): Promise<Array<Record<string, unknown>>>;
  brokenPort(): QuestTaskAwardsPort;
  /**
   * The next write to `table` inside `run` is refused by the store. The
   * refusal is cleared afterwards, including when `run` throws.
   */
  refuse(table: AwardTable, run: () => Promise<void>): Promise<void>;
}

const everAwarded = {
  $or: [
    { active_award: true },
    { completed: true },
    { award_epoch: { $gt: 0 } },
  ],
};

export function describeQuestTaskAwardsPortContract(
  name: string,
  harness: () => QuestTaskAwardsContractHarness,
): void {
  describe(`QuestTaskAwardsPort contract: ${name}`, () => {
    let h: QuestTaskAwardsContractHarness;
    let member: Types.ObjectId;
    let other: Types.ObjectId;

    beforeEach(async () => {
      h = harness();
      await h.reset();
      member = new Types.ObjectId();
      other = new Types.ObjectId();
    });

    const run = <T>(fn: (tx: TransactionToken) => Promise<T>) =>
      h.transactions().run(fn);

    it('returns the matching ingestion and not the other event', async () => {
      await h.seed('ingestions', {
        source_type: 'account_registration',
        source_event_id: 'evt-member',
        status: 'completed',
      });
      await h.seed('ingestions', {
        source_type: 'account_registration',
        source_event_id: 'evt-other',
        status: 'completed',
      });
      const found = await h.port().ingestionFindOne(
        {
          source_type: 'account_registration',
          source_event_id: 'evt-member',
        },
        null,
      );
      expectPlainRow(found);
      expect(found).toMatchObject({ source_event_id: 'evt-member' });
      expect(
        await h
          .port()
          .ingestionFindOne(
            { source_type: 'account_registration', source_event_id: 'missing' },
            null,
          ),
      ).toBeNull();
    });

    it('keeps a legacy quest row that has no __v and rejects a bad id', async () => {
      const id = new Types.ObjectId();
      await h.seed('quests', {
        _id: id,
        reward_model: 'task_v2',
        publication_status: 'published',
        start_date: new Date('2026-07-01T00:00:00.000Z'),
      });
      const found = await h.port().questLeanById(id);
      expectPlainRow(found);
      expect(found).toMatchObject({ reward_model: 'task_v2' });
      expect(found).not.toHaveProperty('__v');
      await expect(h.port().questLeanById('not-an-id')).rejects.toMatchObject({
        name: 'CastError',
      });
    });

    it('applies each quest predicate and each window branch', async () => {
      const early = new Date('2026-07-01T00:00:00.000Z');
      const late = new Date('2026-08-01T00:00:00.000Z');
      await h.seed('quests', {
        _id: new Types.ObjectId(),
        reward_model: 'task_v2',
        publication_status: 'published',
        start_date: early,
        end_date: new Date('2026-07-31T00:00:00.000Z'),
        revision_reason: 'early-only',
      });
      await h.seed('quests', {
        _id: new Types.ObjectId(),
        reward_model: 'task_v2',
        publication_status: 'published',
        start_date: late,
        end_date: new Date('2026-08-31T00:00:00.000Z'),
        revision_reason: 'late-only',
      });
      await h.seed('quests', {
        _id: new Types.ObjectId(),
        reward_model: 'task_v2',
        publication_status: 'draft',
        start_date: early,
        end_date: new Date('2026-07-31T00:00:00.000Z'),
        revision_reason: 'draft',
      });
      await h.seed('quests', {
        _id: new Types.ObjectId(),
        reward_model: 'cashback',
        publication_status: 'published',
        start_date: early,
        end_date: new Date('2026-07-31T00:00:00.000Z'),
        revision_reason: 'other-model',
      });
      await h.seed('quests', {
        _id: new Types.ObjectId(),
        reward_model: 'task_v2',
        publication_status: 'published',
        start_date: new Date('2026-05-01T00:00:00.000Z'),
        end_date: new Date('2026-05-31T00:00:00.000Z'),
        revision_reason: 'out-of-window',
      });
      const rows = (await h.port().questFind(
        {
          reward_model: 'task_v2',
          publication_status: { $ne: 'draft' },
          $or: [
            {
              start_date: { $lte: new Date('2026-07-15T00:00:00.000Z') },
              end_date: { $gte: new Date('2026-07-15T00:00:00.000Z') },
            },
            {
              start_date: { $lte: new Date('2026-08-15T00:00:00.000Z') },
              end_date: { $gte: new Date('2026-08-15T00:00:00.000Z') },
            },
          ],
        },
        null,
      )) as Array<{ revision_reason?: string }>;
      expect(rows.map((row) => row.revision_reason).sort()).toEqual([
        'early-only',
        'late-only',
      ]);
    });

    it('sorts customer quests by start_date, not insertion order', async () => {
      const later = new Types.ObjectId();
      const sooner = new Types.ObjectId();
      const window = {
        reward_model: 'task_v2',
        publication_status: 'published',
        status: 'open',
        end_date: new Date('2026-12-31T00:00:00.000Z'),
      };
      await h.seed('quests', {
        _id: new Types.ObjectId(),
        ...window,
        publication_status: 'draft',
        start_date: new Date('2026-06-01T00:00:00.000Z'),
      });
      await h.seed('quests', {
        _id: new Types.ObjectId(),
        ...window,
        status: 'close',
        start_date: new Date('2026-06-02T00:00:00.000Z'),
      });
      await h.seed('quests', {
        _id: new Types.ObjectId(),
        ...window,
        reward_model: 'legacy_v1',
        start_date: new Date('2026-06-03T00:00:00.000Z'),
      });
      await h.seed('quests', {
        _id: new Types.ObjectId(),
        ...window,
        start_date: new Date('2026-10-01T00:00:00.000Z'),
      });
      await h.seed('quests', {
        _id: new Types.ObjectId(),
        ...window,
        start_date: new Date('2026-01-01T00:00:00.000Z'),
        end_date: new Date('2026-06-01T00:00:00.000Z'),
      });
      await h.seed('quests', {
        _id: later,
        ...window,
        start_date: new Date('2026-08-01T00:00:00.000Z'),
      });
      await h.seed('quests', {
        _id: sooner,
        ...window,
        start_date: new Date('2026-07-01T00:00:00.000Z'),
      });
      const rows = (await h.port().customerQuests({
        reward_model: 'task_v2',
        publication_status: { $ne: 'draft' },
        status: { $ne: 'close' },
        start_date: { $lte: new Date('2026-09-01T00:00:00.000Z') },
        end_date: { $gte: new Date('2026-07-15T00:00:00.000Z') },
      })) as Array<{ _id: Types.ObjectId }>;
      expect(rows.map((row) => String(row._id))).toEqual([
        String(sooner),
        String(later),
      ]);
    });

    it('reads only this member on progress, membership, and claims', async () => {
      await h.seed('progress', {
        _id: new Types.ObjectId(),
        quest_id: new Types.ObjectId(),
        task_key: 'shop',
        progress_scope_key: `user:${member.toHexString()}`,
        beneficiary_user_id: member,
        task_type: 'partner_action',
        current_value: 1,
        target_value: 1,
        active_award: true,
      });
      await h.seed('progress', {
        _id: new Types.ObjectId(),
        quest_id: new Types.ObjectId(),
        task_key: 'shop',
        progress_scope_key: `user:${other.toHexString()}`,
        beneficiary_user_id: other,
        task_type: 'partner_action',
        current_value: 1,
        target_value: 1,
        active_award: true,
      });
      const tier = new Types.ObjectId();
      await h.seed('memberships', {
        _id: new Types.ObjectId('0000000000000000000000a1'),
        user_id: other,
        tier_id: tier,
        source: 'revenuecat',
        environment: 'sandbox',
      });
      await h.seed('memberships', {
        _id: new Types.ObjectId('0000000000000000000000a2'),
        user_id: member,
        tier_id: tier,
        source: 'revenuecat',
        environment: 'production',
      });
      await h.seed('claims', {
        claimant_id: member,
        status: 'approved',
        decided_by: 'phone',
      });
      await h.seed('claims', {
        claimant_id: member,
        status: 'pending',
        decided_by: 'pending',
      });
      await h.seed('claims', {
        claimant_id: other,
        status: 'approved',
        decided_by: 'other',
      });
      const progress = (await h.port().progressFind({
        beneficiary_user_id: member,
      })) as Array<{ task_key?: string }>;
      expect(progress).toHaveLength(1);
      expectPlainRow(progress[0]);
      const membership = await h
        .port()
        .membershipFindOne(
          { user_id: member, tier_id: { $in: [tier] } },
          null,
          'empty',
        );
      expect(membership).toMatchObject({
        source: 'revenuecat',
        environment: 'production',
      });
      expect(String((membership as { user_id: unknown }).user_id)).toBe(
        String(member),
      );
      const claims = (await h.port().approvedClaims(member, null)) as Array<{
        decided_by?: string;
      }>;
      expect(claims.map((row) => row.decided_by)).toEqual(['phone']);
    });

    it('keeps a progress projection narrow', async () => {
      await h.seed('progress', {
        _id: new Types.ObjectId(),
        quest_id: member,
        task_key: 'shop',
        progress_scope_key: 'user:shop',
        beneficiary_user_id: member,
        task_type: 'partner_action',
        current_value: 1,
        target_value: 1,
        active_award: true,
      });
      const row = await h
        .port()
        .progressFindOne(
          { quest_id: member, active_award: true },
          { _id: 1 },
          null,
        );
      expect(row).toHaveProperty('_id');
      expect(row).not.toHaveProperty('task_key');
    });

    it('matches an ever-awarded row through each $or branch only', async () => {
      const questId = new Types.ObjectId();
      const progress = (
        taskKey: string,
        owner: Types.ObjectId,
        flags: {
          active_award: boolean;
          completed: boolean;
          award_epoch: number;
        },
      ) =>
        h.seed('progress', {
          quest_id: questId,
          task_key: taskKey,
          progress_scope_key: `user:${taskKey}`,
          beneficiary_user_id: owner,
          task_type: 'partner_action',
          current_value: 1,
          target_value: 1,
          ...flags,
        });
      await progress('active', member, {
        active_award: true,
        completed: false,
        award_epoch: 0,
      });
      await progress('completed', member, {
        active_award: false,
        completed: true,
        award_epoch: 0,
      });
      await progress('epoch', member, {
        active_award: false,
        completed: false,
        award_epoch: 2,
      });
      await progress('none', member, {
        active_award: false,
        completed: false,
        award_epoch: 0,
      });
      await progress('other', other, {
        active_award: true,
        completed: true,
        award_epoch: 3,
      });
      const matched = (await h.port().progressFind({
        quest_id: questId,
        beneficiary_user_id: member,
        ...everAwarded,
      })) as Array<{ task_key?: string }>;
      expect(matched.map((row) => row.task_key).sort()).toEqual([
        'active',
        'completed',
        'epoch',
      ]);
    });

    it('counts distinct referees for this member only', async () => {
      const friend = new Types.ObjectId();
      const second = new Types.ObjectId();
      const questId = new Types.ObjectId();
      const referral = (
        owner: Types.ObjectId,
        referee: Types.ObjectId,
        key: string,
      ) =>
        h.seed('progress', {
          quest_id: questId,
          task_key: key,
          progress_scope_key: key,
          beneficiary_user_id: owner,
          referee_user_id: referee,
          task_type: 'friend_referral',
          current_value: 1,
          target_value: 1,
          active_award: true,
        });
      await referral(member, friend, 'friend-a');
      await referral(member, friend, 'friend-a-again');
      await referral(member, second, 'friend-b');
      await referral(other, new Types.ObjectId(), 'other-friend');
      const counted = await h.port().progressDistinct(
        'referee_user_id',
        {
          quest_id: questId,
          task_type: 'friend_referral',
          beneficiary_user_id: member,
          referee_user_id: { $exists: true },
          ...everAwarded,
        },
        null,
      );
      expect(counted.map(String).sort()).toEqual(
        [String(friend), String(second)].sort(),
      );
    });

    it('counts awards except a brand purchase', async () => {
      const questId = new Types.ObjectId();
      const row = (
        taskType: string,
        key: string,
        flags: {
          active_award: boolean;
          completed: boolean;
          award_epoch: number;
        },
      ) =>
        h.seed('progress', {
          quest_id: questId,
          task_key: key,
          progress_scope_key: key,
          beneficiary_user_id: member,
          task_type: taskType,
          current_value: 1,
          target_value: 1,
          ...flags,
        });
      await row('brand_purchase', 'brand', {
        active_award: true,
        completed: true,
        award_epoch: 1,
      });
      await row('partner_action', 'partner', {
        active_award: true,
        completed: false,
        award_epoch: 0,
      });
      await h.seed('progress', {
        quest_id: questId,
        task_key: 'other-member',
        progress_scope_key: 'other-member',
        beneficiary_user_id: other,
        task_type: 'partner_action',
        current_value: 1,
        target_value: 1,
        active_award: true,
        completed: false,
        award_epoch: 0,
      });
      await h.seed('progress', {
        quest_id: new Types.ObjectId(),
        task_key: 'other-quest',
        progress_scope_key: 'other-quest',
        beneficiary_user_id: member,
        task_type: 'partner_action',
        current_value: 1,
        target_value: 1,
        active_award: true,
        completed: false,
        award_epoch: 0,
      });
      await h.seed('progress', {
        quest_id: questId,
        task_key: 'not-awarded',
        progress_scope_key: 'not-awarded',
        beneficiary_user_id: member,
        task_type: 'partner_action',
        current_value: 1,
        target_value: 1,
        active_award: false,
        completed: false,
        award_epoch: 0,
      });
      const counted = await h.port().progressCount(
        {
          quest_id: questId,
          beneficiary_user_id: member,
          task_type: { $ne: 'brand_purchase' },
          ...everAwarded,
        },
        null,
      );
      expect(counted).toBe(1);
    });

    it('locks the unmerged member and leaves the merged decoy', async () => {
      await h.seed('users', {
        _id: member,
        id_firebase: member.toHexString(),
        quest_task_award_lock_seq: 0,
      });
      await h.seed('users', {
        id_firebase: other.toHexString(),
        _id: other,
        merged_into_user_id: member,
        quest_task_award_lock_seq: 0,
      });
      const locked = await run((tx) =>
        h
          .port()
          .userUpdateOne(
            { _id: member, merged_into_user_id: null },
            { $inc: { quest_task_award_lock_seq: 1 } },
            tx,
          ),
      );
      expect(locked.matchedCount).toBe(1);
      const missed = await run((tx) =>
        h
          .port()
          .userUpdateOne(
            { _id: other, merged_into_user_id: null },
            { $inc: { quest_task_award_lock_seq: 1 } },
            tx,
          ),
      );
      expect(missed.matchedCount).toBe(0);
      const users = await h.stored('users');
      expect(users.find((row) => sameId(row._id, member))).toMatchObject({
        quest_task_award_lock_seq: 1,
      });
      expect(users.find((row) => sameId(row._id, other))).toMatchObject({
        quest_task_award_lock_seq: 0,
      });
    });

    it('upserts one point row twice without a duplicate key', async () => {
      const write = (tx: TransactionToken) =>
        h.port().pointUpdateOne(
          { idempotency_key: 'quest:key' },
          {
            $setOnInsert: {
              idempotency_key: 'quest:key',
              user_id: member,
              point: 25,
              type: 'add',
              action: 'quest_task_v2',
            },
          },
          tx,
          true,
        );
      await run(write);
      await run(write);
      const points = await h.stored('points');
      expect(points).toHaveLength(1);
      expect(points[0]).toMatchObject({ user_id: member, point: 25 });
    });

    it('does not insert progress when upsert is false', async () => {
      const identity = {
        quest_id: new Types.ObjectId(),
        task_key: 'shop',
        progress_scope_key: `user:${member.toHexString()}`,
      };
      const missed = await run((tx) =>
        h
          .port()
          .progressUpdateOne(
            identity,
            { $set: { current_value: 1 } },
            tx,
            false,
          ),
      );
      expect(missed).toMatchObject({ matchedCount: 0 });
      expect(await h.stored('progress')).toEqual([]);
      await run((tx) =>
        h.port().progressUpdateOne(
          identity,
          {
            $set: {
              ...identity,
              beneficiary_user_id: member,
              current_value: 1,
            },
          },
          tx,
          true,
        ),
      );
      expect(await h.stored('progress')).toHaveLength(1);
    });

    it('rethrows a duplicate ingestion and a store failure', async () => {
      const doc = {
        source_type: 'account_registration',
        source_event_id: 'evt-once',
        status: 'processing',
      };
      await run((tx) => h.port().ingestionCreate(doc, tx));
      const duplicate = await run((tx) =>
        h.port().ingestionCreate(doc, tx),
      ).then(
        () => null,
        (error: unknown) => error,
      );
      expect(
        duplicate instanceof DuplicateKeyError ||
          (duplicate as { code?: number }).code === 11000,
      ).toBe(true);
      expect(await h.stored('ingestions')).toHaveLength(1);
      const failure = await h
        .brokenPort()
        .ingestionFindOne(doc, null)
        .then(
          () => null,
          (error: unknown) => error,
        );
      expect(isAwardStoreFailure(failure)).toBe(true);
      expect((failure as { name?: string }).name).not.toBe('DuplicateKeyError');
    });

    it('rolls back when a write is refused, and the write after it does not commit', async () => {
      const sites: Array<{
        table: AwardTable;
        write: (
          port: QuestTaskAwardsPort,
          tx: TransactionToken,
        ) => Promise<unknown>;
      }> = [
        {
          table: 'ingestions',
          write: (port, tx) =>
            port.ingestionCreate(
              {
                source_type: 'account_registration',
                source_event_id: 'refused',
                status: 'processing',
              },
              tx,
            ),
        },
        {
          table: 'quests',
          write: (port, tx) =>
            port.questUpdateOne(
              { _id: member },
              { $set: { task_v2_state_frozen_reason: 'outbox' } },
              tx,
            ),
        },
        {
          table: 'users',
          write: (port, tx) =>
            port.userUpdateOne(
              { _id: member, merged_into_user_id: null },
              { $inc: { quest_task_award_lock_seq: 1 } },
              tx,
            ),
        },
        {
          table: 'progress',
          write: (port, tx) =>
            port.progressUpdateOne(
              { quest_id: member, task_key: 'shop' },
              { $set: { current_value: 1, beneficiary_user_id: member } },
              tx,
              true,
            ),
        },
        {
          table: 'contributions',
          write: (port, tx) =>
            port.contributionCreate(
              { quest_id: member, task_key: 'shop', delta_value: 1 },
              tx,
            ),
        },
        {
          table: 'conversions',
          write: (port, tx) =>
            port.conversionUpdateOne(
              { quest_id: member, conversion_identity: 'c1' },
              { $set: { active_value: 1 } },
              tx,
              true,
            ),
        },
        {
          table: 'points',
          write: (port, tx) =>
            port.pointUpdateOne(
              { idempotency_key: 'refused-point' },
              {
                $setOnInsert: {
                  idempotency_key: 'refused-point',
                  user_id: member,
                  point: 1,
                  type: 'add',
                  action: 'quest_task_v2',
                },
              },
              tx,
              true,
            ),
        },
      ];
      for (const site of sites) {
        await h.reset();
        await h.seed('users', {
          _id: member,
          id_firebase: member.toHexString(),
        });
        await h.seed('quests', { _id: member, reward_model: 'task_v2' });
        const trail =
          site.table === 'ingestions' ? 'points' : ('ingestions' as const);
        await expect(
          h.refuse(site.table, () =>
            run(async (tx) => {
              if (trail === 'ingestions') {
                await h.port().ingestionCreate(
                  {
                    source_type: 'account_registration',
                    source_event_id: `before-${site.table}`,
                    status: 'processing',
                  },
                  tx,
                );
              } else {
                await h.port().pointUpdateOne(
                  { idempotency_key: `before-${site.table}` },
                  {
                    $setOnInsert: {
                      idempotency_key: `before-${site.table}`,
                      user_id: member,
                      point: 1,
                      type: 'add',
                      action: 'quest_task_v2',
                    },
                  },
                  tx,
                  true,
                );
              }
              await site.write(h.port(), tx);
              await h.port().contributionCreate(
                {
                  quest_id: member,
                  task_key: 'after',
                  source_transition_version: 1,
                },
                tx,
              );
            }),
          ),
        ).rejects.toBeTruthy();
        expect(await h.stored(trail)).toEqual([]);
        expect(await h.stored('contributions')).toEqual([]);
      }
    });

    it('lets two locks and two claims of the same key finish as one each', async () => {
      await h.seed('users', {
        _id: member,
        id_firebase: `lock-${member.toHexString()}`,
        quest_task_award_lock_seq: 0,
      });
      await Promise.all([
        run((tx) =>
          h
            .port()
            .userUpdateOne(
              { _id: member, merged_into_user_id: null },
              { $inc: { quest_task_award_lock_seq: 1 } },
              tx,
            ),
        ),
        run((tx) =>
          h
            .port()
            .userUpdateOne(
              { _id: member, merged_into_user_id: null },
              { $inc: { quest_task_award_lock_seq: 1 } },
              tx,
            ),
        ),
      ]);
      const users = await h.stored('users');
      expect(users[0]).toMatchObject({ quest_task_award_lock_seq: 2 });
      const claim = (tx: TransactionToken) =>
        h.port().pointUpdateOne(
          { idempotency_key: 'same-claim' },
          {
            $setOnInsert: {
              idempotency_key: 'same-claim',
              user_id: member,
              point: 10,
              type: 'add',
              action: 'quest_task_v2',
            },
          },
          tx,
          true,
        );
      const raced = await Promise.allSettled([run(claim), run(claim)]);
      for (const outcome of raced) {
        if (outcome.status === 'fulfilled') continue;
        const error = outcome.reason as { code?: number };
        const cause = (outcome.reason as { cause?: { code?: number } }).cause;
        expect(
          outcome.reason instanceof DuplicateKeyError ||
            error.code === 11000 ||
            cause?.code === 11000,
        ).toBe(true);
      }
      expect(await h.stored('points')).toHaveLength(1);
    });
  });
}

function sameId(left: unknown, right: Types.ObjectId): boolean {
  if (left && typeof (left as { equals?: unknown }).equals === 'function') {
    return (left as { equals: (other: unknown) => boolean }).equals(right);
  }
  return String(left) === String(right);
}
