import { ConflictException } from '@nestjs/common';
import { Types } from 'mongoose';

import { DuplicateKeyError } from 'src/data-access/duplicate-key.error';
import type { TransactionToken } from 'src/data-access/transaction.port';
import type { TransactionPort } from 'src/data-access/transaction.port';
import {
  assertSamePointLedgerEffect,
  POINT_IDEMPOTENCY_KEY_CONFLICT,
} from 'src/point/point-ledger-idempotency';
import { expectPlainRow } from 'src/test-support/mongo-port-contract';
import {
  MERGE_FAMILY_LINK_PROJECTION,
  MERGED_LIST_PROJECTION,
} from 'src/user/merged-account';
import { MERGED_ACCOUNT_REFUSED_MESSAGE } from 'src/user/merged-account-lock';

import type { QuestTaskAwardsPort } from './quest-task-awards.port';

function isAwardStoreFailure(error: unknown): boolean {
  const code = (error as { code?: number | string } | null)?.code;
  const message = (error as { message?: string } | null)?.message ?? '';
  return (
    code === 2 ||
    code === '22012' ||
    code === '55000' ||
    code === '0A000' ||
    message === 'store down' ||
    message.includes('$divide')
  );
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
  | 'claims'
  | 'brands'
  | 'offers';

/**
 * The contract every `QuestTaskAwardsPort` keeps (#6403 Part 9a). The MongoDB
 * adapter runs it on a replica set; the fake runs the same suite.
 *
 * Fix round 1 (#6921): each predicate of a one-row read or write has a decoy
 * that differs in it alone and is stored before the target (or a negative
 * probe where a unique index allows no second row). Every row answer goes
 * through `expectPlainRow` before it is compared, projections are pinned by
 * the exact keys of the answer, and the rollback test makes each write the
 * one that succeeded before a refused write, so a write sent without its
 * session stays behind and changes the stored rows.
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

/** The fields `customerQuests` keeps of a populated offer, besides `_id`. */
const CUSTOMER_OFFER_FIELDS = [
  'offer_id',
  'merchant_id',
  'offer_name',
  'offer_name_display',
  'logo',
  'logo_circle',
  'logo_mobile',
  'logo_desktop',
  'disabled',
  'status',
  'brand_id',
];

type StoredRow = Record<string, unknown>;

function keysOf(row: unknown): string[] {
  return Object.keys(row as object).sort();
}

function idOf(row: unknown): string {
  return String((row as { _id?: unknown })._id);
}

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

    const contribution = (overrides: Record<string, unknown> = {}) => ({
      quest_id: member,
      task_key: 'shop',
      progress_scope_key: `user:${member.toHexString()}`,
      source_type: 'affiliate_conversion',
      source_aggregate_id: 'involve:default:C-1',
      source_transition_version: 1,
      source_event_id: 'conversion:involve:default:C-1:transition:v1',
      delta_value: 1,
      snapshot: { earning_eligible: true },
      ...overrides,
    });

    it('returns the matching ingestion and not the decoys stored before it', async () => {
      // Each decoy differs in one clause and is stored first; the event decoy
      // also sorts first in the unique index (A1, A2, N4).
      await h.seed('ingestions', {
        source_type: 'account_closed',
        source_event_id: 'evt-member',
        status: 'processing',
      });
      await h.seed('ingestions', {
        source_type: 'account_registration',
        source_event_id: 'evt-before',
        status: 'ignored',
      });
      await h.seed('ingestions', {
        source_type: 'account_registration',
        source_event_id: 'evt-member',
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
      expect(found).toMatchObject({
        source_type: 'account_registration',
        source_event_id: 'evt-member',
        status: 'completed',
      });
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
      // Fix round 2 (M1): a quest without publication_status, stored before
      // the targets. MongoDB's { $ne: 'draft' } matches a row that lacks the
      // field, so a store that skips such quests loses this row.
      await h.seed('quests', {
        _id: new Types.ObjectId(),
        reward_model: 'task_v2',
        start_date: early,
        end_date: new Date('2026-07-31T00:00:00.000Z'),
        revision_reason: 'no-publication-status',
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
        revision_reason: 'ends-before-both',
      });
      // Starts after both anchors and ends after both: only each branch's
      // start_date keeps it out (S1).
      await h.seed('quests', {
        _id: new Types.ObjectId(),
        reward_model: 'task_v2',
        publication_status: 'published',
        start_date: new Date('2026-09-01T00:00:00.000Z'),
        end_date: new Date('2026-09-30T00:00:00.000Z'),
        revision_reason: 'starts-after-both',
      });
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
      expectPlainRow(rows);
      expect(rows.map((row) => row.revision_reason).sort()).toEqual([
        'early-only',
        'late-only',
        'no-publication-status',
      ]);
    });

    it('sorts customer quests by start_date, not insertion order', async () => {
      const later = new Types.ObjectId();
      const sooner = new Types.ObjectId();
      const unpublished = new Types.ObjectId();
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
      // Fix round 2 (M1, L-new-2): no publication_status at all, stored
      // before the targets. { $ne: 'draft' } matches it on MongoDB, so it is
      // listed in its start_date place.
      await h.seed('quests', {
        _id: unpublished,
        reward_model: 'task_v2',
        status: 'open',
        start_date: new Date('2026-07-20T00:00:00.000Z'),
        end_date: new Date('2026-12-31T00:00:00.000Z'),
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
      expectPlainRow(rows);
      expect(rows.map((row) => String(row._id))).toEqual([
        String(sooner),
        String(unpublished),
        String(later),
      ]);
    });

    it('populates each task offer with the customer fields only', async () => {
      const offerId = new Types.ObjectId();
      const brandId = new Types.ObjectId();
      const customerFields = {
        offer_id: 101,
        merchant_id: 202,
        offer_name: 'Shop',
        offer_name_display: 'Shop Display',
        logo: 'logo.png',
        logo_circle: 'circle.png',
        logo_mobile: 'mobile.png',
        logo_desktop: 'desktop.png',
        disabled: false,
        status: 'active',
        brand_id: brandId,
      };
      await h.seed('offers', {
        _id: new Types.ObjectId(),
        ...customerFields,
        offer_id: 100,
        source: 'involve',
      });
      await h.seed('offers', {
        _id: offerId,
        ...customerFields,
        source: 'involve',
        lookup_value: 'not-selected',
      });
      await h.seed('quests', {
        _id: new Types.ObjectId(),
        reward_model: 'task_v2',
        publication_status: 'published',
        status: 'open',
        start_date: new Date('2026-07-01T00:00:00.000Z'),
        end_date: new Date('2026-07-31T00:00:00.000Z'),
        tasks: [
          { task_key: 'shop', task_type: 'brand_purchase', offer: offerId },
        ],
      });
      const rows = (await h.port().customerQuests({
        reward_model: 'task_v2',
        publication_status: { $ne: 'draft' },
        status: { $ne: 'close' },
        start_date: { $lte: new Date('2026-07-15T00:00:00.000Z') },
        end_date: { $gte: new Date('2026-07-15T00:00:00.000Z') },
      })) as Array<{ tasks: Array<{ offer: StoredRow }> }>;
      expectPlainRow(rows);
      expect(rows).toHaveLength(1);
      const offer = rows[0].tasks[0].offer;
      expectPlainRow(offer);
      expect(keysOf(offer)).toEqual(['_id', ...CUSTOMER_OFFER_FIELDS].sort());
      expect(idOf(offer)).toBe(String(offerId));
      expect(String(offer.brand_id)).toBe(String(brandId));
      expect(offer).toMatchObject({
        offer_id: 101,
        merchant_id: 202,
        offer_name_display: 'Shop Display',
        disabled: false,
        status: 'active',
      });
    });

    it('reads only this member on progress, membership, and claims', async () => {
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
        claimant_id: other,
        status: 'approved',
        decided_by: 'other',
        evidence: 'named',
        inviter_id: member,
      });
      await h.seed('claims', {
        claimant_id: member,
        status: 'pending',
        decided_by: 'pending',
        evidence: 'none',
        inviter_id: other,
      });
      await h.seed('claims', {
        claimant_id: member,
        status: 'approved',
        decided_by: 'phone',
        evidence: 'phone',
        inviter_id: other,
        note: 'not projected',
      });
      const progress = (await h.port().progressFind({
        beneficiary_user_id: member,
      })) as Array<{ task_key?: string }>;
      expectPlainRow(progress);
      expect(progress).toHaveLength(1);
      const membership = await h
        .port()
        .membershipFindOne(
          { user_id: member, tier_id: { $in: [tier] } },
          null,
          'empty',
        );
      expectPlainRow(membership);
      expect(membership).toMatchObject({
        source: 'revenuecat',
        environment: 'production',
      });
      expect(String((membership as { user_id: unknown }).user_id)).toBe(
        String(member),
      );
      // One membership row per user (a unique index), so the tier clause is
      // pinned by asking for a tier the member's row does not hold (A7, L1).
      expect(
        await h
          .port()
          .membershipFindOne(
            { user_id: member, tier_id: { $in: [new Types.ObjectId()] } },
            null,
            'undefined',
          ),
      ).toBeNull();
      const claims = (await h
        .port()
        .approvedClaims(member, null)) as StoredRow[];
      expectPlainRow(claims);
      expect(claims).toHaveLength(1);
      expect(keysOf(claims[0])).toEqual([
        '_id',
        'decided_by',
        'evidence',
        'inviter_id',
        'status',
      ]);
      expect(claims[0]).toMatchObject({
        decided_by: 'phone',
        evidence: 'phone',
        status: 'approved',
      });
      expect(String(claims[0].inviter_id)).toBe(String(other));
    });

    it('reads one progress row by its whole identity, narrowed to _id', async () => {
      const questId = new Types.ObjectId();
      const target = new Types.ObjectId();
      const progressRow = (
        id: Types.ObjectId,
        fields: Record<string, unknown>,
      ) =>
        h.seed('progress', {
          _id: id,
          quest_id: questId,
          task_key: 'shop',
          progress_scope_key: 'scope:m-member',
          beneficiary_user_id: member,
          task_type: 'partner_action',
          current_value: 1,
          target_value: 1,
          active_award: true,
          ...fields,
        });
      // Each decoy differs in one key of the identity, sorts first in the
      // unique index and is stored first (A9).
      await progressRow(new Types.ObjectId(), {
        progress_scope_key: 'scope:a-decoy',
        current_value: 7,
      });
      await progressRow(new Types.ObjectId(), {
        task_key: 'other-task',
        current_value: 8,
      });
      await progressRow(new Types.ObjectId(), {
        quest_id: new Types.ObjectId('000000000000000000000001'),
        current_value: 9,
      });
      await progressRow(target, {});
      await progressRow(new Types.ObjectId(), {
        progress_scope_key: 'scope:z-not-active',
        active_award: false,
      });
      const identity = {
        quest_id: questId,
        task_key: 'shop',
        progress_scope_key: 'scope:m-member',
      };
      const narrow = await h
        .port()
        .progressFindOne({ ...identity, active_award: true }, { _id: 1 }, null);
      expectPlainRow(narrow);
      expect(keysOf(narrow)).toEqual(['_id']);
      expect(idOf(narrow)).toBe(String(target));
      const whole = await h.port().progressFindOne(identity, null, null);
      expectPlainRow(whole);
      expect(idOf(whole)).toBe(String(target));
      expect(whole).toMatchObject({
        task_key: 'shop',
        progress_scope_key: 'scope:m-member',
        current_value: 1,
      });
      expect(
        await h.port().progressFindOne(
          {
            ...identity,
            progress_scope_key: 'scope:z-not-active',
            active_award: true,
          },
          { _id: 1 },
          null,
        ),
      ).toBeNull();
    });

    it('finds an awarded row for this scope in another quest only', async () => {
      const questId = new Types.ObjectId();
      const scope = 'pair:inviter:friend:joined';
      const progressRow = (
        quest: Types.ObjectId,
        taskKey: string,
        scopeKey: string,
        flags: Record<string, unknown>,
      ) =>
        h.seed('progress', {
          _id: new Types.ObjectId(),
          quest_id: quest,
          task_key: taskKey,
          progress_scope_key: scopeKey,
          beneficiary_user_id: member,
          task_type: 'friend_referral',
          current_value: 1,
          target_value: 1,
          ...flags,
        });
      // Decoys first: this quest, not awarded, another scope.
      await progressRow(questId, 'same-quest', scope, { active_award: true });
      await progressRow(new Types.ObjectId(), 'not-awarded', scope, {
        active_award: false,
        completed: false,
        award_epoch: 0,
      });
      await progressRow(new Types.ObjectId(), 'other-scope', 'pair:other', {
        completed: true,
      });
      await progressRow(new Types.ObjectId(), 'paid-elsewhere', scope, {
        active_award: false,
        award_epoch: 1,
      });
      const elsewhere = await h.port().progressFindOne(
        {
          progress_scope_key: scope,
          quest_id: { $ne: questId },
          ...everAwarded,
        },
        null,
        null,
      );
      expectPlainRow(elsewhere);
      expect(elsewhere).toMatchObject({ task_key: 'paid-elsewhere' });
      const listed = await h
        .port()
        .progressFindOne(
          { progress_scope_key: { $in: ['pair:none', scope] }, ...everAwarded },
          null,
          null,
        );
      expectPlainRow(listed);
      expect(listed).toMatchObject({ progress_scope_key: scope });
      expect(
        await h
          .port()
          .progressFindOne(
            { progress_scope_key: { $in: ['pair:none'] }, ...everAwarded },
            null,
            null,
          ),
      ).toBeNull();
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
      const matched = (await h.port().progressFind({
        quest_id: questId,
        beneficiary_user_id: member,
        ...everAwarded,
      })) as Array<{ task_key?: string }>;
      expectPlainRow(matched);
      expect(matched.map((row) => row.task_key).sort()).toEqual([
        'active',
        'completed',
        'epoch',
      ]);
    });

    it('counts distinct referees for this member, quest and awarded referral only', async () => {
      const friend = new Types.ObjectId();
      const second = new Types.ObjectId();
      const questId = new Types.ObjectId();
      const referral = (
        owner: Types.ObjectId,
        referee: Types.ObjectId,
        key: string,
        fields: Record<string, unknown> = {},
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
          ...fields,
        });
      // Each decoy brings a referee of its own, so a dropped clause adds it
      // to the answer (A6b quest_id, A6c ever-awarded, task_type, member).
      await referral(other, new Types.ObjectId(), 'other-friend');
      await referral(member, new Types.ObjectId(), 'other-quest', {
        quest_id: new Types.ObjectId(),
      });
      await referral(member, new Types.ObjectId(), 'not-awarded', {
        active_award: false,
        completed: false,
        award_epoch: 0,
      });
      await referral(member, new Types.ObjectId(), 'partner', {
        task_type: 'partner_action',
      });
      await referral(member, friend, 'friend-a');
      await referral(member, friend, 'friend-a-again');
      await referral(member, second, 'friend-b');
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
      await row('partner_action', 'partner', {
        active_award: true,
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
        id_firebase: other.toHexString(),
        _id: other,
        merged_into_user_id: member,
        quest_task_award_lock_seq: 0,
      });
      await h.seed('users', {
        _id: member,
        id_firebase: member.toHexString(),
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
      expectPlainRow(locked);
      expect(locked).toMatchObject({
        matchedCount: 1,
        modifiedCount: 1,
        upsertedCount: 0,
      });
      const missed = await run((tx) =>
        h
          .port()
          .userUpdateOne(
            { _id: other, merged_into_user_id: null },
            { $inc: { quest_task_award_lock_seq: 1 } },
            tx,
          ),
      );
      expectPlainRow(missed);
      expect(missed).toMatchObject({ matchedCount: 0, upsertedCount: 0 });
      const users = await h.stored('users');
      expect(users.find((row) => sameId(row._id, member))).toMatchObject({
        quest_task_award_lock_seq: 1,
      });
      expect(users.find((row) => sameId(row._id, other))).toMatchObject({
        quest_task_award_lock_seq: 0,
      });
    });

    it('locks a member stored without the counter, creating it as 1', async () => {
      // Fix round 3 (M-new-1): quest_task_award_lock_seq is optional with a
      // default of 0, so a member stored before it, or by a raw insert, lacks
      // it. MongoDB's $inc creates it from 0, and the cap's serialization
      // rests on that write (service :1644-1651). A store that does not match
      // such a member refuses every award to it, one that skips the write
      // leaves two awards nothing to conflict on, and one that computes
      // NULL + 1 stores null.
      await h.seed('users', {
        _id: other,
        id_firebase: other.toHexString(),
        merged_into_user_id: member,
      });
      await h.seed('users', {
        _id: member,
        id_firebase: member.toHexString(),
      });
      for (const row of await h.stored('users')) {
        expect(row).not.toHaveProperty('quest_task_award_lock_seq');
      }
      const lock = (id: Types.ObjectId) =>
        run((tx) =>
          h
            .port()
            .userUpdateOne(
              { _id: id, merged_into_user_id: null },
              { $inc: { quest_task_award_lock_seq: 1 } },
              tx,
            ),
        );
      const locked = await lock(member);
      expectPlainRow(locked);
      expect(locked).toMatchObject({
        matchedCount: 1,
        modifiedCount: 1,
        upsertedCount: 0,
      });
      const missed = await lock(other);
      expectPlainRow(missed);
      expect(missed).toMatchObject({ matchedCount: 0, upsertedCount: 0 });
      const users = await h.stored('users');
      expect(users.find((row) => sameId(row._id, member))).toMatchObject({
        quest_task_award_lock_seq: 1,
      });
      expect(users.find((row) => sameId(row._id, other))).not.toHaveProperty(
        'quest_task_award_lock_seq',
      );
    });

    it('upserts a point row by its key only, keeps its first value, and reads it back plain', async () => {
      // A decoy row with another key is stored first: an upsert whose filter
      // lost its key would match it and insert nothing (C2). The second write
      // offers another value under the same key: $setOnInsert keeps the
      // first, $set would overwrite it (D1).
      await h.seed('points', {
        idempotency_key: 'quest:decoy',
        user_id: other,
        point: 5,
        type: 'add',
        action: 'quest_task_v2',
      });
      // Fix round 4: the insert carries the whole effect the service sends
      // (service :2014-2030), and each of its paths is read back as sent.
      const referee = new Types.ObjectId();
      const effect = (points: number) => ({
        user_id: member,
        referral_id: referee,
        conversion_id: 0,
        point: points,
        type: 'add',
        action: 'quest_task_v2',
        idempotency_key: 'quest:key',
      });
      const write = (points: number) => (tx: TransactionToken) =>
        h
          .port()
          .pointUpdateOne(
            { idempotency_key: 'quest:key' },
            { $setOnInsert: effect(points) },
            tx,
            true,
          );
      const first = await run(write(25));
      expectPlainRow(first);
      expect(first).toMatchObject({ matchedCount: 0, upsertedCount: 1 });
      const second = await run(write(99));
      expectPlainRow(second);
      // modifiedCount is left out: Mongoose stamps updatedAt on a matched
      // update, and the service reads only the matched and upserted counts.
      expect(second).toMatchObject({ matchedCount: 1, upsertedCount: 0 });
      const points = await h.stored('points');
      expect(points).toHaveLength(2);
      expect(
        points.find((row) => row.idempotency_key === 'quest:decoy'),
      ).toMatchObject({ point: 5, user_id: other });
      expect(
        points.find((row) => row.idempotency_key === 'quest:key'),
      ).toMatchObject(effect(25));
      const read = await run((tx) =>
        h.port().pointFindOne({ idempotency_key: 'quest:key' }, null, tx),
      );
      expectPlainRow(read);
      expect(read).toMatchObject(effect(25));
      // The service's own ledger check accepts the row it inserted.
      expect(assertSamePointLedgerEffect(read, effect(25))).toBe(read);
      expect(
        await h
          .port()
          .pointFindOne(
            { idempotency_key: 'quest:key', type: 'remove' },
            null,
            null,
          ),
      ).toBeNull();
    });

    it('leaves a matched point row without the optional targets its $setOnInsert names, so the ledger check refuses it', async () => {
      // Fix round 2 (M2): MongoDB's $setOnInsert leaves a matched row as it
      // is. Each row lacks one optional target that the award's $setOnInsert
      // names and the ledger check compares. A store that filled it in on
      // the match would make the check accept a row another writer made.
      const referee = new Types.ObjectId();
      await h.seed('points', {
        idempotency_key: 'quest:no-conversion',
        user_id: member,
        referral_id: referee,
        point: 25,
        type: 'add',
        action: 'quest_task_v2',
      });
      await h.seed('points', {
        idempotency_key: 'quest:no-referral',
        user_id: member,
        conversion_id: 0,
        point: 25,
        type: 'add',
        action: 'quest_task_v2',
      });
      // The effect the service upserts and then checks (service :2014-2039).
      const effect = (key: string) => ({
        user_id: member,
        referral_id: referee,
        conversion_id: 0,
        point: 25,
        type: 'add',
        action: 'quest_task_v2',
        idempotency_key: key,
      });
      const cases = [
        { key: 'quest:no-conversion', missing: 'conversion_id' },
        { key: 'quest:no-referral', missing: 'referral_id' },
      ];
      for (const { key, missing } of cases) {
        const answer = await run((tx) =>
          h
            .port()
            .pointUpdateOne(
              { idempotency_key: key },
              { $setOnInsert: effect(key) },
              tx,
              true,
            ),
        );
        expectPlainRow(answer);
        expect(answer).toMatchObject({ matchedCount: 1, upsertedCount: 0 });
        const stored = (await h.stored('points')).find(
          (row) => row.idempotency_key === key,
        );
        expect(stored).toMatchObject({ user_id: member, point: 25 });
        expect(stored).not.toHaveProperty(missing);
        const read = await run((tx) =>
          h.port().pointFindOne({ idempotency_key: key }, null, tx),
        );
        expectPlainRow(read);
        expect(read).not.toHaveProperty(missing);
        let refusal: unknown = null;
        try {
          assertSamePointLedgerEffect(read, effect(key));
        } catch (error) {
          refusal = error;
        }
        expect(refusal).toBeInstanceOf(ConflictException);
        expect((refusal as ConflictException).getResponse()).toMatchObject({
          code: POINT_IDEMPOTENCY_KEY_CONFLICT,
        });
      }
      expect(await h.stored('points')).toHaveLength(2);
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
      expectPlainRow(missed);
      expect(missed).toMatchObject({ matchedCount: 0, upsertedCount: 0 });
      expect(await h.stored('progress')).toEqual([]);
      const inserted = await run((tx) =>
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
      expectPlainRow(inserted);
      expect(inserted).toMatchObject({ matchedCount: 0, upsertedCount: 1 });
      expect(await h.stored('progress')).toHaveLength(1);
    });

    it('stores every path a progress upsert sets when it inserts, the immutable ones included, so both caps count the row', async () => {
      // Fix round 4 (M-new-2): the first progress write of a task inserts
      // the row by its identity (service :2154-2180, upsert
      // !previousProgress). Mongoose moves each immutable $set path to
      // $setOnInsert, so only this insert writes beneficiary_user_id,
      // referee_user_id, task_type and config_revision, the four the filter
      // does not hold. The award cap counts rows by beneficiary_user_id and
      // task_type (:1612-1620), and the referral cap counts distinct
      // referee_user_id (:1669-1679). A store that dropped one on the insert
      // would under-count a cap and let a later award pass it. Only a
      // reversal sends compensated_at, and it follows a stored award, so no
      // insert sends it.
      const referee = new Types.ObjectId();
      const identity = {
        quest_id: new Types.ObjectId(),
        task_key: 'invite',
        progress_scope_key: `referral:${member.toHexString()}:${referee.toHexString()}:join`,
      };
      const sent = {
        ...identity,
        beneficiary_user_id: member,
        referee_user_id: referee,
        task_type: 'friend_referral',
        current_value: 1,
        target_value: 1,
        completed: true,
        active_award: true,
        award_epoch: 0,
        active_awarded_points: 30,
        active_gogopass_bonus_points: 5,
        cap_reached: false,
        cap_reason: null,
        config_revision: 2,
        completed_at: new Date('2026-07-17T05:00:00.000Z'),
      };
      const inserted = await run((tx) =>
        h.port().progressUpdateOne(identity, { $set: sent }, tx, true),
      );
      expectPlainRow(inserted);
      expect(inserted).toMatchObject({ matchedCount: 0, upsertedCount: 1 });
      const stored = await h.stored('progress');
      expect(stored).toHaveLength(1);
      expect(stored[0]).toMatchObject(sent);
      // The two caps' own reads, as the service sends them, count the row.
      const awards = await run((tx) =>
        h.port().progressCount(
          {
            quest_id: identity.quest_id,
            beneficiary_user_id: member,
            task_type: { $ne: 'brand_purchase' },
            ...everAwarded,
          },
          tx,
        ),
      );
      expect(awards).toBe(1);
      const referees = await run((tx) =>
        h.port().progressDistinct(
          'referee_user_id',
          {
            quest_id: identity.quest_id,
            task_type: 'friend_referral',
            beneficiary_user_id: member,
            referee_user_id: { $exists: true },
            ...everAwarded,
          },
          tx,
        ),
      );
      expect(referees.map(String)).toEqual([String(referee)]);
    });

    it('keeps the immutable paths of a progress row an upsert matches, and writes its other targets', async () => {
      // Fix round 4 (note 1 of the re-check at 33c40948e2): an upsert that
      // matches writes no immutable path either, as Mongoose moves each one
      // to $setOnInsert. The row keeps config_revision 1 and stays without
      // referee_user_id when the write sends both through the identity
      // filter the service upserts by. The service reads the row by that
      // identity in the same transaction first, so it does not reach this
      // case today; the two stores must still agree on it.
      const referee = new Types.ObjectId();
      const identity = {
        quest_id: new Types.ObjectId(),
        task_key: 'invite',
        progress_scope_key: `referral:${member.toHexString()}:${referee.toHexString()}:join`,
      };
      const target = new Types.ObjectId();
      const storedRow = {
        ...identity,
        beneficiary_user_id: member,
        task_type: 'friend_referral',
        current_value: 0,
        target_value: 1,
        completed: false,
        active_award: false,
        award_epoch: 0,
        config_revision: 1,
      };
      await h.seed('progress', {
        ...storedRow,
        progress_scope_key: `referral:${member.toHexString()}:${other.toHexString()}:join`,
      });
      await h.seed('progress', { _id: target, ...storedRow });
      const before = await h.stored('progress');
      expect(before.find((row) => sameId(row._id, target))).not.toHaveProperty(
        'referee_user_id',
      );
      const completedAt = new Date('2026-07-17T05:00:00.000Z');
      const answer = await run((tx) =>
        h.port().progressUpdateOne(
          identity,
          {
            $set: {
              ...identity,
              beneficiary_user_id: member,
              referee_user_id: referee,
              task_type: 'friend_referral',
              current_value: 1,
              target_value: 1,
              completed: true,
              active_award: true,
              award_epoch: 0,
              active_awarded_points: 30,
              active_gogopass_bonus_points: 5,
              cap_reached: false,
              cap_reason: null,
              config_revision: 2,
              completed_at: completedAt,
            },
          },
          tx,
          true,
        ),
      );
      expectPlainRow(answer);
      expect(answer).toMatchObject({ matchedCount: 1, upsertedCount: 0 });
      const after = await h.stored('progress');
      expect(after).toHaveLength(2);
      const matched = after.find((row) => sameId(row._id, target));
      expect(matched).toMatchObject({
        ...storedRow,
        current_value: 1,
        completed: true,
        active_award: true,
        active_awarded_points: 30,
        active_gogopass_bonus_points: 5,
        completed_at: completedAt,
      });
      expect(matched).not.toHaveProperty('referee_user_id');
      expect(after.filter((row) => !sameId(row._id, target))).toEqual(
        before.filter((row) => !sameId(row._id, target)),
      );
    });

    it('creates each $set target a matched progress row lacks, and keeps its immutable paths as stored', async () => {
      // Fix round 3: on a match, Mongoose drops each immutable path of the
      // schema from $set (an upsert moves it to $setOnInsert), so the row
      // keeps its config_revision and stays without a referee_user_id,
      // whatever the award sends. The referral cap counts distinct
      // referee_user_id values (service :1670-1675). Every other target the
      // row lacks is created: a row stored before the awarded-points fields
      // lacks them (the service reads them through ?? fallbacks,
      // :2129-2135), completed_at, cap_reason and compensated_at are
      // optional, and the customer read returns cap_reason.
      const referee = new Types.ObjectId();
      const identity = {
        quest_id: new Types.ObjectId(),
        task_key: 'invite',
        progress_scope_key: `referral:${member.toHexString()}:${referee.toHexString()}:join`,
      };
      const legacy = new Types.ObjectId();
      const legacyRow = {
        ...identity,
        beneficiary_user_id: member,
        task_type: 'friend_referral',
        current_value: 0,
        target_value: 1,
        completed: false,
        active_award: false,
        award_epoch: 0,
        config_revision: 1,
      };
      await h.seed('progress', {
        ...legacyRow,
        progress_scope_key: `referral:${member.toHexString()}:${other.toHexString()}:join`,
      });
      await h.seed('progress', { _id: legacy, ...legacyRow });
      const before = await h.stored('progress');
      const lacking = [
        'referee_user_id',
        'active_awarded_points',
        'active_gogopass_bonus_points',
        'cap_reached',
        'cap_reason',
        'completed_at',
        'compensated_at',
      ];
      for (const field of lacking) {
        expect(
          before.find((row) => sameId(row._id, legacy)),
        ).not.toHaveProperty(field);
      }
      // The $set the service sends for a matched row (service :2154-2180).
      const write = (fields: Record<string, unknown>) =>
        run((tx) =>
          h.port().progressUpdateOne(
            { _id: legacy },
            {
              $set: {
                ...identity,
                beneficiary_user_id: member,
                referee_user_id: referee,
                task_type: 'friend_referral',
                target_value: 1,
                config_revision: 2,
                ...fields,
              },
            },
            tx,
            false,
          ),
        );
      const legacyStored = async () =>
        (await h.stored('progress')).find((row) => sameId(row._id, legacy));
      const completedAt = new Date('2026-07-17T05:00:00.000Z');
      const awarded = await write({
        current_value: 1,
        completed: true,
        active_award: true,
        award_epoch: 0,
        active_awarded_points: 25,
        active_gogopass_bonus_points: 0,
        cap_reached: false,
        cap_reason: null,
        completed_at: completedAt,
      });
      expectPlainRow(awarded);
      expect(awarded).toMatchObject({ matchedCount: 1, upsertedCount: 0 });
      const afterAward = await legacyStored();
      expect(afterAward).toMatchObject({
        ...identity,
        beneficiary_user_id: member,
        task_type: 'friend_referral',
        current_value: 1,
        completed: true,
        active_award: true,
        active_awarded_points: 25,
        active_gogopass_bonus_points: 0,
        cap_reached: false,
        completed_at: completedAt,
        config_revision: 1,
      });
      expect(afterAward).toHaveProperty('cap_reason', null);
      expect(afterAward).not.toHaveProperty('referee_user_id');
      expect(afterAward).not.toHaveProperty('compensated_at');
      const compensatedAt = new Date('2026-07-18T05:00:00.000Z');
      const reversed = await write({
        current_value: 0,
        completed: false,
        active_award: false,
        award_epoch: 1,
        active_awarded_points: 0,
        active_gogopass_bonus_points: 0,
        cap_reached: false,
        cap_reason: null,
        compensated_at: compensatedAt,
      });
      expectPlainRow(reversed);
      expect(reversed).toMatchObject({ matchedCount: 1, upsertedCount: 0 });
      const afterReversal = await legacyStored();
      expect(afterReversal).toMatchObject({
        completed: false,
        active_award: false,
        award_epoch: 1,
        active_awarded_points: 0,
        completed_at: completedAt,
        compensated_at: compensatedAt,
        config_revision: 1,
      });
      expect(afterReversal).not.toHaveProperty('referee_user_id');
      expect(
        (await h.stored('progress')).filter((row) => !sameId(row._id, legacy)),
      ).toEqual(before.filter((row) => !sameId(row._id, legacy)));
    });

    it('re-claims an ingestion by _id and completes it by its key, leaving the decoys', async () => {
      await h.seed('ingestions', {
        source_type: 'account_closed',
        source_event_id: 'evt-member',
        status: 'retryable',
        error_code: 'decoy-type',
      });
      await h.seed('ingestions', {
        source_type: 'account_registration',
        source_event_id: 'evt-before',
        status: 'retryable',
        error_code: 'decoy-event',
      });
      const target = new Types.ObjectId();
      await h.seed('ingestions', {
        _id: target,
        source_type: 'account_registration',
        source_event_id: 'evt-member',
        status: 'retryable',
        error_code: 'E_RETRY',
      });
      const decoys = (rows: StoredRow[]) =>
        rows.filter((row) => !sameId(row._id, target));
      const before = await h.stored('ingestions');
      await run((tx) =>
        h
          .port()
          .ingestionUpdateOne(
            { _id: target },
            { $set: { status: 'processing' }, $unset: { error_code: 1 } },
            tx,
          ),
      );
      const reclaimed = await h.stored('ingestions');
      const claimed = reclaimed.find((row) => sameId(row._id, target));
      expect(claimed).toMatchObject({ status: 'processing' });
      expect(claimed).not.toHaveProperty('error_code');
      expect(decoys(reclaimed)).toEqual(decoys(before));
      const completedAt = new Date('2026-07-17T05:00:00.000Z');
      await run((tx) =>
        h.port().ingestionUpdateOne(
          {
            source_type: 'account_registration',
            source_event_id: 'evt-member',
          },
          {
            $set: {
              status: 'completed',
              outcome: { effects: [], effect_count: 0 },
              completed_at: completedAt,
            },
          },
          tx,
        ),
      );
      const completed = await h.stored('ingestions');
      expect(completed.find((row) => sameId(row._id, target))).toMatchObject({
        status: 'completed',
        outcome: { effects: [], effect_count: 0 },
        completed_at: completedAt,
      });
      expect(decoys(completed)).toEqual(decoys(before));
      // Fix round 2 (L-new-2): re-claiming a row that never had an
      // error_code leaves it without one. $unset of a missing field is a
      // no-op on MongoDB; a store that wrote null would add the field.
      const neverFailed = new Types.ObjectId();
      await h.seed('ingestions', {
        _id: neverFailed,
        source_type: 'account_registration',
        source_event_id: 'evt-never-failed',
        status: 'retryable',
      });
      await run((tx) =>
        h
          .port()
          .ingestionUpdateOne(
            { _id: neverFailed },
            { $set: { status: 'processing' }, $unset: { error_code: 1 } },
            tx,
          ),
      );
      const reclaimedBare = (await h.stored('ingestions')).find((row) =>
        sameId(row._id, neverFailed),
      );
      expect(reclaimedBare).toMatchObject({ status: 'processing' });
      expect(reclaimedBare).not.toHaveProperty('error_code');
    });

    it('fences a quest config by id, model, publication and revision, and reads it back', async () => {
      const draft = new Types.ObjectId();
      const cashback = new Types.ObjectId();
      const unpublished = new Types.ObjectId();
      const target = new Types.ObjectId();
      await h.seed('quests', {
        _id: draft,
        reward_model: 'task_v2',
        publication_status: 'draft',
        config_revision: 2,
      });
      await h.seed('quests', {
        _id: cashback,
        reward_model: 'cashback',
        publication_status: 'published',
        config_revision: 2,
      });
      // Fix round 2 (M1): a quest without publication_status, stored before
      // the target. { $ne: 'draft' } matches it on MongoDB, so the fence must
      // adopt it; a store that skips it would never freeze its config.
      await h.seed('quests', {
        _id: unpublished,
        reward_model: 'task_v2',
        config_revision: 2,
      });
      await h.seed('quests', {
        _id: target,
        reward_model: 'task_v2',
        publication_status: 'published',
        config_revision: 2,
      });
      const fence = (id: Types.ObjectId, revision: number) => ({
        _id: id,
        reward_model: 'task_v2',
        publication_status: { $ne: 'draft' },
        config_revision: revision,
        $or: [
          { task_v2_state_frozen_at: { $exists: false } },
          { task_v2_state_frozen_at: null },
          { task_v2_state_frozen_revision: revision },
        ],
      });
      const frozenAt = new Date('2026-07-17T05:00:00.000Z');
      const freeze = (revision: number) => ({
        $set: {
          task_v2_state_frozen_at: frozenAt,
          task_v2_state_frozen_revision: revision,
          task_v2_state_frozen_reason: 'outbox',
        },
      });
      for (const id of [draft, cashback]) {
        const refused = await run((tx) =>
          h.port().questUpdateOne(fence(id, 2), freeze(2), tx),
        );
        expectPlainRow(refused);
        expect(refused).toMatchObject({ matchedCount: 0 });
      }
      const stale = await run((tx) =>
        h.port().questUpdateOne(fence(target, 1), freeze(1), tx),
      );
      expectPlainRow(stale);
      expect(stale).toMatchObject({ matchedCount: 0 });
      const adopted = await run((tx) =>
        h.port().questUpdateOne(fence(target, 2), freeze(2), tx),
      );
      expectPlainRow(adopted);
      expect(adopted).toMatchObject({ matchedCount: 1 });
      const again = await run((tx) =>
        h.port().questUpdateOne(fence(target, 2), freeze(2), tx),
      );
      expect(again).toMatchObject({ matchedCount: 1 });
      const read = await run((tx) => h.port().questFindById(target, tx));
      expectPlainRow(read);
      expect(idOf(read)).toBe(String(target));
      expect(read).toMatchObject({
        config_revision: 2,
        task_v2_state_frozen_at: frozenAt,
        task_v2_state_frozen_revision: 2,
        task_v2_state_frozen_reason: 'outbox',
      });
      expect(
        await h.port().questFindById(new Types.ObjectId(), null),
      ).toBeNull();
      const adoptedUnpublished = await run((tx) =>
        h.port().questUpdateOne(fence(unpublished, 2), freeze(2), tx),
      );
      expectPlainRow(adoptedUnpublished);
      expect(adoptedUnpublished).toMatchObject({ matchedCount: 1 });
      const stored = await h.stored('quests');
      for (const id of [draft, cashback]) {
        expect(stored.find((row) => sameId(row._id, id))).not.toHaveProperty(
          'task_v2_state_frozen_at',
        );
      }
      const frozenUnpublished = stored.find((row) =>
        sameId(row._id, unpublished),
      );
      expect(frozenUnpublished).toMatchObject({
        config_revision: 2,
        task_v2_state_frozen_at: frozenAt,
        task_v2_state_frozen_revision: 2,
        task_v2_state_frozen_reason: 'outbox',
      });
      expect(frozenUnpublished).not.toHaveProperty('publication_status');
    });

    it('reads a member, an id list and the merge links through their projections', async () => {
      const kept = new Types.ObjectId();
      const at = new Date('2026-07-01T00:00:00.000Z');
      // The decoy is stored first and is not in the id list (A12).
      await h.seed('users', {
        _id: other,
        id_firebase: `decoy-${other.toHexString()}`,
        merged_into_user_id: kept,
        merged_account_ids: [],
        deletion_requested_at: null,
        anonymized_at: null,
        referred_by: 'decoy',
      });
      await h.seed('users', {
        _id: member,
        id_firebase: `member-${member.toHexString()}`,
        merged_into_user_id: kept,
        merged_account_ids: [other],
        deletion_requested_at: at,
        anonymized_at: at,
        referred_by: 'member-ref',
      });
      await h.seed('users', {
        _id: kept,
        id_firebase: `kept-${kept.toHexString()}`,
        merged_into_user_id: null,
        merged_account_ids: [member],
        deletion_requested_at: null,
        anonymized_at: null,
        referred_by: 'kept-ref',
      });
      const link = await run((tx) =>
        h.port().userFindById(member, MERGE_FAMILY_LINK_PROJECTION, tx, true),
      );
      expectPlainRow(link);
      expect(keysOf(link)).toEqual([
        '_id',
        'merged_account_ids',
        'merged_into_user_id',
      ]);
      expect(idOf(link)).toBe(String(member));
      const whole = await run((tx) =>
        h.port().userFindById(member, null, tx, false),
      );
      expectPlainRow(whole);
      expect(idOf(whole)).toBe(String(member));
      expect(whole).toMatchObject({ referred_by: 'member-ref' });
      expect(
        await h.port().userFindById(new Types.ObjectId(), null, null, false),
      ).toBeNull();
      const listed = (await run((tx) =>
        h
          .port()
          .userFindLean(
            { _id: { $in: [member, kept] } },
            MERGED_LIST_PROJECTION,
            tx,
          ),
      )) as StoredRow[];
      expectPlainRow(listed);
      expect(listed.map(idOf).sort()).toEqual(
        [String(member), String(kept)].sort(),
      );
      for (const row of listed) {
        expect(keysOf(row)).toEqual([
          '_id',
          'anonymized_at',
          'deletion_requested_at',
          'merged_account_ids',
          'merged_into_user_id',
        ]);
      }
      const load = h.port().mergeLinkLoader(null);
      const loaded = await load(member);
      expectPlainRow(loaded);
      expect(keysOf(loaded)).toEqual(['_id', 'merged_into_user_id']);
      expect(
        String(
          (loaded as { merged_into_user_id: unknown }).merged_into_user_id,
        ),
      ).toBe(String(kept));
      expect(await load(new Types.ObjectId())).toBeNull();
    });

    it('refuses a merged member and passes an unmerged or missing one', async () => {
      await h.seed('users', {
        _id: other,
        id_firebase: `merged-${other.toHexString()}`,
        merged_into_user_id: member,
      });
      await h.seed('users', {
        _id: member,
        id_firebase: `kept-${member.toHexString()}`,
        merged_into_user_id: null,
      });
      await expect(
        run((tx) => h.port().refuseMerged(other, tx)),
      ).rejects.toBeInstanceOf(ConflictException);
      await expect(h.port().refuseMerged(other, null)).rejects.toThrow(
        MERGED_ACCOUNT_REFUSED_MESSAGE,
      );
      await expect(
        run((tx) => h.port().refuseMerged(member, tx)),
      ).resolves.toBeUndefined();
      await expect(
        h.port().refuseMerged(new Types.ObjectId(), null),
      ).resolves.toBeUndefined();
    });

    it('reads one member and quest of progress as plain rows', async () => {
      const questId = new Types.ObjectId();
      const progressRow = (fields: Record<string, unknown>) =>
        h.seed('progress', {
          quest_id: questId,
          beneficiary_user_id: member,
          task_type: 'partner_action',
          current_value: 1,
          target_value: 1,
          ...fields,
        });
      await progressRow({
        task_key: 'other-member',
        progress_scope_key: 'other-member',
        beneficiary_user_id: other,
      });
      await progressRow({
        task_key: 'other-quest',
        progress_scope_key: 'other-quest',
        quest_id: new Types.ObjectId(),
      });
      await progressRow({ task_key: 'shop', progress_scope_key: 'shop' });
      await progressRow({ task_key: 'refer', progress_scope_key: 'refer' });
      const rows = (await h.port().progressFindLean({
        quest_id: questId,
        beneficiary_user_id: member,
      })) as Array<{ task_key?: string }>;
      expectPlainRow(rows);
      expect(rows.map((row) => row.task_key).sort()).toEqual(['refer', 'shop']);
    });

    it('reads a conversion state by its whole identity and counts the active ones', async () => {
      const identity = {
        quest_id: new Types.ObjectId(),
        task_key: 'shop',
        progress_scope_key: 'user:member',
      };
      // The identity decoy sorts first in the unique index and is stored
      // first (A11); the scope decoy is active but another member's.
      await h.seed('conversions', {
        ...identity,
        conversion_identity: 'conv-a-decoy',
        high_water_version: 9,
        active_value: 1,
      });
      await h.seed('conversions', {
        ...identity,
        progress_scope_key: 'user:a-other',
        conversion_identity: 'conv-m-member',
        high_water_version: 8,
        active_value: 1,
      });
      await h.seed('conversions', {
        ...identity,
        conversion_identity: 'conv-m-member',
        high_water_version: 2,
        active_value: 1,
        ever_audience_qualified: true,
      });
      await h.seed('conversions', {
        ...identity,
        conversion_identity: 'conv-z-inactive',
        high_water_version: 1,
        active_value: 0,
      });
      const state = await run((tx) =>
        h
          .port()
          .conversionFindOne(
            { ...identity, conversion_identity: 'conv-m-member' },
            null,
            tx,
          ),
      );
      expectPlainRow(state);
      expect(state).toMatchObject({
        conversion_identity: 'conv-m-member',
        progress_scope_key: 'user:member',
        high_water_version: 2,
      });
      expect(
        await run((tx) =>
          h.port().conversionCount({ ...identity, active_value: 1 }, tx),
        ),
      ).toBe(2);
    });

    it('writes a conversion state once, then only through its version', async () => {
      const stateIdentity = {
        quest_id: new Types.ObjectId(),
        task_key: 'spend',
        progress_scope_key: 'user:member',
        conversion_identity: 'conv-1',
      };
      await h.seed('conversions', {
        ...stateIdentity,
        conversion_identity: 'conv-0-decoy',
        high_water_version: 1,
        active_value: 0,
      });
      // Fix round 4: the insert carries the whole $set the service sends
      // for a first transition (service :1885-1897), and each of its paths
      // is read back as sent.
      const inserted = {
        ...stateIdentity,
        high_water_version: 1,
        high_water_event_id: 'conversion:involve:default:C-1:transition:v1',
        status: 'approved',
        active_value: 2500,
        ever_audience_qualified: true,
        active_thb_minor: 2500,
      };
      const first = await run((tx) =>
        h
          .port()
          .conversionUpdateOne(stateIdentity, { $set: inserted }, tx, true),
      );
      expectPlainRow(first);
      expect(first).toMatchObject({ matchedCount: 0, upsertedCount: 1 });
      const created = (await h.stored('conversions')).find(
        (row) => row.conversion_identity === 'conv-1',
      ) as StoredRow;
      expect(created).toMatchObject(inserted);
      const cas = (version: number) => ({
        _id: created._id,
        high_water_version: version,
      });
      const next = await run((tx) =>
        h
          .port()
          .conversionUpdateOne(
            cas(1),
            { $set: { high_water_version: 2, active_value: 0 } },
            tx,
            false,
          ),
      );
      expectPlainRow(next);
      expect(next).toMatchObject({ matchedCount: 1, upsertedCount: 0 });
      // A stale version matches nothing and inserts nothing (C3, F3).
      const stale = await run((tx) =>
        h
          .port()
          .conversionUpdateOne(
            cas(1),
            { $set: { high_water_version: 3, active_value: 1 } },
            tx,
            false,
          ),
      );
      expectPlainRow(stale);
      expect(stale).toMatchObject({ matchedCount: 0, upsertedCount: 0 });
      const stored = await h.stored('conversions');
      expect(
        stored.filter((row) => row.conversion_identity === 'conv-1'),
      ).toEqual([
        expect.objectContaining({ high_water_version: 2, active_value: 0 }),
      ]);
      expect(
        stored.find((row) => row.conversion_identity === 'conv-0-decoy'),
      ).toMatchObject({ high_water_version: 1, active_value: 0 });
    });

    it('creates each $set target a matched conversion state lacks', async () => {
      // Fix round 3: a state stored before a field existed lacks it. The
      // service reads states without ever_audience_qualified (:1817-1818)
      // and a spend total as active_thb_minor ?? 0 (:1800). Its
      // compare-and-set's $set (:1886-1896) must create each target the
      // matched row lacks; a store that rewrote only the fields a row holds
      // would leave the next spend transition reading 0.
      const stateIdentity = {
        quest_id: new Types.ObjectId(),
        task_key: 'spend',
        progress_scope_key: `user:${member.toHexString()}`,
        conversion_identity: 'conv-legacy',
      };
      const legacy = new Types.ObjectId();
      await h.seed('conversions', {
        ...stateIdentity,
        conversion_identity: 'conv-decoy',
        high_water_version: 1,
      });
      await h.seed('conversions', {
        _id: legacy,
        ...stateIdentity,
        high_water_version: 1,
      });
      const before = await h.stored('conversions');
      const written = {
        high_water_version: 2,
        high_water_event_id: 'conversion:involve:default:C-9:transition:v2',
        status: 'approved',
        active_value: 2500,
        ever_audience_qualified: true,
        active_thb_minor: 2500,
      };
      const lacking = [
        'high_water_event_id',
        'status',
        'active_value',
        'ever_audience_qualified',
        'active_thb_minor',
      ];
      for (const field of lacking) {
        expect(
          before.find((row) => sameId(row._id, legacy)),
        ).not.toHaveProperty(field);
      }
      const answer = await run((tx) =>
        h
          .port()
          .conversionUpdateOne(
            { _id: legacy, high_water_version: 1 },
            { $set: { ...stateIdentity, ...written } },
            tx,
            false,
          ),
      );
      expectPlainRow(answer);
      expect(answer).toMatchObject({ matchedCount: 1, upsertedCount: 0 });
      const stored = await h.stored('conversions');
      expect(stored.find((row) => sameId(row._id, legacy))).toMatchObject({
        ...stateIdentity,
        ...written,
      });
      expect(stored.filter((row) => !sameId(row._id, legacy))).toEqual(
        before.filter((row) => !sameId(row._id, legacy)),
      );
    });

    it('keeps the immutable paths of a conversion state an upsert matches, and writes its other targets', async () => {
      // Fix round 4 (note 1): the service upserts a state by its whole
      // identity, which is the state's four immutable paths, so a matched
      // upsert of its own could only send them with the values they hold.
      // This $set names another conversion_identity, which the service never
      // sends, so the rule can be seen: Mongoose moves an immutable $set path
      // to $setOnInsert, and a matched upsert leaves the stored one as it is.
      const stateIdentity = {
        quest_id: new Types.ObjectId(),
        task_key: 'spend',
        progress_scope_key: `user:${member.toHexString()}`,
        conversion_identity: 'conv-1',
      };
      const target = new Types.ObjectId();
      const storedState = {
        high_water_version: 1,
        high_water_event_id: 'conversion:involve:default:C-1:transition:v1',
        status: 'pending',
        active_value: 0,
        ever_audience_qualified: false,
      };
      await h.seed('conversions', {
        ...stateIdentity,
        ...storedState,
        conversion_identity: 'conv-0-decoy',
      });
      await h.seed('conversions', {
        _id: target,
        ...stateIdentity,
        ...storedState,
      });
      const before = await h.stored('conversions');
      const written = {
        high_water_version: 2,
        high_water_event_id: 'conversion:involve:default:C-1:transition:v2',
        status: 'approved',
        active_value: 2500,
        ever_audience_qualified: true,
        active_thb_minor: 2500,
      };
      const answer = await run((tx) =>
        h.port().conversionUpdateOne(
          stateIdentity,
          {
            $set: {
              ...stateIdentity,
              conversion_identity: 'conv-renamed',
              ...written,
            },
          },
          tx,
          true,
        ),
      );
      expectPlainRow(answer);
      expect(answer).toMatchObject({ matchedCount: 1, upsertedCount: 0 });
      const after = await h.stored('conversions');
      expect(after).toHaveLength(2);
      expect(after.find((row) => sameId(row._id, target))).toMatchObject({
        ...stateIdentity,
        ...written,
      });
      expect(after.filter((row) => !sameId(row._id, target))).toEqual(
        before.filter((row) => !sameId(row._id, target)),
      );
    });

    it('creates a contribution once and reads a positive one by _id only', async () => {
      // Decoys first, each failing one clause of the positive read and
      // sorting before the target in the unique index.
      await h.seed('contributions', contribution({ delta_value: 0 }));
      await h.seed(
        'contributions',
        contribution({ source_aggregate_id: 'involve:default:A-0' }),
      );
      await h.seed(
        'contributions',
        contribution({ source_type: 'account_registration' }),
      );
      await h.seed(
        'contributions',
        contribution({ progress_scope_key: 'user:0-decoy' }),
      );
      // Fix round 4: a spend contribution carries its snapshot's six FX
      // paths at the top level too (service :1912-1924 and :392-399). The
      // insert stores each path the schema holds as it was sent.
      const fx = {
        original_amount_minor: 2000,
        original_currency: 'USD',
        fx_rate_to_thb: 36.25,
        fx_as_of: new Date('2026-07-16T00:00:00.000Z'),
        fx_source: 'test:usd-thb',
        normalized_thb_minor: 72500,
      };
      const sent = contribution({
        source_transition_version: 2,
        delta_value: 3,
        ...fx,
        snapshot: fx,
      });
      await run((tx) => h.port().contributionCreate(sent, tx));
      const duplicate = await run((tx) =>
        h
          .port()
          .contributionCreate(
            contribution({ source_transition_version: 2, delta_value: 4 }),
            tx,
          ),
      ).then(
        () => null,
        (error: unknown) => error,
      );
      expect(
        duplicate instanceof DuplicateKeyError ||
          (duplicate as { code?: number }).code === 11000,
      ).toBe(true);
      const created = (await h.stored('contributions')).filter(
        (row) => row.source_transition_version === 2,
      );
      expect(created).toEqual([expect.objectContaining(sent)]);
      const found = await run((tx) =>
        h.port().contributionFindOne(
          {
            quest_id: member,
            task_key: 'shop',
            progress_scope_key: `user:${member.toHexString()}`,
            source_type: 'affiliate_conversion',
            source_aggregate_id: 'involve:default:C-1',
            delta_value: { $gt: 0 },
          },
          { _id: 1 },
          tx,
        ),
      );
      expectPlainRow(found);
      expect(keysOf(found)).toEqual(['_id']);
      expect(idOf(found)).toBe(idOf(created[0]));
    });

    it('reverses a quest-task ad double once, and nothing without one', async () => {
      const identity = `quest:${member.toHexString()}:task:shop:user:${other.toHexString()}`;
      const decoyIdentity = `quest:${member.toHexString()}:task:other:user:${other.toHexString()}`;
      await h.seed('points', {
        idempotency_key: `ad_double:v1:${decoyIdentity}`,
        user_id: other,
        conversion_id: 0,
        point: 40,
        type: 'add',
        action: 'quest_task_ad_double',
      });
      await h.seed('points', {
        idempotency_key: `ad_double:v1:${identity}`,
        user_id: other,
        conversion_id: 0,
        point: 30,
        type: 'add',
        action: 'quest_task_ad_double',
      });
      const before = await h.stored('points');
      await run((tx) => h.port().reverseAdDouble(identity, tx));
      await run((tx) => h.port().reverseAdDouble(identity, tx));
      await run((tx) => h.port().reverseAdDouble(`${identity}:none`, tx));
      const points = await h.stored('points');
      expect(points.slice(0, before.length)).toEqual(before);
      const added = points.slice(before.length);
      expect(added).toHaveLength(1);
      expect(added[0]).toMatchObject({
        idempotency_key: `ad_double:v1:${identity}:compensation`,
        user_id: other,
        conversion_id: 0,
        point: 30,
        type: 'remove',
        action: 'quest_task_ad_double',
      });
    });

    it('refuses a reversal row already under the key without conversion_id, and leaves it lacking it', async () => {
      // Fix round 2 (class walk, row 14): the reversal helper upserts with
      // $setOnInsert and then runs the ledger check. A row another writer
      // left under the reversal key without conversion_id keeps lacking it
      // on MongoDB, so the check refuses; a store that filled it on the
      // match would let the reversal pass on that row.
      const identity = `quest:${member.toHexString()}:task:shop:user:${other.toHexString()}`;
      await h.seed('points', {
        idempotency_key: `ad_double:v1:${identity}`,
        user_id: other,
        conversion_id: 0,
        point: 30,
        type: 'add',
        action: 'quest_task_ad_double',
      });
      await h.seed('points', {
        idempotency_key: `ad_double:v1:${identity}:compensation`,
        user_id: other,
        point: 30,
        type: 'remove',
        action: 'quest_task_ad_double',
      });
      const before = await h.stored('points');
      const refusal = await run((tx) =>
        h.port().reverseAdDouble(identity, tx),
      ).then(
        () => null,
        (error: unknown) => error,
      );
      expect(refusal).toBeInstanceOf(ConflictException);
      expect((refusal as ConflictException).getResponse()).toMatchObject({
        code: POINT_IDEMPOTENCY_KEY_CONFLICT,
      });
      const points = await h.stored('points');
      expect(points).toEqual(before);
      expect(
        points.find(
          (row) =>
            row.idempotency_key === `ad_double:v1:${identity}:compensation`,
        ),
      ).not.toHaveProperty('conversion_id');
    });

    it('names the enabled brands the offers link to, and no other', async () => {
      const enabled = new Types.ObjectId();
      const disabled = new Types.ObjectId();
      const unlinked = new Types.ObjectId();
      const legacy = new Types.ObjectId();
      await h.seed('brands', {
        _id: disabled,
        brand_name: 'Off',
        disabled: true,
      });
      await h.seed('brands', { _id: unlinked, brand_name: 'Unlinked' });
      // Fix round 2 (class walk, row 15): a linked brand without the
      // disabled field, stored before the target. { $ne: true } names it on
      // MongoDB; a store that skips it would drop its name.
      await h.seed('brands', { _id: legacy, brand_name: 'Legacy' });
      await h.seed('brands', {
        _id: enabled,
        brand_name: '  Alpha  ',
        disabled: false,
      });
      const names = await h
        .port()
        .brandNames([
          { brand_id: enabled },
          { brand_id: { _id: disabled } },
          { brand_id: legacy },
          { brand_id: 'not-an-id' },
          {},
        ]);
      expect([...names.entries()].sort()).toEqual(
        [
          [enabled.toHexString(), 'Alpha'],
          [legacy.toHexString(), 'Legacy'],
        ].sort(),
      );
    });

    it('rethrows a duplicate ingestion and a store failure', async () => {
      const doc = {
        source_type: 'account_registration',
        source_event_id: 'evt-once',
        status: 'processing',
      };
      await run((tx) => h.port().ingestionCreate(doc, tx));
      // Fix round 4: the claim stores each path it sends. The service reads
      // status back to tell a finished event from one to retry (:867-872).
      expect(await h.stored('ingestions')).toEqual([
        expect.objectContaining(doc),
      ]);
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
              // Fix round 3: the trailing write meets the schema, so on
              // MongoDB, as on the stand-in, the run fails only because the
              // site's write was refused.
              await h
                .port()
                .contributionCreate(contribution({ task_key: 'after' }), tx);
            }),
          ),
        ).rejects.toBeTruthy();
        expect(await h.stored(trail)).toEqual([]);
        expect(await h.stored('contributions')).toEqual([]);
      }
    });

    it('rolls back each write that succeeded before a refused one', async () => {
      // Each site is the write that succeeds first; a refused write follows
      // in the same run. A site that dropped its session would commit on its
      // own and stay behind in the stored rows (#6921 fix round 1, H2, M2).
      const identity = `quest:${member.toHexString()}:task:shop:user:${other.toHexString()}`;
      const sites: Array<{
        name: string;
        table: AwardTable;
        write: (
          port: QuestTaskAwardsPort,
          tx: TransactionToken,
        ) => Promise<unknown>;
      }> = [
        {
          name: 'ingestion claim',
          table: 'ingestions',
          write: (port, tx) =>
            port.ingestionCreate(
              {
                source_type: 'account_registration',
                source_event_id: 'claimed-first',
                status: 'processing',
              },
              tx,
            ),
        },
        {
          name: 'ingestion re-claim',
          table: 'ingestions',
          write: (port, tx) =>
            port.ingestionUpdateOne(
              {
                source_type: 'account_registration',
                source_event_id: 'failed-before',
              },
              { $set: { status: 'processing' }, $unset: { error_code: 1 } },
              tx,
            ),
        },
        {
          name: 'quest fence',
          table: 'quests',
          write: (port, tx) =>
            port.questUpdateOne(
              { _id: member, reward_model: 'task_v2' },
              { $set: { task_v2_state_frozen_reason: 'outbox' } },
              tx,
            ),
        },
        {
          name: 'award lock',
          table: 'users',
          write: (port, tx) =>
            port.userUpdateOne(
              { _id: member, merged_into_user_id: null },
              { $inc: { quest_task_award_lock_seq: 1 } },
              tx,
            ),
        },
        {
          name: 'progress write',
          table: 'progress',
          write: (port, tx) =>
            port.progressUpdateOne(
              {
                quest_id: member,
                task_key: 'shop',
                progress_scope_key: 'user:member',
              },
              {
                $set: {
                  quest_id: member,
                  task_key: 'shop',
                  progress_scope_key: 'user:member',
                  beneficiary_user_id: member,
                  current_value: 1,
                },
              },
              tx,
              true,
            ),
        },
        {
          name: 'contribution',
          table: 'contributions',
          write: (port, tx) => port.contributionCreate(contribution(), tx),
        },
        {
          name: 'conversion state',
          table: 'conversions',
          write: (port, tx) =>
            port.conversionUpdateOne(
              {
                quest_id: member,
                task_key: 'shop',
                progress_scope_key: 'user:member',
                conversion_identity: 'conv-1',
              },
              { $set: { high_water_version: 1, active_value: 1 } },
              tx,
              true,
            ),
        },
        {
          name: 'point ledger',
          table: 'points',
          write: (port, tx) =>
            port.pointUpdateOne(
              { idempotency_key: 'quest:first' },
              {
                $setOnInsert: {
                  idempotency_key: 'quest:first',
                  user_id: member,
                  point: 25,
                  type: 'add',
                  action: 'quest_task_v2',
                },
              },
              tx,
              true,
            ),
        },
        {
          name: 'ad double reversal',
          table: 'points',
          write: (port, tx) => port.reverseAdDouble(identity, tx),
        },
      ];
      for (const site of sites) {
        await h.reset();
        await h.seed('users', {
          _id: member,
          id_firebase: member.toHexString(),
          quest_task_award_lock_seq: 0,
        });
        await h.seed('quests', {
          _id: member,
          reward_model: 'task_v2',
          publication_status: 'published',
        });
        await h.seed('ingestions', {
          source_type: 'account_registration',
          source_event_id: 'failed-before',
          status: 'retryable',
          error_code: 'E_RETRY',
        });
        await h.seed('points', {
          idempotency_key: `ad_double:v1:${identity}`,
          user_id: other,
          conversion_id: 0,
          point: 30,
          type: 'add',
          action: 'quest_task_ad_double',
        });
        const refused: AwardTable =
          site.table === 'contributions' ? 'ingestions' : 'contributions';
        const before = await h.stored(site.table);
        const outcome = await h
          .refuse(refused, () =>
            run(async (tx) => {
              await site.write(h.port(), tx);
              if (refused === 'contributions') {
                await h
                  .port()
                  .contributionCreate(contribution({ task_key: 'after' }), tx);
              } else {
                await h.port().ingestionCreate(
                  {
                    source_type: 'account_registration',
                    source_event_id: 'after',
                    status: 'processing',
                  },
                  tx,
                );
              }
            }),
          )
          .then(
            () => 'committed',
            () => 'refused',
          );
        expect({ site: site.name, outcome }).toEqual({
          site: site.name,
          outcome: 'refused',
        });
        expect({ site: site.name, rows: await h.stored(site.table) }).toEqual({
          site: site.name,
          rows: before,
        });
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
