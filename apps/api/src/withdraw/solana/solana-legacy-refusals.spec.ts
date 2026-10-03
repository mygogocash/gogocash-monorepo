import { ConflictException } from '@nestjs/common';
import { Types } from 'mongoose';

import { AdminService } from 'src/admin/admin.service';

import { WithdrawService } from '../withdraw.service';

/**
 * #2988 — contract v0 §7.9: every legacy status-writing path refuses a
 * `method: 'solana_usdc'` row explicitly, with a 409, before any write. A
 * Solana row settles only through a finalized onchain receipt (§8.3); a hand
 * approval or mark-paid would move the ledger without one.
 */

const WITHDRAW_ID = new Types.ObjectId().toHexString();
const USER_ID = new Types.ObjectId().toHexString();
const ACTOR = { id: 'admin-1', label: 'ops@gogocash.co' };

/** A pending Solana row as the submit writes it (§6.7). */
function solanaRow(overrides: Record<string, unknown> = {}) {
  return {
    _id: new Types.ObjectId(WITHDRAW_ID),
    user_id: new Types.ObjectId(USER_ID),
    method: 'solana_usdc',
    withdraw_mode: 'solana_claim',
    status: 'pending',
    currency: 'THB',
    address: '',
    tx_hash: '',
    amount_total: 100,
    amount_net: 90,
    solana_claim_state: 'reserved',
    ...overrides,
  };
}

function withdrawServiceFor(row: unknown) {
  const withdrawModel = {
    findById: jest.fn().mockResolvedValue(row),
    findOne: jest.fn(),
    findOneAndUpdate: jest.fn(),
    updateOne: jest.fn(),
    updateMany: jest.fn(),
  };
  const userModel = {
    findById: jest.fn().mockReturnValue({
      lean: jest.fn().mockResolvedValue({ market: 'TH' }),
    }),
    findOneAndUpdate: jest.fn(),
  };
  const connection = { startSession: jest.fn() };
  const service = Object.assign(Object.create(WithdrawService.prototype), {
    withdrawModel,
    userModel,
    connection,
  }) as WithdrawService;
  return { service, withdrawModel, userModel, connection };
}

describe('Solana legacy refusals (contract v0 §7.9)', () => {
  describe('WithdrawService.approveWithdrawRequest', () => {
    it.each([
      ['method solana_usdc', solanaRow()],
      ['withdraw_mode solana_claim alone', solanaRow({ method: 'other' })],
      [
        'a Solana row that carries an EVM-looking hash',
        solanaRow({ tx_hash: `0x${'b'.repeat(64)}` }),
      ],
    ])(
      'given %s > then 409 before any evidence check, lock or write',
      async (_label, row) => {
        const { service, withdrawModel, connection } = withdrawServiceFor(row);
        const evidence = jest.spyOn(service, 'assertAutoPayoutEvidence');

        const refusal = service.approveWithdrawRequest(WITHDRAW_ID, ACTOR);

        await expect(refusal).rejects.toBeInstanceOf(ConflictException);
        await expect(refusal).rejects.toMatchObject({ status: 409 });
        expect(evidence).not.toHaveBeenCalled();
        expect(connection.startSession).not.toHaveBeenCalled();
        expect(withdrawModel.findOneAndUpdate).not.toHaveBeenCalled();
        expect(withdrawModel.updateOne).not.toHaveBeenCalled();
        expect(withdrawModel.updateMany).not.toHaveBeenCalled();
      },
    );

    it('given an already "approved" Solana row > then still 409, never an idempotent success', async () => {
      const { service } = withdrawServiceFor(solanaRow({ status: 'approved' }));

      await expect(
        service.approveWithdrawRequest(WITHDRAW_ID, ACTOR),
      ).rejects.toMatchObject({ status: 409 });
    });
  });

  describe('WithdrawService.markWithdrawPaid', () => {
    const dto = {
      tx_hash: `0x${'b'.repeat(64)}`,
      acknowledged_chain: 'CELO' as const,
      acknowledged_currency: 'USDT' as const,
      acknowledged_amount: 90,
      acknowledged_recipient: `0x${'a'.repeat(40)}`,
    };

    it.each([
      ['method solana_usdc', solanaRow()],
      ['withdraw_mode solana_claim alone', solanaRow({ method: 'other' })],
      [
        'a Solana row relabelled manual',
        solanaRow({ withdraw_mode: 'manual' }),
      ],
    ])(
      'given %s > then 409 before any evidence check, lock or write',
      async (_label, row) => {
        const { service, withdrawModel, connection } = withdrawServiceFor(row);
        const evidence = jest.spyOn(service, 'assertManualPayoutEvidence');

        const refusal = service.markWithdrawPaid(WITHDRAW_ID, dto, ACTOR);

        await expect(refusal).rejects.toBeInstanceOf(ConflictException);
        await expect(refusal).rejects.toMatchObject({ status: 409 });
        expect(evidence).not.toHaveBeenCalled();
        expect(connection.startSession).not.toHaveBeenCalled();
        expect(withdrawModel.findOneAndUpdate).not.toHaveBeenCalled();
      },
    );

    it('given a Solana row already "paid" with the same hash > then 409, never the idempotent replay', async () => {
      const { service } = withdrawServiceFor(
        solanaRow({ status: 'paid', tx_hash: dto.tx_hash }),
      );

      await expect(
        service.markWithdrawPaid(WITHDRAW_ID, dto, ACTOR),
      ).rejects.toMatchObject({ status: 409 });
    });
  });

  // Regression only: updateRequestWithdraw already refuses every method but
  // bank_transfer (§7.9). This pins that a Solana row stays refused.
  describe('AdminService.updateRequestWithdraw', () => {
    function chain(value: unknown) {
      const query = {
        exec: jest.fn().mockResolvedValue(value),
        lean: jest.fn(),
        session: jest.fn(),
      };
      query.lean.mockReturnValue(query);
      query.session.mockReturnValue(query);
      return query;
    }

    function adminServiceFor(row: unknown) {
      const withdrawModel = {
        findById: jest.fn().mockReturnValue(chain(row)),
        findOneAndUpdate: jest.fn(),
        updateMany: jest.fn(),
      };
      const userModel = {
        findById: jest.fn().mockReturnValue(chain({ market: 'TH' })),
        findOneAndUpdate: jest.fn(),
      };
      const service = Object.assign(Object.create(AdminService.prototype), {
        withdrawModel,
        userModel,
        connection: {
          startSession: async () => ({
            withTransaction: async (body: () => Promise<void>) => body(),
            endSession: async () => undefined,
          }),
        },
      }) as AdminService;
      return { service, withdrawModel, userModel };
    }

    it.each([
      ['approved' as const, {}],
      ['paid' as const, {}],
      [
        'rejected' as const,
        { rejection_reason: 'Not eligible for this payout.' },
      ],
    ])(
      'given a Solana row and status %s > then 409 and no write',
      async (status, extra) => {
        const { service, withdrawModel, userModel } =
          adminServiceFor(solanaRow());

        await expect(
          service.updateRequestWithdraw(
            { id: WITHDRAW_ID, status, ...extra },
            undefined as never,
            ACTOR,
          ),
        ).rejects.toMatchObject({ status: 409 });
        expect(withdrawModel.findOneAndUpdate).not.toHaveBeenCalled();
        expect(withdrawModel.updateMany).not.toHaveBeenCalled();
        expect(userModel.findOneAndUpdate).not.toHaveBeenCalled();
      },
    );
  });
});
