import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';

import { RateLimitGuard } from 'src/auth/rate-limit.guard';
import { OfferModule } from 'src/offer/offer.module';
import { Quest, QuestSchema } from 'src/point/schemas/quest.schema';

import { ShareController } from './share.controller';
import { SHARE_PORT_PROVIDER } from './share.mongo.adapter';
import { ShareService } from './share.service';

/**
 * Public smart links and their Open Graph images (`/share/...`).
 *
 * Shop cards go through OfferService so they inherit `GET /offer/:id`'s exact
 * gating; quest cards read through SharePort.
 */
@Module({
  imports: [
    OfferModule,
    MongooseModule.forFeature([{ name: Quest.name, schema: QuestSchema }]),
  ],
  controllers: [ShareController],
  providers: [SHARE_PORT_PROVIDER, ShareService, RateLimitGuard],
})
export class ShareModule {}
