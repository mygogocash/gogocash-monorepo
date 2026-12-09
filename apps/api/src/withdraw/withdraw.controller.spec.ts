import { ROUTE_ARGS_METADATA } from '@nestjs/common/constants';
import { RouteParamtypes } from '@nestjs/common/enums/route-paramtypes.enum';
import 'reflect-metadata';
import {
  ExecutionContext,
  INestApplication,
  Logger,
  UnauthorizedException,
} from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import type { Request } from 'express';
import request from 'supertest';
import { WithdrawController } from './withdraw.controller';
import { BALANCE_READ_FX, WithdrawService } from './withdraw.service';
import { UserContactOtpService } from './user-contact-otp.service';
import { AdminMemberErasureService } from './admin-member-erasure.service';
import {
  CreateManualWithdrawRequestDto,
  CreateWithdrawDto,
  GETSignDTO,
  GetWithdrawTransactionsDTO,
  LookupWithdrawFeeCouponDto,
  MarkWithdrawPaidDto,
  RequestCreateRewardList,
} from './dto/create-withdraw.dto';
import { CreateWithdrawMethod } from './dto/update-withdraw.dto';
import { DeleteWithdrawUserDataDto } from './dto/user-contact-otp.dto';
import { RequestCreateConversionReward } from 'src/user/dto/create-conversion-reward.dto';
import { FirebaseAuthGuard } from 'src/auth/firebase-auth.guard';
import { RateLimitGuard } from 'src/auth/rate-limit.guard';
import {
  ADMIN_READ_OPERATION_KEY,
  AuthAdminGuard,
} from 'src/admin/jwt-auth-admin.guard';
import { RolesGuard } from 'src/admin/roles.guard';
import { ROLES_KEY } from 'src/admin/roles.decorator';
import { PERMISSIONS_KEY } from 'src/admin/permissions.decorator';
import { TermsAcceptanceGuard } from 'src/legal-documents/terms-acceptance.guard';
import { HQ_ACCESS } from 'src/admin/scope/admin-geo-scope';
import { AdminScopeService } from 'src/admin/scope/admin-scope.service';
import { AdminActivityService } from 'src/admin/activity/admin-activity.service';
import { GUARDS_METADATA } from '@nestjs/common/constants';
import { PlayIntegrityGuard } from 'src/play-integrity/play-integrity.guard';
import { PLAY_INTEGRITY_ACTION_KEY } from 'src/play-integrity/play-integrity-action.decorator';
import { MEMBER_WITHDRAW_FIELDS } from './member-withdraw';
import {
  STAFF_ONLY_MARKER,
  STAFF_ONLY_WITHDRAW_FIELDS,
  storedListCheck,
  storedWithdraw,
} from 'src/test-support/stored-withdraw';

/**
 * The controller is a thin authorization/identity boundary in front of
 * WithdrawService. The contract we test here is exactly that boundary:
 *  - WHICH user id the controller forwards (the authenticated requester's
 *    `sub` for self-service routes, the path `:userId` for admin routes), and
 *  - that money/audit-sensitive args (IDOR-scoped detail, admin id on
 *    mark-paid) are forwarded correctly.
 * The service is fully mocked so no DB/network/timer is touched.
 */
function makeService(): jest.Mocked<Partial<WithdrawService>> {
  return {
    getSign: jest.fn().mockResolvedValue('0xsignature'),
    checkWithdraw: jest.fn().mockResolvedValue({ balance: 100 }),
    listCheckWithdrawNew: jest.fn().mockResolvedValue([{ id: 'c1' }]),
    checkWithdrawMyCashback: jest.fn().mockResolvedValue({ cashback: 5 }),
    create: jest.fn().mockResolvedValue({ _id: 'w1' }),
    createManualWithdrawRequest: jest
      .fn()
      .mockResolvedValue({ _id: 'manual1', status: 'pending' }),
    markWithdrawPaid: jest.fn().mockResolvedValue({ status: 'paid' }),
    approveWithdrawRequest: jest
      .fn()
      .mockResolvedValue({ success: true, data: { status: 'approved' } }),
    lookupWithdrawFeeCoupon: jest
      .fn()
      .mockResolvedValue({ remaining_uses: 12 }),
    createBankTransfer: jest.fn().mockResolvedValue({ _id: 'bt1' }),
    findAll: jest.fn().mockResolvedValue({ data: [], total: 0 }),
    detailWithdraw: jest.fn().mockResolvedValue({ _id: 'w1' }),
    createWithdrawMethod: jest.fn().mockResolvedValue({ _id: 'm1' }),
    getBankList: jest.fn().mockReturnValue([{ code: '004', name: 'KBANK' }]),
    getMethodId: jest.fn().mockReturnValue({ _id: 'm1' }),
    getMethodList: jest.fn().mockResolvedValue([{ _id: 'm1' }]),
    deleteMethodData: jest.fn().mockReturnValue({ deleted: true }),
    updateMethodData: jest.fn().mockReturnValue({ updated: true }),
    correctPayoutDetails: jest.fn().mockResolvedValue({ updated: 1 }),
    adminAddRewardConversionForQuest: jest.fn().mockResolvedValue({ ok: true }),
    createRewardList: jest.fn().mockResolvedValue({ created: 1 }),
    createConversionReward: jest.fn().mockResolvedValue({ created: true }),
    distributeQuestRank: jest.fn().mockResolvedValue({ created: true }),
  } as jest.Mocked<Partial<WithdrawService>>;
}

function reqWithUser(sub: string | undefined): Request {
  return {
    user: sub === undefined ? undefined : { sub },
    // Real Express requests always carry a headers object; analytics context
    // extraction reads it, so the fixture must model that.
    headers: {},
  } as unknown as Request;
}

