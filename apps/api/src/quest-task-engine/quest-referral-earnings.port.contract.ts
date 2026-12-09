import { Types } from 'mongoose';
import { expectPlainRow } from 'src/test-support/mongo-port-contract';

import type { QuestReferralEarningsPort } from './quest-referral-earnings.port';

/**
 * The behaviour every QuestReferralEarningsPort adapter keeps (#6403 Part 9c,
 * PR B). It runs on the real MongoDB adapter over a replica set
 * (`quest-referral-earnings.port.contract.mongo.spec.ts`) and on the same
 * adapter over in-memory collection stand-ins
 * (`quest-referral-earnings.port.contract.fake.spec.ts`).
 *
 * The four reads are the ones the Part 9c recordings pin: each filter clause
 * has a decoy that differs in that clause alone, each read is lean (a value
 * the schema would cast is answered as stored), and each refused read
 * rejects instead of answering nothing.
 */

type Row = Record<string, unknown>;

export type QuestReferralEarningsSeed = {
  quests?: Row[];
  offers?: Row[];
  users?: Row[];
  progress?: Row[];
};

export type QuestReferralEarningsHarness = {
  port(): QuestReferralEarningsPort;
  /** Every collection refuses every read (code 2). */
  brokenPort(): QuestReferralEarningsPort;
  brokenErrorMatch?: Record<string, unknown>;
  reset(): Promise<void>;
  seed(rows: QuestReferralEarningsSeed): Promise<void>;
};

function oid(n: number): Types.ObjectId {
  return new Types.ObjectId(n.toString(16).padStart(24, '0'));
}

const QUEST = oid(1);
const OTHER_QUEST = oid(2);
const BARE_QUEST = oid(3);
const INVITER = oid(10);
const FRIEND = oid(20);
const OTHER_FRIEND = oid(21);
const STRANGER = oid(29);
const OFFER_TH = oid(40);
const OFFER_GONE = oid(41);
const OFFER_UNLINKED = oid(42);

const START = new Date('2026-10-01T00:00:00.000Z');
const END = new Date('2026-10-31T16:59:59.999Z');
const FROM = new Date('2026-10-10T00:00:00.000Z');

function referralTask(extra: Row = {}): Row {
  return {
    task_key: 'task_friend_referral_001',
    task_type: 'friend_referral',
    completion_rule: 'first_earning_conversion',
    points: 101,
    sort_order: 1,
    enabled: true,
    ...extra,
  };
}

function questRow(id: Types.ObjectId, extra: Row = {}): Row {
  return {
    _id: id,
    status: 'open',
    start_date: START,
    end_date: END,
    reward_caps: { max_referrals_per_user: 10 },
    tasks: [
      {
        task_key: 'task_purchase_001',
        task_type: 'purchase',
        points: 300,
        sort_order: 0,
        enabled: true,
        offer: OFFER_TH,
      },
      referralTask(),
    ],
    ...extra,
  };
}

const OFFERS: Row[] = [
  {
    _id: OFFER_TH,
    offer_id: 9001,
    countries_iso: ['TH'],
    countries: 'Thailand',
    name: 'Thai shop',
  },
  {
    _id: OFFER_UNLINKED,
    offer_id: 9003,
    countries_iso: ['PH'],
    countries: 'Philippines',
    name: 'Unlinked shop',
  },
];

let progressSeq = 0x1000;

function progressRow(inviter: unknown, friend: unknown, extra: Row = {}): Row {
  progressSeq += 1;
  return {
    _id: oid(progressSeq),
    quest_id: QUEST,
    task_key: 'task_friend_referral_001',
    task_type: 'friend_referral',
    progress_scope_key: `referral:${String(inviter)}:${String(friend)}:stage:joined`,
    beneficiary_user_id: inviter,
    referee_user_id: friend,
    current_value: 1,
    target_value: 1,
    completed: true,
    active_award: true,
    award_epoch: 1,
    active_awarded_points: 50,
    cap_reached: false,
    ...extra,
  };
}

/** What the progress read keeps of a row: `_id` and the seven fields. */
function projected(row: Row): Row {
  const keep = [
    '_id',
    'beneficiary_user_id',
    'referee_user_id',
    'progress_scope_key',
    'active_award',
    'award_epoch',
    'cap_reason',
    'active_awarded_points',
  ];
  return Object.fromEntries(
    Object.entries(row).filter(([key]) => keep.includes(key)),
  );
}

/** The reads have no sort, so the contract compares rows by id. */
function byId(rows: Row[]): Row[] {
  return [...rows].sort((left, right) =>
    (left._id as Types.ObjectId)
      .toHexString()
      .localeCompare((right._id as Types.ObjectId).toHexString()),
  );
}

