import { Types } from 'mongoose';

import { expectPlainRow } from 'src/test-support/mongo-port-contract';
import {
  LEGACY_PURCHASE_RECONCILIATION_VERSION,
  type LegacyPurchasePort,
  type PurchaseReversalClaim,
} from './legacy-purchase.port';

/**
 * The contract every `LegacyPurchasePort` adapter keeps (#6403 Parts 15a and
 * 15b). It pins what the legacy purchase writer and its reversal rely on: the
 * member read's fields and stored types, each fenced write's conditions (one
 * case per condition, each changing nothing), the hold's earliest time, the
 * completion's bonus fields, the reversal claim's status taken exactly as
 * given, and that a store failure rejects instead of answering.
 *
 * Every write case stores a neighbour first that matches every condition but
 * the `_id`, so a write that loses its `_id` lands on the neighbour.
 */
export interface LegacyPurchaseContractHarness {
  /** A port over the stores the suite empties before each test. */
  port(): LegacyPurchasePort;
  /** A port whose database fails every read and refuses every write. */
  brokenPort(): LegacyPurchasePort;
  /** Empties both stores. */
  reset(): Promise<void>;
  /** Stores these purchase rows exactly as given (no casts), outside the port. */
  storePurchases(...rows: Row[]): Promise<void>;
  /** Stores these member rows exactly as given (no casts), outside the port. */
  storeMembers(...rows: Row[]): Promise<void>;
  /** Every stored purchase row exactly as stored, read outside the port, by `_id`. */
  storedPurchases(): Promise<Row[]>;
}

type Row = Record<string, unknown>;

const NEIGHBOUR_ID = new Types.ObjectId('6550f1500000000000000001');
const TARGET_ID = new Types.ObjectId('6550f1500000000000000002');
const ABSENT_ID = new Types.ObjectId('6550f1500000000000000003');
const MEMBER_ID = new Types.ObjectId('6550f1510000000000000001');
const NEIGHBOUR_MEMBER_ID = new Types.ObjectId('6550f1510000000000000002');
const ABSENT_MEMBER_ID = new Types.ObjectId('6550f1510000000000000003');

const PAYOUT_KEY = 'legacy:purchase:conversion:involve:th:contract-p15a';
const OTHER_PAYOUT_KEY = 'legacy:purchase:conversion:involve:th:contract-other';
const STORED_AT = new Date('2026-11-20T10:00:00.000Z');
const EARLY = new Date('2026-11-25T00:00:00.000Z');
const HELD_AT = new Date('2026-11-28T00:00:00.000Z');
const LATE = new Date('2026-11-30T00:00:00.000Z');
const COMPLETED_AT = new Date('2026-12-02T03:00:00.000Z');
const NEXT_ATTEMPT_AT = new Date('2026-12-02T03:15:00.000Z');
const REVERSED_AT = new Date('2026-12-04T08:00:00.000Z');
const LATER_REVERSED_AT = new Date('2026-12-04T09:00:00.000Z');
const REVERSAL_KEY =
  'legacy:purchase:reversal:conversion:involve:th:contract-p15a';

/** A ready, unpaid, unfrozen purchase under `PAYOUT_KEY`. */
function purchase(overrides: Row = {}): Row {
  const row: Row = {
    _id: TARGET_ID,
    conversion_id: 6403150,
    source: 'involve',
    provider_account: 'th',
    provider_conversion_id: 'contract-p15a',
    user_id: MEMBER_ID,
    conversion_status: 'approved',
    currency: 'THB',
    sale_amount: 250,
    payout: 20,
    legacy_point_reconciliation_status: 'ready',
    legacy_point_reconciliation_version: LEGACY_PURCHASE_RECONCILIATION_VERSION,
    legacy_point_payout_key: PAYOUT_KEY,
    createdAt: STORED_AT,
    updatedAt: STORED_AT,
  };
  for (const [key, value] of Object.entries(overrides)) {
    if (value === undefined) delete row[key];
    else row[key] = value;
  }
  return row;
}

/**
 * `purchase(overrides)` under another `_id` and conversion id: every other
 * condition a write names accepts it. Store it before the target.
 */
function neighbour(overrides: Row = {}): Row {
  return purchase({
    ...overrides,
    _id: NEIGHBOUR_ID,
    conversion_id: 6403149,
    provider_conversion_id: 'contract-p15a-neighbour',
  });
}

