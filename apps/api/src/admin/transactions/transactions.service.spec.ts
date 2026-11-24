import { Test, TestingModule } from '@nestjs/testing';
import { getModelToken } from '@nestjs/mongoose';
import { NotFoundException } from '@nestjs/common';
import { TransactionsService } from './transactions.service';
import { TRANSACTIONS_PORT_PROVIDER } from './transactions.mongo.adapter';
import { Conversion } from 'src/withdraw/schemas/conversion.schema';
import { Withdraw } from 'src/withdraw/schemas/withdraw.schema';
import { UserMyCashback } from 'src/user/schemas/user-my-cashback.schema';
import { UserReadPort } from 'src/user/user-read.port';
import { Types } from 'mongoose';
import { AdminActivityService } from '../activity/admin-activity.service';
import { AdminActivityEvent } from '../activity/schemas/admin-activity-event.schema';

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
      // #5305: the flag writes are guarded on the row's state.
      findOneAndUpdate: jest.fn().mockReturnThis(),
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
      findOneAndUpdate: jest.fn().mockReturnThis(),
      sort: jest.fn().mockReturnThis(),
      limit: jest.fn().mockReturnThis(),
      lean: jest.fn().mockReturnThis(),
      exec: jest.fn().mockResolvedValue([]),
      countDocuments: jest
        .fn()
        .mockReturnValue({ exec: jest.fn().mockResolvedValue(0) }),
    };

    activityService = { append: jest.fn().mockResolvedValue(undefined) };

    // #6405 Part 2: the service reads and writes through TransactionsPort,
    // here the real adapter over these model stand-ins, so each assertion on
    // a model call checks what the adapter sends.
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        TransactionsService,
        TRANSACTIONS_PORT_PROVIDER,
        { provide: getModelToken(Conversion.name), useValue: conversionModel },
        { provide: getModelToken(Withdraw.name), useValue: withdrawModel },
        { provide: AdminActivityService, useValue: activityService },
        // #5341 review round 1: who a MyCashback phone sub names.
        { provide: getModelToken(UserMyCashback.name), useValue: {} },
        // The flag-market backfill's events; no test here reads them.
        { provide: getModelToken(AdminActivityEvent.name), useValue: {} },
        { provide: UserReadPort, useValue: {} },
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

  it('exports transactions as CSV format, with the number of rows in the file and their ids (#5341)', async () => {
    const { csv, rowCount, rows } = await service.exportCsv({});
    expect(csv).toContain(
      '_id,type,user_id,amount,currency,status,date,offer_name,flagged',
    );
    expect(rowCount).toBe(0);
    expect(rows).toEqual([]);
  });

  it('carries a withdrawal rejection code through the list, so the page can say Expired (#3473)', async () => {
    withdrawModel.exec.mockResolvedValueOnce([
      {
        _id: 'w-expired',
        user_id: 'u1',
        amount_total: 500,
        currency: 'THB',
        status: 'rejected',
        rejection_code: 'payout_details_expired',
        createdAt: new Date('2026-09-01T00:00:00.000Z'),
      },
      {
        _id: 'w-rejected',
        user_id: 'u1',
        amount_total: 500,
        currency: 'THB',
        status: 'rejected',
        createdAt: new Date('2026-09-01T00:00:00.000Z'),
      },
    ]);

    const res = await service.findAll({ type: 'withdrawal' });
    const byId = new Map(res.data.map((t) => [t._id, t]));

    expect(byId.get('w-expired')).toMatchObject({
      status: 'rejected',
      rejection_code: 'payout_details_expired',
    });
    expect(byId.get('w-rejected')?.rejection_code).toBeUndefined();
  });

  it('exports an ended withdrawal as Expired, and every other rejection as rejected (#3473)', async () => {
    jest.spyOn(service, 'findAll').mockResolvedValue({
      data: [
        {
          _id: 'w-expired',
          type: 'withdrawal',
          user_id: 'u1',
          amount: 500,
          currency: 'THB',
          status: 'rejected',
          rejection_code: 'payout_details_expired',
          date: '2026-09-01T00:00:00.000Z',
          flagged: false,
        },
        {
          _id: 'w-rejected',
          type: 'withdrawal',
          user_id: 'u1',
          amount: 500,
          currency: 'THB',
          status: 'rejected',
          date: '2026-09-02T00:00:00.000Z',
          flagged: false,
        },
      ],
    } as unknown as Awaited<ReturnType<TransactionsService['findAll']>>);

    const [expired, rejected] = (await service.exportCsv({})).csv
      .split('\n')
      .slice(1);

    expect(expired).toBe(
      'w-expired,withdrawal,u1,500,THB,Expired,2026-09-01T00:00:00.000Z,,false',
    );
    expect(rejected).toBe(
      'w-rejected,withdrawal,u1,500,THB,rejected,2026-09-02T00:00:00.000Z,,false',
    );
  });

  /*
   * Offer names come from affiliate feeds and admin input. A spreadsheet runs a
   * cell that begins with =, +, -, @, tab or CR as a formula, so such a cell is
   * prefixed with a single quote; a comma, quote or line break is RFC 4180
   * quoted so it cannot shift the columns after it.
   */
  describe('exportCsv cell safety', () => {
    const row = (offer_name: string, amount = 12.5) => ({
      _id: 'c1',
      type: 'conversion' as const,
      user_id: 'u1',
      amount,
      currency: 'THB',
      status: 'approved',
      date: '2026-09-01T00:00:00.000Z',
      offer_name,
      flagged: false,
    });

    const exportRows = async (rows: ReturnType<typeof row>[]) => {
      jest.spyOn(service, 'findAll').mockResolvedValue({
        data: rows,
      } as unknown as Awaited<ReturnType<TransactionsService['findAll']>>);
      return (await service.exportCsv({})).csv.split('\n').slice(1);
    };

    it.each([
      [
        '=HYPERLINK("https://x.test","open")',
        `"'=HYPERLINK(""https://x.test"",""open"")"`,
      ],
      ['+1+1', "'+1+1"],
      ['-1+1', "'-1+1"],
      ['@SUM(1)', "'@SUM(1)"],
      ['\tcmd', "'\tcmd"],
      ['\r=1', `"'\r=1"`],
    ])(
      'given an offer name starting with a formula trigger (%j) > then it is exported as text',
      async (offerName, expectedCell) => {
        const [line] = await exportRows([row(offerName)]);
        expect(line).toBe(
          `c1,conversion,u1,12.5,THB,approved,2026-09-01T00:00:00.000Z,${expectedCell},false`,
        );
      },
    );

    it('given an offer name with a comma > then it is quoted instead of shifting columns', async () => {
      const [line] = await exportRows([row('Shop, Inc')]);
      expect(line).toBe(
        'c1,conversion,u1,12.5,THB,approved,2026-09-01T00:00:00.000Z,"Shop, Inc",false',
      );
    });

    it('given a negative amount > then it stays a plain number', async () => {
      const [line] = await exportRows([row('Shop', -3.25)]);
      expect(line).toBe(
        'c1,conversion,u1,-3.25,THB,approved,2026-09-01T00:00:00.000Z,Shop,false',
      );
    });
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
    expect(conversionModel.findOneAndUpdate).toHaveBeenCalled();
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

      const update = conversionModel.findOneAndUpdate.mock.calls[0][1];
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

      const update = withdrawModel.findOneAndUpdate.mock.calls[0][1];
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
