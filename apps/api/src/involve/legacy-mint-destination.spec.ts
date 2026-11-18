import {
  BadRequestException,
  UnprocessableEntityException,
} from '@nestjs/common';

import { AFFILIATE_DESTINATION_UNVERIFIED_CODE } from 'src/affiliate/product-deeplink-policy';
import { ACTIVE_OFFER_FILTER } from 'src/offer/active-offer-filter';

import { MongoInvolveReadAdapter } from './involve-read.mongo.adapter';
import { assertLegacyMintDestination } from './legacy-mint-destination';

const SHOPEE_TH = {
  source: 'involve',
  offer_id: 5031,
  merchant_id: 103877,
  tracking_link: 'https://invol.co/aff_m?offer_id=5031&aff_id=1',
  merchant_domains: ['shopee.co.th'],
};

/** Keeps only the selected fields (and _id), as a Mongo projection does. */
function project(
  row: Record<string, unknown> | null,
  fields: string,
): Record<string, unknown> | null {
  if (!row) return row;
  const keep = new Set(['_id', ...fields.split(/\s+/)]);
  return Object.fromEntries(
    Object.entries(row).filter(([key]) => keep.has(key)),
  );
}

/**
 * #6465 Part 5a: the helper reads through the read port, so `offerModel` here
 * is the real adapter over the offer model's stand-in. Every expectation below
 * is the one it had when the helper took the model.
 */
function model(offer: Record<string, unknown> | null) {
  const select = jest.fn((fields: string) => ({
    lean: jest.fn().mockResolvedValue(project(offer, fields)),
  }));
  const findOne = jest.fn().mockReturnValue({ select });
  return {
    offerModel: new MongoInvolveReadAdapter(
      { findOne } as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
    ),
    findOne,
  };
}

const dto = (deeplink: string) => ({
  offer_id: 5031,
  merchant_id: 103877,
  deeplink,
});

describe('assertLegacyMintDestination (#2835)', () => {
  it('refuses an offer the member mint would not find (not live or unknown)', async () => {
    const { offerModel } = model(null);

    await expect(
      assertLegacyMintDestination(offerModel, dto('')),
    ).rejects.toMatchObject({ response: { code: 'OFFER_NOT_AVAILABLE' } });
  });

  it("reads the offer with the member mint's lookup", async () => {
    const { offerModel, findOne } = model(SHOPEE_TH);

    await assertLegacyMintDestination(offerModel, dto(''));

    expect(findOne).toHaveBeenCalledWith({
      $or: [{ source: 'involve' }, { source: { $exists: false } }],
      offer_id: 5031,
      merchant_id: 103877,
      ...ACTIVE_OFFER_FILTER,
    });
  });

  it('lets a general mint through (empty deeplink)', async () => {
    const { offerModel } = model(SHOPEE_TH);

    await expect(
      assertLegacyMintDestination(offerModel, dto('')),
    ).resolves.toBeUndefined();
    await expect(
      assertLegacyMintDestination(offerModel, dto('   ')),
    ).resolves.toBeUndefined();
  });

  it("lets the offer's own tracking link through as a general mint", async () => {
    const { offerModel } = model(SHOPEE_TH);

    await expect(
      assertLegacyMintDestination(offerModel, dto(SHOPEE_TH.tracking_link)),
    ).resolves.toBeUndefined();
  });

  it('refuses a host outside the reviewed merchant domains', async () => {
    const { offerModel } = model(SHOPEE_TH);

    await expect(
      assertLegacyMintDestination(
        offerModel,
        dto('https://evil.example/landing'),
      ),
    ).rejects.toThrow('deeplink host does not match the selected merchant');
    await expect(
      assertLegacyMintDestination(
        offerModel,
        dto('https://evil.example/landing'),
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('refuses a Shopee product page on 5031 as AFFILIATE_DESTINATION_UNVERIFIED', async () => {
    const { offerModel } = model(SHOPEE_TH);

    await expect(
      assertLegacyMintDestination(
        offerModel,
        dto('https://shopee.co.th/Phone-i.12345.67890'),
      ),
    ).rejects.toBeInstanceOf(UnprocessableEntityException);
    await expect(
      assertLegacyMintDestination(
        offerModel,
        dto('https://shopee.co.th/Phone-i.12345.67890'),
      ),
    ).rejects.toMatchObject({
      response: { code: AFFILIATE_DESTINATION_UNVERIFIED_CODE },
    });
  });

  it('lets a Shopee shop page through on 5031', async () => {
    const { offerModel } = model(SHOPEE_TH);

    await expect(
      assertLegacyMintDestination(
        offerModel,
        dto('https://shopee.co.th/xiaomi.thailand'),
      ),
    ).resolves.toBeUndefined();
  });

  it('refuses a deeplink that is not a safe http(s) URL', async () => {
    const { offerModel } = model(SHOPEE_TH);

    await expect(
      assertLegacyMintDestination(offerModel, dto('javascript:alert(1)')),
    ).rejects.toThrow('deeplink must be empty or a safe HTTP(S) URL');
  });

  it('refuses a non-positive id before reading the catalogue', async () => {
    const { offerModel, findOne } = model(SHOPEE_TH);

    await expect(
      assertLegacyMintDestination(offerModel, {
        offer_id: 0,
        merchant_id: 103877,
        deeplink: '',
      }),
    ).rejects.toMatchObject({ response: { code: 'MINT_IDENTITY_INVALID' } });
    await expect(
      assertLegacyMintDestination(offerModel, {
        offer_id: 5031,
        merchant_id: 0,
        deeplink: '',
      }),
    ).rejects.toMatchObject({ response: { code: 'MINT_IDENTITY_INVALID' } });
    expect(findOne).not.toHaveBeenCalled();
  });

  it('fails closed when the offer has no reviewed merchant domains', async () => {
    const { offerModel } = model({ ...SHOPEE_TH, merchant_domains: undefined });

    await expect(
      assertLegacyMintDestination(
        offerModel,
        dto('https://shopee.co.th/xiaomi.thailand'),
      ),
    ).rejects.toThrow('deeplink host does not match the selected merchant');
  });
});
