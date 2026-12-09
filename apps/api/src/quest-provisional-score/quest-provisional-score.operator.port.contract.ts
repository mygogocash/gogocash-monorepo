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
  quests: 'quests',
  states: 'quest_conversion_score_states',
  events: 'quest_conversion_score_events',
} as const;

export type EvidenceCollection = keyof typeof OPERATOR_EVIDENCE_COLLECTIONS;
type MoneyEvidenceCollection = Exclude<
  EvidenceCollection,
  'offers' | 'projections' | 'quests' | 'states' | 'events'
>;
/** The two collections a legacy canary seed writes. */
export type SeedCollection = 'states' | 'events';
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
  /**
   * Run `write` in one transaction of the store, then commit it or abort it.
   * When `write` throws, the transaction is aborted and the error rethrown.
   */
  transaction(
    write: (tx: TransactionToken) => Promise<void>,
    end: 'commit' | 'abort',
  ): Promise<void>;
  /** Every committed row of a seed collection, as stored. */
  stored(collection: SeedCollection): Promise<Row[]>;
  /** The store refused a write on that collection's unique key. */
  isDuplicate(error: unknown, collection: SeedCollection): boolean;
  /** The schema refused the row before any write. */
  isRefusedRow(error: unknown): boolean;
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
const questRow = {
  _id: quest,
  status: 'active',
  start_date: at,
  end_date: new Date('2026-08-01T00:00:00Z'),
  reward_model: 'rank',
  rewards: [{ rank: 1, point: '100' }],
  tasks: [{ key: 'fixture-task', target: 2 }],
  task_v2_state_frozen_at: null,
  legacy_payout_config_checksum: 'fixture-checksum',
  provisional_scoring: {
    window_start_at: '2026-07-01T00:00:00.000Z',
    window_end_exclusive_at: '2026-08-01T00:00:00.000Z',
  },
  unlisted_field: 7,
};
const windowStart = new Date('2026-07-01T00:00:00Z');
const windowEnd = new Date('2026-08-01T00:00:00Z');
const conversionWindow = { start: windowStart, endExclusive: windowEnd };

function windowConversion(value: number, conversionAt: unknown, extra = {}) {
  return {
    _id: id(value),
    conversion_id: value,
    conversion_status: 'pending',
    datetime_conversion: conversionAt,
    ...extra,
  };
}

function scoreState(value: number, extra: Row = {}): Row {
  return {
    _id: id(value),
    quest_id: quest,
    projection_version: version,
    conversion_id: id(500 + value),
    user_id: user,
    score_active: true,
    source_payload_hash: `fixture-source-${value}`,
    frozen_score: value,
    ...extra,
  };
}

const observedAt = new Date('2026-07-03T04:05:06Z');

/** A legacy canary seed in the shape `buildQuestScoreLegacyCanarySeed` gives. */
export function canarySeed(eventKey: string, conversionId: Types.ObjectId) {
  const shared = {
    quest_id: quest,
    conversion_id: conversionId,
    canonical_provider_identity: 'involve:fixture-conversion',
    user_id: user,
    projection_version: version,
    status: 'pending',
    classification: 'eligible',
    reason: 'operator_canary_legacy_seed',
    frozen_score: 44,
    epoch: 1,
    fx_currency: 'THB',
    fx_rate_to_thb: 1,
    fx_source: 'legacy_purchase_point',
    fx_as_of: at,
    source_payload_hash: 'fixture-seed-source',
    score_input_hash: 'fixture-seed-input',
    score_conversion_at: at,
  };
  return {
    event: {
      event_key: eventKey,
      ...shared,
      delta: 44,
      observed_at: observedAt,
      event_kind: 'operator_canary_seed',
    } as Row,
    state: {
      ...shared,
      score_active: true,
      merchant_id: 142,
      last_observed_at: observedAt,
    } as Row,
  };
}

/** A row as `create` stores it: a new id, both timestamps at one instant, version key 0. */
function expectCreated(row: Row, fields: Row): void {
  expect(row).toStrictEqual({
    ...fields,
    _id: expect.any(Types.ObjectId),
    createdAt: expect.any(Date),
    updatedAt: expect.any(Date),
    __v: 0,
  });
  expect((row.updatedAt as Date).getTime()).toBe(
    (row.createdAt as Date).getTime(),
  );
}

