import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';

import { DataAccessModule } from 'src/data-access/data-access.module';
import { createStorePortProvider } from 'src/data-access/postgres/store-provider';
import { Point, PointSchema } from 'src/point/schemas/point.schema';

import { AD_DOUBLE_LEDGER_PORT_PROVIDER } from './ad-double-ledger.mongo.adapter';
import { MongoRewardedAdPermitAdapter } from './rewarded-ad-permit.mongo.adapter';
import { RewardedAdPermitPort } from './rewarded-ad-permit.port';
import { PostgresRewardedAdPermitAdapter } from './rewarded-ad-permit.postgres.adapter';
import { RewardedAdsDoubleService } from './rewarded-ads-double.service';
import {
  RewardedAdPermit,
  RewardedAdPermitSchema,
} from './schemas/rewarded-ad-permit.schema';

/**
 * The read side of "watch an ad to double your reward": which grants a member
 * may double and what each pays. RewardedAdsModule (permit + SSV mint) and
 * DailyCheckinModule (the status `boost`) both import it. It imports nothing
 * but two schemas, so it adds no module cycle and mounts no routes. The
 * permits are read through `RewardedAdPermitPort` (#6395 Part 5), and the
 * Point ledger through `AdDoubleLedgerPort` (#6403 Part 14a).
 */
@Module({
  imports: [
    DataAccessModule,
    MongooseModule.forFeature([
      { name: Point.name, schema: PointSchema },
      { name: RewardedAdPermit.name, schema: RewardedAdPermitSchema },
    ]),
  ],
  providers: [
    RewardedAdsDoubleService,
    AD_DOUBLE_LEDGER_PORT_PROVIDER,
    ...createStorePortProvider(
      RewardedAdPermitPort,
      MongoRewardedAdPermitAdapter,
      (pool) => new PostgresRewardedAdPermitAdapter(pool),
    ),
  ],
  exports: [RewardedAdsDoubleService],
})
export class RewardedAdsDoubleModule {}
