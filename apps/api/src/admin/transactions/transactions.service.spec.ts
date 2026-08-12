import { Test, TestingModule } from '@nestjs/testing';
import { getModelToken } from '@nestjs/mongoose';
import { NotFoundException } from '@nestjs/common';
import { TransactionsService } from './transactions.service';
import { Conversion } from 'src/withdraw/schemas/conversion.schema';
import { Withdraw } from 'src/withdraw/schemas/withdraw.schema';
import { Types } from 'mongoose';
import { AdminActivityService } from '../activity/admin-activity.service';

const ACTOR = {
  id: 'admin-1',
  label: 'ops@gogocash.co',
  role: 'approver',
} as const;

describe('TransactionsService', () => {
  let service: TransactionsService;
  let conversionModel: any;
  let withdrawModel: any;
  let activityService: any;

  beforeEach(async () => {
    conversionModel = {
      find: jest.fn().mockReturnThis(),
      findById: jest.fn().mockReturnThis(),
      findByIdAndUpdate: jest.fn().mockReturnThis(),
      sort: jest.fn().mockReturnThis(),
      limit: jest.fn().mockReturnThis(),
      lean: jest.fn().mockReturnThis(),
      exec: jest.fn().mockResolvedValue([]),
      countDocuments: jest
        .fn()
        .mockReturnValue({ exec: jest.fn().mockResolvedValue(0) }),
    };

    withdrawModel = {
      find: jest.fn().mockReturnThis(),
      findById: jest.fn().mockReturnThis(),
      findByIdAndUpdate: jest.fn().mockReturnThis(),
      sort: jest.fn().mockReturnThis(),
      limit: jest.fn().mockReturnThis(),
      lean: jest.fn().mockReturnThis(),
      exec: jest.fn().mockResolvedValue([]),
      countDocuments: jest
        .fn()
        .mockReturnValue({ exec: jest.fn().mockResolvedValue(0) }),
    };

    activityService = { append: jest.fn().mockResolvedValue(undefined) };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        TransactionsService,
        { provide: getModelToken(Conversion.name), useValue: conversionModel },
        { provide: getModelToken(Withdraw.name), useValue: withdrawModel },
        { provide: AdminActivityService, useValue: activityService },
      ],
    }).compile();

    service = module.get<TransactionsService>(TransactionsService);
  });

  it('queries all unified transactions with pagination meta', async () => {
    const res = await service.findAll({});
    expect(res.data).toBeDefined();
    expect(res.meta).toEqual({
      total: 0,
      page: 1,
      limit: 20,
      totalPages: 0,
    });
  });

  it('exports transactions as CSV format', async () => {
    const csv = await service.exportCsv({});
    expect(csv).toContain(
      '_id,type,user_id,amount,currency,status,date,offer_name,flagged',
    );
  });

  it('flags a conversion transaction', async () => {
    const validId = new Types.ObjectId().toHexString();
    conversionModel.exec.mockResolvedValue({
      _id: validId,
      payout: 50,
      currency: 'THB',
      conversion_status: 'approved',
      datetime_conversion: new Date(),
      flagged: true,
    });

    const result = await service.flagTransaction(
      validId,
      'conversion',
      true,
      'suspicious velocity',
      ACTOR,
    );
    expect(result.flagged).toBe(true);
    expect(conversionModel.findByIdAndUpdate).toHaveBeenCalled();
  });

  /**
   * #1714 — flagTransaction wrote the admin's free text over the
   * machine-generated flag_reason. That reason is forensic (quarantine causes
   * like amount_out_of_range) AND machine-read: applyPostbackIntegrityQuarantine
   * matches it by equality, and the provisional-score payload hashes it — so a
   * routine admin note both destroyed the forensic record and changed the
   * score's source_payload_hash. The admin note now lives in its own field and
   * the machine verdict is never touched by this path.
   */
  describe('#1714 — the machine flag_reason is immutable to admins', () => {
    it('writes the note to admin_flag_reason and never to flag_reason', async () => {
      const validId = new Types.ObjectId().toHexString();
      conversionModel.exec.mockResolvedValue({
        _id: validId,
        conversion_status: 'quarantined',
        flagged: true,
        flag_reason: 'amount_out_of_range',
      });

      await service.flagTransaction(
        validId,
        'conversion',
        true,
        'reviewed, holding',
        ACTOR,
      );

      const update = conversionModel.findByIdAndUpdate.mock.calls[0][1];
      expect(update.$set.admin_flag_reason).toBe('reviewed, holding');
      expect(update.$set).not.toHaveProperty('flag_reason');
      // The whole update, not just $set: no operator may reach flag_reason.
      expect(JSON.stringify(update)).not.toContain('"flag_reason"');
    });

    it('appends a durable audit event carrying actor, entity and note', async () => {
      const validId = new Types.ObjectId().toHexString();
      conversionModel.exec.mockResolvedValue({ _id: validId, flagged: true });

      await service.flagTransaction(validId, 'conversion', true, 'note', ACTOR);

      expect(activityService.append).toHaveBeenCalledWith(
        expect.objectContaining({
          action: 'transaction.flag',
          actor_id: 'admin-1',
          actor_label: 'ops@gogocash.co',
          entity_type: 'conversion',
          entity_id: validId,
          metadata: expect.objectContaining({
            flagged: true,
            admin_flag_reason: 'note',
          }),
        }),
      );
    });

    it('propagates an audit write failure instead of succeeding silently', async () => {
      // Same contract as AdminActivityService.append documents: a privileged
      // caller must never report success after losing its forensic record.
      const validId = new Types.ObjectId().toHexString();
      conversionModel.exec.mockResolvedValue({ _id: validId, flagged: true });
      activityService.append.mockRejectedValueOnce(new Error('mongo down'));

      await expect(
        service.flagTransaction(validId, 'conversion', true, 'note', ACTOR),
      ).rejects.toThrow('mongo down');
    });

    it('flags a withdrawal through the same contract', async () => {
      const validId = new Types.ObjectId().toHexString();
      withdrawModel.exec.mockResolvedValue({ _id: validId, flagged: false });

      await service.flagTransaction(
        validId,
        'withdrawal',
        false,
        'cleared',
        ACTOR,
      );

      const update = withdrawModel.findByIdAndUpdate.mock.calls[0][1];
      expect(update.$set.admin_flag_reason).toBe('cleared');
      expect(JSON.stringify(update)).not.toContain('"flag_reason"');
      expect(activityService.append).toHaveBeenCalledWith(
        expect.objectContaining({ entity_type: 'withdrawal' }),
      );
    });
  });

  it('throws NotFoundException when flagging non-existent transaction', async () => {
    const validId = new Types.ObjectId().toHexString();
    conversionModel.exec.mockResolvedValue(null);

    await expect(
      service.flagTransaction(
        validId,
        'conversion',
        true,
        'fraud alert',
        ACTOR,
      ),
    ).rejects.toThrow(NotFoundException);
  });
});
