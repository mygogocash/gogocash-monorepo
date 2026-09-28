import { getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';

import { InvolveCampaign } from 'src/involve-xtra/schemas/involve-campaign.schema';
import { InvolveShop } from 'src/involve-xtra/schemas/involve-shop.schema';
import { Offer } from 'src/offer/schemas/offer.schema';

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
      .compile();

    expect(moduleRef.get(GolinkController)).toBeInstanceOf(GolinkController);
    expect(moduleRef.get(GolinkResolveService)).toBeInstanceOf(
      GolinkResolveService,
    );
    await moduleRef.close();
  });
});
