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
import { User, UserSchema } from 'src/user/schemas/user.schema';
import { FeeRate, FeeRateSchema } from 'src/withdraw/schemas/feeRate.schema';

import { SavedController } from './saved.controller';
import { MongoSavedItemsAdapter } from './saved-items.mongo.adapter';
import { SavedItemsPort } from './saved-items.port';
import { PostgresSavedItemsAdapter } from './saved-items.postgres.adapter';
import { SavedItemsService } from './saved-items.service';
import { SavedItem, SavedItemSchema } from './schemas/saved-item.schema';

/**
 * Saved shops and saved products (`/saved/...`).
 *
 * FirebaseAuthGuard verifies the backend JWT and reads the member row, so this
 * module provides it with JwtModule and the User model, like DailyCheckinModule.
 * TermsAcceptanceGuard comes from the global LegalDocumentModule.
 *
 * ExploreService is a stateless read over the two Involve Xtra models, so it is
 * provided here directly (as GolinkModule does) rather than importing
 * InvolveXtraModule and, with it, the whole Involve sync graph. The saved list
 * joins through it so a saved shop renders exactly like an `/explore/shops` row.
 */
@Module({
  imports: [
    DataAccessModule,
    JwtModule.register({ secret: process.env.JWT_SECRET }),
    MongooseModule.forFeature([
      { name: SavedItem.name, schema: SavedItemSchema },
      { name: InvolveShop.name, schema: InvolveShopSchema },
      { name: InvolveCampaign.name, schema: InvolveCampaignSchema },
      { name: Offer.name, schema: OfferSchema },
      { name: User.name, schema: UserSchema },
      // Read only: a saved Xtra shop shows the same member rate as /explore/shops.
      { name: FeeRate.name, schema: FeeRateSchema },
    ]),
  ],
  controllers: [SavedController],
  providers: [
    ...createStorePortProvider(
      SavedItemsPort,
      MongoSavedItemsAdapter,
      (pool) => new PostgresSavedItemsAdapter(pool),
    ),
    INVOLVE_XTRA_PORT_PROVIDER,
    SavedItemsService,
    ExploreService,
    FirebaseAuthGuard,
    RateLimitGuard,
  ],
})
export class SavedModule {}
