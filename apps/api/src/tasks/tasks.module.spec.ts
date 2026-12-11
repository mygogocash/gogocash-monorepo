import {
  MODULE_METADATA,
  OPTIONAL_DEPS_METADATA,
  PARAMTYPES_METADATA,
} from '@nestjs/common/constants';
import { getModelToken } from '@nestjs/mongoose';
import { LEASE_PORT_PROVIDER } from 'src/data-access/lease.mongo.adapter';
import { LeasePort } from 'src/data-access/lease.port';
import { TRANSACTION_PORT_PROVIDER } from 'src/data-access/transaction.mongo.adapter';
import { ACCOUNT_CLOSURE_PAYOUT_PORT_PROVIDER } from 'src/withdraw/account-closure-payout.mongo.adapter';
import { QuestProvisionalScoreLease } from 'src/quest-provisional-score/schemas/quest-provisional-score-lease.schema';
import { AdminActivityModule } from 'src/admin/activity/admin-activity.module';
import { WalletAdjustment } from 'src/admin/wallets/schemas/wallet-adjustment.schema';
import { WithdrawFeeCoupon } from 'src/withdraw/schemas/withdraw-fee-coupon.schema';
import { WithdrawFeeCouponRedemption } from 'src/withdraw/schemas/withdraw-fee-coupon-redemption.schema';
import { WithdrawService } from 'src/withdraw/withdraw.service';
import { TasksModule } from './tasks.module';
import { QuestConversionTransition } from 'src/quest-task-engine/schemas/quest-conversion-transition.schema';
import { Conversion } from 'src/withdraw/schemas/conversion.schema';
import { Offer } from 'src/offer/schemas/offer.schema';
import { Quest } from 'src/point/schemas/quest.schema';
import { ReferralPayout } from 'src/point/schemas/referral-payout.schema';
import { User } from 'src/user/schemas/user.schema';
import { FeeRate } from 'src/withdraw/schemas/feeRate.schema';
import { TASKS_PORT_PROVIDER } from './tasks.mongo.adapter';
import { TasksService } from './tasks.service';

function collectDynamicProviderTokens(mod: unknown): unknown[] {
  const imports =
    (Reflect.getMetadata(MODULE_METADATA.IMPORTS, mod) as unknown[]) ?? [];
  const tokens: unknown[] = [];
  for (const entry of imports) {
    if (!entry || typeof entry !== 'object' || !('providers' in entry)) {
      continue;
    }
    const providers = (entry as { providers?: Array<{ provide?: unknown }> })
      .providers;
    for (const provider of providers ?? []) {
      if (provider?.provide !== undefined) {
        tokens.push(provider.provide);
      }
    }
  }
  return tokens;
}

describe('TasksModule', () => {
  it('owns every mongoose/activity dependency WithdrawService needs to boot', () => {
    const providers =
      (Reflect.getMetadata(MODULE_METADATA.PROVIDERS, TasksModule) as
        unknown[] | undefined) ?? [];
    const imports =
      (Reflect.getMetadata(MODULE_METADATA.IMPORTS, TasksModule) as
        unknown[] | undefined) ?? [];
    const modelTokens = collectDynamicProviderTokens(TasksModule);

    expect(providers).toContain(WithdrawService);
    expect(imports).toEqual(expect.arrayContaining([AdminActivityModule]));
    expect(modelTokens).toEqual(
      expect.arrayContaining([
        getModelToken(WithdrawFeeCoupon.name),
        getModelToken(WithdrawFeeCouponRedemption.name),
        getModelToken(WalletAdjustment.name),
      ]),
    );
  });

  // #6401 Parts 10a and 10b: TasksService reads and writes only through
  // TasksPort, which this module provides on MongoDB with the seven models the
  // adapter injects.
  it('provides the tasks port on MongoDB beside TasksService, with the models its adapter injects', () => {
    const providers =
      (Reflect.getMetadata(MODULE_METADATA.PROVIDERS, TasksModule) as
        unknown[] | undefined) ?? [];

    expect(providers).toEqual(
      expect.arrayContaining([TasksService, TASKS_PORT_PROVIDER]),
    );
    expect(collectDynamicProviderTokens(TasksModule)).toEqual(
      expect.arrayContaining([
        getModelToken(Conversion.name),
        getModelToken(QuestConversionTransition.name),
        getModelToken(Offer.name),
        getModelToken(Quest.name),
        getModelToken(User.name),
        getModelToken(FeeRate.name),
        getModelToken(ReferralPayout.name),
      ]),
    );
  });

  // #6403: GET /tasks/update-points takes the daily points lease. TasksService
  // injects the port @Optional() and last, so a dropped provider or model would
  // leave it undefined, and with DAILY_POINTS_FENCE_ENABLED=1 the route would
  // then refuse every run. These fail first.
  it('provides the lease port and registers its model for the daily points fence', () => {
    const providers =
      (Reflect.getMetadata(MODULE_METADATA.PROVIDERS, TasksModule) as
        unknown[] | undefined) ?? [];
    expect(providers).toContain(LEASE_PORT_PROVIDER);
    expect(collectDynamicProviderTokens(TasksModule)).toContain(
      getModelToken(QuestProvisionalScoreLease.name),
    );
  });

  it('injects the lease port into TasksService as its last, optional argument', () => {
    const params = (Reflect.getMetadata(PARAMTYPES_METADATA, TasksService) ??
      []) as unknown[];
    const optional = (Reflect.getMetadata(
      OPTIONAL_DEPS_METADATA,
      TasksService,
    ) ?? []) as number[];
    expect([
      params[params.length - 1],
      optional.includes(params.length - 1),
    ]).toEqual([LeasePort, true]);
  });

  it('registers TRANSACTION_PORT_PROVIDER and ACCOUNT_CLOSURE_PAYOUT_PORT_PROVIDER beside WithdrawService (#8973)', () => {
    const providers =
      (Reflect.getMetadata(MODULE_METADATA.PROVIDERS, TasksModule) as
        unknown[] | undefined) ?? [];
    expect(providers).toEqual(
      expect.arrayContaining([
        WithdrawService,
        TRANSACTION_PORT_PROVIDER,
        ACCOUNT_CLOSURE_PAYOUT_PORT_PROVIDER,
      ]),
    );
  });
});
