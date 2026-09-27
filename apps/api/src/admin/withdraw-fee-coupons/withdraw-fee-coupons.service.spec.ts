import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { getConnectionToken, getModelToken } from '@nestjs/mongoose';
import { Types } from 'mongoose';
import { WithdrawFeeCouponsService } from './withdraw-fee-coupons.service';
import { WithdrawFeeCoupon } from 'src/withdraw/schemas/withdraw-fee-coupon.schema';
import { AdminActivityService } from '../activity/admin-activity.service';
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
  const appendRequired = jest.fn().mockResolvedValue(undefined);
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
    appendRequired.mockReset().mockResolvedValue(undefined);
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
          useValue: { append, appendRequired },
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

    await service.list({ search: 'SAVE.*' });

    expect(find).toHaveBeenCalledWith({
      source: { $ne: 'daily_checkin' },
      $or: [
        { code: { $regex: 'SAVE\\.\\*', $options: 'i' } },
        { name: { $regex: 'SAVE\\.\\*', $options: 'i' } },
      ],
    });
  });

  describe('list source filter (Daily Rewards system-issued coupons)', () => {
    function mockListResult() {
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
    }

    it('hides system-issued coupons by default, in both the page and the total', async () => {
      const service = await buildService();
      mockListResult();

      await expect(service.list({})).resolves.toEqual({
        data: [],
        total: 0,
        page: 1,
        limit: 20,
      });

      expect(find).toHaveBeenCalledWith({ source: { $ne: 'daily_checkin' } });
      expect(countDocuments).toHaveBeenCalledWith({
        source: { $ne: 'daily_checkin' },
      });
    });

    it('treats an explicit admin filter like the default', async () => {
      const service = await buildService();
      mockListResult();

      await service.list({ source: 'admin' });

      expect(find).toHaveBeenCalledWith({ source: { $ne: 'daily_checkin' } });
    });

    it('shows only system-issued coupons when the opt-in filter is on', async () => {
      const service = await buildService();
      mockListResult();

      await service.list({ source: 'daily_checkin', search: 'FREEWD' });

      const expected = {
        source: 'daily_checkin',
        $or: [
          { code: { $regex: 'FREEWD', $options: 'i' } },
          { name: { $regex: 'FREEWD', $options: 'i' } },
        ],
      };
      expect(find).toHaveBeenCalledWith(expected);
      expect(countDocuments).toHaveBeenCalledWith(expected);
    });

    it.each(['all', 'DAILY_CHECKIN', '{"$ne":null}', 'x'.repeat(200)])(
      'rejects the unknown source filter %s before querying',
      async (source) => {
        const service = await buildService();
        mockListResult();

        await expect(service.list({ source })).rejects.toBeInstanceOf(
          BadRequestException,
        );
        expect(find).not.toHaveBeenCalled();
        expect(countDocuments).not.toHaveBeenCalled();
      },
    );
  });

  describe('system-issued coupon edits', () => {
    const couponId = new Types.ObjectId().toHexString();
    const systemCoupon = () =>
      existingCoupon({
        code: 'FREEWD0123456789',
        discount_mode: 'waive',
        discount_value: 0,
        quantity: 1,
        unlimited_quantity: false,
        source: 'daily_checkin',
      } as Partial<WithdrawFeeCoupon>);

    it('lets a superadmin disable a system-issued coupon (incident revoke)', async () => {
      const service = await buildService();
      const coupon = systemCoupon();
      findById.mockResolvedValue(coupon);

      await service.update(couponId, { disabled: true }, superadminActor);

      expect(coupon.disabled).toBe(true);
      expect(coupon.save).toHaveBeenCalledWith({ session });
      expect(appendRequired).toHaveBeenCalledWith(
        expect.objectContaining({
          action: 'fee_coupon.updated',
          summary: 'Updated a Daily Rewards fee coupon',
          metadata: expect.objectContaining({
            disabled: true,
            source: 'daily_checkin',
          }),
        }),
        session,
      );
    });

    // The code is a bearer secret the issuer never writes to the activity
    // trail; the incident disable must not write it either.
    it('keeps the bearer code out of the admin activity trail on disable', async () => {
      const service = await buildService();
      findById.mockResolvedValue(systemCoupon());

      await service.update(couponId, { disabled: true }, superadminActor);

      expect(appendRequired).toHaveBeenCalledTimes(1);
      expect(JSON.stringify(appendRequired.mock.calls)).not.toContain(
        'FREEWD0123456789',
      );
    });

    it.each([
      { end_at: '2027-12-31T00:00:00.000Z' },
      { quantity: 5 },
      { unlimited_quantity: true },
      { usage_per_user: 10 },
      { currency: 'USD' },
      { name: 'Renamed', disabled: true },
    ] satisfies UpdateWithdrawFeeCouponDto[])(
      'refuses to change anything but disabled on a system-issued coupon: %o',
      async (dto) => {
        const service = await buildService();
        const coupon = systemCoupon();
        findById.mockResolvedValue(coupon);

        await expect(
          service.update(couponId, dto, superadminActor),
        ).rejects.toBeInstanceOf(BadRequestException);
        expect(coupon.save).not.toHaveBeenCalled();
        expect(appendRequired).not.toHaveBeenCalled();
      },
    );

    // Owner decision 2026-09-27: only a superadmin may enable or disable a
    // system-issued Daily Rewards coupon. The admin UI hides the controls from
    // other roles on the strength of this API rule.
    it.each([
      { disabled: true },
      { disabled: false },
    ] satisfies UpdateWithdrawFeeCouponDto[])(
      'refuses an approver toggling a system-issued coupon: %o',
      async (dto) => {
        const service = await buildService();
        const coupon = systemCoupon();
        findById.mockResolvedValue(coupon);

        await expect(
          service.update(couponId, dto, approverActor),
        ).rejects.toBeInstanceOf(ForbiddenException);
        expect(coupon.save).not.toHaveBeenCalled();
        expect(appendRequired).not.toHaveBeenCalled();
      },
    );

    // The rule follows the coupon's source, not its discount shape: a
    // system-issued row that is not a waive must still need a superadmin.
    it('refuses an approver disabling a non-waive system-issued coupon', async () => {
      const service = await buildService();
      const coupon = existingCoupon({
        code: 'FREEWD0123456789',
        discount_mode: 'percent',
        discount_value: 10,
        quantity: 1,
        unlimited_quantity: false,
        source: 'daily_checkin',
      } as Partial<WithdrawFeeCoupon>);
      findById.mockResolvedValue(coupon);

      await expect(
        service.update(couponId, { disabled: true }, approverActor),
      ).rejects.toBeInstanceOf(ForbiddenException);
      expect(coupon.disabled).toBe(false);
      expect(coupon.save).not.toHaveBeenCalled();
      expect(appendRequired).not.toHaveBeenCalled();
    });

    it('leaves admin-authored coupon edits unchanged', async () => {
      const service = await buildService();
      const coupon = existingCoupon();
      findById.mockResolvedValue(coupon);

      await expect(
        service.update(
          couponId,
          { name: 'Renamed', end_at: '2027-01-01T00:00:00.000Z' },
          approverActor,
        ),
      ).resolves.toBeDefined();
      expect(coupon.save).toHaveBeenCalledTimes(1);
      expect(appendRequired).toHaveBeenCalledWith(
        expect.objectContaining({
          summary: 'Updated fee coupon SAVE10',
          metadata: expect.objectContaining({ code: 'SAVE10' }),
        }),
        session,
      );
    });

    // The admin DTO allows any alphanumeric code, so an admin can author one
    // that looks system-issued. The Daily Rewards label and `source` follow
    // the coupon's own source; the code shape only ever hides the code.
    it('does not label an admin coupon with a system-shaped code as Daily Rewards', async () => {
      const service = await buildService();
      const coupon = existingCoupon({ code: 'FREEWD0123456789' });
      findById.mockResolvedValue(coupon);

      await service.update(couponId, { name: 'Renamed' }, superadminActor);

      expect(appendRequired).toHaveBeenCalledTimes(1);
      const [row] = appendRequired.mock.calls[0] as [
        { summary: string; metadata: Record<string, unknown> },
      ];
      expect(row.summary).toBe('Updated fee coupon');
      expect(row.metadata).not.toHaveProperty('source');
      expect(row.metadata).not.toHaveProperty('code');
      expect(JSON.stringify(appendRequired.mock.calls)).not.toContain(
        'FREEWD0123456789',
      );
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
      session,
    );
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
          service.create(boundedCreateDto(), { ...actor, role }),
        ).rejects.toBeInstanceOf(ForbiddenException);
        expect(create).not.toHaveBeenCalled();
      },
    );

    it('allows an approver to create a bounded partial-discount coupon', async () => {
      const service = await buildService();
      mockCreatedCoupon();

      await expect(
        service.create(boundedCreateDto(), approverActor),
      ).resolves.toMatchObject({ code: 'SAVE10' });
      expect(create).toHaveBeenCalledWith(
        [expect.objectContaining({ code: 'SAVE10' })],
        { session },
      );
      expect(appendRequired).toHaveBeenCalledWith(
        expect.objectContaining({ action: 'fee_coupon.created' }),
        session,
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
        service.create({ ...boundedCreateDto(), ...patch }, approverActor),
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
        service.create(boundedCreateDto(), approverActor),
      ).rejects.toThrow('audit unavailable');
      expect(withTransaction).toHaveBeenCalledTimes(1);
      expect(appendRequired).toHaveBeenCalledWith(
        expect.objectContaining({ action: 'fee_coupon.created' }),
        session,
      );
      expect(endSession).toHaveBeenCalledTimes(1);
    });
  });

  describe('role-sensitive update authorization', () => {
    const couponId = new Types.ObjectId().toHexString();

    it('denies support before loading or changing the coupon', async () => {
      const service = await buildService();

      await expect(
        service.update(couponId, { name: 'Renamed' }, supportActor),
      ).rejects.toBeInstanceOf(ForbiddenException);
      expect(findById).not.toHaveBeenCalled();
    });

    it('allows an approver to update a bounded partial-discount coupon', async () => {
      const service = await buildService();
      const coupon = existingCoupon();
      findById.mockResolvedValue(coupon);

      await expect(
        service.update(couponId, { name: 'Renamed' }, approverActor),
      ).resolves.toMatchObject({ name: 'Save ten' });
      expect(findById).toHaveBeenCalledWith(couponId, null, { session });
      expect(coupon.save).toHaveBeenCalledWith({ session });
      expect(appendRequired).toHaveBeenCalledWith(
        expect.objectContaining({ action: 'fee_coupon.updated' }),
        session,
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
          service.update(couponId, dto, approverActor),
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
        service.update(couponId, { name: 'Renamed' }, approverActor),
      ).rejects.toThrow('audit unavailable');
      expect(coupon.save).toHaveBeenCalledWith({ session });
      expect(appendRequired).toHaveBeenCalledWith(
        expect.objectContaining({ action: 'fee_coupon.updated' }),
        session,
      );
      expect(withTransaction).toHaveBeenCalledTimes(1);
      expect(endSession).toHaveBeenCalledTimes(1);
    });
  });
});
