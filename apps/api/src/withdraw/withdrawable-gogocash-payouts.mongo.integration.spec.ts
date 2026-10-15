import { randomUUID } from 'node:crypto';
import { Collection, Db, Document, MongoClient, ObjectId } from 'mongodb';
import { optionalLocalMongoUri } from 'src/test-support/local-mongo-uri';
import {
  affSub1ForUserId,
  buildApprovedUserConversionsFilter,
} from './conversion-user-id.util';

// Loopback only: a hosted URI disables the suite instead of receiving inserts.
const mongoTestUri = optionalLocalMongoUri(process.env.MONGO_TEST_URI);
const describeWithMongo = mongoTestUri ? describe : describe.skip;

/**
 * Withdrawable = Confirmed = the partner has paid GoGoCash (#3107 D3, #3361).
 *
 * Rewards GoGoCash pays itself — admin rewards, quest prizes — have no partner.
 * Their writers store `approved` plus the server-only `quest_synthetic_reward`
 * marker, and nothing ever moves them to `paid`, so the partner-paid rule must
 * treat marked rows as settled or the member can never withdraw them. The
 * reserved offer name alone settles nothing (a partner row can carry it), and
 * referral bonuses stay out until GGC is paid for the friend's purchase.
 * These rows mirror what each writer stores.
 */
describeWithMongo(
  'withdrawable balance — GoGoCash-funded rewards (real Mongo)',
  () => {
    let client: MongoClient;
    let database: Db;
    let conversions: Collection;

    const member = new ObjectId();
    const otherMember = new ObjectId();

    const sumWithdrawable = async (userId: ObjectId): Promise<number> => {
      const rows = await conversions
        .aggregate<Document>([
          { $match: buildApprovedUserConversionsFilter(userId.toHexString()) },
          { $group: { _id: null, total: { $sum: '$payout' } } },
        ])
        .toArray();
      return rows[0]?.total ?? 0;
    };

    const withdrawableLabels = async (userId: ObjectId): Promise<string[]> => {
      const rows = await conversions
        .find(
          buildApprovedUserConversionsFilter(userId.toHexString()) as Document,
        )
        .project({ label: 1, _id: 0 })
        .toArray();
      return rows.map((row) => String(row.label)).sort();
    };

    beforeAll(async () => {
      client = new MongoClient(mongoTestUri as string);
      await client.connect();
      database = client.db(
        `gogocash_withdrawable_${randomUUID().replaceAll('-', '')}`,
      );
      conversions = database.collection('conversions');

      const base = {
        user_id: member,
        aff_sub1: affSub1ForUserId(member.toHexString()),
        currency: 'THB',
        source: 'involve',
        datetime_conversion: new Date('2026-10-10T07:00:00.000Z'),
      };
      const reward = {
        ...base,
        offer_name: 'reward_conversion_quest',
        quest_synthetic_reward: true,
        sale_amount: 0,
      };

      await conversions.insertMany([
        // Partner purchases: only partner-paid counts.
        {
          ...base,
          label: 'partner-paid',
          offer_name: 'Shopee',
          conversion_status: 'paid',
          payout: 10,
        },
        {
          ...base,
          label: 'partner-approved-not-paid',
          offer_name: 'Lazada',
          conversion_status: 'approved',
          payout: 20,
        },
        // Admin "Create Reward" (withdraw.service.ts createConversionReward).
        {
          ...reward,
          label: 'admin-reward',
          provider_account: 'admin-reward',
          conversion_status: 'approved',
          payout: 100,
        },
        // Quest rank prize payout.
        {
          ...reward,
          label: 'quest-rank-prize',
          conversion_status: 'approved',
          quest_payout_key: 'quest:example:rank:9',
          payout: 50,
        },
        // Marked reward stored with another status spelling.
        {
          ...reward,
          label: 'marked-reward-mixed-case',
          conversion_status: 'Approved',
          payout: 7,
        },
        // Marked legacy reward matched only through aff_sub1 (no user_id).
        {
          aff_sub1: affSub1ForUserId(member.toHexString()),
          label: 'marked-reward-aff-sub1-only',
          offer_name: 'reward_conversion_quest',
          quest_synthetic_reward: true,
          conversion_status: 'approved',
          currency: 'THB',
          source: 'involve',
          sale_amount: 0,
          payout: 5,
        },
        // Must stay out.
        {
          ...base,
          label: 'legacy-name-only-not-reconciled',
          offer_name: 'reward_conversion_quest',
          conversion_status: 'approved',
          sale_amount: 0,
          payout: 999,
        },
        {
          ...base,
          // A partner row with the reserved name, released from quarantine by ops.
          label: 'forged-name-released-from-quarantine',
          offer_name: 'reward_conversion_quest',
          conversion_status: 'approved',
          raw: { original_conversion_status: 'approved' },
          payout: 999,
        },
        {
          ...base,
          // Referral bonus (point/referral-bonus-hook.ts): minted from a
          // friend's partner-approved purchase, so not withdrawable.
          label: 'referral-bonus',
          offer_name: 'referral_bonus_conversion',
          conversion_status: 'approved',
          referral_bonus_payout_key: 'referral:example:1',
          sale_amount: 0,
          payout: 999,
        },
        {
          ...reward,
          label: 'marked-reward-rejected',
          conversion_status: 'rejected',
          payout: 999,
        },
        {
          ...reward,
          label: 'marked-reward-pending',
          conversion_status: 'pending',
          payout: 999,
        },
        {
          ...base,
          label: 'forged-quest-name-quarantined',
          offer_name: 'reward_conversion_quest',
          conversion_status: 'quarantined',
          payout: 999,
        },
        {
          ...base,
          label: 'extra-cashback-approved',
          offer_name: 'Extra cashback',
          conversion_status: 'approved',
          payout: 999,
        },
        // Another member's reward never counts for this member.
        {
          ...reward,
          user_id: otherMember,
          aff_sub1: affSub1ForUserId(otherMember.toHexString()),
          label: 'other-member-reward',
          conversion_status: 'approved',
          payout: 999,
        },
      ]);
    });

    afterAll(async () => {
      if (database) await database.dropDatabase();
      if (client) await client.close();
    });

    it('counts partner-paid purchases and marked GoGoCash rewards, and nothing else', async () => {
      expect(await withdrawableLabels(member)).toEqual([
        'admin-reward',
        'marked-reward-aff-sub1-only',
        'marked-reward-mixed-case',
        'partner-paid',
        'quest-rank-prize',
      ]);
    });

    it('adds up to the partner-paid purchase plus the rewards (10 + 100 + 50 + 7 + 5)', async () => {
      expect(await sumWithdrawable(member)).toBe(172);
    });
  },
);
