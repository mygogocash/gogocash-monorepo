import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { RateLimitGuard } from 'src/auth/rate-limit.guard';
import { Offer, OfferSchema } from 'src/offer/schemas/offer.schema';
import { Deeplink, DeeplinkSchema } from 'src/involve/schemas/deeplink.schema';
import { InvolveModule } from 'src/involve/involve.module';
import { AccesstradeService } from './accesstrade.service';
import { AccesstradeController } from './accesstrade.controller';

@Module({
  imports: [
    InvolveModule,
    MongooseModule.forFeature([
      { name: Offer.name, schema: OfferSchema },
      { name: Deeplink.name, schema: DeeplinkSchema },
    ]),
  ],
  controllers: [AccesstradeController],
  providers: [AccesstradeService, RateLimitGuard],
  exports: [AccesstradeService],
})
export class AccesstradeModule {}