describe('CreateWithdrawMethod account-number boundary', () => {
  const methodDto = (accountNo: unknown) =>
    plainToInstance(CreateWithdrawMethod, {
      account_no: accountNo,
      account_name: 'QA Shopper',
      bank_name: 'KBANK',
      bank_code: '004',
      is_default: false,
    });

  it('preserves a leading-zero digit string exactly', async () => {
    const dto = methodDto('0012345678');

    expect(await validate(dto)).toHaveLength(0);
    expect(dto.account_no).toBe('0012345678');
  });

  it.each([
    [42, '42'],
    [1e3, '1000'],
  ])(
    'accepts safe legacy JSON number %p and normalizes it to %s',
    async (input, expected) => {
      const dto = methodDto(input);

      expect(await validate(dto)).toHaveLength(0);
      expect(dto.account_no).toBe(expected);
    },
  );

  it.each([
    ['123-456-7890', '1234567890'],
    ['123 456 7890', '1234567890'],
    [' 0012345678 ', '0012345678'],
    ['12-34', '1234'],
  ])(
    'accepts separator formatting %p as the digits the payout rule already uses (%s)',
    async (input, expected) => {
      const dto = methodDto(input);

      expect(await validate(dto)).toHaveLength(0);
      expect(dto.account_no).toBe(expected);
    },
  );

  it.each([
    1.5,
    -1,
    Number.MAX_SAFE_INTEGER + 1,
    Number.NaN,
    Number.POSITIVE_INFINITY,
    '1e3',
    '12AB-3456',
  ])('rejects invalid account-number input %p', async (input) => {
    const errors = await validate(methodDto(input));

    expect(errors.some((error) => error.property === 'account_no')).toBe(true);
  });

  it('records only a redacted compatibility counter for separator formatting', async () => {
    const logger = jest.spyOn(Logger.prototype, 'log').mockImplementation();
    const dto = methodDto('123-456-7890');

    expect(await validate(dto)).toHaveLength(0);
    expect(logger).toHaveBeenCalledWith({
      count: 1,
      event: 'withdraw_method_legacy_account_number',
    });
    expect(JSON.stringify(logger.mock.calls)).not.toContain('123-456-7890');
    expect(JSON.stringify(logger.mock.calls)).not.toContain('1234567890');
    logger.mockRestore();
  });

  it('records only a redacted compatibility counter for a legacy number', async () => {
    const logger = jest.spyOn(Logger.prototype, 'log').mockImplementation();
    const dto = methodDto(987654321);

    expect(await validate(dto)).toHaveLength(0);
    expect(logger).toHaveBeenCalledWith({
      count: 1,
      event: 'withdraw_method_legacy_account_number',
    });
    expect(JSON.stringify(logger.mock.calls)).not.toContain('987654321');
  });
});

describe('WithdrawController unsupported mutation routes (HTTP)', () => {
  const erasure = {
    scheduleErasure: jest.fn().mockResolvedValue({
      status: 'scheduled',
      deletionScheduledFor: '2026-11-27T10:00:00.000Z',
      anonymizedAt: null,
    }),
  };
  const authorization = 'Bearer authenticated-regression-member';
  let app: INestApplication;

  beforeAll(async () => {
    const authenticatedGuard = {
      canActivate(context: ExecutionContext) {
        const httpRequest = context.switchToHttp().getRequest<Request>();
        if (httpRequest.headers.authorization !== authorization) {
          throw new UnauthorizedException();
        }
        httpRequest.user = { sub: 'authenticated-member' };
        return true;
      },
    };
    const moduleRef = await Test.createTestingModule({
      controllers: [WithdrawController],
      providers: [
        { provide: WithdrawService, useValue: makeService() },
        {
          provide: UserContactOtpService,
          useValue: {
            sendOtp: jest.fn(),
            verifyOtp: jest.fn(),
            updateWithdrawUser: jest.fn(),
          },
        },
        {
          provide: AdminActivityService,
          useValue: { appendRead: jest.fn().mockResolvedValue(undefined) },
        },
        { provide: AdminMemberErasureService, useValue: erasure },
        // #5862 R-L7: no scope service is a 403 now; the unit wires one that
        // answers head office, as these tests expect.
        {
          provide: AdminScopeService,
          useValue: { resolveFromRequest: jest.fn(async () => HQ_ACCESS) },
        },
      ],
    })
      .overrideGuard(FirebaseAuthGuard)
      .useValue(authenticatedGuard)
      .overrideGuard(AuthAdminGuard)
      .useValue(authenticatedGuard)
      .overrideGuard(RolesGuard)
      .useValue(authenticatedGuard)
      .overrideGuard(RateLimitGuard)
      .useValue(authenticatedGuard)
      .overrideGuard(TermsAcceptanceGuard)
      .useValue(authenticatedGuard)
      .overrideGuard(PlayIntegrityGuard)
      .useValue(authenticatedGuard)
      .compile();

    app = moduleRef.createNestApplication();
    await app.init();
  });

  afterAll(async () => {
    await app.close();
  });

  it('returns 404 for an authenticated PATCH /withdraw/:id request', async () => {
    await request(app.getHttpServer())
      .patch('/withdraw/withdraw-1')
      .set('Authorization', authorization)
      .send({ amount_net: 99 })
      .expect(404);
  });

  it('returns 404 for an authenticated DELETE /withdraw/:id request', async () => {
    await request(app.getHttpServer())
      .delete('/withdraw/withdraw-1')
      .set('Authorization', authorization)
      .expect(404);
  });

  it('answers an authenticated POST /withdraw/delete-user-data (#4066; the route was missing)', async () => {
    const response = await request(app.getHttpServer())
      .post('/withdraw/delete-user-data')
      .set('Authorization', authorization)
      .send({ userId: '69520564e1e210338c1d2b87' })
      .expect(201);

    expect(response.body).toEqual({
      status: 'scheduled',
      deletionScheduledFor: '2026-11-27T10:00:00.000Z',
      anonymizedAt: null,
    });
    expect(erasure.scheduleErasure).toHaveBeenCalledWith(
      '69520564e1e210338c1d2b87',
      { id: 'authenticated-member', label: 'authenticated-member' },
      HQ_ACCESS,
    );
  });
});

