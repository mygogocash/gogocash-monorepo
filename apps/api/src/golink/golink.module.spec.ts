import { Global, Module } from '@nestjs/common';
import { MODULE_METADATA } from '@nestjs/common/constants';
import { getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';

import { FirebaseAuthGuard } from 'src/auth/firebase-auth.guard';
import { RateLimitGuard } from 'src/auth/rate-limit.guard';
import { InvolveCampaign } from 'src/involve-xtra/schemas/involve-campaign.schema';
import { InvolveShop } from 'src/involve-xtra/schemas/involve-shop.schema';
import { TermsAcceptanceGuard } from 'src/legal-documents/terms-acceptance.guard';
import { Offer } from 'src/offer/schemas/offer.schema';
import { User } from 'src/user/schemas/user.schema';
import { FeeRate } from 'src/withdraw/schemas/feeRate.schema';

import { GolinkController } from './golink.controller';
import { GolinkModule } from './golink.module';
import { GoLinkPreviewSignInGuard } from './golink-preview-sign-in.guard';
import { GolinkResolveService } from './golink-resolve.service';

/**
 * The app's global LegalDocumentModule exports TermsAcceptanceGuard, which
 * GoLinkPreviewSignInGuard injects; this stands in for it here.
 */
@Global()
@Module({
  providers: [{ provide: TermsAcceptanceGuard, useValue: {} }],
  exports: [TermsAcceptanceGuard],
})
class FakeLegalDocumentModule {}

describe('GolinkModule', () => {
  it('wires the resolver into the preview controller', async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [FakeLegalDocumentModule, GolinkModule],
    })
      .overrideProvider(getModelToken(Offer.name))
      .useValue({})
      // #3129 item 4 — ExploreService reads Fee Structure for the Xtra member rate.
      .overrideProvider(getModelToken(FeeRate.name))
      .useValue({})
      .overrideProvider(getModelToken(InvolveShop.name))
      .useValue({})
      .overrideProvider(getModelToken(InvolveCampaign.name))
      .useValue({})
      .overrideProvider(getModelToken(User.name))
      .useValue({})
      .compile();

    expect(moduleRef.get(GolinkController)).toBeInstanceOf(GolinkController);
    expect(moduleRef.get(GolinkResolveService)).toBeInstanceOf(
      GolinkResolveService,
    );
    expect(moduleRef.get(FirebaseAuthGuard)).toBeInstanceOf(FirebaseAuthGuard);
    expect(moduleRef.get(GoLinkPreviewSignInGuard)).toBeInstanceOf(
      GoLinkPreviewSignInGuard,
    );
    await moduleRef.close();
  });

  // #2587 — the preview route requires a member while
  // GOLINK_PREVIEW_REQUIRE_SIGNIN=1, so this module must be able to construct
  // the gate and the member guard it delegates to.
  it('provides the sign-in gate and the member auth guard next to the rate limiter', () => {
    expect(
      Reflect.getMetadata(MODULE_METADATA.PROVIDERS, GolinkModule),
    ).toEqual(
      expect.arrayContaining([
        GoLinkPreviewSignInGuard,
        FirebaseAuthGuard,
        RateLimitGuard,
      ]),
    );
  });
});
