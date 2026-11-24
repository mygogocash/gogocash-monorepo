import { Types } from 'mongoose';

import { expectExactPortRow } from 'src/test-support/mongo-port-contract';

import {
  WITHDRAWAL_DETAIL_FIELDS,
  type WithdrawalDetailPort,
} from './withdrawal-detail.port';

/**
 * The contract every `WithdrawalDetailPort` adapter keeps (#6402 Part 6). The
 * in-memory models run it in CI (`withdrawal-detail.port.contract.fake.spec.ts`);
 * a real replica set runs it with `npm run test:mongo`
 * (`withdrawal-detail.port.contract.mongo.spec.ts`), which also pins the
 * collection name. Data is synthetic.
 *
 * Each filter clause has a decoy that differs from a wanted row in that
 * clause alone: the withdrawal's id, the companion's parent and its void
 * stamp (null and missing each have their own row). Every read pins the exact
 * keys of its rows, and every method rejects on a store that is down.
 */
type Row = Record<string, unknown>;

export interface WithdrawalDetailContractHarness {
  /** A port over the store the suite empties before each test. */
  port(): WithdrawalDetailPort;
  /** Empties the store. */
  reset(): Promise<void>;
  /** Writes withdrawals exactly as given, outside the port. */
  store(...rows: Row[]): Promise<void>;
  /** A port whose every read fails, as a database that is down. */
  brokenPort(): WithdrawalDetailPort;
}

const WITHDRAWAL = 1;
const MEMBER = 2;

/** A fixed 24-hex id: `640206`, the kind, then the row number. */
const hexOf = (kind: number, n: number): string =>
  `640206${kind.toString(16).padStart(2, '0')}${n.toString(16).padStart(16, '0')}`;
const idOf = (kind: number, n: number) => new Types.ObjectId(hexOf(kind, n));
/** Noon in Bangkok on day `d` of November 2026. */
const day = (d: number) =>
  new Date(`2026-11-${String(d).padStart(2, '0')}T05:00:00.000Z`);

/** A parent withdrawal of member 1 in Thailand, made on day `n`. */
const withdrawal = (n: number, over: Row = {}): Row => ({
  _id: idOf(WITHDRAWAL, n),
  user_id: idOf(MEMBER, 1),
  status: 'pending',
  market: 'TH',
  method: 'bank_transfer',
  currency: 'THB',
  amount_total: 100 + n,
  amount_net: 97 + n,
  createdAt: day(n),
  updatedAt: day(n),
  parent_withdraw_id: null,
  // Never asked for.
  account_number: 'synthetic-account',
  ...over,
});

/** A companion of the parent withdrawal `parent`, live unless `over` says not. */
const companion = (n: number, parent: number, over: Row = {}): Row =>
  withdrawal(n, {
    parent_withdraw_id: idOf(WITHDRAWAL, parent),
    amount_total: 40 + n,
    mycashback_voided_at: null,
    ...over,
  });

/** A stored row without its `undefined` fields: "no such field" stores none. */
const clean = (row: Row): Row =>
  Object.fromEntries(
    Object.entries(row).filter(([, value]) => value !== undefined),
  );

