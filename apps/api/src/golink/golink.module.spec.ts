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

import { GolinkController } from './golink.controller';
import { GolinkModule } from './golink.module';
import { GolinkResolveService } from './golink-resolve.service';

describe('GolinkModule', () => {
  it('wires the resolver into the preview controller', async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [GolinkModule],
    })
      .overrideProvider(getModelToken(Offer.name))
      .useValue({})
      .overrideProvider(getModelToken(InvolveShop.name))
      .useValue({})
      .overrideProvider(getModelToken(InvolveCampaign.name))
      .useValue({})
      .overrideProvider(getModelToken(User.name))
      .useValue({})
      // Global LegalDocumentModule provides it in the app; not imported here.
      .overrideGuard(TermsAcceptanceGuard)
      .useValue({ canActivate: () => true })
      .compile();

    expect(moduleRef.get(GolinkController)).toBeInstanceOf(GolinkController);
    expect(moduleRef.get(GolinkResolveService)).toBeInstanceOf(
      GolinkResolveService,
    );
    expect(moduleRef.get(FirebaseAuthGuard)).toBeInstanceOf(FirebaseAuthGuard);
    await moduleRef.close();
  });

  // #2587 — the preview route is member-only, so this module must be able to
  // construct the member guard it declares.
  it('provides the member auth guard next to the rate limiter', () => {
    expect(
      Reflect.getMetadata(MODULE_METADATA.PROVIDERS, GolinkModule),
    ).toEqual(expect.arrayContaining([FirebaseAuthGuard, RateLimitGuard]));
  });
});
