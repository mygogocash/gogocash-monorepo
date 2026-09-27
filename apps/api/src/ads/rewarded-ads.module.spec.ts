import { Global, Module } from '@nestjs/common';
import { MODULE_METADATA } from '@nestjs/common/constants';
import { getConnectionToken, getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';

import { AdminActivityEvent } from 'src/admin/activity/schemas/admin-activity-event.schema';
import { AdminRegion } from 'src/admin/scope/admin-region.schema';
import { UserAdmin } from 'src/admin/user-admin/schemas/user-admin.schema';
import { AnalyticsService } from 'src/analytics/analytics.service';
import { DailyCheckinModule } from 'src/daily-checkin/daily-checkin.module';
import { DailyCheckin } from 'src/daily-checkin/schemas/daily-checkin.schema';
import { LegalDocumentService } from 'src/legal-documents/legal-document.service';
import { OpsAlertModule } from 'src/ops-alert/ops-alert.module';
import { OpsAlertService } from 'src/ops-alert/ops-alert.service';
import { PointModule } from 'src/point/point.module';
import { PointService } from 'src/point/point.service';
import { Point } from 'src/point/schemas/point.schema';
import { User } from 'src/user/schemas/user.schema';
import { WithdrawFeeCoupon } from 'src/withdraw/schemas/withdraw-fee-coupon.schema';

import { RewardedAdsController } from './rewarded-ads.controller';
import { RewardedAdsModule } from './rewarded-ads.module';
import { RewardedAdsService } from './rewarded-ads.service';
import { RewardedAdsSsvVerifier } from './rewarded-ads-ssv-verifier';
import { RewardedAdPermit } from './schemas/rewarded-ad-permit.schema';

/**
 * At boot, AnalyticsModule and LegalDocumentModule (TermsAcceptanceGuard) are
 * @Global, and MongooseModule.forRoot provides the connection (AuthAdminGuard,
 * via AdminActivityModule, injects it raw). This stands in for exactly those.
 */
@Global()
@Module({
  providers: [
    { provide: AnalyticsService, useValue: { capture: jest.fn() } },
    { provide: LegalDocumentService, useValue: {} },
    { provide: getConnectionToken(), useValue: {} },
  ],
  exports: [AnalyticsService, LegalDocumentService, getConnectionToken()],
})
class GlobalBootStandIn {}

/**
 * RewardedAdsService as RewardedAdsModule provides it, with its other
 * collaborators stubbed: proves DailyCheckinModule exports what the boost
 * injects, without booting PointModule's whole graph.
 */
@Module({
  imports: [DailyCheckinModule],
  providers: [
    RewardedAdsService,
    { provide: getModelToken(RewardedAdPermit.name), useValue: {} },
    { provide: PointService, useValue: {} },
    { provide: RewardedAdsSsvVerifier, useValue: {} },
  ],
})
class BoostConsumer {}

describe('RewardedAdsModule', () => {
  it('imports the Daily Rewards module, whose claim state gates the boost permit', () => {
    expect(
      Reflect.getMetadata(MODULE_METADATA.IMPORTS, RewardedAdsModule),
    ).toEqual(expect.arrayContaining([PointModule, DailyCheckinModule]));
    expect(
      Reflect.getMetadata(MODULE_METADATA.CONTROLLERS, RewardedAdsModule),
    ).toEqual([RewardedAdsController]);
    expect(
      Reflect.getMetadata(MODULE_METADATA.PROVIDERS, RewardedAdsModule),
    ).toEqual(expect.arrayContaining([RewardedAdsService]));
  });

  it('resolves RewardedAdsService against the real DailyCheckinModule exports', async () => {
    // DailyCheckinModule imports OpsAlertModule for the D8 coupon budget alert;
    // its schedulers and models are not under test here, so a stand-in exports
    // the one service the daily check-in graph injects.
    @Module({
      providers: [{ provide: OpsAlertService, useValue: { send: jest.fn() } }],
      exports: [OpsAlertService],
    })
    class OpsAlertStandIn {}
    let builder = Test.createTestingModule({
      imports: [GlobalBootStandIn, BoostConsumer],
    })
      .overrideModule(OpsAlertModule)
      .useModule(OpsAlertStandIn);
    for (const name of [
      DailyCheckin.name,
      Point.name,
      User.name,
      WithdrawFeeCoupon.name,
      RewardedAdPermit.name,
      AdminActivityEvent.name,
      AdminRegion.name,
      UserAdmin.name,
    ]) {
      builder = builder.overrideProvider(getModelToken(name)).useValue({});
    }
    const moduleRef = await builder.compile();
    expect(moduleRef.get(RewardedAdsService)).toBeInstanceOf(
      RewardedAdsService,
    );
    await moduleRef.close();
  });
});
