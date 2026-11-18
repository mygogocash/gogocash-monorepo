import { MODULE_METADATA } from '@nestjs/common/constants';
import { getModelToken } from '@nestjs/mongoose';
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
});