export function describeWithdrawalDetailPortContract(
  name: string,
  harness: () => WithdrawalDetailContractHarness,
): void {
  describe(`WithdrawalDetailPort contract: ${name}`, () => {
    let h: WithdrawalDetailContractHarness;
    beforeEach(async () => {
      h = harness();
      await h.reset();
    });

    const store = (...rows: Row[]) => h.store(...rows.map(clean));

    describe('findWithdrawal', () => {
      it('finds the withdrawal with the id, and not another one', async () => {
        await store(withdrawal(1), withdrawal(2));
        const row = await h.port().findWithdrawal(hexOf(WITHDRAWAL, 1));
        expect(row).toMatchObject({
          _id: hexOf(WITHDRAWAL, 1),
          amount_total: 101,
        });
        await expect(
          h.port().findWithdrawal(hexOf(WITHDRAWAL, 2)),
        ).resolves.toMatchObject({
          _id: hexOf(WITHDRAWAL, 2),
          amount_total: 102,
        });
      });

      it('finds the withdrawal by its id typed in capitals, and answers the id in lower case', async () => {
        await store(withdrawal(1, { _id: idOf(WITHDRAWAL, 0xabc) }));
        const row = await h
          .port()
          .findWithdrawal(hexOf(WITHDRAWAL, 0xabc).toUpperCase());
        expect(row?._id).toBe(hexOf(WITHDRAWAL, 0xabc));
      });

      it('answers null for an id no withdrawal has', async () => {
        await store(withdrawal(1));
        await expect(
          h.port().findWithdrawal(hexOf(WITHDRAWAL, 9)),
        ).resolves.toBeNull();
      });

      it('does not find a withdrawal whose own id is stored as text', async () => {
        await store(withdrawal(3, { _id: hexOf(WITHDRAWAL, 3) }));
        await expect(
          h.port().findWithdrawal(hexOf(WITHDRAWAL, 3)),
        ).resolves.toBeNull();
      });

      it('answers every field the detail reads, the ids as text, and nothing else', async () => {
        const full = withdrawal(5, {
          id: idOf(WITHDRAWAL, 5),
          user_id: idOf(MEMBER, 5),
          parent_withdraw_id: null,
          status: 'rejected',
          market: 'VN',
          method: 'promptpay',
          currency: 'VND',
          amount_total: 1500.759,
          amount_net: 1485.129,
          createdAt: day(5),
          created_at: day(4),
          updatedAt: day(6),
          updated_at: day(7),
          flagged: false,
          rejection_code: 'payout_details_expired',
          withdraw_mode: 'manual',
          payout_correction_fields: ['account_number', 'bank_name'],
          payout_correction_expires_at: day(8),
          // Never asked for: the payout details and the other ids.
          account_name: 'Synthetic Payee',
          bank_name: 'Synthetic Bank',
          phone: '+66000000001',
          email: 'payee@example.invalid',
          national_id: '0000000000001',
          address: 'Synthetic Street 1',
          slip_url: 'https://example.invalid/slip.png',
          mycashback_id: [idOf(MEMBER, 6)],
          coupon_id: idOf(MEMBER, 7),
          mycashback_voided_at: null,
        });
        await store(full);
        const row = await h.port().findWithdrawal(hexOf(WITHDRAWAL, 5));
        expectExactPortRow(row, WITHDRAWAL_DETAIL_FIELDS);
        expect(row).toStrictEqual({
          _id: hexOf(WITHDRAWAL, 5),
          id: hexOf(WITHDRAWAL, 5),
          user_id: hexOf(MEMBER, 5),
          parent_withdraw_id: null,
          market: 'VN',
          status: 'rejected',
          method: 'promptpay',
          currency: 'VND',
          amount_total: 1500.759,
          amount_net: 1485.129,
          createdAt: day(5),
          created_at: day(4),
          updatedAt: day(6),
          updated_at: day(7),
          flagged: false,
          rejection_code: 'payout_details_expired',
          withdraw_mode: 'manual',
          payout_correction_fields: ['account_number', 'bank_name'],
          payout_correction_expires_at: day(8),
        });
      });

      it('leaves out a field the stored row lacks, fills in no default, and keeps a null one', async () => {
        await store({
          _id: idOf(WITHDRAWAL, 6),
          user_id: idOf(MEMBER, 1),
          createdAt: day(6),
          updatedAt: day(6),
          market: null,
        });
        const row = await h.port().findWithdrawal(hexOf(WITHDRAWAL, 6));
        expectExactPortRow(row, [
          '_id',
          'user_id',
          'createdAt',
          'updatedAt',
          'market',
        ]);
        expect(row).toStrictEqual({
          _id: hexOf(WITHDRAWAL, 6),
          user_id: hexOf(MEMBER, 1),
          createdAt: day(6),
          updatedAt: day(6),
          market: null,
        });
      });

      it('keeps an id stored as text as that text, and turns an ObjectId inside an id field into text', async () => {
        await store(
          withdrawal(7, {
            user_id: { _id: idOf(MEMBER, 7), username: 'Synthetic Member' },
            parent_withdraw_id: 'synthetic-text-parent',
            id: [idOf(WITHDRAWAL, 7), 'synthetic-text-id'],
          }),
        );
        const row = await h.port().findWithdrawal(hexOf(WITHDRAWAL, 7));
        expect(row).toMatchObject({
          user_id: { _id: hexOf(MEMBER, 7), username: 'Synthetic Member' },
          parent_withdraw_id: 'synthetic-text-parent',
          id: [hexOf(WITHDRAWAL, 7), 'synthetic-text-id'],
        });
        expectExactPortRow(row, [
          ...Object.keys(withdrawal(7)).filter(
            (key) => key !== 'account_number',
          ),
          'id',
        ]);
      });

      it('rejects on a store that is down, never answers null', async () => {
        await expect(
          h.brokenPort().findWithdrawal(hexOf(WITHDRAWAL, 1)),
        ).rejects.toBeInstanceOf(Error);
      });
    });

    describe('findLiveCompanion', () => {
      it('finds the live companion of the parent: its amount and nothing else', async () => {
        await store(
          withdrawal(10),
          companion(11, 10, { amount_total: 50.509 }),
        );
        const row = await h.port().findLiveCompanion(hexOf(WITHDRAWAL, 10));
        expectExactPortRow(row, ['amount_total']);
        expect(row).toStrictEqual({ amount_total: 50.509 });
      });

      it('finds a companion whose void stamp is missing', async () => {
        await store(
          withdrawal(10),
          companion(12, 10, {
            amount_total: 12,
            mycashback_voided_at: undefined,
          }),
        );
        await expect(
          h.port().findLiveCompanion(hexOf(WITHDRAWAL, 10)),
        ).resolves.toStrictEqual({ amount_total: 12 });
      });

      it('does not find a live companion of another parent', async () => {
        await store(withdrawal(10), withdrawal(20), companion(13, 20));
        await expect(
          h.port().findLiveCompanion(hexOf(WITHDRAWAL, 10)),
        ).resolves.toBeNull();
      });

      it('does not find a companion of the parent whose void stamp is set', async () => {
        await store(
          withdrawal(10),
          companion(14, 10, { mycashback_voided_at: day(3) }),
        );
        await expect(
          h.port().findLiveCompanion(hexOf(WITHDRAWAL, 10)),
        ).resolves.toBeNull();
      });

      it('picks the live companion of the parent, not a voided one or a companion of another parent', async () => {
        await store(
          withdrawal(10),
          withdrawal(20),
          companion(15, 10, { amount_total: 15, mycashback_voided_at: day(3) }),
          companion(16, 20, { amount_total: 16 }),
          companion(17, 10, { amount_total: 17 }),
        );
        await expect(
          h.port().findLiveCompanion(hexOf(WITHDRAWAL, 10)),
        ).resolves.toStrictEqual({ amount_total: 17 });
      });

      it('does not find a companion whose parent id is stored as text', async () => {
        await store(
          withdrawal(10),
          companion(18, 10, { parent_withdraw_id: hexOf(WITHDRAWAL, 10) }),
        );
        await expect(
          h.port().findLiveCompanion(hexOf(WITHDRAWAL, 10)),
        ).resolves.toBeNull();
      });

      it('answers an empty row for a live companion with no amount', async () => {
        await store(
          withdrawal(10),
          companion(19, 10, { amount_total: undefined }),
        );
        await expect(
          h.port().findLiveCompanion(hexOf(WITHDRAWAL, 10)),
        ).resolves.toStrictEqual({});
      });

      it('answers null for a parent with no companion', async () => {
        await store(withdrawal(10));
        await expect(
          h.port().findLiveCompanion(hexOf(WITHDRAWAL, 10)),
        ).resolves.toBeNull();
      });

      it('rejects on a store that is down, never answers null', async () => {
        await expect(
          h.brokenPort().findLiveCompanion(hexOf(WITHDRAWAL, 10)),
        ).rejects.toBeInstanceOf(Error);
      });
    });
  });
}
