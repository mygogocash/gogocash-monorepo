import { Types } from 'mongoose';
import type { TransactionToken } from 'src/data-access/transaction.port';
import { expectPlainRow } from 'src/test-support/mongo-port-contract';

import type {
  QuestProvisionalScoreOperatorPort,
  QuestScoreMoneyBoundarySnapshot,
} from './quest-provisional-score.operator.port';

export const OPERATOR_EVIDENCE_COLLECTIONS = {
  users: 'users',
  conversions: 'conversions',
  points: 'points',
  withdraws: 'withdraws',
  usermycashbacks: 'usermycashbacks',
  offers: 'offers',
  projections: 'quest_user_score_projections',
} as const;

export type EvidenceCollection = keyof typeof OPERATOR_EVIDENCE_COLLECTIONS;
type MoneyEvidenceCollection = Exclude<
  EvidenceCollection,
  'offers' | 'projections'
>;
type Row = Record<string, unknown>;
type Fixtures = Partial<Record<EvidenceCollection, Row[]>>;

export interface OperatorEvidenceHarness {
  port(): QuestProvisionalScoreOperatorPort;
  reset(): Promise<void>;
  seed(fixtures: Fixtures): Promise<void>;
  withAbortedSeed(
    fixtures: Fixtures,
    read: (tx: TransactionToken) => Promise<void>,
  ): Promise<void>;
  withFailedMoneyRead(
    collection: MoneyEvidenceCollection,
    read: (expectedError: string | RegExp) => Promise<void>,
  ): Promise<void>;
  brokenPort(): QuestProvisionalScoreOperatorPort;
  isStoreFailure(error: unknown): boolean;
}

const id = (value: number) =>
  new Types.ObjectId(value.toString(16).padStart(24, '0'));

const quest = id(1);
const user = id(2);
const otherUser = id(3);
const cash = id(4);
const otherCash = id(5);
const conversion = id(6);
const otherConversion = id(7);
const at = new Date('2026-07-02T03:04:05Z');
const version = 2;

const userRow = {
  _id: user,
  wallet_frozen: false,
  wallet_frozen_at: null,
  withdraw_lock_seq: 9,
  mycashback_linked_ids: [cash, otherCash, cash],
};
const conversionRow = {
  _id: conversion,
  user_id: user,
  conversion_id: 15,
  conversion_status: 'approved',
  currency: 'THB',
  sale_amount: '12.50',
  payout: 2.5,
  add_point: true,
  legacy_point_amount: 3,
  legacy_point_reconciliation_status: 'credited',
  legacy_point_payout_key: 'fixture-payout',
  legacy_point_reversal_key: null,
  updatedAt: at,
};
const pointRow = {
  _id: id(8),
  user_id: user,
  conversion_id: conversion,
  point: 3,
  type: 'add',
  action: 'purchase',
  idempotency_key: 'fixture-point',
  createdAt: at,
  updatedAt: at,
};
const withdrawal = {
  _id: id(9),
  user_id: user,
  amount_total: 12.25,
  amount_net: '12.00',
  status: 'paid',
  currency: 'THB',
  conversion_id: conversion,
  mycashback_id: cash,
  mycashback_voided_at: null,
  updatedAt: at,
};
const cashback = { _id: cash, balance: '20.50', binded: true, updatedAt: at };
const fallbackOffer = { _id: id(10), merchant_id: '142', extra_point: 2 };

function rankedRow(member: Types.ObjectId, score: number) {
  return {
    _id: id(200 + score + Number.parseInt(member.toHexString().slice(-2), 16)),
    quest_id: quest,
    projection_version: version,
    user_id: member,
    conversion_points: score,
    merchant_bonus_points: 0,
    threshold_bonus_points: 0,
    referral_points: 0,
    social_points: 0,
    score,
    source_high_water: 'fixture-watermark',
  };
}

function expectBoundary(
  actual: QuestScoreMoneyBoundarySnapshot,
  expected: QuestScoreMoneyBoundarySnapshot,
): void {
  for (const rows of Object.values(actual)) expectPlainRow(rows);
  expect(actual).toStrictEqual(expected);
}

