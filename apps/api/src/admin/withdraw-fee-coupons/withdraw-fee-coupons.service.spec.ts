import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { getConnectionToken, getModelToken } from '@nestjs/mongoose';
import { Types } from 'mongoose';
import { WithdrawFeeCouponsService } from './withdraw-fee-coupons.service';
import {
  TRANSACTION_PORT_PROVIDER,
  mongoSessionOf,
} from 'src/data-access/transaction.mongo.adapter';
import { WITHDRAW_FEE_COUPONS_PORT_PROVIDER } from './withdraw-fee-coupons.mongo.adapter';
import { WithdrawFeeCoupon } from 'src/withdraw/schemas/withdraw-fee-coupon.schema';
import { AdminActivityService } from '../activity/admin-activity.service';
import {
  ADMIN_GEO_OUT_OF_SCOPE,
  HQ_ACCESS,
  type AdminGeoAccess,
} from '../scope/admin-geo-scope';
import {
  CreateWithdrawFeeCouponDto,
  UpdateWithdrawFeeCouponDto,
} from './dto/withdraw-fee-coupon.dto';

describe('WithdrawFeeCouponsService', () => {
  const actor = {
    id: 'admin-1',
    label: 'ops@gogocash.co',
    role: 'superadmin',
  };
  const supportActor = { ...actor, role: 'support' };
  const approverActor = { ...actor, role: 'approver' };
  const superadminActor = { ...actor, role: 'superadmin' };
  const create = jest.fn();
  const find = jest.fn();
  const countDocuments = jest.fn();
  const findById = jest.fn();
  const append = jest.fn().mockResolvedValue(undefined);
  const recordedSessions: unknown[] = [];
  const appendRequired = jest.fn(async (_entry?: unknown, tx?: unknown) => {
    if (tx && typeof tx === 'object' && 'kind' in tx) {
      recordedSessions.push(mongoSessionOf(tx as never));
    }
  });
  const withTransaction = jest.fn();
  const endSession = jest.fn().mockResolvedValue(undefined);
  const session = { withTransaction, endSession };
  const startSession = jest.fn().mockResolvedValue(session);

  beforeEach(async () => {
    create.mockReset();
    find.mockReset();
    countDocuments.mockReset();
    findById.mockReset();
    append.mockClear();
    appendRequired
      .mockReset()
      .mockImplementation(async (_entry?: unknown, tx?: unknown) => {
        if (tx && typeof tx === 'object' && 'kind' in tx) {
          recordedSessions.push(mongoSessionOf(tx as never));
        }
      });
    recordedSessions.length = 0;
    withTransaction
      .mockReset()
      .mockImplementation(async (callback: () => Promise<void>) => callback());
    endSession.mockClear();
    startSession.mockClear();
  });

  async function buildService() {
    const moduleRef = await Test.createTestingModule({
      providers: [
        WithdrawFeeCouponsService,
        // #6405 Part Q1a, PR B: the model and the connection below are
        // reached through the port's MongoDB adapter and TransactionPort.
        WITHDRAW_FEE_COUPONS_PORT_PROVIDER,
        TRANSACTION_PORT_PROVIDER,
        {
          provide: getModelToken(WithdrawFeeCoupon.name),
          useValue: {
            create,
            find,
            countDocuments,
            findById,
          },
        },
        {
          provide: AdminActivityService,
          useValue: { append, appendRequiredInTx: appendRequired },
        },
        { provide: getConnectionToken(), useValue: { startSession } },
      ],
    }).compile();
    return moduleRef.get(WithdrawFeeCouponsService);
  }

  const boundedCreateDto = (): CreateWithdrawFeeCouponDto => ({
    code: 'SAVE10',
    name: 'Save ten',
    discount_mode: 'percent',
    discount_value: 10,
    unlimited_quantity: false,
    quantity: 100,
    start_at: '2026-01-01T00:00:00.000Z',
    end_at: '2026-12-31T00:00:00.000Z',
  });

  function mockCreatedCoupon(overrides: Partial<WithdrawFeeCoupon> = {}): void {
    const value = {
      _id: new Types.ObjectId(),
      code: 'SAVE10',
      discount_mode: 'percent',
      discount_value: 10,
      currency: 'THB',
      unlimited_quantity: false,
      quantity: 100,
      ...overrides,
    };
    const document = { toObject: () => value };
    create.mockImplementation(async (payload: unknown) =>
      Array.isArray(payload) ? [document] : document,
    );
  }

  function existingCoupon(overrides: Partial<WithdrawFeeCoupon> = {}) {
    const value = {
      _id: new Types.ObjectId(),
      code: 'SAVE10',
      name: 'Save ten',
      description: undefined,
      discount_mode: 'percent' as const,
      discount_value: 10,
      currency: 'THB',
      start_at: new Date('2026-01-01T00:00:00.000Z'),
      end_at: new Date('2026-12-31T00:00:00.000Z'),
      disabled: false,
      quantity: 100,
      quantity_used: 0,
      unlimited_quantity: false,
      usage_per_user: 1,
      applies_to: ['bank_transfer'],
      min_withdraw_amount: 0,
      ...overrides,
    };
    return {
      ...value,
      save: jest.fn().mockResolvedValue(undefined),
      toObject: jest.fn(() => ({ ...value })),
    };
  }

  it('create > given fixed mode without discount_value > then rejects', async () => {
    const service = await buildService();
    await expect(
      service.create(
        {
          code: 'SAVE10',
          name: 'Save',
          discount_mode: 'fixed',
          start_at: '2026-01-01T00:00:00.000Z',
          end_at: '2026-12-31T00:00:00.000Z',
        },
        actor,
        HQ_ACCESS,
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(create).not.toHaveBeenCalled();
  });

  it('create > given limited inventory without quantity > then rejects', async () => {
    const service = await buildService();
    await expect(
      service.create(
        {
          code: 'LIMITED1',
          name: 'Limited',
          discount_mode: 'waive',
          unlimited_quantity: false,
          start_at: '2026-01-01T00:00:00.000Z',
          end_at: '2026-12-31T00:00:00.000Z',
        },
        actor,
        HQ_ACCESS,
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(create).not.toHaveBeenCalled();
  });

  it('list > given regex metacharacters in search > then escapes them in the filter', async () => {
    const service = await buildService();
    find.mockReturnValue({
      sort: () => ({
        skip: () => ({
          limit: () => ({
            lean: jest.fn().mockResolvedValue([]),
          }),
        }),
      }),
    });
    countDocuments.mockResolvedValue(0);

    await service.list({ search: 'SAVE.*' }, HQ_ACCESS);

    expect(find).toHaveBeenCalledWith({
      $or: [
        { code: { $regex: 'SAVE\\.\\*', $options: 'i' } },
        { name: { $regex: 'SAVE\\.\\*', $options: 'i' } },
      ],
    });
  });

  it('create > given waive mode > then persists with discount_value 0', async () => {
    const service = await buildService();
    mockCreatedCoupon({
      code: 'FREEFEE',
      discount_mode: 'waive',
      discount_value: 0,
    });

    const result = await service.create(
      {
        code: 'freefee',
        name: 'Free fee',
        discount_mode: 'waive',
        start_at: '2026-01-01T00:00:00.000Z',
        end_at: '2026-12-31T00:00:00.000Z',
      },
      actor,
      HQ_ACCESS,
    );

    expect(create).toHaveBeenCalledWith(
      [
        expect.objectContaining({
          code: 'FREEFEE',
          discount_mode: 'waive',
          discount_value: 0,
          applies_to: ['bank_transfer'],
        }),
      ],
      { session },
    );
    expect(result).toMatchObject({ code: 'FREEFEE' });
    expect(appendRequired).toHaveBeenCalledWith(
      expect.objectContaining({
        actor_type: 'admin',
        actor_id: actor.id,
        actor_label: actor.label,
      }),
      expect.objectContaining({ kind: 'transaction-token' }),
    );
    expect(recordedSessions).toEqual([session]);
  });

  it.each([
    ['quantity', 1.5],
    ['usage_per_user', 1.5],
  ] as const)(
    'create > rejects fractional %s in the service boundary',
    async (property, value) => {
      const service = await buildService();

      await expect(
        service.create(
          {
            code: 'FRACTION',
            name: 'Fractional',
            discount_mode: 'waive',
            unlimited_quantity: property === 'quantity' ? false : true,
            start_at: '2026-01-01T00:00:00.000Z',
            end_at: '2026-12-31T00:00:00.000Z',
            [property]: value,
          },
          actor,
          HQ_ACCESS,
        ),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(create).not.toHaveBeenCalled();
    },
  );

  describe('role-sensitive create authorization', () => {
    it.each(['support', 'editor'])(
      'denies bounded coupon creation to %s',
      async (role) => {
        const service = await buildService();
        mockCreatedCoupon();

        await expect(
          service.create(boundedCreateDto(), { ...actor, role }, HQ_ACCESS),
        ).rejects.toBeInstanceOf(ForbiddenException);
        expect(create).not.toHaveBeenCalled();
      },
    );

    it('allows an approver to create a bounded partial-discount coupon', async () => {
      const service = await buildService();
      mockCreatedCoupon();

      await expect(
        service.create(boundedCreateDto(), approverActor, HQ_ACCESS),
      ).resolves.toMatchObject({ code: 'SAVE10' });
      expect(create).toHaveBeenCalledWith(
        [expect.objectContaining({ code: 'SAVE10' })],
        { session },
      );
      expect(appendRequired).toHaveBeenCalledWith(
        expect.objectContaining({ action: 'fee_coupon.created' }),
        expect.objectContaining({ kind: 'transaction-token' }),
      );
      expect(withTransaction).toHaveBeenCalledTimes(1);
      expect(endSession).toHaveBeenCalledTimes(1);
    });

    it.each([
      {
        label: 'unlimited',
        patch: { unlimited_quantity: true, quantity: undefined },
      },
      {
        label: 'waive mode',
        patch: { discount_mode: 'waive' as const, discount_value: undefined },
      },
      {
        label: '100 percent',
        patch: { discount_mode: 'percent' as const, discount_value: 100 },
      },
      {
        // Large fixed discounts cap to baseFee and become a full waive.
        label: 'large fixed',
        patch: {
          discount_mode: 'fixed' as const,
          discount_value: 1_000_000,
        },
      },
      {
        label: 'any fixed discount',
        patch: { discount_mode: 'fixed' as const, discount_value: 10 },
      },
    ])('denies $label coupon creation to an approver', async ({ patch }) => {
      const service = await buildService();
      mockCreatedCoupon();

      await expect(
        service.create(
          { ...boundedCreateDto(), ...patch },
          approverActor,
          HQ_ACCESS,
        ),
      ).rejects.toBeInstanceOf(ForbiddenException);
      expect(create).not.toHaveBeenCalled();
    });

    it('allows a superadmin to create an unlimited full-waiver coupon', async () => {
      const service = await buildService();
      mockCreatedCoupon({
        discount_mode: 'waive',
        discount_value: 0,
        unlimited_quantity: true,
        quantity: undefined,
      });

      await expect(
        service.create(
          {
            ...boundedCreateDto(),
            discount_mode: 'waive',
            discount_value: undefined,
            unlimited_quantity: true,
            quantity: undefined,
          },
          superadminActor,
          HQ_ACCESS,
        ),
      ).resolves.toMatchObject({
        discount_mode: 'waive',
        unlimited_quantity: true,
      });
    });

    it('aborts creation when the required audit append fails', async () => {
      const service = await buildService();
      mockCreatedCoupon();
      appendRequired.mockRejectedValueOnce(new Error('audit unavailable'));

      await expect(
        service.create(boundedCreateDto(), approverActor, HQ_ACCESS),
      ).rejects.toThrow('audit unavailable');
      expect(withTransaction).toHaveBeenCalledTimes(1);
      expect(appendRequired).toHaveBeenCalledWith(
        expect.objectContaining({ action: 'fee_coupon.created' }),
        expect.objectContaining({ kind: 'transaction-token' }),
      );
      expect(endSession).toHaveBeenCalledTimes(1);
    });
  });

  describe('role-sensitive update authorization', () => {
    const couponId = new Types.ObjectId().toHexString();

    it('denies support before loading or changing the coupon', async () => {
      const service = await buildService();

      await expect(
        service.update(couponId, { name: 'Renamed' }, supportActor, HQ_ACCESS),
      ).rejects.toBeInstanceOf(ForbiddenException);
      expect(findById).not.toHaveBeenCalled();
    });

    it('allows an approver to update a bounded partial-discount coupon', async () => {
      const service = await buildService();
      const coupon = existingCoupon();
      findById.mockResolvedValue(coupon);

      await expect(
        service.update(couponId, { name: 'Renamed' }, approverActor, HQ_ACCESS),
      ).resolves.toMatchObject({ name: 'Save ten' });
      expect(findById).toHaveBeenCalledWith(couponId, null, { session });
      expect(coupon.save).toHaveBeenCalledWith({ session });
      expect(appendRequired).toHaveBeenCalledWith(
        expect.objectContaining({ action: 'fee_coupon.updated' }),
        expect.objectContaining({ kind: 'transaction-token' }),
      );
      expect(withTransaction).toHaveBeenCalledTimes(1);
      expect(endSession).toHaveBeenCalledTimes(1);
    });

    it.each([
      {
        label: 'unlimited',
        dto: { unlimited_quantity: true },
      },
      {
        label: 'waive mode',
        dto: { discount_mode: 'waive' as const },
      },
      {
        label: '100 percent',
        dto: { discount_mode: 'percent' as const, discount_value: 100 },
      },
      {
        label: 'fixed discount',
        dto: { discount_mode: 'fixed' as const, discount_value: 10 },
      },
    ] satisfies Array<{ label: string; dto: UpdateWithdrawFeeCouponDto }>)(
      'denies an approver updating a coupon to $label',
      async ({ dto }) => {
        const service = await buildService();
        const coupon = existingCoupon();
        findById.mockResolvedValue(coupon);

        await expect(
          service.update(couponId, dto, approverActor, HQ_ACCESS),
        ).rejects.toBeInstanceOf(ForbiddenException);
        expect(coupon.save).not.toHaveBeenCalled();
      },
    );

    it('allows a superadmin to update a coupon to unlimited full waiver', async () => {
      const service = await buildService();
      const coupon = existingCoupon();
      findById.mockResolvedValue(coupon);

      await expect(
        service.update(
          couponId,
          { discount_mode: 'waive', unlimited_quantity: true },
          superadminActor,
          HQ_ACCESS,
        ),
      ).resolves.toMatchObject({ code: 'SAVE10' });
      expect(coupon.save).toHaveBeenCalledTimes(1);
    });

    it('aborts an update when the required audit append fails', async () => {
      const service = await buildService();
      const coupon = existingCoupon();
      findById.mockResolvedValue(coupon);
      appendRequired.mockRejectedValueOnce(new Error('audit unavailable'));

      await expect(
        service.update(couponId, { name: 'Renamed' }, approverActor, HQ_ACCESS),
      ).rejects.toThrow('audit unavailable');
      expect(coupon.save).toHaveBeenCalledWith({ session });
      expect(appendRequired).toHaveBeenCalledWith(
        expect.objectContaining({ action: 'fee_coupon.updated' }),
        expect.objectContaining({ kind: 'transaction-token' }),
      );
      expect(withTransaction).toHaveBeenCalledTimes(1);
      expect(endSession).toHaveBeenCalledTimes(1);
    });
  });

  /*
   * #5216: an Admin may switch off any coupon. A write whose only key is
   * `disabled: true` skips the Super Admin rule, whatever the coupon's kind.
   * Switching on, and a write that sends any other key (even one equal to
   * the stored value, or null), keep it. Rank and scope still refuse first.
   */
  describe('switch off by any admin who may write (#5216)', () => {
    const couponId = new Types.ObjectId().toHexString();
    const SUPERADMIN_WORDS =
      'Unlimited, waive, fixed, and 100% fee coupons require a superadmin.';
    const NO_PERMISSION =
      "You don't have permission to manage withdraw fee coupons.";
    const COUNTRY_TEAMS =
      'Country teams cannot change worldwide brand settings.';
    const WAIVER_NO_LIMIT: Partial<WithdrawFeeCoupon> = {
      discount_mode: 'waive',
      discount_value: 0,
      unlimited_quantity: true,
      quantity: undefined,
    };
    const FIXED: Partial<WithdrawFeeCoupon> = {
      discount_mode: 'fixed',
      discount_value: 10,
    };
    // Every kind only a Super Admin may save (isElevatedCouponPrivilege).
    const ELEVATED: Array<[string, Partial<WithdrawFeeCoupon>]> = [
      ['a waiver with no limit', WAIVER_NO_LIMIT],
      ['a fixed amount with a limit', FIXED],
      [
        'a percent with no limit',
        { unlimited_quantity: true, quantity: undefined },
      ],
      ['100% with a limit', { discount_value: 100 }],
    ];
    const SEA_REGION: AdminGeoAccess = {
      scope: { kind: 'region', regionIds: ['sea'] },
      countrySet: ['TH', 'VN', 'PH', 'LA'],
    };
    const TH_ONLY: AdminGeoAccess = {
      scope: { kind: 'country', countryCodes: ['TH'] },
      countrySet: ['TH'],
    };
    const VN_ONLY: AdminGeoAccess = {
      scope: { kind: 'country', countryCodes: ['VN'] },
      countrySet: ['VN'],
    };
    const EMPTY_ASSIGNMENT: AdminGeoAccess = {
      scope: { kind: 'country', countryCodes: [] },
      countrySet: [],
    };
    const REGION_WITHOUT_TH: AdminGeoAccess = {
      scope: { kind: 'region', regionIds: ['mekong'] },
      countrySet: ['VN', 'LA'],
    };

    /** What a promise rejects with, or 'resolved'. */
    const refusalOf = (promise: Promise<unknown>): Promise<unknown> =>
      promise.then(
        () => 'resolved',
        (error: unknown) => error,
      );

    async function expectSuperadminRule(promise: Promise<unknown>) {
      const refusal = await refusalOf(promise);
      expect(refusal).toBeInstanceOf(ForbiddenException);
      expect((refusal as Error).message).toBe(SUPERADMIN_WORDS);
    }

    // ST1
    it.each(ELEVATED)(
      'lets an Admin switch off %s: only disabled changes, saved and logged with the actor',
      async (_label, kind) => {
        const service = await buildService();
        // Values that differ from every default, so any reset shows.
        const coupon = existingCoupon({
          ...kind,
          description: 'Team code',
          quantity_used: 7,
          usage_per_user: 12,
          applies_to: ['bank_transfer', 'promptpay'],
        });
        const before = { ...coupon };
        findById.mockResolvedValue(coupon);

        await expect(
          service.update(
            couponId,
            { disabled: true },
            approverActor,
            HQ_ACCESS,
          ),
        ).resolves.toMatchObject({ code: 'SAVE10' });

        expect(coupon).toStrictEqual({ ...before, disabled: true });
        expect(findById).toHaveBeenCalledWith(couponId, null, { session });
        expect(coupon.save).toHaveBeenCalledWith({ session });
        expect(appendRequired.mock.calls).toStrictEqual([
          [
            {
              actor_type: 'admin',
              actor_id: 'admin-1',
              actor_label: 'ops@gogocash.co',
              action: 'fee_coupon.updated',
              entity_type: 'withdraw_fee_coupon',
              entity_id: String(before._id),
              summary: 'Updated fee coupon SAVE10',
              metadata: {
                code: 'SAVE10',
                disabled: true,
                discount_mode: before.discount_mode,
              },
            },
            expect.objectContaining({ kind: 'transaction-token' }),
          ],
        ]);
        expect(recordedSessions).toEqual([session]);
        expect(withTransaction).toHaveBeenCalledTimes(1);
        expect(endSession).toHaveBeenCalledTimes(1);
      },
    );

    // ST2
    it.each<
      [string, { id: string; label: string; role: string }, AdminGeoAccess]
    >([
      [
        'an invited Admin (role admin) at head office',
        { ...actor, role: 'admin' },
        HQ_ACCESS,
      ],
      ['an Admin in a region with Thailand', approverActor, SEA_REGION],
    ])(
      'lets %s switch off a waiver with no limit',
      async (_label, who, access) => {
        const service = await buildService();
        const coupon = existingCoupon(WAIVER_NO_LIMIT);
        findById.mockResolvedValue(coupon);

        await expect(
          service.update(couponId, { disabled: true }, who, access),
        ).resolves.toMatchObject({ code: 'SAVE10' });

        expect(coupon.disabled).toBe(true);
        expect(coupon.save).toHaveBeenCalledWith({ session });
        expect(appendRequired).toHaveBeenCalledWith(
          expect.objectContaining({
            action: 'fee_coupon.updated',
            actor_id: 'admin-1',
          }),
          expect.objectContaining({ kind: 'transaction-token' }),
        );
        expect(recordedSessions).toEqual([session]);
      },
    );

    // ST3: rank, then scope, as before, for every scope kind.
    it.each<
      [
        string,
        { id: string; label: string; role: string },
        AdminGeoAccess,
        string,
      ]
    >([
      ['an Editor', supportActor, HQ_ACCESS, NO_PERMISSION],
      [
        'an invited Editor',
        { ...actor, role: 'editor' },
        HQ_ACCESS,
        NO_PERMISSION,
      ],
      ['a viewer', { ...actor, role: 'viewer' }, HQ_ACCESS, NO_PERMISSION],
      [
        'a custom role',
        { ...actor, role: 'coupon_manager' },
        HQ_ACCESS,
        NO_PERMISSION,
      ],
      [
        'an Admin in a country team in Thailand',
        approverActor,
        TH_ONLY,
        COUNTRY_TEAMS,
      ],
      [
        'an Admin in a country team elsewhere',
        approverActor,
        VN_ONLY,
        COUNTRY_TEAMS,
      ],
      [
        'an Admin with an empty assignment',
        approverActor,
        EMPTY_ASSIGNMENT,
        COUNTRY_TEAMS,
      ],
      [
        'an Admin in a region without Thailand',
        approverActor,
        REGION_WITHOUT_TH,
        ADMIN_GEO_OUT_OF_SCOPE,
      ],
    ])(
      'refuses %s a switch off, before any read, transaction or activity row',
      async (_label, who, access, message) => {
        const service = await buildService();
        findById.mockImplementation(() => {
          throw new Error('a refused admin reached the store');
        });

        const refusal = await refusalOf(
          service.update(couponId, { disabled: true }, who, access),
        );

        expect(refusal).toBeInstanceOf(ForbiddenException);
        expect((refusal as Error).message).toBe(message);
        expect(startSession).not.toHaveBeenCalled();
        expect(findById).not.toHaveBeenCalled();
        expect(appendRequired).not.toHaveBeenCalled();
      },
    );

    // ST4
    it.each(ELEVATED)(
      "refuses an Admin's switch on of %s, and a write that sends nothing, with the Super Admin rule",
      async (_label, kind) => {
        const service = await buildService();
        const bodies: UpdateWithdrawFeeCouponDto[] = [
          { disabled: false },
          {},
          { disabled: undefined },
        ];
        for (const dto of bodies) {
          const coupon = existingCoupon({ ...kind, disabled: true });
          const before = { ...coupon };
          findById.mockResolvedValue(coupon);
          await expectSuperadminRule(
            service.update(couponId, dto, approverActor, HQ_ACCESS),
          );
          expect(coupon).toStrictEqual(before);
          expect(coupon.save).not.toHaveBeenCalled();
        }
        expect(appendRequired).not.toHaveBeenCalled();
      },
    );

    // ST5: every other key the update DTO takes, sent with the value the
    // coupon already stores (description '' stores none), and a new amount.
    it.each<[string, UpdateWithdrawFeeCouponDto]>([
      ['name', { name: 'Save ten' }],
      ['description', { description: '' }],
      ['discount_mode', { discount_mode: 'fixed' }],
      ['discount_value', { discount_value: 10 }],
      ['currency', { currency: 'THB' }],
      ['start_at', { start_at: '2026-01-01T00:00:00.000Z' }],
      ['end_at', { end_at: '2026-12-31T00:00:00.000Z' }],
      ['quantity', { quantity: 100 }],
      ['unlimited_quantity', { unlimited_quantity: false }],
      ['usage_per_user', { usage_per_user: 1 }],
      ['applies_to', { applies_to: ['bank_transfer'] }],
      ['min_withdraw_amount', { min_withdraw_amount: 0 }],
      ['a new discount_value', { discount_value: 5 }],
    ])(
      "refuses an Admin's switch off of a fixed amount that also sends %s, with the Super Admin rule",
      async (_key, extra) => {
        const service = await buildService();
        const coupon = existingCoupon(FIXED);
        const before = { ...coupon };
        findById.mockResolvedValue(coupon);

        await expectSuperadminRule(
          service.update(
            couponId,
            { disabled: true, ...extra },
            approverActor,
            HQ_ACCESS,
          ),
        );

        expect(coupon).toStrictEqual(before);
        expect(coupon.save).not.toHaveBeenCalled();
        expect(appendRequired).not.toHaveBeenCalled();
      },
    );

    // ST5b: a write with another key keeps today's rule both ways, so an
    // Admin may still switch off a coupon in the write that makes it a
    // limited percent below 100 (k5158 review L4).
    it("still takes an Admin's switch off that also makes a waiver a limited percent below 100", async () => {
      const service = await buildService();
      const coupon = existingCoupon(WAIVER_NO_LIMIT);
      findById.mockResolvedValue(coupon);

      await expect(
        service.update(
          couponId,
          {
            disabled: true,
            discount_mode: 'percent',
            discount_value: 1,
            unlimited_quantity: false,
            quantity: 1,
          },
          approverActor,
          HQ_ACCESS,
        ),
      ).resolves.toMatchObject({ code: 'SAVE10' });

      expect(coupon).toMatchObject({
        disabled: true,
        discount_mode: 'percent',
        discount_value: 1,
        unlimited_quantity: false,
        quantity: 1,
      });
    });

    // ST6: a key sent as null counts as sent.
    it.each<[string, UpdateWithdrawFeeCouponDto]>([
      ['min_withdraw_amount', { min_withdraw_amount: null }],
      ['applies_to', { applies_to: null }],
      ['unlimited_quantity', { unlimited_quantity: null }],
    ])(
      "refuses an Admin's switch off of a fixed amount that also sends %s as null",
      async (_key, extra) => {
        const service = await buildService();
        const coupon = existingCoupon(FIXED);
        const before = { ...coupon };
        findById.mockResolvedValue(coupon);

        await expectSuperadminRule(
          service.update(
            couponId,
            { disabled: true, ...extra },
            approverActor,
            HQ_ACCESS,
          ),
        );

        expect(coupon).toStrictEqual(before);
        expect(coupon.save).not.toHaveBeenCalled();
        expect(appendRequired).not.toHaveBeenCalled();
      },
    );

    // ST7
    it.each(ELEVATED)(
      'still lets a Super Admin switch %s back on, and switch it off with a new name',
      async (_label, kind) => {
        const service = await buildService();
        const paused = existingCoupon({ ...kind, disabled: true });
        findById.mockResolvedValue(paused);
        await expect(
          service.update(
            couponId,
            { disabled: false },
            superadminActor,
            HQ_ACCESS,
          ),
        ).resolves.toMatchObject({ code: 'SAVE10' });
        expect(paused.disabled).toBe(false);

        const live = existingCoupon(kind);
        findById.mockResolvedValue(live);
        await expect(
          service.update(
            couponId,
            { disabled: true, name: 'Paused' },
            superadminActor,
            HQ_ACCESS,
          ),
        ).resolves.toMatchObject({ code: 'SAVE10' });
        expect(live).toMatchObject({ disabled: true, name: 'Paused' });
        expect(appendRequired).toHaveBeenCalledTimes(2);
      },
    );

    // ST8
    it("aborts an Admin's switch off when the required activity row cannot be written", async () => {
      const service = await buildService();
      const coupon = existingCoupon(WAIVER_NO_LIMIT);
      findById.mockResolvedValue(coupon);
      appendRequired.mockRejectedValueOnce(new Error('audit unavailable'));

      await expect(
        service.update(couponId, { disabled: true }, approverActor, HQ_ACCESS),
      ).rejects.toThrow('audit unavailable');
      expect(coupon.save).toHaveBeenCalledWith({ session });
      expect(appendRequired).toHaveBeenCalledWith(
        expect.objectContaining({
          action: 'fee_coupon.updated',
          actor_id: 'admin-1',
        }),
        expect.objectContaining({ kind: 'transaction-token' }),
      );
      expect(withTransaction).toHaveBeenCalledTimes(1);
      expect(endSession).toHaveBeenCalledTimes(1);
    });
  });

  /*
   * #4361: create and update (an edit, or a switch off) refuse by scope
   * before any read, transaction or activity row: never a country team, TH
   * included, as before; never markets without Thailand, as the list.
   */
  describe('scope on create and update (#4361)', () => {
    const couponId = new Types.ObjectId().toHexString();
    const COUNTRY_TEAMS =
      'Country teams cannot change worldwide brand settings.';
    const TH_ONLY: AdminGeoAccess = {
      scope: { kind: 'country', countryCodes: ['TH'] },
      countrySet: ['TH'],
    };
    const VN_ONLY: AdminGeoAccess = {
      scope: { kind: 'country', countryCodes: ['VN'] },
      countrySet: ['VN'],
    };
    const EMPTY_ASSIGNMENT: AdminGeoAccess = {
      scope: { kind: 'country', countryCodes: [] },
      countrySet: [],
    };
    const SEA_REGION: AdminGeoAccess = {
      scope: { kind: 'region', regionIds: ['sea'] },
      countrySet: ['TH', 'VN', 'PH', 'LA'],
    };
    const REGION_WITHOUT_TH: AdminGeoAccess = {
      scope: { kind: 'region', regionIds: ['mekong'] },
      countrySet: ['VN', 'LA'],
    };

    it.each<[string, AdminGeoAccess]>([
      ['head office', HQ_ACCESS],
      ['a region admin whose region has Thailand', SEA_REGION],
    ])('lets %s create, edit and switch off', async (_label, access) => {
      const service = await buildService();
      mockCreatedCoupon();
      const coupon = existingCoupon();
      findById.mockResolvedValue(coupon);
      await expect(
        service.create(boundedCreateDto(), approverActor, access),
      ).resolves.toMatchObject({ code: 'SAVE10' });
      await expect(
        service.update(couponId, { disabled: true }, approverActor, access),
      ).resolves.toMatchObject({ code: 'SAVE10' });
      expect(coupon.save).toHaveBeenCalledWith({ session });
      expect(appendRequired).toHaveBeenCalledTimes(2);
    });

    it.each<[string, AdminGeoAccess, string]>([
      ['a country admin with Thailand', TH_ONLY, COUNTRY_TEAMS],
      ['a country admin without Thailand', VN_ONLY, COUNTRY_TEAMS],
      ['an admin with an empty assignment', EMPTY_ASSIGNMENT, COUNTRY_TEAMS],
      [
        'a region admin whose region lacks Thailand',
        REGION_WITHOUT_TH,
        ADMIN_GEO_OUT_OF_SCOPE,
      ],
    ])(
      'refuses %s on create and update, before any read, transaction or activity row',
      async (_label, access, message) => {
        const service = await buildService();
        for (const store of [create, findById]) {
          store.mockImplementation(() => {
            throw new Error('a refused admin reached the store');
          });
        }
        const refused = new ForbiddenException(message);
        await expect(
          service.create(boundedCreateDto(), superadminActor, access),
        ).rejects.toThrow(refused);
        await expect(
          service.update(couponId, { disabled: true }, superadminActor, access),
        ).rejects.toThrow(refused);
        expect(startSession).not.toHaveBeenCalled();
        expect(create).not.toHaveBeenCalled();
        expect(findById).not.toHaveBeenCalled();
        expect(appendRequired).not.toHaveBeenCalled();
      },
    );

    it.each<[string, AdminGeoAccess, string]>([
      ['a country admin with Thailand', TH_ONLY, COUNTRY_TEAMS],
      [
        'a region admin whose region lacks Thailand',
        REGION_WITHOUT_TH,
        ADMIN_GEO_OUT_OF_SCOPE,
      ],
    ])(
      'refuses %s by scope first: before the role, the input and the id checks',
      async (_label, access, message) => {
        const service = await buildService();
        const refused = new ForbiddenException(message);
        await expect(
          service.create(
            { ...boundedCreateDto(), discount_value: -1 },
            supportActor,
            access,
          ),
        ).rejects.toThrow(refused);
        await expect(
          service.update('not-an-id', {}, supportActor, access),
        ).rejects.toThrow(refused);
        expect(startSession).not.toHaveBeenCalled();
      },
    );

    it('requires the scope on list, summary, create and update (type-level)', () => {
      // #4361 (#4794 LOW-3). The directives are the assertion: `tsc --noEmit`
      // covers spec files and fails on an unused '@ts-expect-error' the day any
      // of these takes a default again. Never called.
      function omitTheScope(service: WithdrawFeeCouponsService) {
        return [
          // @ts-expect-error the scope is required
          service.list({}),
          // @ts-expect-error the scope is required
          service.summary(undefined, new Date()),
          // @ts-expect-error the scope is required
          service.create(boundedCreateDto(), approverActor),
          // @ts-expect-error the scope is required
          service.update('id', {}, approverActor),
        ];
      }
      expect(omitTheScope).toEqual(expect.any(Function));
    });
  });
});