/** A frozen purchase, as the completion fence reads it. */
const FROZEN = { legacy_point_amount: 250 };

/** A completed, credited purchase the network has since rejected. */
const CREDITED: Row = {
  ...FROZEN,
  conversion_status: 'rejected',
  add_point: true,
  legacy_point_reconciliation_status: 'completed',
  legacy_point_completed_at: COMPLETED_AT,
};

/** The reversal claim of the target, as the reversal sends it for `CREDITED`. */
function reversal(
  overrides: Partial<PurchaseReversalClaim> = {},
): PurchaseReversalClaim {
  return {
    id: TARGET_ID,
    payoutKey: PAYOUT_KEY,
    conversionStatus: 'rejected',
    amount: 250,
    reversalKey: REVERSAL_KEY,
    reversedAt: REVERSED_AT,
    ...overrides,
  };
}

/** Fields the completion and the dispatch plan may write. */
function dispatchFields(row: Row | undefined): Row {
  return Object.fromEntries(
    Object.entries(row ?? {}).filter(([key]) =>
      key.startsWith('referral_bonus_dispatch_'),
    ),
  );
}

export function describeLegacyPurchasePortContract(
  name: string,
  harness: () => LegacyPurchaseContractHarness,
): void {
  describe(`${name}: LegacyPurchasePort contract`, () => {
    let h: LegacyPurchaseContractHarness;
    let port: LegacyPurchasePort;

    beforeEach(async () => {
      h = harness();
      await h.reset();
      port = h.port();
    });

    async function target(): Promise<Row | undefined> {
      return (await h.storedPurchases()).find(
        (row) => String(row._id) === String(TARGET_ID),
      );
    }

    async function expectStoredUnchanged(rows: Row[]): Promise<void> {
      expect(await h.storedPurchases()).toEqual(rows);
    }

    describe('memberCreditState', () => {
      it('answers the member credit-state fields and _id only, as stored, and not a neighbour', async () => {
        await h.storeMembers(
          {
            _id: NEIGHBOUR_MEMBER_ID,
            email: 'neighbour@example.test',
            wallet_frozen: false,
            disabled: false,
          },
          {
            _id: MEMBER_ID,
            email: 'member@example.test',
            name: 'Contract member',
            wallet_frozen: true,
            anonymized_at: EARLY,
            // Stored as text: a read that casts would answer a Date.
            deletion_scheduled_for: '2026-12-31',
            // Stored as text: a read that casts would refuse or change it.
            disabled: 'yes',
          },
        );

        const member = await port.memberCreditState(MEMBER_ID.toHexString());

        expectPlainRow(member);
        expect(Object.keys(member!).sort()).toEqual([
          '_id',
          'anonymized_at',
          'deletion_scheduled_for',
          'disabled',
          'wallet_frozen',
        ]);
        expect(member).toEqual({
          _id: MEMBER_ID,
          wallet_frozen: true,
          anonymized_at: EARLY,
          deletion_scheduled_for: '2026-12-31',
          disabled: 'yes',
        });
      });

      it('answers only _id for a member that stores none of the fields, with no defaults', async () => {
        await h.storeMembers({
          _id: MEMBER_ID,
          email: 'member@example.test',
        });

        const member = await port.memberCreditState(MEMBER_ID.toHexString());

        expectPlainRow(member);
        expect(Object.keys(member!)).toEqual(['_id']);
        expect(member).toEqual({ _id: MEMBER_ID });
      });

      it('answers null for an id no member has', async () => {
        await h.storeMembers({ _id: NEIGHBOUR_MEMBER_ID, disabled: true });

        await expect(
          port.memberCreditState(ABSENT_MEMBER_ID.toHexString()),
        ).resolves.toBeNull();
      });

      it('rejects when the database fails', async () => {
        await expect(
          h.brokenPort().memberCreditState(MEMBER_ID.toHexString()),
        ).rejects.toThrow();
      });
    });

    describe('recordPurchaseHold', () => {
      it('stamps the hold time and reason on an unpaid ready purchase under its payout key, and not on a neighbour', async () => {
        const decoy = neighbour();
        await h.storePurchases(decoy, purchase());

        await expect(
          port.recordPurchaseHold({
            id: TARGET_ID,
            payoutKey: PAYOUT_KEY,
            reason: 'frozen',
            heldAt: HELD_AT,
          }),
        ).resolves.toBeUndefined();

        const [storedDecoy, stored] = await h.storedPurchases();
        expect(storedDecoy).toEqual(decoy);
        expect(stored).toMatchObject({
          purchase_points_held_at: HELD_AT,
          purchase_points_hold_reason: 'frozen',
          legacy_point_reconciliation_status: 'ready',
        });
        expect(stored.add_point).toBeUndefined();
      });

      it('treats add_point false as unpaid', async () => {
        await h.storePurchases(purchase({ add_point: false }));

        await port.recordPurchaseHold({
          id: TARGET_ID,
          payoutKey: PAYOUT_KEY,
          reason: 'closed',
          heldAt: HELD_AT,
        });

        expect(await target()).toMatchObject({
          add_point: false,
          purchase_points_held_at: HELD_AT,
          purchase_points_hold_reason: 'closed',
        });
      });

      it('keeps an earlier stored hold time and writes the new reason', async () => {
        await h.storePurchases(
          purchase({
            purchase_points_held_at: EARLY,
            purchase_points_hold_reason: 'closed',
          }),
        );

        await port.recordPurchaseHold({
          id: TARGET_ID,
          payoutKey: PAYOUT_KEY,
          reason: 'disabled',
          heldAt: HELD_AT,
        });

        expect(await target()).toMatchObject({
          purchase_points_held_at: EARLY,
          purchase_points_hold_reason: 'disabled',
        });
      });

      it('replaces a later stored hold time with the earlier one given', async () => {
        await h.storePurchases(
          purchase({
            purchase_points_held_at: LATE,
            purchase_points_hold_reason: 'frozen',
          }),
        );

        await port.recordPurchaseHold({
          id: TARGET_ID,
          payoutKey: PAYOUT_KEY,
          reason: 'frozen',
          heldAt: HELD_AT,
        });

        expect(await target()).toMatchObject({
          purchase_points_held_at: HELD_AT,
          purchase_points_hold_reason: 'frozen',
        });
      });

      it.each<[string, Row]>([
        ['an already paid purchase', { add_point: true }],
        [
          'a purchase no longer ready',
          { legacy_point_reconciliation_status: 'completed' },
        ],
        [
          'a purchase under another payout key',
          { legacy_point_payout_key: OTHER_PAYOUT_KEY },
        ],
      ])('writes nothing on %s', async (_case, change) => {
        const rows = [neighbour(change), purchase(change)];
        await h.storePurchases(...rows);

        await expect(
          port.recordPurchaseHold({
            id: TARGET_ID,
            payoutKey: PAYOUT_KEY,
            reason: 'frozen',
            heldAt: HELD_AT,
          }),
        ).resolves.toBeUndefined();

        await expectStoredUnchanged(rows);
      });

      it('writes nothing, and creates no row, for an id no purchase has', async () => {
        const rows = [neighbour()];
        await h.storePurchases(...rows);

        await port.recordPurchaseHold({
          id: ABSENT_ID,
          payoutKey: PAYOUT_KEY,
          reason: 'frozen',
          heldAt: HELD_AT,
        });

        await expectStoredUnchanged(rows);
      });

      it('rejects when the database refuses the write', async () => {
        await expect(
          h.brokenPort().recordPurchaseHold({
            id: TARGET_ID,
            payoutKey: PAYOUT_KEY,
            reason: 'frozen',
            heldAt: HELD_AT,
          }),
        ).rejects.toThrow();
      });
    });

    describe('freezePurchaseAmount', () => {
      it('freezes the amount of a ready purchase with no amount, answers frozen, and leaves a neighbour alone', async () => {
        const decoy = neighbour();
        await h.storePurchases(decoy, purchase());

        await expect(
          port.freezePurchaseAmount({
            id: TARGET_ID,
            payoutKey: PAYOUT_KEY,
            amount: 250,
          }),
        ).resolves.toBe('frozen');

        const [storedDecoy, stored] = await h.storedPurchases();
        expect(storedDecoy).toEqual(decoy);
        expect(stored.legacy_point_amount).toBe(250);
        expect(stored.legacy_point_reconciliation_status).toBe('ready');
      });

      it.each<[string, Row]>([
        ['a purchase a rival already froze', { legacy_point_amount: 300 }],
        [
          'a purchase whose stored amount is null',
          { legacy_point_amount: null },
        ],
        [
          'a purchase no longer ready',
          { legacy_point_reconciliation_status: 'completed' },
        ],
        [
          'a purchase at another reconciliation version',
          { legacy_point_reconciliation_version: 2 },
        ],
        [
          'a purchase under another payout key',
          { legacy_point_payout_key: OTHER_PAYOUT_KEY },
        ],
      ])('answers lost and writes nothing for %s', async (_case, change) => {
        const rows = [neighbour(change), purchase(change)];
        await h.storePurchases(...rows);

        await expect(
          port.freezePurchaseAmount({
            id: TARGET_ID,
            payoutKey: PAYOUT_KEY,
            amount: 250,
          }),
        ).resolves.toBe('lost');

        await expectStoredUnchanged(rows);
      });

      it('answers lost, and creates no row, for an id no purchase has', async () => {
        const rows = [neighbour()];
        await h.storePurchases(...rows);

        await expect(
          port.freezePurchaseAmount({
            id: ABSENT_ID,
            payoutKey: PAYOUT_KEY,
            amount: 250,
          }),
        ).resolves.toBe('lost');

        await expectStoredUnchanged(rows);
      });

      it('rejects when the database refuses the write', async () => {
        await expect(
          h.brokenPort().freezePurchaseAmount({
            id: TARGET_ID,
            payoutKey: PAYOUT_KEY,
            amount: 250,
          }),
        ).rejects.toThrow();
      });
    });

    describe('purchaseRow', () => {
      it('answers the purchase with that _id with every field as stored, and not a neighbour', async () => {
        const stored = purchase({
          ...FROZEN,
          // Stored as text, and missing schema defaults: a cast read differs.
          sale_amount: '250',
          source: undefined,
          legacy_note: 'not in the schema',
        });
        await h.storePurchases(neighbour({ legacy_point_amount: 999 }), stored);

        const row = await port.purchaseRow(TARGET_ID);

        expectPlainRow(row);
        expect(row).toEqual(stored);
        expect(Object.keys(row!)).toEqual(Object.keys(stored));
      });

      it('answers null for an id no purchase has', async () => {
        await h.storePurchases(neighbour());

        await expect(port.purchaseRow(ABSENT_ID)).resolves.toBeNull();
      });

      it('rejects when the database fails', async () => {
        await expect(h.brokenPort().purchaseRow(TARGET_ID)).rejects.toThrow();
      });
    });

    describe('completePurchase', () => {
      it('completes a ready frozen purchase with no bonus field when no bonus is owed, and leaves a neighbour alone', async () => {
        const decoy = neighbour(FROZEN);
        await h.storePurchases(decoy, purchase(FROZEN));

        await expect(
          port.completePurchase({
            id: TARGET_ID,
            payoutKey: PAYOUT_KEY,
            amount: 250,
            completedAt: COMPLETED_AT,
            referralBonus: null,
          }),
        ).resolves.toBe('completed');

        const [storedDecoy, stored] = await h.storedPurchases();
        expect(storedDecoy).toEqual(decoy);
        expect(stored).toMatchObject({
          add_point: true,
          legacy_point_reconciliation_status: 'completed',
          legacy_point_completed_at: COMPLETED_AT,
          legacy_point_amount: 250,
          legacy_point_payout_key: PAYOUT_KEY,
        });
        expect(dispatchFields(stored)).toEqual({});
      });

      it('marks an owed bonus pending with no attempt spent, and no rate when none was pinned', async () => {
        await h.storePurchases(purchase(FROZEN));

        await port.completePurchase({
          id: TARGET_ID,
          payoutKey: PAYOUT_KEY,
          amount: 250,
          completedAt: COMPLETED_AT,
          referralBonus: {},
        });

        const stored = await target();
        expect(stored).toMatchObject({
          add_point: true,
          legacy_point_reconciliation_status: 'completed',
        });
        expect(dispatchFields(stored)).toEqual({
          referral_bonus_dispatch_status: 'pending',
          referral_bonus_dispatch_attempts: 0,
        });
      });

      it('records the pinned rate with an owed bonus', async () => {
        await h.storePurchases(purchase(FROZEN));

        await port.completePurchase({
          id: TARGET_ID,
          payoutKey: PAYOUT_KEY,
          amount: 250,
          completedAt: COMPLETED_AT,
          referralBonus: { pinnedPercent: 15 },
        });

        expect(dispatchFields(await target())).toEqual({
          referral_bonus_dispatch_status: 'pending',
          referral_bonus_dispatch_attempts: 0,
          referral_bonus_dispatch_percent: 15,
        });
      });

      it.each<[string, Row]>([
        [
          'a purchase no longer ready',
          { ...FROZEN, legacy_point_reconciliation_status: 'completed' },
        ],
        [
          'a purchase at another reconciliation version',
          { ...FROZEN, legacy_point_reconciliation_version: 2 },
        ],
        [
          'a purchase under another payout key',
          { ...FROZEN, legacy_point_payout_key: OTHER_PAYOUT_KEY },
        ],
        ['a purchase frozen at another amount', { legacy_point_amount: 300 }],
        [
          'a purchase whose amount is stored as text',
          { legacy_point_amount: '250' },
        ],
        ['a purchase with no frozen amount', {}],
      ])('answers lost and writes nothing for %s', async (_case, change) => {
        const rows = [neighbour({ ...FROZEN, ...change }), purchase(change)];
        await h.storePurchases(...rows);

        await expect(
          port.completePurchase({
            id: TARGET_ID,
            payoutKey: PAYOUT_KEY,
            amount: 250,
            completedAt: COMPLETED_AT,
            referralBonus: { pinnedPercent: 15 },
          }),
        ).resolves.toBe('lost');

        await expectStoredUnchanged(rows);
      });

      it('answers lost, and creates no row, for an id no purchase has', async () => {
        const rows = [neighbour(FROZEN)];
        await h.storePurchases(...rows);

        await expect(
          port.completePurchase({
            id: ABSENT_ID,
            payoutKey: PAYOUT_KEY,
            amount: 250,
            completedAt: COMPLETED_AT,
            referralBonus: null,
          }),
        ).resolves.toBe('lost');

        await expectStoredUnchanged(rows);
      });

      it('rejects when the database refuses the write', async () => {
        await expect(
          h.brokenPort().completePurchase({
            id: TARGET_ID,
            payoutKey: PAYOUT_KEY,
            amount: 250,
            completedAt: COMPLETED_AT,
            referralBonus: null,
          }),
        ).rejects.toThrow();
      });
    });

    describe('races and replays', () => {
      it('two freezes at once: exactly one answers frozen, and its amount is the one stored', async () => {
        await h.storePurchases(purchase());

        const answers = await Promise.all([
          port.freezePurchaseAmount({
            id: TARGET_ID,
            payoutKey: PAYOUT_KEY,
            amount: 250,
          }),
          port.freezePurchaseAmount({
            id: TARGET_ID,
            payoutKey: PAYOUT_KEY,
            amount: 300,
          }),
        ]);

        expect([...answers].sort()).toEqual(['frozen', 'lost']);
        expect((await target())?.legacy_point_amount).toBe(
          answers[0] === 'frozen' ? 250 : 300,
        );
      });

      it('a replayed freeze answers lost and keeps the first amount', async () => {
        await h.storePurchases(purchase());
        await port.freezePurchaseAmount({
          id: TARGET_ID,
          payoutKey: PAYOUT_KEY,
          amount: 250,
        });
        const first = await h.storedPurchases();

        await expect(
          port.freezePurchaseAmount({
            id: TARGET_ID,
            payoutKey: PAYOUT_KEY,
            amount: 300,
          }),
        ).resolves.toBe('lost');

        await expectStoredUnchanged(first);
      });

      it('two completions at once: exactly one answers completed', async () => {
        await h.storePurchases(purchase(FROZEN));
        const completion = {
          id: TARGET_ID,
          payoutKey: PAYOUT_KEY,
          amount: 250,
          completedAt: COMPLETED_AT,
          referralBonus: {},
        };

        const answers = await Promise.all([
          port.completePurchase(completion),
          port.completePurchase(completion),
        ]);

        expect([...answers].sort()).toEqual(['completed', 'lost']);
        expect(await target()).toMatchObject({
          add_point: true,
          legacy_point_reconciliation_status: 'completed',
          referral_bonus_dispatch_attempts: 0,
        });
      });

      it('a replayed completion answers lost and changes nothing', async () => {
        await h.storePurchases(purchase(FROZEN));
        const completion = {
          id: TARGET_ID,
          payoutKey: PAYOUT_KEY,
          amount: 250,
          completedAt: COMPLETED_AT,
          referralBonus: { pinnedPercent: 15 },
        };
        await port.completePurchase(completion);
        const first = await h.storedPurchases();

        await expect(
          port.completePurchase({ ...completion, completedAt: LATE }),
        ).resolves.toBe('lost');

        await expectStoredUnchanged(first);
      });

      it('a replayed hold keeps the first hold time', async () => {
        await h.storePurchases(purchase());
        await port.recordPurchaseHold({
          id: TARGET_ID,
          payoutKey: PAYOUT_KEY,
          reason: 'frozen',
          heldAt: HELD_AT,
        });

        await port.recordPurchaseHold({
          id: TARGET_ID,
          payoutKey: PAYOUT_KEY,
          reason: 'frozen',
          heldAt: LATE,
        });

        expect(await target()).toMatchObject({
          purchase_points_held_at: HELD_AT,
          purchase_points_hold_reason: 'frozen',
        });
      });
    });

    describe('recordReferralBonusDispatch', () => {
      const completed = {
        ...FROZEN,
        add_point: true,
        legacy_point_reconciliation_status: 'completed',
        legacy_point_completed_at: COMPLETED_AT,
        referral_bonus_dispatch_status: 'pending',
        referral_bonus_dispatch_attempts: 2,
      };

      it("writes a failure plan's fields and raises its counter on that purchase only", async () => {
        const decoy = neighbour(completed);
        await h.storePurchases(decoy, purchase(completed));

        await expect(
          port.recordReferralBonusDispatch(TARGET_ID, {
            $set: {
              referral_bonus_dispatch_status: 'failed',
              referral_bonus_dispatch_last_error: 'TypeError',
              referral_bonus_dispatch_next_attempt_at: NEXT_ATTEMPT_AT,
            },
            $inc: { referral_bonus_dispatch_attempts: 1 },
          }),
        ).resolves.toBeUndefined();

        const [storedDecoy, stored] = await h.storedPurchases();
        expect(storedDecoy).toEqual(decoy);
        expect(dispatchFields(stored)).toEqual({
          referral_bonus_dispatch_status: 'failed',
          referral_bonus_dispatch_attempts: 3,
          referral_bonus_dispatch_last_error: 'TypeError',
          referral_bonus_dispatch_next_attempt_at: NEXT_ATTEMPT_AT,
        });
      });

      it('counts a missing counter from 0', async () => {
        await h.storePurchases(
          purchase({
            ...completed,
            referral_bonus_dispatch_attempts: undefined,
          }),
        );

        await port.recordReferralBonusDispatch(TARGET_ID, {
          $set: { referral_bonus_dispatch_status: 'exhausted' },
          $inc: { referral_bonus_dispatch_attempts: 1 },
        });

        expect(dispatchFields(await target())).toEqual({
          referral_bonus_dispatch_status: 'exhausted',
          referral_bonus_dispatch_attempts: 1,
        });
      });

      it("writes a settle plan's fields and touches no counter", async () => {
        await h.storePurchases(purchase(completed));

        await port.recordReferralBonusDispatch(TARGET_ID, {
          $set: {
            referral_bonus_dispatch_status: 'settled',
            referral_bonus_dispatch_outcome: 'paid',
            referral_bonus_dispatch_settled_at: COMPLETED_AT,
          },
        });

        expect(dispatchFields(await target())).toEqual({
          referral_bonus_dispatch_status: 'settled',
          referral_bonus_dispatch_attempts: 2,
          referral_bonus_dispatch_outcome: 'paid',
          referral_bonus_dispatch_settled_at: COMPLETED_AT,
        });
      });

      it('writes nothing, and creates no row, for an id no purchase has', async () => {
        const rows = [neighbour(completed)];
        await h.storePurchases(...rows);

        await port.recordReferralBonusDispatch(ABSENT_ID, {
          $set: { referral_bonus_dispatch_status: 'settled' },
          $inc: { referral_bonus_dispatch_attempts: 1 },
        });

        await expectStoredUnchanged(rows);
      });

      it('rejects when the database refuses the write', async () => {
        await expect(
          h.brokenPort().recordReferralBonusDispatch(TARGET_ID, {
            $set: { referral_bonus_dispatch_status: 'settled' },
          }),
        ).rejects.toThrow();
      });
    });

    describe('claimReversal', () => {
      it('quarantines a completed credited purchase with the reversal key and time, answers claimed, and leaves a neighbour alone', async () => {
        const decoy = neighbour(CREDITED);
        const before = purchase(CREDITED);
        await h.storePurchases(decoy, before);

        await expect(port.claimReversal(reversal())).resolves.toBe('claimed');

        const [storedDecoy, stored] = await h.storedPurchases();
        expect(storedDecoy).toEqual(decoy);
        expect(stored).toEqual({
          ...before,
          legacy_point_reconciliation_status: 'quarantined',
          legacy_point_reversal_key: REVERSAL_KEY,
          legacy_point_reversed_at: REVERSED_AT,
          updatedAt: expect.any(Date),
        });
      });

      it('matches the status exactly as given, padding and case kept', async () => {
        await h.storePurchases(
          purchase({ ...CREDITED, conversion_status: ' Rejected ' }),
        );

        await expect(
          port.claimReversal(reversal({ conversionStatus: ' Rejected ' })),
        ).resolves.toBe('claimed');

        expect(await target()).toMatchObject({
          conversion_status: ' Rejected ',
          legacy_point_reconciliation_status: 'quarantined',
          legacy_point_reversal_key: REVERSAL_KEY,
        });
      });

      it.each<[string, Row]>([
        [
          'a purchase another hold already quarantined',
          { legacy_point_reconciliation_status: 'quarantined' },
        ],
        ['a purchase whose credit was cleared', { add_point: false }],
        ['a purchase with no credit flag', { add_point: undefined }],
        [
          'a purchase whose status the network flipped back',
          { conversion_status: 'approved' },
        ],
        [
          'a purchase whose status is spelled otherwise',
          { conversion_status: ' rejected ' },
        ],
        ['a purchase frozen at another amount', { legacy_point_amount: 300 }],
        [
          'a purchase whose amount is stored as text',
          { legacy_point_amount: '250' },
        ],
        [
          'a purchase under another payout key',
          { legacy_point_payout_key: OTHER_PAYOUT_KEY },
        ],
      ])('answers lost and writes nothing for %s', async (_case, change) => {
        const rows = [
          neighbour({ ...CREDITED, ...change }),
          purchase({ ...CREDITED, ...change }),
        ];
        await h.storePurchases(...rows);

        await expect(port.claimReversal(reversal())).resolves.toBe('lost');

        await expectStoredUnchanged(rows);
      });

      it('answers lost, and creates no row, for an id no purchase has', async () => {
        const rows = [
          neighbour({ ...CREDITED, conversion_status: 'approved' }),
        ];
        await h.storePurchases(...rows);

        await expect(
          port.claimReversal(reversal({ id: ABSENT_ID })),
        ).resolves.toBe('lost');

        await expectStoredUnchanged(rows);
      });

      it('rejects when the database refuses the write', async () => {
        await expect(
          h.brokenPort().claimReversal(reversal()),
        ).rejects.toThrow();
      });

      it('two claims at once: exactly one answers claimed, and its time is the one stored', async () => {
        await h.storePurchases(purchase(CREDITED));

        const answers = await Promise.all([
          port.claimReversal(reversal()),
          port.claimReversal(reversal({ reversedAt: LATER_REVERSED_AT })),
        ]);

        expect([...answers].sort()).toEqual(['claimed', 'lost']);
        expect(await target()).toMatchObject({
          legacy_point_reconciliation_status: 'quarantined',
          legacy_point_reversal_key: REVERSAL_KEY,
          legacy_point_reversed_at:
            answers[0] === 'claimed' ? REVERSED_AT : LATER_REVERSED_AT,
        });
      });

      it('a replayed claim answers lost and keeps the first claim', async () => {
        await h.storePurchases(purchase(CREDITED));
        await port.claimReversal(reversal());
        const first = await h.storedPurchases();

        await expect(
          port.claimReversal(reversal({ reversedAt: LATER_REVERSED_AT })),
        ).resolves.toBe('lost');

        await expectStoredUnchanged(first);
      });
    });
  });
}
