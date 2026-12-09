import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';

import { RateLimitGuard } from 'src/auth/rate-limit.guard';
import { DataAccessModule } from 'src/data-access/data-access.module';
import { createStorePortProvider } from 'src/data-access/postgres/store-provider';
import { OfferModule } from 'src/offer/offer.module';
import { Quest, QuestSchema } from 'src/point/schemas/quest.schema';

import { ShareController } from './share.controller';
import { MongoShareAdapter } from './share.mongo.adapter';
import { SharePort } from './share.port';
import { PostgresShareAdapter } from './share.postgres.adapter';
import { ShareService } from './share.service';

/**
 * Public smart links and their Open Graph images (`/share/...`).
 *
 * Shop cards go through OfferService so they inherit `GET /offer/:id`'s exact
 * gating; quest cards read through SharePort.
 */
@Module({
  imports: [
    DataAccessModule,
    OfferModule,
    MongooseModule.forFeature([{ name: Quest.name, schema: QuestSchema }]),
  ],
  controllers: [ShareController],
  providers: [
    ...createStorePortProvider(
      SharePort,
      MongoShareAdapter,
      (pool) => new PostgresShareAdapter(pool),
    ),
    ShareService,
    RateLimitGuard,
  ],
})
export class ShareModule {}
