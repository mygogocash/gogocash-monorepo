import 'reflect-metadata';
import {
  MODULE_METADATA,
  OPTIONAL_DEPS_METADATA,
} from '@nestjs/common/constants';
import { getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';

import { POSTGRES_POOL } from 'src/data-access/data-access.module';
import { User } from 'src/user/schemas/user.schema';
import { GoGoPassBenefitRedemption } from 'src/withdraw/schemas/gogopass-benefit-redemption.schema';
import { Withdraw } from 'src/withdraw/schemas/withdraw.schema';
import { WithdrawFeeCoupon } from 'src/withdraw/schemas/withdraw-fee-coupon.schema';
import { WithdrawFeeCouponRedemption } from 'src/withdraw/schemas/withdraw-fee-coupon-redemption.schema';
import { WithdrawMethod } from 'src/withdraw/schemas/withdrawMethod.schema';

import {
  ADMIN_WITHDRAW_PORT_PROVIDER,
  MongoAdminWithdrawAdapter,
} from './admin-withdraw.mongo.adapter';
import { AdminWithdrawPort } from './admin-withdraw.port';
import { AdminModule } from './admin.module';
import { FakeAdminWithdrawStore } from './testing/fake-admin-withdraw-models';

/**
 * #6405 Part 32d: AdminModule provides the admin withdraw port on MongoDB.
 * Nothing injects it until Part 33c moves the withdrawal list and summary
 * reads of `AdminService` onto it, and CI boots no Nest app against a
 * database, so the wiring is pinned here. Each model token gets its own
 * stand-in, which logs its own model's name, so a crossed `@InjectModel`
 * sends a call to the other model and fails here. Both models are required.
 */
describe('AdminWithdrawPort wiring (#6405 Part 32d)', () => {
  const metadata = (key: string): unknown[] =>
    (Reflect.getMetadata(key, AdminModule) as unknown[] | undefined) ?? [];

  it('lists the factory port provider in AdminModule', () => {
    expect(metadata(MODULE_METADATA.PROVIDERS)).toContain(
      ADMIN_WITHDRAW_PORT_PROVIDER,
    );
    expect(ADMIN_WITHDRAW_PORT_PROVIDER).toEqual({
      provide: AdminWithdrawPort,
      useFactory: expect.any(Function),
      inject: [
        { token: POSTGRES_POOL, optional: true },
        { token: getModelToken(Withdraw.name), optional: true },
        { token: getModelToken(User.name), optional: true },
        { token: getModelToken(WithdrawMethod.name), optional: true },
        {
          token: getModelToken(GoGoPassBenefitRedemption.name),
          optional: true,
        },
        {
          token: getModelToken(WithdrawFeeCouponRedemption.name),
          optional: true,
        },
        { token: getModelToken(WithdrawFeeCoupon.name), optional: true },
      ],
    });
  });

  it('registers the two models the adapter injects', () => {
    const tokens = metadata(MODULE_METADATA.IMPORTS).flatMap(
      (imported) =>
        (imported as { providers?: { provide?: unknown }[] })?.providers?.map(
          (provider) => provider.provide,
        ) ?? [],
    );
    expect(tokens).toContain(getModelToken(Withdraw.name));
    expect(tokens).toContain(getModelToken(User.name));
  });

  it('resolves the port with the required models and marks trailing models optional', async () => {
    const store = FakeAdminWithdrawStore.working();
    const moduleRef = await Test.createTestingModule({
      providers: [
        ADMIN_WITHDRAW_PORT_PROVIDER,
        {
          provide: getModelToken(Withdraw.name),
          useValue: store.withdrawModel,
        },
        { provide: getModelToken(User.name), useValue: store.userModel },
      ],
    }).compile();

    const port = moduleRef.get(AdminWithdrawPort);
    expect(port).toBeInstanceOf(MongoAdminWithdrawAdapter);
    await expect(port.countWithdraws({ market: 'TH' })).resolves.toBe(0);
    await expect(
      port.matchingWithdrawers([], { $regex: 'x', $options: 'i' }),
    ).resolves.toEqual([]);
    expect(store.calls.map((call) => `${call.model}.${call.method}`)).toEqual([
      'Withdraw.countDocuments',
      'User.find',
    ]);
    expect(
      [
        ...((Reflect.getMetadata(
          OPTIONAL_DEPS_METADATA,
          MongoAdminWithdrawAdapter,
        ) ?? []) as number[]),
      ].sort((a, b) => a - b),
    ).toEqual([2, 3, 4, 5]);
  });
});