describe('WithdrawController', () => {
  let controller: WithdrawController;
  let service: jest.Mocked<Partial<WithdrawService>>;
  let adminActivity: { appendRead: jest.Mock };
  let erasure: { scheduleErasure: jest.Mock };

  beforeEach(async () => {
    service = makeService();
    adminActivity = { appendRead: jest.fn().mockResolvedValue(undefined) };
    erasure = {
      scheduleErasure: jest.fn().mockResolvedValue({
        status: 'scheduled',
        deletionScheduledFor: '2026-11-27T10:00:00.000Z',
        anonymizedAt: null,
      }),
    };
    const moduleRef: TestingModule = await Test.createTestingModule({
      controllers: [WithdrawController],
      providers: [
        { provide: WithdrawService, useValue: service },
        {
          provide: UserContactOtpService,
          useValue: {
            sendOtp: jest.fn(),
            verifyOtp: jest.fn(),
            updateWithdrawUser: jest.fn(),
          },
        },
        {
          provide: AdminActivityService,
          useValue: adminActivity,
        },
        { provide: AdminMemberErasureService, useValue: erasure },
        // #5862 R-L7: no scope service is a 403 now; the unit wires one that
        // answers head office, as these tests expect.
        {
          provide: AdminScopeService,
          useValue: { resolveFromRequest: jest.fn(async () => HQ_ACCESS) },
        },
      ],
    })
      // Guards carry real Mongoose/JWT dependencies; we test controller
      // delegation logic, not the guards themselves, so stub them to allow.
      .overrideGuard(FirebaseAuthGuard)
      .useValue({ canActivate: () => true })
      .overrideGuard(AuthAdminGuard)
      .useValue({ canActivate: () => true })
      .overrideGuard(RolesGuard)
      .useValue({ canActivate: () => true })
      .overrideGuard(RateLimitGuard)
      .useValue({ canActivate: () => true })
      .overrideGuard(TermsAcceptanceGuard)
      .useValue({ canActivate: () => true })
      .overrideGuard(PlayIntegrityGuard)
      .useValue({ canActivate: () => true })
      .compile();

    controller = moduleRef.get<WithdrawController>(WithdrawController);
  });

  it('should be defined', () => {
    expect(controller).toBeDefined();
  });

  it('lookupWithdrawFeeCoupon > given an authenticated request > then it forwards the caller sub', async () => {
    await controller.lookupWithdrawFeeCoupon(reqWithUser('user-self'), {
      code: 'FREEWD12',
    });

    expect(service.lookupWithdrawFeeCoupon).toHaveBeenCalledWith(
      'FREEWD12',
      'user-self',
    );
  });

  it('LookupWithdrawFeeCouponDto > rejects empty and non-alphanumeric codes', async () => {
    expect(
      await validate(plainToInstance(LookupWithdrawFeeCouponDto, { code: '' })),
    ).not.toHaveLength(0);
    expect(
      await validate(
        plainToInstance(LookupWithdrawFeeCouponDto, { code: 'SAVE-10' }),
      ),
    ).not.toHaveLength(0);
    expect(
      await validate(
        plainToInstance(LookupWithdrawFeeCouponDto, { code: 'FREEWD12' }),
      ),
    ).toHaveLength(0);
  });

  it('create / createBankTransfer / request-manual > delegate analytics to the service', async () => {
    // Funnel emits live in WithdrawService (after commit). Controller must not
    // wrap createBankTransfer again — that double-fired withdraw_requested.
    const dto = plainToInstance(CreateWithdrawDto, {
      amount_total: 250,
      currency: 'THB',
    });
    await controller.create(reqWithUser('user-self'), dto, 'idem-1');
    await controller.createBankTransfer(
      reqWithUser('user-self'),
      dto,
      'idem-1',
    );
    await controller.createManualRequest(
      reqWithUser('user-self'),
      {
        amount: 10,
        currency: 'USDT',
        address: '0xabc',
      } as never,
      'manual-idem-1',
    );
    expect(service.create).toHaveBeenCalled();
    expect(service.createBankTransfer).toHaveBeenCalled();
    expect(service.createManualWithdrawRequest).toHaveBeenCalled();
  });

  describe('checkWithdraw (self-service)', () => {
    // Self-service balance check must be scoped to the caller's own `sub`,
    // never an attacker-supplied id — this is the core money-isolation rule.
    it('checkWithdraw > given an authenticated request > then it queries the caller sub only', async () => {
      const result = await controller.checkWithdraw(reqWithUser('user-self'));

      // #3928 — a balance read: never waits on the FX site.
      expect(service.checkWithdraw).toHaveBeenCalledWith(
        'user-self',
        undefined,
        BALANCE_READ_FX,
      );
      expect(result).toEqual({ balance: 100 });
    });

    // #3130: the member's balance answer carries only each purchase's identity.
    // The stored postback, the staff stamps, the flag, the partner payout and
    // the joined offer document are admin-only.
    it('checkWithdraw > given approved rows with a postback, staff stamps and a joined offer > then the response keeps only the purchase identity', async () => {
      service.checkWithdraw.mockResolvedValueOnce({
        totalPayoutTHB: 100,
        data: [
          {
            conversion_id: 'c1',
            offer_id: 1,
            offer_name: 'Oppo',
            currency: 'THB',
            conversion_status: 'approved',
            datetime_conversion: '2026-10-01T03:04:05.000Z',
            payout: 10,
            max_cap: 5,
            raw: {
              claim_attached_by: 'staff-1',
              release_note: 'note',
              url: 'https://invl.us/raw-1',
            },
            flag_reason: 'unmatched_attribution',
            offer: {
              offer_id: 1,
              product_type: [
                {
                  name: 'Oppo',
                  deeplink: 'https://invl.us/raw-1',
                  tracking_link: 'https://invl.us/raw-1',
                },
              ],
              tracking_link: 'https://invl.us/raw-2',
            },
          },
        ],
      } as never);

      const result = await controller.checkWithdraw(reqWithUser('user-self'));

      expect(JSON.stringify(result)).not.toContain('invl.us');
      expect(JSON.stringify(result)).not.toContain('staff-1');
      expect(result).toEqual({
        totalPayoutTHB: 100,
        data: [
          {
            conversion_id: 'c1',
            offer_id: 1,
            offer_name: 'Oppo',
            currency: 'THB',
            conversion_status: 'approved',
            datetime_conversion: '2026-10-01T03:04:05.000Z',
          },
        ],
      });
    });

    it('checkWithdraw > given a request with no user > then it forwards undefined (no cross-user leak)', async () => {
      await controller.checkWithdraw(reqWithUser(undefined));

      expect(service.checkWithdraw).toHaveBeenCalledWith(
        undefined,
        undefined,
        BALANCE_READ_FX,
      );
    });

    // #3107: the wallet and withdraw screens announce the paid-only cut-over
    // the member's own balance answer carries.
    describe('paid-only notice (#3107)', () => {
      const previous = process.env.PAID_ONLY_WITHDRAW_FROM;

      beforeEach(() => {
        delete process.env.PAID_ONLY_WITHDRAW_FROM;
      });

      afterEach(() => {
        if (previous === undefined) delete process.env.PAID_ONLY_WITHDRAW_FROM;
        else process.env.PAID_ONLY_WITHDRAW_FROM = previous;
      });

      it('checkWithdraw > given PAID_ONLY_WITHDRAW_FROM set to a cut-over still ahead > then the answer carries the cut-over instant for the notice', async () => {
        process.env.PAID_ONLY_WITHDRAW_FROM = '2099-11-13T00:00:00+07:00';

        const result = await controller.checkWithdraw(reqWithUser('user-self'));

        expect(result).toEqual({
          balance: 100,
          paidOnlyWithdrawFrom: '2099-11-12T17:00:00.000Z',
        });
      });

      it('checkWithdraw > given PAID_ONLY_WITHDRAW_FROM unset > then the answer has no notice key, exactly as before', async () => {
        const result = await controller.checkWithdraw(reqWithUser('user-self'));

        expect(result).toEqual({ balance: 100 });
        expect(result).not.toHaveProperty('paidOnlyWithdrawFrom');
      });

      it('checkWithdraw > given a cut-over more than 45 days ago > then the notice has ended and the answer has no notice key', async () => {
        process.env.PAID_ONLY_WITHDRAW_FROM = '2020-01-01T00:00:00+07:00';

        const result = await controller.checkWithdraw(reqWithUser('user-self'));

        expect(result).toEqual({ balance: 100 });
        expect(result).not.toHaveProperty('paidOnlyWithdrawFrom');
      });
    });
  });

  describe('checkWithdrawGGCAdmin (admin)', () => {
    // The admin variant must act on the PATH userId, not the admin's own sub —
    // otherwise admins could never inspect another member's balance.
    it('checkWithdrawGGCAdmin > given a target userId param > then it queries that userId, ignoring the admin sub', async () => {
      await controller.checkWithdrawGGCAdmin(
        reqWithUser('admin-1'),
        'target-user',
      );

      expect(service.checkWithdraw).toHaveBeenCalledWith(
        'target-user',
        HQ_ACCESS,
        BALANCE_READ_FX,
      );
      expect(service.checkWithdraw).not.toHaveBeenCalledWith('admin-1');
      expect(adminActivity.appendRead).toHaveBeenCalledWith(
        expect.objectContaining({
          action: 'withdraw.user_summary_viewed',
          entity_id: 'target-user',
        }),
      );
    });
  });

  describe('listCheckWithdraw / admin variant', () => {
    it('listCheckWithdraw > given a self request > then it uses the caller sub and the member status words', async () => {
      await controller.listCheckWithdraw(reqWithUser('user-self'));
      expect(service.listCheckWithdrawNew).toHaveBeenCalledWith(
        'user-self',
        undefined,
        BALANCE_READ_FX,
        { memberStatusWords: true },
      );
    });

    it('listCheckWithdrawAdmin > given a target userId > then it uses the path userId', async () => {
      await controller.listCheckWithdrawAdmin(
        reqWithUser('admin-1'),
        'target-user',
      );
      // #3483: only the admin route asks for labelled reward rows.
      expect(service.listCheckWithdrawNew).toHaveBeenCalledWith(
        'target-user',
        HQ_ACCESS,
        BALANCE_READ_FX,
        { adminRewardRows: true },
      );
      expect(adminActivity.appendRead).toHaveBeenCalledWith(
        expect.objectContaining({
          action: 'withdraw.user_summary_viewed',
          entity_id: 'target-user',
        }),
      );
    });
  });

  describe('checkWithdrawMyCashback / admin variant', () => {
    it('checkWithdrawMyCashback > given a self request > then it uses the caller sub', async () => {
      await controller.checkWithdrawMyCashback(reqWithUser('user-self'));
      expect(service.checkWithdrawMyCashback).toHaveBeenCalledWith(
        'user-self',
        undefined,
        undefined,
        BALANCE_READ_FX,
      );
    });

    it('checkWithdrawMyCashbackAdmin > given a target userId > then it uses the path userId', async () => {
      await controller.checkWithdrawMyCashbackAdmin(
        reqWithUser('admin-1'),
        'target-user',
      );
      expect(service.checkWithdrawMyCashback).toHaveBeenCalledWith(
        'target-user',
        undefined,
        HQ_ACCESS,
        BALANCE_READ_FX,
      );
    });
  });

  describe('create (withdraw)', () => {
    // A withdrawal moves money: the body must be paired with the AUTHENTICATED
    // caller's id, never a body-supplied owner, to prevent withdrawing on
    // behalf of another account.
    it('create > given a withdraw body and command key > then service receives the authenticated owner and key', async () => {
      const body: CreateWithdrawDto = { amount_net: 50, currency: 'USDT' };

      const result = await controller.create(
        reqWithUser('owner-1'),
        body,
        'onchain-command-1',
      );

      expect(service.create).toHaveBeenCalledWith(
        body,
        'owner-1',
        'onchain-command-1',
      );
      expect(result).toEqual({ _id: 'w1' });
    });
  });

  // #3113 two-person rule: the money routes pass the admin's email so the
  // service can refuse an admin acting on their own member account.
  describe('money routes carry the admin email (#3113)', () => {
    const withEmail = {
      user: { sub: 'admin-9', email: 'accounts@gogocash.co' },
    } as unknown as Request;
    const actor = {
      id: 'admin-9',
      label: 'accounts@gogocash.co',
      email: 'accounts@gogocash.co',
    };

    it('approveWithdraw > forwards the admin email with the actor', async () => {
      await controller.approveWithdraw(withEmail, 'w-1');
      expect(service.approveWithdrawRequest).toHaveBeenCalledWith(
        'w-1',
        actor,
        HQ_ACCESS,
      );
    });

    it('markPaid > forwards the admin email with the actor', async () => {
      const body = {
        tx_hash: '0x' + 'b'.repeat(64),
        acknowledged_chain: 'CELO',
        acknowledged_currency: 'USDT',
        acknowledged_amount: 50,
        acknowledged_recipient: '0x' + 'a'.repeat(40),
      } as MarkWithdrawPaidDto;
      await controller.markPaid(withEmail, 'withdraw-1', body);
      expect(service.markWithdrawPaid).toHaveBeenCalledWith(
        'withdraw-1',
        body,
        actor,
        HQ_ACCESS,
      );
    });
  });

  describe('approveWithdraw (admin, V-2b)', () => {
    it('approveWithdraw > given a withdraw id + admin > then service.approveWithdrawRequest is called with (id, adminSub)', async () => {
      await controller.approveWithdraw(reqWithUser('admin-9'), 'w-1');
      expect(service.approveWithdrawRequest).toHaveBeenCalledWith(
        'w-1',
        {
          id: 'admin-9',
          label: 'admin-9',
        },
        HQ_ACCESS,
      );
    });

    it('approveWithdraw > requires current approver authorization', () => {
      const guards =
        (Reflect.getMetadata(
          '__guards__',
          WithdrawController.prototype.approveWithdraw,
        ) as unknown[]) ?? [];
      expect(guards).toContain(AuthAdminGuard);
      expect(guards).toContain(RolesGuard);
      expect(
        Reflect.getMetadata(
          ROLES_KEY,
          WithdrawController.prototype.approveWithdraw,
        ),
      ).toEqual(['approver']);
      expect(
        Reflect.getMetadata(
          PERMISSIONS_KEY,
          WithdrawController.prototype.approveWithdraw,
        ),
      ).toEqual(['withdraw:approve']);
    });
  });

  describe('createManualRequest (MiniPay manual withdraw)', () => {
    // Manual payout request is balance-gated downstream; the controller must
    // bind the request to the caller's own id so the balance check applies to
    // the right account.
    it('createManualRequest > given a manual body > then service is called with the body, caller, and command key', async () => {
      const body: CreateManualWithdrawRequestDto = {
        address: '0x' + 'a'.repeat(40),
        currency: 'USDT',
        amount: 12.5,
      };

      await controller.createManualRequest(
        reqWithUser('owner-1'),
        body,
        'manual-idem-1',
      );

      expect(service.createManualWithdrawRequest).toHaveBeenCalledWith(
        body,
        'owner-1',
        'manual-idem-1',
      );
    });
  });

  describe('markPaid (admin audit stamp)', () => {
    // The admin who confirms a payout is recorded for audit. When the request
    // carries an admin sub it must be forwarded as-is.
    it('markPaid > given an admin sub > then service.markWithdrawPaid records that admin id', async () => {
      const body: MarkWithdrawPaidDto = {
        tx_hash: '0x' + 'b'.repeat(64),
        acknowledged_chain: 'CELO',
        acknowledged_currency: 'USDT',
        acknowledged_amount: 50,
        acknowledged_recipient: '0x' + 'a'.repeat(40),
      };

      await controller.markPaid(reqWithUser('admin-7'), 'withdraw-1', body);

      expect(service.markWithdrawPaid).toHaveBeenCalledWith(
        'withdraw-1',
        body,
        { id: 'admin-7', label: 'admin-7' },
        HQ_ACCESS,
      );
    });

    it('markPaid > given no admin identity > then it fails closed', async () => {
      const body: MarkWithdrawPaidDto = {
        tx_hash: '0x' + 'b'.repeat(64),
        acknowledged_chain: 'CELO',
        acknowledged_currency: 'USDT',
        acknowledged_amount: 50,
        acknowledged_recipient: '0x' + 'a'.repeat(40),
      };

      await expect(
        controller.markPaid(reqWithUser(undefined), 'withdraw-1', body),
      ).rejects.toThrow(UnauthorizedException);
      expect(service.markWithdrawPaid).not.toHaveBeenCalled();
    });

    it('markPaid > requires current approver authorization', () => {
      const guards =
        (Reflect.getMetadata(
          '__guards__',
          WithdrawController.prototype.markPaid,
        ) as unknown[]) ?? [];
      expect(guards).toEqual(
        expect.arrayContaining([AuthAdminGuard, RolesGuard]),
      );
      expect(
        Reflect.getMetadata(ROLES_KEY, WithdrawController.prototype.markPaid),
      ).toEqual(['approver']);
      expect(
        Reflect.getMetadata(
          PERMISSIONS_KEY,
          WithdrawController.prototype.markPaid,
        ),
      ).toEqual(['withdraw:approve']);
    });
  });

  describe('withdraw contact-change flow (account takeover)', () => {
    it.each([
      'sendUserContactOtp',
      'verifyUserContactOtp',
      'updateWithdrawUser',
    ] as const)(
      '%s > requires current approver authorization plus withdraw:approve',
      (method) => {
        const guards =
          (Reflect.getMetadata(
            '__guards__',
            WithdrawController.prototype[method],
          ) as unknown[]) ?? [];
        expect(guards).toContain(AuthAdminGuard);
        expect(guards).toContain(RolesGuard);
        expect(
          Reflect.getMetadata(ROLES_KEY, WithdrawController.prototype[method]),
        ).toEqual(['approver']);
        expect(
          Reflect.getMetadata(
            PERMISSIONS_KEY,
            WithdrawController.prototype[method],
          ),
        ).toEqual(['withdraw:approve']);
      },
    );
  });

  // Play Integrity v1: every customer route that moves money, or redirects
  // where it goes, carries PlayIntegrityGuard LAST — after authentication, so a
  // nonce is only ever consumed for a signed-in member (the app retries a 401
  // with the same headers) — and names the action its nonce must be minted for.
  describe('Play Integrity on the money routes', () => {
    const MONEY_ROUTES = [
      ['getSign', 'withdraw.signature', false, false],
      ['create', 'withdraw.create', false, false],
      ['createManualRequest', 'withdraw.manual', true, false],
      ['createBankTransfer', 'withdraw.bank_transfer', false, false],
      ['createWithdrawMethod', 'withdraw.method_create', false, false],
      ['updateMethodData', 'withdraw.method_update', false, false],
      ['correctPayoutDetails', 'withdraw.payout_details', false, true],
    ] as const;

    it.each(MONEY_ROUTES)(
      '%s > runs Firebase, Terms[, RateLimit], then PlayIntegrityGuard as %s',
      (method, action, tokenOptional, rateLimited) => {
        expect(
          Reflect.getMetadata(
            GUARDS_METADATA,
            WithdrawController.prototype[method],
          ),
        ).toEqual([
          FirebaseAuthGuard,
          TermsAcceptanceGuard,
          ...(rateLimited ? [RateLimitGuard] : []),
          PlayIntegrityGuard,
        ]);
        expect(
          Reflect.getMetadata(
            PLAY_INTEGRITY_ACTION_KEY,
            WithdrawController.prototype[method],
          ),
        ).toEqual({ action, tokenOptional });
      },
    );

    it('leaves every other route without the guard or an action', () => {
      const guarded = new Set<string>(MONEY_ROUTES.map(([method]) => method));
      for (const method of Object.getOwnPropertyNames(
        WithdrawController.prototype,
      )) {
        if (method === 'constructor' || guarded.has(method)) continue;
        const handler = (
          WithdrawController.prototype as unknown as Record<string, unknown>
        )[method];
        if (typeof handler !== 'function') continue;
        const guards = (Reflect.getMetadata(GUARDS_METADATA, handler) ??
          []) as unknown[];
        expect({
          method,
          hasGuard: guards.includes(PlayIntegrityGuard),
        }).toEqual({ method, hasGuard: false });
        expect(
          Reflect.getMetadata(PLAY_INTEGRITY_ACTION_KEY, handler),
        ).toBeUndefined();
      }
    });
  });

  describe('createBankTransfer', () => {
    it('createBankTransfer > given a withdraw body > then service is called with (body, callerSub)', async () => {
      const body: CreateWithdrawDto = {
        amount_net: 50,
        amount_total: 50,
        currency: 'THB',
      };

      await controller.createBankTransfer(
        reqWithUser('owner-1'),
        body,
        'idem-1',
      );

      expect(service.createBankTransfer).toHaveBeenCalledWith(
        body,
        'owner-1',
        'idem-1',
      );
    });
  });

  // Follow-up to #2842: the create routes answer with the stored record, and an
  // idempotent retry can return an older row that already carries staff notes
  // and admin ids. Each member create route projects that record.
  describe('member withdraw writes (allowlist)', () => {
    const reviewedRow = () => storedWithdraw({ status: 'rejected' });

    function expectMemberRecord(record: unknown) {
      const json = JSON.stringify(record);
      expect(json).not.toContain(STAFF_ONLY_MARKER);
      for (const field of STAFF_ONLY_WITHDRAW_FIELDS) {
        expect(json).not.toContain(`"${field}"`);
      }
      for (const key of Object.keys(record as object)) {
        expect(MEMBER_WITHDRAW_FIELDS).toContain(key);
      }
    }

    it('create > given a replayed command row with staff-only fields > then the envelope stays and the record is projected', async () => {
      service.create.mockResolvedValue({
        message: 'Withdraw request created',
        data: reviewedRow(),
        status: 'success',
        reused: true,
      } as never);

      const result = (await controller.create(
        reqWithUser('owner-1'),
        { amount_net: 50, currency: 'USDT' },
        'onchain-command-1',
      )) as { data: unknown; status: string; reused: boolean };

      expect(result).toMatchObject({ status: 'success', reused: true });
      expectMemberRecord(result.data);
    });

    it('createBankTransfer > given a replayed command row with staff-only fields > then the envelope stays and the record is projected', async () => {
      service.createBankTransfer.mockResolvedValue({
        message: 'Withdraw request created',
        data: reviewedRow(),
        status: 'success',
        reused: true,
      } as never);

      const result = (await controller.createBankTransfer(
        reqWithUser('owner-1'),
        { amount_net: 50, amount_total: 50, currency: 'THB' },
        'idem-1',
      )) as { data: { _id: unknown }; status: string; reused: boolean };

      expect(result).toMatchObject({ status: 'success', reused: true });
      expect(String(result.data._id)).toBe('6a1000000000000000000001');
      expectMemberRecord(result.data);
    });

    it('createManualRequest > given a replayed command row with staff-only fields > then success and reused stay and the record is projected', async () => {
      service.createManualWithdrawRequest.mockResolvedValue({
        success: true,
        data: reviewedRow(),
        reused: true,
      } as never);

      const result = (await controller.createManualRequest(
        reqWithUser('owner-1'),
        { address: '0x' + 'a'.repeat(40), currency: 'USDT', amount: 12.5 },
        'manual-idem-1',
      )) as { data: unknown; success: boolean; reused: boolean };

      expect(result).toMatchObject({ success: true, reused: true });
      expectMemberRecord(result.data);
    });
  });

  describe('findAll', () => {
    it('findAll > reads page, limit and search from the query string, not from (absent) route params', () => {
      const args = Reflect.getMetadata(
        ROUTE_ARGS_METADATA,
        WithdrawController,
        'findAll',
      ) as Record<string, unknown>;
      const kinds = Object.keys(args).map((key) => Number(key.split(':')[0]));

      expect(kinds).toContain(RouteParamtypes.QUERY);
      expect(kinds).not.toContain(RouteParamtypes.PARAM);
    });

    it('findAll > given query params and authed user > then service.findAll is called with (params, callerSub)', async () => {
      const params: GetWithdrawTransactionsDTO = { page: 2, limit: 10 };

      const result = await controller.findAll(params, reqWithUser('owner-1'));

      expect(service.findAll).toHaveBeenCalledWith(params, 'owner-1');
      expect(result).toEqual({ data: [], total: 0 });
    });
  });

  describe('withdrawDetail (IDOR-scoped)', () => {
    // IDOR fix: the detail read MUST be scoped to the requester so a user can
    // only fetch their own withdrawal. The controller must forward the
    // requester sub as the second argument; dropping it would re-open the
    // leak of email/mobile/amount/tx_hash for ANY ObjectId.
    it('withdrawDetail > given an authed requester > then it scopes the lookup to (id, requesterSub)', async () => {
      await controller.withdrawDetail(
        reqWithUser('requester-1'),
        'withdraw-42',
      );

      expect(service.detailWithdraw).toHaveBeenCalledWith(
        'withdraw-42',
        'requester-1',
      );
    });

    it('withdrawDetail > given no user on the request > then requesterId is forwarded as undefined (service decides)', async () => {
      await controller.withdrawDetail(reqWithUser(undefined), 'withdraw-42');

      expect(service.detailWithdraw).toHaveBeenCalledWith(
        'withdraw-42',
        undefined,
      );
    });
  });

  // Follow-up to #2842: the member withdraw reads returned whole withdraw
  // documents, so staff notes, admin ids and signing internals reached the
  // customer app. Each member route now answers with the allowlist in
  // `member-withdraw.ts`; the admin route keeps the full record.
  describe('member withdraw reads (allowlist)', () => {
    function expectNoStaffOnlyData(result: unknown) {
      const json = JSON.stringify(result);
      expect(json).not.toContain(STAFF_ONLY_MARKER);
      for (const field of STAFF_ONLY_WITHDRAW_FIELDS) {
        expect(json).not.toContain(`"${field}"`);
      }
    }

    it('listCheckWithdraw > given stored rows with staff-only fields > then none reach the member JSON', async () => {
      service.listCheckWithdrawNew.mockResolvedValue(
        storedListCheck() as never,
      );

      const result = await controller.listCheckWithdraw(
        reqWithUser('user-self'),
      );

      expectNoStaffOnlyData(result);
      expect(result.withdrawList).toHaveLength(3);
      for (const row of result.withdrawList) {
        for (const key of Object.keys(row)) {
          expect(MEMBER_WITHDRAW_FIELDS).toContain(key);
        }
      }
    });

    it('listCheckWithdraw > given the full result > then balances, totals and row amounts are identical', async () => {
      const full = storedListCheck();
      service.listCheckWithdrawNew.mockResolvedValue(full as never);

      const result = await controller.listCheckWithdraw(
        reqWithUser('user-self'),
      );

      expect(result.totalsByStatusAndCurrency).toBe(
        full.totalsByStatusAndCurrency,
      );
      expect(result.withdrawSumThbApproved).toBe(full.withdrawSumThbApproved);
      expect(result.withdrawSumThbPending).toBe(full.withdrawSumThbPending);
      expect(result.withdrawSumByCurrency).toBe(full.withdrawSumByCurrency);
      expect(result.allConversions).toBe(full.allConversions);
      expect(
        result.withdrawList.map((row) => [
          String(row._id),
          row.amount_net,
          row.amount_total,
          row.currency,
          row.status,
        ]),
      ).toEqual(
        full.withdrawList.map((row) => [
          String(row._id),
          row.amount_net,
          row.amount_total,
          row.currency,
          row.status,
        ]),
      );
    });

    it('listCheckWithdrawAdmin > given the same rows > then the admin still gets the full document', async () => {
      const full = storedListCheck();
      service.listCheckWithdrawNew.mockResolvedValue(full as never);

      const result = await controller.listCheckWithdrawAdmin(
        reqWithUser('admin-1'),
        'target-user',
      );

      expect(result).toBe(full);
      expect(result.withdrawList[0]).toMatchObject({
        approved_by: expect.stringContaining(STAFF_ONLY_MARKER),
        admin_flag_reason: expect.stringContaining(STAFF_ONLY_MARKER),
        rejection_reason: expect.stringContaining(STAFF_ONLY_MARKER),
        idempotency_key: expect.stringContaining(STAFF_ONLY_MARKER),
      });
      expect(JSON.stringify(result)).toContain(STAFF_ONLY_MARKER);
    });

    it('listCheckWithdrawAdmin > given a request the expiry job ended > then the admin still gets its rejection_code', async () => {
      const full = storedListCheck();
      const ended = {
        ...full.withdrawList[0],
        status: 'rejected',
        rejection_code: 'payout_details_expired',
      };
      service.listCheckWithdrawNew.mockResolvedValue({
        ...full,
        withdrawList: [ended],
      } as never);

      const result = await controller.listCheckWithdrawAdmin(
        reqWithUser('admin-1'),
        'target-user',
      );

      expect(result.withdrawList[0]).toMatchObject({
        status: 'rejected',
        rejection_code: 'payout_details_expired',
      });
    });

    it('PIN (#4661): list-check-admin > given a row with the payout-wallet fields > then the admin gets them and the member list-check does not', async () => {
      const full = storedListCheck();
      const endsAt = new Date('2026-11-01T00:00:00.000Z');
      const flagged = {
        ...full.withdrawList[0],
        method: 'minipay_manual',
        payout_address_differs_from_signin_wallet: true,
        payout_wallet_step_up_method: 'minipay',
        payout_wallet_cooldown_ends_at: endsAt,
      };
      service.listCheckWithdrawNew.mockResolvedValue({
        ...full,
        withdrawList: [flagged],
      } as never);

      const admin = await controller.listCheckWithdrawAdmin(
        reqWithUser('admin-1'),
        'target-user',
      );
      expect(admin.withdrawList[0]).toMatchObject({
        payout_address_differs_from_signin_wallet: true,
        payout_wallet_step_up_method: 'minipay',
        payout_wallet_cooldown_ends_at: endsAt,
      });

      const member = await controller.listCheckWithdraw(
        reqWithUser('user-self'),
      );
      const json = JSON.stringify(member);
      expect(json).not.toContain('payout_address_differs_from_signin_wallet');
      expect(json).not.toContain('payout_wallet_step_up_method');
      expect(json).not.toContain('payout_wallet_cooldown_ends_at');
    });

    it('findAll > given stored rows with staff-only fields > then rows are projected and counters unchanged', async () => {
      const page = {
        data: [storedWithdraw()],
        pagination: { total: 1, page: 1, limit: 10, totalPages: 1 },
        totalAmount: 1230.25,
        pending: 0,
        approved: 0,
        rejected: 0,
      };
      service.findAll.mockResolvedValue(page as never);

      const result = await controller.findAll(
        { page: 1, limit: 10 },
        reqWithUser('owner-1'),
      );

      expectNoStaffOnlyData(result);
      expect(result).toMatchObject({
        pagination: page.pagination,
        totalAmount: 1230.25,
      });
      expect(result.data[0]).toMatchObject({
        _id: page.data[0]._id,
        status: 'awaiting_payout_details',
        createdAt: page.data[0].createdAt,
      });
    });

    it('withdrawDetail > given a populated stored row > then the member projection without user or staff data', async () => {
      service.detailWithdraw.mockResolvedValue({
        ...storedWithdraw(),
        user_id: {
          _id: '6a10000000000000000000aa',
          email: 'member@example.com',
          mobile: '+66800000000',
        },
      } as never);

      const result = await controller.withdrawDetail(
        reqWithUser('requester-1'),
        'withdraw-42',
      );

      expectNoStaffOnlyData(result);
      expect(result).not.toHaveProperty('user_id');
      expect(result).toMatchObject({ amount_net: 1230.25, currency: 'THB' });
    });

    it('withdrawDetail > given no row for this member > then null', async () => {
      service.detailWithdraw.mockResolvedValue(null as never);

      await expect(
        controller.withdrawDetail(reqWithUser('requester-1'), 'withdraw-42'),
      ).resolves.toBeNull();
    });
  });

  describe('withdraw-method routes', () => {
    it('createWithdrawMethod > given a method body > then service is called with (body, callerSub)', async () => {
      const body = {
        account_no: 123,
        account_name: 'Alice',
        bank_name: 'KBANK',
        bank_code: '004',
        is_default: false,
      } as unknown as CreateWithdrawMethod;

      await controller.createWithdrawMethod(body, reqWithUser('owner-1'));

      expect(service.createWithdrawMethod).toHaveBeenCalledWith(
        body,
        'owner-1',
      );
    });

    it('getMethodList > given an authed user > then service is scoped to the caller sub', async () => {
      await controller.getMethodList(reqWithUser('owner-1'));
      expect(service.getMethodList).toHaveBeenCalledWith('owner-1');
    });

    it('getMethodId > given a method id > then service.getMethodId is scoped to (id, caller sub) — IDOR guard', () => {
      const result = controller.getMethodId('m-1', reqWithUser('owner-1'));
      expect(service.getMethodId).toHaveBeenCalledWith('m-1', 'owner-1');
      expect(result).toEqual({ _id: 'm1' });
    });

    it('getBankList > then it delegates to service.getBankList', () => {
      const result = controller.getBankList();
      expect(service.getBankList).toHaveBeenCalledTimes(1);
      expect(result).toEqual([{ code: '004', name: 'KBANK' }]);
    });

    it('deleteMethodData > given a method id > then service.deleteMethodData is scoped to (id, caller sub) — IDOR guard', async () => {
      await controller.deleteMethodData('m-1', reqWithUser('owner-1'));
      expect(service.deleteMethodData).toHaveBeenCalledWith('m-1', 'owner-1');
    });

    it('updateMethodData > given an id and body > then service.updateMethodData is scoped to (id, caller sub, body) — IDOR guard', async () => {
      const body = {
        account_no: 1,
        account_name: 'Bob',
        bank_name: 'SCB',
        bank_code: '014',
        is_default: true,
      } as unknown as CreateWithdrawMethod;

      await controller.updateMethodData('m-1', body, reqWithUser('owner-1'));

      expect(service.updateMethodData).toHaveBeenCalledWith(
        'm-1',
        'owner-1',
        body,
      );
    });

    it('correctPayoutDetails > given a body > then service.correctPayoutDetails is scoped to (caller sub, body) — IDOR guard', async () => {
      const body = {
        account_number: '1234567890',
        account_name: 'Somchai',
        bank_name: 'Krungthai',
      };

      await controller.correctPayoutDetails(
        body as never,
        reqWithUser('owner-1'),
      );

      expect(service.correctPayoutDetails).toHaveBeenCalledWith(
        'owner-1',
        body,
      );
    });
  });

  describe('signature', () => {
    it('getSign > given a sign DTO > then it binds the request to the authenticated subject', async () => {
      const dto: GETSignDTO = {
        userid: 'u1',
        userAddress: '0x' + 'a'.repeat(40),
        totalCashbackAmount: '100',
        conversionIdHashes: ['1'],
        expireAt: String(Math.floor(Date.now() / 1000) + 300),
        chain: 42220,
      };

      await controller.getSign(reqWithUser('u1'), dto);

      expect(service.getSign).toHaveBeenCalledWith(dto, 'u1');
    });

    it('getSign > given no authenticated subject > then it forwards no fallback identity', async () => {
      const dto = {
        userid: 'attacker-controlled',
        userAddress: '0x' + 'a'.repeat(40),
        totalCashbackAmount: '100',
        conversionIdHashes: ['1'],
        expireAt: String(Math.floor(Date.now() / 1000) + 300),
        chain: 42220,
      } as GETSignDTO;

      await controller.getSign(reqWithUser(undefined), dto);

      expect(service.getSign).toHaveBeenCalledWith(dto, undefined);
    });
  });

  describe('admin reward routes', () => {
    it('adminAddRewardConversion > then it delegates to adminAddRewardConversionForQuest', async () => {
      await controller.adminAddRewardConversion(reqWithUser('admin-1'));
      expect(service.adminAddRewardConversionForQuest).toHaveBeenCalledWith(
        HQ_ACCESS,
      );
    });

    it('createRewardList > given a reward-list body > then service.createRewardList is called with it', async () => {
      const body: RequestCreateRewardList = {
        list: [{ rank: 1, reward: 1000, currency: 'THB' }],
      };

      await controller.createRewardList(body, reqWithUser('admin-1'));

      expect(service.createRewardList).toHaveBeenCalledWith(body, HQ_ACCESS);
    });

    it('createConversionReward > forwards the stable command key and authenticated admin actor', async () => {
      const body: RequestCreateConversionReward = {
        reward_type: 'quest',
        reward_amount: 100 as unknown as number,
        reward_currency: 'THB',
        user: 'email',
      };
      const req = {
        user: {
          sub: 'admin-1',
          email: 'operator@gogocash.co',
          role: 'superadmin',
        },
      } as unknown as Request;

      await controller.createConversionReward(
        req,
        body,
        'reward-command-2026-08-09-001',
        'admin-1',
      );

      expect(service.createConversionReward).toHaveBeenCalledWith(
        body,
        'reward-command-2026-08-09-001',
        {
          id: 'admin-1',
          label: 'operator@gogocash.co',
          role: 'superadmin',
          // #5862 R-M1: the admin email, for the own-account refusal.
          email: 'operator@gogocash.co',
        },
        HQ_ACCESS,
      );
    });

    it.each([undefined, '', 'admin-2'])(
      'createConversionReward > given expected actor %p > refuses before the money service',
      async (expectedAdminId) => {
        const req = {
          user: {
            sub: 'admin-1',
            email: 'operator@gogocash.co',
            role: 'superadmin',
          },
        } as unknown as Request;

        await expect(
          controller.createConversionReward(
            req,
            {
              reward_type: 'quest',
              reward_amount: 100,
              reward_currency: 'THB',
              user: '507f1f77bcf86cd799439011',
            },
            'reward-command-2026-08-09-001',
            expectedAdminId,
          ),
        ).rejects.toMatchObject({
          status: 409,
          response: { code: 'ADMIN_ACTOR_PRECONDITION_FAILED' },
        });

        expect(service.createConversionReward).not.toHaveBeenCalled();
      },
    );

    it('distributeQuestRank > forwards the reviewed rank, reason, command key, and actor', async () => {
      const body = {
        quest_id: '507f1f77bcf86cd799439011',
        rank: 1,
        user: '507f1f77bcf86cd799439012',
        expected_amount: 1200,
        expected_currency: 'THB',
        reason: 'Paid by hand after the board fix',
      };
      const req = {
        user: {
          sub: 'admin-1',
          email: 'operator@gogocash.co',
          role: 'superadmin',
        },
      } as unknown as Request;

      await controller.distributeQuestRank(
        req,
        body,
        'legacy:quest:507f1f77bcf86cd799439011:rank:1:user:507f1f77bcf86cd799439012',
        'admin-1',
      );

      expect(service.distributeQuestRank).toHaveBeenCalledWith(
        body,
        'legacy:quest:507f1f77bcf86cd799439011:rank:1:user:507f1f77bcf86cd799439012',
        {
          id: 'admin-1',
          label: 'operator@gogocash.co',
          role: 'superadmin',
          // #5862 R-M1: the admin email, for the own-account refusal.
          email: 'operator@gogocash.co',
        },
        HQ_ACCESS,
      );
    });
  });

  it('marks the native MyCashback eligibility POST as read-only for the session gate', () => {
    expect(
      Reflect.getMetadata(
        ADMIN_READ_OPERATION_KEY,
        WithdrawController.prototype.checkWithdrawMyCashbackAdmin,
      ),
    ).toBe(true);
  });

  it('marks the native GGC eligibility POST as read-only for the session gate', () => {
    expect(
      Reflect.getMetadata(
        ADMIN_READ_OPERATION_KEY,
        WithdrawController.prototype.checkWithdrawGGCAdmin,
      ),
    ).toBe(true);
  });

  it('deleteUserData > forwards the member id, the signed-in admin and the admin scope (#4066)', async () => {
    const req = {
      user: { sub: 'admin-1', username: 'Owner', role: 'superadmin' },
      headers: {},
    } as unknown as Request;

    await controller.deleteUserData(
      { userId: '69520564e1e210338c1d2b87' },
      req,
    );

    expect(erasure.scheduleErasure).toHaveBeenCalledWith(
      '69520564e1e210338c1d2b87',
      { id: 'admin-1', label: 'Owner', role: 'superadmin' },
      HQ_ACCESS,
    );
  });

  it('DeleteWithdrawUserDataDto > accepts a 24-hex member id and refuses anything else (#4066)', async () => {
    expect(
      await validate(
        plainToInstance(DeleteWithdrawUserDataDto, {
          userId: '69520564e1e210338c1d2b87',
        }),
      ),
    ).toHaveLength(0);
    for (const userId of ['abc', '', 123, undefined]) {
      expect(
        await validate(plainToInstance(DeleteWithdrawUserDataDto, { userId })),
      ).not.toHaveLength(0);
    }
  });
});