export function describeOperatorEvidenceContract(
  name: string,
  harness: () => OperatorEvidenceHarness,
): void {
  describe(`quest score operator evidence port (${name})`, () => {
    let store: OperatorEvidenceHarness;
    beforeEach(async () => {
      store = harness();
      await store.reset();
    });

    it('projects raw money fields, sorts by id and excludes unrelated rows', async () => {
      const otherUserRow = {
        _id: otherUser,
        wallet_frozen: true,
        mycashback_linked_ids: 'legacy-non-array',
      };
      const secondConversion = { _id: otherConversion, user_id: otherUser };
      const secondPoint = { _id: id(108), user_id: otherUser };
      const secondWithdrawal = { _id: id(109), user_id: otherUser };
      const secondCashback = { _id: otherCash, balance: 0 };
      await store.seed({
        users: [otherUserRow, { ...userRow, ignored: true }, { _id: id(99) }],
        conversions: [
          secondConversion,
          { ...conversionRow, ignored: true },
          { _id: id(101), user_id: user },
        ],
        points: [secondPoint, { ...pointRow, ignored: true }, { _id: id(102) }],
        withdraws: [
          secondWithdrawal,
          { ...withdrawal, ignored: true },
          { _id: id(103), user_id: id(99) },
        ],
        usermycashbacks: [
          secondCashback,
          { ...cashback, ignored: true },
          { _id: id(104) },
        ],
      });

      expectBoundary(
        await store
          .port()
          .readMoneyBoundary([otherConversion, conversion], [otherUser, user]),
        {
          users: [userRow, otherUserRow],
          conversions: [conversionRow, secondConversion],
          points: [pointRow, secondPoint],
          withdrawals: [withdrawal, secondWithdrawal],
          cashbacks: [cashback, secondCashback],
        },
      );
    });

    it('matches no money rows for empty ID lists', async () => {
      const emptyLinks = { _id: otherUser, mycashback_linked_ids: [] };
      const missingLinks = { _id: id(32) };
      await store.seed({
        users: [userRow, emptyLinks, missingLinks],
        conversions: [conversionRow],
        points: [pointRow],
        withdraws: [withdrawal],
        usermycashbacks: [cashback],
      });

      const port = store.port();
      expectBoundary(await port.readMoneyBoundary([], []), {
        users: [],
        conversions: [],
        points: [],
        withdrawals: [],
        cashbacks: [],
      });
      expectBoundary(await port.readMoneyBoundary([], [user]), {
        users: [userRow],
        conversions: [],
        points: [pointRow],
        withdrawals: [withdrawal],
        cashbacks: [cashback],
      });
      for (const member of [emptyLinks, missingLinks]) {
        expectBoundary(await port.readMoneyBoundary([], [member._id]), {
          users: [member],
          conversions: [],
          points: [],
          withdrawals: [],
          cashbacks: [],
        });
      }
    });

    it('selects fallback offers at the numeric threshold with absent and explicit flags', async () => {
      const liveOffer = {
        _id: id(11),
        merchant_id: 143,
        extra_point: 1.01,
        disabled: false,
        status: 'approved',
      };
      await store.seed({
        offers: [
          { ...fallbackOffer, updatedAt: at },
          liveOffer,
          { _id: id(12), extra_point: 1 },
          { _id: id(13), extra_point: '2' },
          { _id: id(14), extra_point: 2, disabled: true },
          { _id: id(15), extra_point: 2, status: 'pending_review' },
          { _id: id(16), extra_point: 2, status: 'rejected' },
          { _id: id(17) },
        ],
      });
      const rows = await store.port().readFallbackOffers();
      expectPlainRow(rows);
      expect(rows).toHaveLength(2);
      expect(rows).toEqual(expect.arrayContaining([fallbackOffer, liveOffer]));
      for (const row of rows) expect(row).not.toHaveProperty('updatedAt');
    });

    it('joins existing members and scopes and sorts the positive board', async () => {
      const higherUser = id(18);
      const nonPositiveUser = id(19);
      const first = rankedRow(higherUser, 25);
      const second = rankedRow(user, 12);
      const third = rankedRow(otherUser, 12);
      await store.seed({
        users: [otherUser, higherUser, user, nonPositiveUser].map((_id) => ({
          _id,
        })),
        projections: [
          third,
          second,
          first,
          rankedRow(id(20), 100),
          rankedRow(nonPositiveUser, 0),
          { ...rankedRow(user, 99), quest_id: id(21) },
          { ...rankedRow(otherUser, 99), projection_version: version + 1 },
        ],
      });
      const rows = await store.port().readRankedProjections(quest, version);
      expectPlainRow(rows);
      expect(rows).toStrictEqual([first, second, third]);
    });

    it('sees uncommitted evidence in every read and leaves the caller free to abort', async () => {
      const port = store.port();
      const ranked = rankedRow(user, 12);
      await store.withAbortedSeed(
        {
          users: [userRow],
          conversions: [conversionRow],
          points: [pointRow],
          withdraws: [withdrawal],
          usermycashbacks: [cashback],
          offers: [fallbackOffer],
          projections: [ranked],
        },
        async (tx) => {
          expectBoundary(
            await port.readMoneyBoundary([conversion], [user], tx),
            {
              users: [userRow],
              conversions: [conversionRow],
              points: [pointRow],
              withdrawals: [withdrawal],
              cashbacks: [cashback],
            },
          );
          expect(await port.readFallbackOffers(tx)).toStrictEqual([
            fallbackOffer,
          ]);
          expect(
            await port.readRankedProjections(quest, version, tx),
          ).toStrictEqual([ranked]);
        },
      );

      expectBoundary(await port.readMoneyBoundary([conversion], [user]), {
        users: [],
        conversions: [],
        points: [],
        withdrawals: [],
        cashbacks: [],
      });
      expect(await port.readFallbackOffers()).toEqual([]);
      expect(await port.readRankedProjections(quest, version)).toEqual([]);
    });

    it('links the cashbacks of every listed member, from arrays only', async () => {
      const unlisted = id(30);
      const legacyUser = id(31);
      const unlistedCashback = { _id: id(40), balance: 1 };
      const otherCashback = { _id: id(41), balance: 3 };
      const legacyCashback = { _id: id(42), balance: 2 };
      await store.seed({
        users: [
          { _id: unlisted, mycashback_linked_ids: [unlistedCashback._id] },
          { _id: otherUser, mycashback_linked_ids: [otherCashback._id] },
          { _id: user, mycashback_linked_ids: [cash] },
          { _id: legacyUser, mycashback_linked_ids: legacyCashback._id },
        ],
        usermycashbacks: [
          unlistedCashback,
          legacyCashback,
          otherCashback,
          cashback,
        ],
      });

      const snapshot = await store
        .port()
        .readMoneyBoundary([], [legacyUser, otherUser, user]);
      expectPlainRow(snapshot.cashbacks);
      expect(snapshot.cashbacks).toStrictEqual([cashback, otherCashback]);
    });

    const moneyCollections: MoneyEvidenceCollection[] = [
      'users',
      'conversions',
      'points',
      'withdraws',
      'usermycashbacks',
    ];

    it.each(moneyCollections)(
      'propagates an isolated %s money read failure',
      async (collection) => {
        await store.seed({
          users: [userRow],
          conversions: [conversionRow],
          points: [pointRow],
          withdraws: [withdrawal],
          usermycashbacks: [cashback],
        });

        await store.withFailedMoneyRead(collection, async (expectedError) => {
          await expect(
            store.port().readMoneyBoundary([conversion], [user]),
          ).rejects.toThrow(expectedError);
        });
      },
    );

    const failingReads = {
      money: (port: QuestProvisionalScoreOperatorPort) =>
        port.readMoneyBoundary([conversion], [user]),
      offers: (port: QuestProvisionalScoreOperatorPort) =>
        port.readFallbackOffers(),
      board: (port: QuestProvisionalScoreOperatorPort) =>
        port.readRankedProjections(quest, version),
    };

    it.each(Object.entries(failingReads))(
      'propagates the %s evidence read failure',
      async (_name, read) => {
        await expect(
          read(store.brokenPort()).catch(store.isStoreFailure),
        ).resolves.toBe(true);
      },
    );
  });
}