const byId = (rows: Row[]) =>
  [...rows].sort((left, right) =>
    String(left._id).localeCompare(String(right._id)),
  );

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

    it('reads one quest as stored, by its ObjectId or the text of it', async () => {
      const decoy = { _id: id(60), status: 'ended', rewards: [] };
      const later = { _id: id(62), status: 'draft' };
      await store.seed({ quests: [decoy, questRow, later] });

      const port = store.port();
      const byId = await port.readQuest(quest);
      expectPlainRow(byId);
      expect(byId).toStrictEqual(questRow);
      expect(await port.readQuest(quest.toHexString())).toStrictEqual(questRow);
      expect(await port.readQuest(id(61))).toBeNull();
      await expect(port.readQuest('not-an-object-id')).rejects.toThrow();
    });

    it('reads window conversions by stored date with the scored fields, by time then id', async () => {
      const sameInstant = new Date('2026-07-10T00:00:00Z');
      const scoredFields = {
        provider_conversion_id: 'fixture-provider-73',
        provider_account: 'fixture-account',
        source: 'involve',
        network_account: 'fixture-network',
        user_id: user,
        currency: 'THB',
        sale_amount: '100.50',
        payout: 2.5,
        merchant_id: 142,
        flagged: false,
        flag_reason: null,
        quest_synthetic_reward: false,
        lifecycle_transition_version: 3,
        updatedAt: at,
      };
      const full = windowConversion(73, sameInstant, scoredFields);
      const tied = windowConversion(72, sameInstant);
      const atStart = windowConversion(74, windowStart);
      const later = windowConversion(69, new Date('2026-07-20T00:00:00Z'));
      await store.seed({
        conversions: [
          windowConversion(70, windowEnd),
          { ...full, add_point: true, legacy_point_amount: 3 },
          later,
          windowConversion(71, new Date('2026-06-30T23:59:59.999Z')),
          tied,
          windowConversion(75, '2026-07-15T00:00:00.000Z'),
          atStart,
          { _id: id(76), conversion_id: 76 },
        ],
      });

      const rows = await store.port().readWindowConversions(conversionWindow);
      expectPlainRow(rows);
      expect(rows).toStrictEqual([atStart, tied, full, later]);
    });

    it('returns a stored date array that holds an in-window date as the raw array, for the runtime to quarantine', async () => {
      const inside = new Date('2026-07-10T00:00:00Z');
      const legacy = windowConversion(78, [inside]);
      await store.seed({
        conversions: [
          windowConversion(79, [
            new Date('2026-06-01T00:00:00Z'),
            new Date('2026-06-30T00:00:00Z'),
          ]),
          windowConversion(81, [windowEnd, new Date('2026-08-05T00:00:00Z')]),
          legacy,
          windowConversion(80, new Date('2026-06-01T00:00:00Z')),
        ],
      });

      const rows = await store.port().readWindowConversions(conversionWindow);
      expectPlainRow(rows);
      expect(rows).toStrictEqual([legacy]);
    });

    it('returns a stored date array whose elements meet the start and the end separately', async () => {
      const straddle = windowConversion(82, [
        new Date('2026-06-15T00:00:00Z'),
        new Date('2026-08-15T00:00:00Z'),
      ]);
      await store.seed({
        conversions: [
          straddle,
          windowConversion(83, new Date('2026-06-01T00:00:00Z')),
        ],
      });

      const rows = await store.port().readWindowConversions(conversionWindow);
      expectPlainRow(rows);
      expect(rows).toStrictEqual([straddle]);
    });

    it('sorts a returned date array by its least element, then by id, among dates and other arrays', async () => {
      const dateAt = (day: string) => new Date(`2026-07-${day}T00:00:00Z`);
      const straddle = windowConversion(87, [
        new Date('2026-08-15T00:00:00Z'),
        new Date('2026-06-15T00:00:00Z'),
      ]);
      const sameLeast = windowConversion(88, [dateAt('05'), dateAt('28')]);
      const sameLeastShorter = windowConversion(89, [dateAt('05')]);
      const lateArray = windowConversion(85, [dateAt('20')]);
      const scalarTied = windowConversion(84, dateAt('05'));
      const lastScalar = windowConversion(86, dateAt('25'));
      await store.seed({
        conversions: [
          lastScalar,
          sameLeastShorter,
          lateArray,
          straddle,
          scalarTied,
          sameLeast,
        ],
      });

      const rows = await store.port().readWindowConversions(conversionWindow);
      expectPlainRow(rows);
      expect(rows).toStrictEqual([
        straddle,
        scalarTied,
        sameLeast,
        sameLeastShorter,
        lateArray,
        lastScalar,
      ]);
    });

    it('reads an uncommitted quest and window conversion in the caller transaction and leaves the abort to the caller', async () => {
      const port = store.port();
      const inWindow = windowConversion(77, new Date('2026-07-05T00:00:00Z'));
      await store.withAbortedSeed(
        { quests: [questRow], conversions: [inWindow] },
        async (tx) => {
          expect(await port.readQuest(quest, tx)).toStrictEqual(questRow);
          expect(
            await port.readWindowConversions(conversionWindow, tx),
          ).toStrictEqual([inWindow]);
        },
      );

      expect(await port.readQuest(quest)).toBeNull();
      expect(await port.readWindowConversions(conversionWindow)).toEqual([]);
    });

    it('reads the source hash of every state of the quest at its version, as stored', async () => {
      const hashed = scoreState(110);
      const unhashed = scoreState(111);
      delete unhashed.source_payload_hash;
      const numeric = scoreState(112, { source_payload_hash: 7 });
      await store.seed({
        states: [
          scoreState(113, { quest_id: id(21) }),
          numeric,
          scoreState(114, { projection_version: version + 1 }),
          hashed,
          unhashed,
        ],
      });

      const rows = await store
        .port()
        .readScoreStateSourceHashes(quest, version);
      expectPlainRow(rows);
      expect(byId(rows)).toStrictEqual(
        [hashed, unhashed, numeric].map((row) => {
          const picked: Row = {
            _id: row._id,
            conversion_id: row.conversion_id,
          };
          if ('source_payload_hash' in row)
            picked.source_payload_hash = row.source_payload_hash;
          return picked;
        }),
      );
    });

    it('reads the activity of the listed conversions only, as stored', async () => {
      const active = scoreState(120);
      const textFlag = scoreState(121, { score_active: 'true' });
      const inactive = scoreState(122, { score_active: false });
      await store.seed({
        states: [
          inactive,
          scoreState(123, {
            quest_id: id(21),
            conversion_id: active.conversion_id,
          }),
          textFlag,
          scoreState(124, {
            projection_version: version + 1,
            conversion_id: active.conversion_id,
          }),
          active,
        ],
      });

      const port = store.port();
      const rows = await port.readScoreStateActivity(quest, version, [
        textFlag.conversion_id as Types.ObjectId,
        id(599),
        active.conversion_id as Types.ObjectId,
      ]);
      expectPlainRow(rows);
      expect(byId(rows)).toStrictEqual(
        [active, textFlag].map((row) => ({
          _id: row._id,
          conversion_id: row.conversion_id,
          score_active: row.score_active,
        })),
      );
      expect(await port.readScoreStateActivity(quest, version, [])).toEqual([]);
    });

    it('inserts the event then the state of a legacy canary seed with the schema casts and timestamps', async () => {
      const seed = canarySeed('fixture-event-1', conversion);
      const port = store.port();
      await store.transaction(
        (tx) =>
          port.insertLegacyCanarySeed(
            {
              event: {
                ...seed.event,
                user_id: user.toHexString(),
                unlisted_field: 'dropped',
              },
              state: {
                ...seed.state,
                user_id: user.toHexString(),
                unlisted_field: 'dropped',
              },
            },
            tx,
          ),
        'commit',
      );

      const events = await store.stored('events');
      const states = await store.stored('states');
      expect(events).toHaveLength(1);
      expect(states).toHaveLength(1);
      expectCreated(events[0], seed.event);
      expectCreated(states[0], seed.state);
    });

    it('lands the seed in the caller transaction and leaves the abort to the caller', async () => {
      const seed = canarySeed('fixture-event-2', conversion);
      const port = store.port();
      await store.transaction(async (tx) => {
        await port.insertLegacyCanarySeed(seed, tx);
        expect(
          await port.readScoreStateSourceHashes(quest, version, tx),
        ).toStrictEqual([
          {
            _id: expect.any(Types.ObjectId),
            conversion_id: conversion,
            source_payload_hash: 'fixture-seed-source',
          },
        ]);
        expect(
          await port.readScoreStateActivity(quest, version, [conversion], tx),
        ).toStrictEqual([
          {
            _id: expect.any(Types.ObjectId),
            conversion_id: conversion,
            score_active: true,
          },
        ]);
      }, 'abort');

      expect(await store.stored('events')).toEqual([]);
      expect(await store.stored('states')).toEqual([]);
      expect(await port.readScoreStateSourceHashes(quest, version)).toEqual([]);
      expect(
        await port.readScoreStateActivity(quest, version, [conversion]),
      ).toEqual([]);
    });

    it('refuses the same seed a second time and keeps one event and one state', async () => {
      const seed = canarySeed('fixture-event-3', conversion);
      const port = store.port();
      await store.transaction(
        (tx) => port.insertLegacyCanarySeed(seed, tx),
        'commit',
      );
      const [event] = await store.stored('events');
      const [state] = await store.stored('states');

      let refusal: unknown;
      await store
        .transaction((tx) => port.insertLegacyCanarySeed(seed, tx), 'commit')
        .catch((error: unknown) => {
          refusal = error;
        });
      expect(store.isDuplicate(refusal, 'events')).toBe(true);
      expect(await store.stored('events')).toStrictEqual([event]);
      expect(await store.stored('states')).toStrictEqual([state]);
    });

    it('refuses a seed whose conversion already has a state and rolls its event back', async () => {
      const existing = scoreState(130, { conversion_id: conversion });
      await store.seed({ states: [existing] });
      const port = store.port();

      let refusal: unknown;
      await store
        .transaction(
          (tx) =>
            port.insertLegacyCanarySeed(
              canarySeed('fixture-event-4', conversion),
              tx,
            ),
          'commit',
        )
        .catch((error: unknown) => {
          refusal = error;
        });
      expect(store.isDuplicate(refusal, 'states')).toBe(true);
      expect(await store.stored('events')).toEqual([]);
      expect(await store.stored('states')).toStrictEqual([existing]);
    });

    it('writes the event before the state, so a taken event key is the refusal', async () => {
      const port = store.port();
      const first = canarySeed('fixture-event-5', conversion);
      await store.transaction(
        (tx) => port.insertLegacyCanarySeed(first, tx),
        'commit',
      );

      let refusal: unknown;
      await store
        .transaction(
          (tx) =>
            port.insertLegacyCanarySeed(
              canarySeed('fixture-event-5', conversion),
              tx,
            ),
          'commit',
        )
        .catch((error: unknown) => {
          refusal = error;
        });
      expect(store.isDuplicate(refusal, 'events')).toBe(true);
      expect(store.isDuplicate(refusal, 'states')).toBe(false);
    });

    it.each([
      ['an event without its required fx date', 'event', 'fx_as_of', undefined],
      ['a state with a negative frozen score', 'state', 'frozen_score', -1],
    ] as const)(
      'refuses %s and writes neither row',
      async (_name, row, field, value) => {
        const seed = canarySeed('fixture-event-6', conversion);
        const refused = { ...seed[row] };
        if (value === undefined) delete refused[field];
        else refused[field] = value;
        const port = store.port();

        let refusal: unknown;
        await store
          .transaction(
            (tx) =>
              port.insertLegacyCanarySeed({ ...seed, [row]: refused }, tx),
            'commit',
          )
          .catch((error: unknown) => {
            refusal = error;
          });
        expect(store.isRefusedRow(refusal)).toBe(true);
        expect(await store.stored('events')).toEqual([]);
        expect(await store.stored('states')).toEqual([]);
      },
    );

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
      quest: (port: QuestProvisionalScoreOperatorPort) => port.readQuest(quest),
      conversions: (port: QuestProvisionalScoreOperatorPort) =>
        port.readWindowConversions(conversionWindow),
      'state hashes': (port: QuestProvisionalScoreOperatorPort) =>
        port.readScoreStateSourceHashes(quest, version),
      'state activity': (port: QuestProvisionalScoreOperatorPort) =>
        port.readScoreStateActivity(quest, version, [conversion]),
    };

    it.each(Object.entries(failingReads))(
      'propagates the %s evidence read failure',
      async (_name, read) => {
        await expect(
          read(store.brokenPort()).catch(store.isStoreFailure),
        ).resolves.toBe(true);
      },
    );

    it('propagates the canary seed write failure', async () => {
      const broken = store.brokenPort();
      await expect(
        store
          .transaction(
            (tx) =>
              broken.insertLegacyCanarySeed(
                canarySeed('fixture-event-7', conversion),
                tx,
              ),
            'commit',
          )
          .catch(store.isStoreFailure),
      ).resolves.toBe(true);
      expect(await store.stored('events')).toEqual([]);
    });
  });
}