/** A referred member, joined at `createdAt`, no verified phone. */
function member(n: number, createdAt: Date, extra: Row = {}): Row {
  return {
    _id: oid(100 + n),
    id_firebase: `fb-member-${n}`,
    referred_by: 'INVITE1',
    createdAt,
    ...extra,
  };
}

export function describeQuestReferralEarningsPortContract(
  name: string,
  harness: () => QuestReferralEarningsHarness,
) {
  describe(`QuestReferralEarningsPort contract (${name})`, () => {
    beforeEach(async () => {
      progressSeq = 0x1000;
      await harness().reset();
    });

    it('questWithTaskOffers answers the quest as stored, each task offer populated with countries_iso and countries only', async () => {
      const { port, seed } = harness();
      await seed({
        offers: OFFERS,
        quests: [
          questRow(OTHER_QUEST, { tasks: [referralTask({ points: 999 })] }),
          questRow(QUEST, {
            name: 'Field the report does not read',
            tasks: [
              {
                task_key: 'task_purchase_001',
                task_type: 'purchase',
                points: 300,
                sort_order: 0,
                enabled: true,
                offer: OFFER_TH,
              },
              {
                task_key: 'task_purchase_002',
                task_type: 'purchase',
                points: 200,
                sort_order: 2,
                enabled: true,
                offer: OFFER_GONE,
              },
              referralTask(),
            ],
          }),
        ],
      });

      const quest = await port().questWithTaskOffers(QUEST);

      expectPlainRow(quest);
      expect(quest).toStrictEqual({
        _id: QUEST,
        status: 'open',
        start_date: START,
        end_date: END,
        reward_caps: { max_referrals_per_user: 10 },
        name: 'Field the report does not read',
        tasks: [
          {
            task_key: 'task_purchase_001',
            task_type: 'purchase',
            points: 300,
            sort_order: 0,
            enabled: true,
            offer: {
              _id: OFFER_TH,
              countries_iso: ['TH'],
              countries: 'Thailand',
            },
          },
          {
            task_key: 'task_purchase_002',
            task_type: 'purchase',
            points: 200,
            sort_order: 2,
            enabled: true,
            offer: null,
          },
          referralTask(),
        ],
      });
      expect(quest!.start_date).toBeInstanceOf(Date);
    });

    it('questWithTaskOffers answers null for an id no quest has', async () => {
      const { port, seed } = harness();
      await seed({ offers: OFFERS, quests: [questRow(QUEST)] });

      await expect(port().questWithTaskOffers(BARE_QUEST)).resolves.toBeNull();
    });

    it('questWithTaskOffers answers values the schema would cast as stored', async () => {
      const { port, seed } = harness();
      await seed({
        quests: [
          questRow(QUEST, {
            reward_caps: { max_referrals_per_user: '5' },
            tasks: [
              referralTask({
                task_key: 'task_friend_referral_000',
                points: '60',
                sort_order: '0',
                enabled: 'false',
              }),
            ],
          }),
        ],
      });

      const quest = await port().questWithTaskOffers(QUEST);

      expect(quest!.reward_caps).toStrictEqual({
        max_referrals_per_user: '5',
      });
      expect(quest!.tasks).toStrictEqual([
        referralTask({
          task_key: 'task_friend_referral_000',
          points: '60',
          sort_order: '0',
          enabled: 'false',
        }),
      ]);
    });

    it('friendReferralRows answers only the quest friend-referral rows, with _id and the seven report fields', async () => {
      const { port, seed } = harness();
      const kept = [
        progressRow(INVITER, FRIEND),
        progressRow(INVITER, OTHER_FRIEND, {
          active_award: false,
          cap_reason: 'max_referrals_per_user',
          active_awarded_points: 0,
        }),
      ];
      await seed({
        progress: [
          ...kept,
          // Decoys, each differing from a kept row in one clause.
          progressRow(STRANGER, FRIEND, { quest_id: OTHER_QUEST }),
          progressRow(STRANGER, FRIEND, { quest_id: QUEST.toHexString() }),
          progressRow(STRANGER, FRIEND, {
            task_key: 'task_purchase_001',
            task_type: 'purchase',
          }),
        ],
      });

      const rows = (await port().friendReferralRows(QUEST, 5001)) as Row[];

      rows.forEach((row) => expectPlainRow(row));
      expect(byId(rows)).toStrictEqual(kept.map(projected));
    });

    it('friendReferralRows answers at most limit rows', async () => {
      const { port, seed } = harness();
      const stored = [
        progressRow(INVITER, FRIEND),
        progressRow(INVITER, OTHER_FRIEND),
        progressRow(STRANGER, FRIEND),
      ];
      await seed({ progress: stored });

      await expect(port().friendReferralRows(QUEST, 2)).resolves.toHaveLength(
        2,
      );
      await expect(port().friendReferralRows(QUEST, 3)).resolves.toHaveLength(
        3,
      );
      expect(
        byId((await port().friendReferralRows(QUEST, 4)) as Row[]),
      ).toStrictEqual(stored.map(projected));
    });

    it('friendReferralRows answers values the schema would cast as stored, and leaves absent fields absent', async () => {
      const { port, seed } = harness();
      const textRow = progressRow(INVITER, FRIEND, {
        active_award: 'true',
        award_epoch: '1',
        active_awarded_points: '40',
      });
      const bare: Row = {
        _id: oid(0x2000),
        quest_id: QUEST,
        task_type: 'friend_referral',
      };
      await seed({ progress: [textRow, bare] });

      const rows = (await port().friendReferralRows(QUEST, 5001)) as Row[];

      expect(byId(rows)).toStrictEqual([
        projected(textRow),
        { _id: oid(0x2000) },
      ]);
    });

    it('usernames answers the _id and username of each asked member only, as stored', async () => {
      const { port, seed } = harness();
      await seed({
        users: [
          { _id: INVITER, id_firebase: 'fb-inviter', username: '  alice  ' },
          { _id: FRIEND, id_firebase: 'fb-friend', username: 7 },
          { _id: OTHER_FRIEND, id_firebase: 'fb-other-friend' },
          { _id: STRANGER, id_firebase: 'fb-stranger', username: 'stranger' },
        ],
      });

      const rows = (await port().usernames([
        INVITER,
        FRIEND,
        OTHER_FRIEND,
        oid(99),
      ])) as Row[];

      rows.forEach((row) => expectPlainRow(row));
      expect(byId(rows)).toStrictEqual([
        { _id: INVITER, username: '  alice  ' },
        { _id: FRIEND, username: 7 },
        { _id: OTHER_FRIEND },
      ]);
    });

    it('usernames answers an empty list for an empty id list and for ids no member has', async () => {
      const { port, seed } = harness();
      await seed({
        users: [{ _id: STRANGER, id_firebase: 'fb-s', username: 'stranger' }],
      });

      await expect(port().usernames([])).resolves.toEqual([]);
      await expect(port().usernames([oid(98), oid(99)])).resolves.toEqual([]);
    });

    it('countAwaitingPhone counts referred members joined inside the window, both edges included, with no verified phone', async () => {
      const { port, seed } = harness();
      await seed({
        users: [
          member(0, FROM),
          member(1, END),
          member(2, new Date('2026-10-20T00:00:00.000Z')),
          // Decoys, each differing from a counted member in one clause.
          member(3, FROM, { referred_by: undefined }),
          member(4, FROM, { referred_by: null }),
          member(5, FROM, { referred_by: '' }),
          member(6, new Date(FROM.getTime() - 1)),
          member(7, new Date(END.getTime() + 1)),
          member(8, FROM, { verified_phone_e164: '+66800000108' }),
          member(9, FROM, { verified_phone_e164: null }),
        ].map((row) =>
          Object.fromEntries(
            Object.entries(row).filter(([, value]) => value !== undefined),
          ),
        ),
      });

      await expect(port().countAwaitingPhone(FROM, END)).resolves.toBe(3);
      await expect(
        port().countAwaitingPhone(new Date(FROM.getTime() + 1), END),
      ).resolves.toBe(2);
      await expect(
        port().countAwaitingPhone(FROM, new Date(END.getTime() - 1)),
      ).resolves.toBe(2);
    });

    it('countAwaitingPhone answers 0 when no member matches', async () => {
      const { port, seed } = harness();
      await expect(port().countAwaitingPhone(FROM, END)).resolves.toBe(0);
      await seed({ users: [member(0, START)] });
      await expect(port().countAwaitingPhone(FROM, END)).resolves.toBe(0);
    });

    it('questWithTaskOffers propagates a refused quest read', async () => {
      const h = harness();
      await expect(
        h.brokenPort().questWithTaskOffers(QUEST),
      ).rejects.toMatchObject(h.brokenErrorMatch ?? { code: 2 });
    });

    it('friendReferralRows propagates a refused progress read', async () => {
      const h = harness();
      await expect(
        h.brokenPort().friendReferralRows(QUEST, 5001),
      ).rejects.toMatchObject(h.brokenErrorMatch ?? { code: 2 });
    });

    it('usernames propagates a refused user read', async () => {
      const h = harness();
      await expect(h.brokenPort().usernames([INVITER])).rejects.toMatchObject(
        h.brokenErrorMatch ?? { code: 2 },
      );
    });

    it('countAwaitingPhone propagates a refused count', async () => {
      const h = harness();
      await expect(
        h.brokenPort().countAwaitingPhone(FROM, END),
      ).rejects.toMatchObject(h.brokenErrorMatch ?? { code: 2 });
    });
  });
}
