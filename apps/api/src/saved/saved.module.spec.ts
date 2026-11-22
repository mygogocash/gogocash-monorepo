import { Global, Module } from '@nestjs/common';
import { getModelToken } from '@nestjs/mongoose';
import { MongooseModule } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import { JwtModule } from '@nestjs/jwt';

import { FirebaseAuthGuard } from 'src/auth/firebase-auth.guard';
import { RateLimitGuard } from 'src/auth/rate-limit.guard';
import { LegalDocumentService } from 'src/legal-documents/legal-document.service';
import { TermsAcceptanceGuard } from 'src/legal-documents/terms-acceptance.guard';
import { INVOLVE_XTRA_PORT_PROVIDER } from 'src/involve-xtra/involve-xtra.mongo.adapter';
import { ExploreService } from 'src/involve-xtra/explore.service';
import { InvolveXtraPort } from 'src/involve-xtra/involve-xtra.port';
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

import { SavedModule } from './saved.module';
import { SAVED_ITEMS_PORT_PROVIDER } from './saved-items.mongo.adapter';
import { SavedItemsService } from './saved-items.service';
import { SavedItem, SavedItemSchema } from './schemas/saved-item.schema';

@Global()
@Module({
  providers: [{ provide: TermsAcceptanceGuard, useValue: {} }],
  exports: [TermsAcceptanceGuard],
})
class FakeLegalDocumentModule {}

/**
 * GolinkModule and SavedModule inline `INVOLVE_XTRA_PORT_PROVIDER` so they do
 * not import the whole sync graph. The adapter injects Offer for offer resolve
 * on sync and for schema registration symmetry with Explore reads.
 */
describe('SavedModule Xtra port wiring (#6398 Part 8)', () => {
  it('compiles SavedModule with Offer registered for MongoInvolveXtraAdapter', async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [FakeLegalDocumentModule, SavedModule],
    })
      .overrideProvider(getModelToken(SavedItem.name))
      .useValue({})
      .overrideProvider(getModelToken(InvolveShop.name))
      .useValue({})
      .overrideProvider(getModelToken(InvolveCampaign.name))
      .useValue({})
      .overrideProvider(getModelToken(Offer.name))
      .useValue({})
      .overrideProvider(getModelToken(User.name))
      .useValue({})
      .overrideProvider(getModelToken(FeeRate.name))
      .useValue({})
      .overrideProvider(LegalDocumentService)
      .useValue({})
      .overrideGuard(TermsAcceptanceGuard)
      .useValue({ canActivate: () => true })
      .compile();
    try {
      expect(moduleRef.get(InvolveXtraPort)).toBeTruthy();
      expect(moduleRef.get(ExploreService)).toBeInstanceOf(ExploreService);
      expect(moduleRef.get(SavedItemsService)).toBeInstanceOf(
        SavedItemsService,
      );
    } finally {
      await moduleRef.close();
    }
  });

  it('mutant: saved-shaped module without Offer refuses to build InvolveXtraPort', async () => {
    @Module({
      imports: [
        JwtModule.register({ secret: 'test' }),
        MongooseModule.forFeature([
          { name: SavedItem.name, schema: SavedItemSchema },
          { name: InvolveShop.name, schema: InvolveShopSchema },
          { name: InvolveCampaign.name, schema: InvolveCampaignSchema },
          { name: User.name, schema: UserSchema },
          { name: FeeRate.name, schema: FeeRateSchema },
        ]),
      ],
      providers: [
        SAVED_ITEMS_PORT_PROVIDER,
        INVOLVE_XTRA_PORT_PROVIDER,
        SavedItemsService,
        ExploreService,
        FirebaseAuthGuard,
        RateLimitGuard,
      ],
    })
    class SavedWithoutOfferModule {}

    await expect(
      Test.createTestingModule({ imports: [SavedWithoutOfferModule] })
        .overrideProvider(getModelToken(SavedItem.name))
        .useValue({})
        .overrideProvider(getModelToken(InvolveShop.name))
        .useValue({})
        .overrideProvider(getModelToken(InvolveCampaign.name))
        .useValue({})
        .overrideProvider(getModelToken(User.name))
        .useValue({})
        .overrideProvider(getModelToken(FeeRate.name))
        .useValue({})
        .compile(),
    ).rejects.toThrow(/OfferModel/i);
  });
});
