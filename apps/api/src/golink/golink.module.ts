import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { RateLimitGuard } from 'src/auth/rate-limit.guard';
import { ExploreService } from 'src/involve-xtra/explore.service';
import {
  InvolveCampaign,
  InvolveCampaignSchema,
} from 'src/involve-xtra/schemas/involve-campaign.schema';
import {
  InvolveShop,
  InvolveShopSchema,
} from 'src/involve-xtra/schemas/involve-shop.schema';
import { Offer, OfferSchema } from 'src/offer/schemas/offer.schema';
import { GolinkController } from './golink.controller';
import { GolinkPreviewService } from './golink-preview.service';
import { GolinkResolveService } from './golink-resolve.service';

@Module({
  imports: [
    // #2587 slice 1 — the resolver reads the catalog and the Xtra shop rows.
    // ExploreService is a stateless read over these two models, so it is
    // provided here directly rather than importing InvolveXtraModule and, with
    // it, the whole Involve sync/mint graph.
    MongooseModule.forFeature([
      { name: Offer.name, schema: OfferSchema },
      { name: InvolveShop.name, schema: InvolveShopSchema },
      { name: InvolveCampaign.name, schema: InvolveCampaignSchema },
    ]),
  ],
  controllers: [GolinkController],
  providers: [
    GolinkPreviewService,
    GolinkResolveService,
    ExploreService,
    RateLimitGuard,
  ],
})
export class GolinkModule {}
