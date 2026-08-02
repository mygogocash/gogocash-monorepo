import { Test, TestingModule } from '@nestjs/testing';
import { getModelToken } from '@nestjs/mongoose';
import { NotFoundException } from '@nestjs/common';
import { TransactionsService } from './transactions.service';
import { Conversion } from 'src/withdraw/schemas/conversion.schema';
import { Withdraw } from 'src/withdraw/schemas/withdraw.schema';
import { Types } from 'mongoose';

describe('TransactionsService', () => {
  let service: TransactionsService;
  let conversionModel: any;
  let withdrawModel: any;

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

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        TransactionsService,
        { provide: getModelToken(Conversion.name), useValue: conversionModel },
        { provide: getModelToken(Withdraw.name), useValue: withdrawModel },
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
    );
    expect(result.flagged).toBe(true);
    expect(conversionModel.findByIdAndUpdate).toHaveBeenCalled();
  });

  it('throws NotFoundException when flagging non-existent transaction', async () => {
    const validId = new Types.ObjectId().toHexString();
    conversionModel.exec.mockResolvedValue(null);

    await expect(
      service.flagTransaction(validId, 'conversion', true, 'fraud alert'),
    ).rejects.toThrow(NotFoundException);
  });
});
