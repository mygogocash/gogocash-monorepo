import { Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { MongooseModule } from '@nestjs/mongoose';
import { FirebaseAuthGuard } from 'src/auth/firebase-auth.guard';
import { RateLimitGuard } from 'src/auth/rate-limit.guard';
import { DataAccessModule } from 'src/data-access/data-access.module';
import { createStorePortProvider } from 'src/data-access/postgres/store-provider';
import { INVOLVE_XTRA_PORT_PROVIDER } from 'src/involve-xtra/involve-xtra.mongo.adapter';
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
import { FeeRate, FeeRateSchema } from 'src/withdraw/schemas/feeRate.schema';
import { User, UserSchema } from 'src/user/schemas/user.schema';
import { GolinkController } from './golink.controller';
import { GoLinkPreviewSignInGuard } from './golink-preview-sign-in.guard';
import { GolinkPreviewService } from './golink-preview.service';
import { GolinkResolveService } from './golink-resolve.service';
import { MongoGolinkAdapter } from './golink.mongo.adapter';
import { GolinkPort } from './golink.port';
import { PostgresGolinkAdapter } from './golink.postgres.adapter';

@Module({
  imports: [
    // #2587 — POST /golink/preview requires a member while
    // GOLINK_PREVIEW_REQUIRE_SIGNIN=1 (founder decision 2026-10-03).
    // GoLinkPreviewSignInGuard delegates to FirebaseAuthGuard, which verifies
    // the backend JWT and reads the member row, so this module provides it
    // with JwtModule and the User model, like CompareModule.
    // TermsAcceptanceGuard comes from the global LegalDocumentModule.
    JwtModule.register({ secret: process.env.JWT_SECRET }),
    DataAccessModule,
    // #2587 slice 1 — the resolver reads the catalog and the Xtra shop rows.
    // ExploreService is a stateless read over these two models, so it is
    // provided here directly rather than importing InvolveXtraModule and, with
    // it, the whole Involve sync/mint graph.
    MongooseModule.forFeature([
      { name: Offer.name, schema: OfferSchema },
      // Read only: an Xtra shop's member rate uses Fee Structure's system percent.
      { name: FeeRate.name, schema: FeeRateSchema },
      { name: InvolveShop.name, schema: InvolveShopSchema },
      { name: InvolveCampaign.name, schema: InvolveCampaignSchema },
      { name: User.name, schema: UserSchema },
    ]),
  ],
  controllers: [GolinkController],
  providers: [
    ...createStorePortProvider(
      GolinkPort,
      MongoGolinkAdapter,
      (pool) => new PostgresGolinkAdapter(pool),
    ),
    INVOLVE_XTRA_PORT_PROVIDER,
    GolinkPreviewService,
    GolinkResolveService,
    ExploreService,
    RateLimitGuard,
    FirebaseAuthGuard,
    GoLinkPreviewSignInGuard,
  ],
})
export class GolinkModule {}
