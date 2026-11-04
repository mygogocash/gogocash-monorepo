import { Test, TestingModule } from '@nestjs/testing';
import { getModelToken, getConnectionToken } from '@nestjs/mongoose';
import { NotFoundException } from '@nestjs/common';
import { WalletsService } from './wallets.service';
import { User } from 'src/user/schemas/user.schema';
import { Conversion } from 'src/withdraw/schemas/conversion.schema';
import { Withdraw } from 'src/withdraw/schemas/withdraw.schema';
import { WalletAdjustment } from './schemas/wallet-adjustment.schema';
import { AdminActivityService } from '../activity/admin-activity.service';
import { WithdrawService } from 'src/withdraw/withdraw.service';
import { Types } from 'mongoose';

describe('WalletsService', () => {
  let service: WalletsService;
  let userModel: any;
  let conversionModel: any;
  let withdrawModel: any;
  let walletAdjustmentModel: any;
  let adminActivity: any;
  let withdrawService: any;
  let connection: any;

  beforeEach(async () => {
    userModel = {
      find: jest.fn().mockReturnThis(),
      findById: jest.fn().mockReturnThis(),
      findByIdAndUpdate: jest.fn().mockReturnThis(),
      findOneAndUpdate: jest.fn().mockReturnThis(),
      select: jest.fn().mockReturnThis(),
      sort: jest.fn().mockReturnThis(),
      skip: jest.fn().mockReturnThis(),
      limit: jest.fn().mockReturnThis(),
      lean: jest.fn().mockReturnThis(),
      exec: jest.fn().mockResolvedValue(null),
      countDocuments: jest.fn().mockReturnThis(),
    };

    conversionModel = {
      find: jest.fn().mockReturnThis(),
      sort: jest.fn().mockReturnThis(),
      limit: jest.fn().mockReturnThis(),
      lean: jest.fn().mockReturnThis(),
      exec: jest.fn().mockResolvedValue([]),
    };

    withdrawModel = {
      find: jest.fn().mockReturnThis(),
      sort: jest.fn().mockReturnThis(),
      limit: jest.fn().mockReturnThis(),
      lean: jest.fn().mockReturnThis(),
      exec: jest.fn().mockResolvedValue([]),
    };

    walletAdjustmentModel = {
      find: jest.fn().mockReturnThis(),
      findOne: jest.fn().mockReturnThis(),
      create: jest
        .fn()
        .mockResolvedValue([
          { _id: new Types.ObjectId(), toObject: () => ({ type: 'credit' }) },
        ]),
      sort: jest.fn().mockReturnThis(),
      lean: jest.fn().mockReturnThis(),
      exec: jest.fn().mockResolvedValue([]),
      session: jest.fn().mockReturnThis(),
    };

    adminActivity = {
      append: jest.fn().mockResolvedValue(undefined),
      appendRequired: jest.fn().mockResolvedValue(undefined),
    };

    withdrawService = {
      checkWithdraw: jest
        .fn()
        .mockResolvedValue({ netAmount: 100, netAmountTHB: 3500 }),
    };

    connection = {
      startSession: jest.fn().mockResolvedValue({
        withTransaction: jest.fn().mockImplementation((cb) => cb()),
        endSession: jest.fn().mockResolvedValue(undefined),
      }),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        WalletsService,
        { provide: getModelToken(User.name), useValue: userModel },
        { provide: getModelToken(Conversion.name), useValue: conversionModel },
        { provide: getModelToken(Withdraw.name), useValue: withdrawModel },
        {
          provide: getModelToken(WalletAdjustment.name),
          useValue: walletAdjustmentModel,
        },
        { provide: AdminActivityService, useValue: adminActivity },
        { provide: WithdrawService, useValue: withdrawService },
        { provide: getConnectionToken(), useValue: connection },
      ],
    }).compile();

    service = module.get<WalletsService>(WalletsService);
  });

  it('freezes user wallet and logs activity', async () => {
    const validId = new Types.ObjectId().toHexString();
    userModel.exec.mockResolvedValue({ _id: validId, wallet_frozen: true });

    const result = await service.freeze(
      validId,
      { reason: 'Suspected account takeover' },
      { id: 'admin1', label: 'Admin' },
    );
    expect(result.wallet_frozen).toBe(true);
    expect(adminActivity.appendRequired).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'wallet.frozen',
        entity_id: validId,
        metadata: expect.objectContaining({
          reason: 'Suspected account takeover',
        }),
      }),
      expect.anything(),
    );
  });

  it('unfreezes user wallet and logs activity', async () => {
    const validId = new Types.ObjectId().toHexString();
    userModel.exec.mockResolvedValue({ _id: validId, wallet_frozen: false });

    const result = await service.unfreeze(
      validId,
      { reason: 'Identity confirmed by support' },
      { id: 'admin1', label: 'Admin' },
    );
    expect(result.wallet_frozen).toBe(false);
    expect(adminActivity.appendRequired).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'wallet.unfrozen',
        entity_id: validId,
        metadata: expect.objectContaining({
          reason: 'Identity confirmed by support',
        }),
      }),
      expect.anything(),
    );
  });

  it('throws NotFoundException on freeze when user is missing', async () => {
    const validId = new Types.ObjectId().toHexString();
    userModel.exec.mockResolvedValue(null);

    await expect(
      service.freeze(
        validId,
        { reason: 'Suspected account takeover' },
        { id: 'admin1', label: 'Admin' },
      ),
    ).rejects.toThrow(NotFoundException);
  });

  // #3106: the refusal prints the available balance cut, never rounded. The
  // comparison itself is unchanged.
  it('prints the available balance cut to 2 decimals when a debit exceeds it (#3106)', async () => {
    const validId = new Types.ObjectId().toHexString();
    userModel.exec.mockResolvedValue({ _id: validId, market: 'TH' });
    walletAdjustmentModel.exec.mockResolvedValueOnce(null);
    withdrawService.checkWithdraw.mockResolvedValue({
      netAmount: 100,
      netAmountTHB: 24.958,
    });

    await expect(
      service.adjust(
        validId,
        { amount: 30, currency: 'THB', reason: 'Correction', type: 'debit' },
        { id: 'admin1', label: 'Admin' },
        'idem-debit-cut',
      ),
    ).rejects.toThrow('Debit exceeds available balance (24.95 THB)');
    expect(walletAdjustmentModel.create).not.toHaveBeenCalled();
  });

  // #5124: decision A on #3504, "a frozen wallet is never paid". "Add extra
  // cashback" refuses a credit to a frozen wallet and writes nothing; a debit
  // (a take-back) still goes through.
  describe('Add extra cashback on a frozen wallet (#5124)', () => {
    const actor = { id: 'admin1', label: 'Admin' };
    const credit = {
      amount: 50,
      currency: 'THB',
      reason: 'Order not tracked',
      type: 'credit',
      reward_kind: 'prize',
    };
    const refusal = {
      status: 403,
      response: {
        code: 'MEMBER_WALLET_FROZEN',
        message:
          "This member's wallet is frozen. Unfreeze it before giving a reward. Nothing was credited.",
      },
    };

    it('given a frozen wallet > the credit is refused with a plain message, and nothing is written', async () => {
      const validId = new Types.ObjectId().toHexString();
      userModel.exec.mockResolvedValue({
        _id: validId,
        market: 'TH',
        wallet_frozen: true,
      });
      walletAdjustmentModel.exec.mockResolvedValueOnce(null);

      await expect(
        service.adjust(validId, credit as never, actor, 'idem-frozen-credit'),
      ).rejects.toMatchObject(refusal);
      expect(walletAdjustmentModel.create).not.toHaveBeenCalled();
      expect(adminActivity.appendRequired).not.toHaveBeenCalled();
    });

    it('given a wallet frozen after the scope read and before the write > the credit is still refused', async () => {
      const validId = new Types.ObjectId().toHexString();
      userModel.exec
        // The scope read, before the transaction.
        .mockResolvedValueOnce({ _id: validId, market: 'TH' })
        // The lock inside the transaction sees the freeze.
        .mockResolvedValueOnce({
          _id: validId,
          market: 'TH',
          wallet_frozen: true,
        });
      walletAdjustmentModel.exec.mockResolvedValueOnce(null);

      await expect(
        service.adjust(validId, credit as never, actor, 'idem-frozen-race'),
      ).rejects.toMatchObject(refusal);
      expect(walletAdjustmentModel.create).not.toHaveBeenCalled();
      expect(adminActivity.appendRequired).not.toHaveBeenCalled();
    });

    it('given a frozen wallet > a debit (a take-back) is still written', async () => {
      const validId = new Types.ObjectId().toHexString();
      userModel.exec.mockResolvedValue({
        _id: validId,
        market: 'TH',
        wallet_frozen: true,
      });
      walletAdjustmentModel.exec.mockResolvedValueOnce(null);

      await service.adjust(
        validId,
        { amount: 30, currency: 'THB', reason: 'Take back', type: 'debit' },
        actor,
        'idem-frozen-debit',
      );

      expect(walletAdjustmentModel.create).toHaveBeenCalledTimes(1);
      expect(walletAdjustmentModel.create.mock.calls[0][0][0]).toMatchObject({
        type: 'debit',
        amount: 30,
        currency: 'THB',
      });
      expect(adminActivity.appendRequired).toHaveBeenCalledTimes(1);
    });

    it('control: given a wallet that is not frozen > the credit is written as before', async () => {
      const validId = new Types.ObjectId().toHexString();
      userModel.exec.mockResolvedValue({
        _id: validId,
        market: 'TH',
        wallet_frozen: false,
      });
      walletAdjustmentModel.exec.mockResolvedValueOnce(null);

      await service.adjust(validId, credit as never, actor, 'idem-open-credit');

      expect(walletAdjustmentModel.create).toHaveBeenCalledTimes(1);
      expect(walletAdjustmentModel.create.mock.calls[0][0][0]).toMatchObject({
        type: 'credit',
        amount: 50,
        reward_kind: 'prize',
      });
    });
  });
  // #5376 (founder, 3 Nov 2026): every admin credit refuses a closed, a
  // disabled and a frozen account. "Add extra cashback" refused only a frozen
  // wallet; it now refuses all three, in the order closed, disabled, frozen,
  // read from the member row it locks. A debit (a take-back) still goes
  // through, and a plain credit without a reward type is refused too.
  describe('Add extra cashback on a closed or disabled account (#5376)', () => {
    const actor = { id: 'admin1', label: 'Admin' };
    const credit = {
      amount: 50,
      currency: 'THB',
      reason: 'Order not tracked',
      type: 'credit',
      reward_kind: 'prize',
    };
    const CLOSED = {
      status: 403,
      response: {
        code: 'MEMBER_ACCOUNT_CLOSED',
        message:
          "This member's account is closed or is being deleted. Nothing was credited.",
      },
    };
    const DISABLED = {
      status: 403,
      response: {
        code: 'MEMBER_ACCOUNT_DISABLED',
        message:
          "This member's account is disabled, so they cannot sign in. Nothing was credited.",
      },
    };

    function memberRow(fields: Record<string, unknown>) {
      const validId = new Types.ObjectId().toHexString();
      userModel.exec.mockResolvedValue({
        _id: validId,
        market: 'TH',
        ...fields,
      });
      walletAdjustmentModel.exec.mockResolvedValueOnce(null);
      return validId;
    }

    it.each<[string, Record<string, unknown>]>([
      ['anonymized', { anonymized_at: new Date('2026-10-30T00:00:00.000Z') }],
      [
        'scheduled for deletion',
        { deletion_scheduled_for: new Date('2026-11-30T00:00:00.000Z') },
      ],
    ])(
      'given an account %s > the credit is refused 403 MEMBER_ACCOUNT_CLOSED, and nothing is written',
      async (_label, closed) => {
        const validId = memberRow(closed);

        await expect(
          service.adjust(validId, credit as never, actor, 'idem-closed'),
        ).rejects.toMatchObject(CLOSED);
        expect(walletAdjustmentModel.create).not.toHaveBeenCalled();
        expect(adminActivity.appendRequired).not.toHaveBeenCalled();
      },
    );

    it('given a disabled account > the credit is refused 403 MEMBER_ACCOUNT_DISABLED, and nothing is written', async () => {
      const validId = memberRow({ disabled: true });

      await expect(
        service.adjust(validId, credit as never, actor, 'idem-disabled'),
      ).rejects.toMatchObject(DISABLED);
      expect(walletAdjustmentModel.create).not.toHaveBeenCalled();
      expect(adminActivity.appendRequired).not.toHaveBeenCalled();
    });

    it('given a plain credit without a reward type to a disabled account > refused too', async () => {
      const validId = memberRow({ disabled: true });

      await expect(
        service.adjust(
          validId,
          { amount: 25, currency: 'THB', reason: 'Goodwill', type: 'credit' },
          actor,
          'idem-disabled-plain',
        ),
      ).rejects.toMatchObject(DISABLED);
      expect(walletAdjustmentModel.create).not.toHaveBeenCalled();
    });

    it('given an anonymized, disabled and frozen account > the closed refusal, checked first', async () => {
      const validId = memberRow({
        anonymized_at: new Date('2026-10-30T00:00:00.000Z'),
        disabled: true,
        wallet_frozen: true,
      });

      await expect(
        service.adjust(validId, credit as never, actor, 'idem-all-three'),
      ).rejects.toMatchObject(CLOSED);
    });

    it('given a disabled account with a frozen wallet > the disabled refusal, checked before frozen', async () => {
      const validId = memberRow({ disabled: true, wallet_frozen: true });

      await expect(
        service.adjust(validId, credit as never, actor, 'idem-disabled-frozen'),
      ).rejects.toMatchObject(DISABLED);
    });

    it('given an account disabled after the scope read and before the write > the credit is still refused', async () => {
      const validId = new Types.ObjectId().toHexString();
      userModel.exec
        // The scope read, before the transaction.
        .mockResolvedValueOnce({ _id: validId, market: 'TH' })
        // The lock inside the transaction sees the change.
        .mockResolvedValueOnce({ _id: validId, market: 'TH', disabled: true });
      walletAdjustmentModel.exec.mockResolvedValueOnce(null);

      await expect(
        service.adjust(validId, credit as never, actor, 'idem-disabled-race'),
      ).rejects.toMatchObject(DISABLED);
      expect(walletAdjustmentModel.create).not.toHaveBeenCalled();
    });

    it.each<[string, Record<string, unknown>]>([
      ['closed', { anonymized_at: new Date('2026-10-30T00:00:00.000Z') }],
      ['disabled', { disabled: true }],
    ])(
      'given a %s account > a debit (a take-back) is still written',
      async (_label, fields) => {
        const validId = memberRow(fields);

        await service.adjust(
          validId,
          { amount: 30, currency: 'THB', reason: 'Take back', type: 'debit' },
          actor,
          'idem-debit-closed',
        );

        expect(walletAdjustmentModel.create).toHaveBeenCalledTimes(1);
        expect(adminActivity.appendRequired).toHaveBeenCalledTimes(1);
      },
    );

    it('control: given disabled false and no closing dates > the credit is written as before', async () => {
      const validId = memberRow({
        disabled: false,
        anonymized_at: null,
        deletion_scheduled_for: null,
      });

      await service.adjust(validId, credit as never, actor, 'idem-open');

      expect(walletAdjustmentModel.create).toHaveBeenCalledTimes(1);
    });
  });
});
