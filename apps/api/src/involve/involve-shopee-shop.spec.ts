import { MongoConversionIngestAdapter } from './conversion-ingest.mongo.adapter';
import { providerShopFieldsOf } from './involve-shopee-shop';

/**
 * #6398 Part 10a: the stamp's write moved from this file's helper into
 * `MongoConversionIngestAdapter.stampProviderShop`, so these cases build the
 * adapter over the same Conversion stand-in; what they expect is unchanged.
 */
const stampProviderShop = (
  conversionModel: { updateOne: jest.Mock },
  conversion: Record<string, unknown>,
) =>
  new MongoConversionIngestAdapter(
    {} as never,
    {} as never,
    conversionModel as never,
    {} as never,
    {} as never,
  ).stampProviderShop(conversion);

const SAME = '123456789 | PREFERRED_CB | ORDERED_IN_SAME_SHOP';
const SHOPEE_TH = { source: 'involve', offer_id: 5031, merchant_id: 103877 };
const row = (adv_sub5: unknown, over: Record<string, unknown> = {}) => ({
  ...SHOPEE_TH,
  adv_sub5,
  ...over,
});

describe('Shopee shop from adv_sub5 (#2835)', () => {
  it('reads the shop id, the shop type and the same-shop word', () => {
    expect(providerShopFieldsOf(row(SAME))).toEqual({
      provider_shop_id: '123456789',
      provider_shop_type: 'PREFERRED_CB',
      provider_same_shop: true,
    });
  });

  it('reads ORDERED_IN_DIFFERENT_SHOP as not same-shop', () => {
    expect(
      providerShopFieldsOf(
        row('45678 | C2C_NON_CB | ORDERED_IN_DIFFERENT_SHOP'),
      ),
    ).toEqual({
      provider_shop_id: '45678',
      provider_shop_type: 'C2C_NON_CB',
      provider_same_shop: false,
    });
  });

  it('trims each part and reads the words in any case', () => {
    expect(
      providerShopFieldsOf(
        row('  45678 |shopee_mall_cb|  ordered_in_same_shop '),
      ),
    ).toEqual({
      provider_shop_id: '45678',
      provider_shop_type: 'SHOPEE_MALL_CB',
      provider_same_shop: true,
    });
  });

  it('keeps the shop and its type but sets no flag for an attribution word it does not know', () => {
    const fields = providerShopFieldsOf(
      row('123456789 | PREFERRED_CB | ORDERED_ELSEWHERE'),
    );
    expect(fields).toEqual({
      provider_shop_id: '123456789',
      provider_shop_type: 'PREFERRED_CB',
    });
    expect(fields).not.toHaveProperty('provider_same_shop');
  });

  it.each([
    ['an empty field', ''],
    ['spaces', '   '],
    ['a shop id alone', '123456789'],
    ['two parts', '123456789 | PREFERRED_CB'],
    ['four parts', `${SAME} | x`],
    [
      'a shop id with a letter',
      '12a456789 | PREFERRED_CB | ORDERED_IN_SAME_SHOP',
    ],
    ['no shop id', ' | PREFERRED_CB | ORDERED_IN_SAME_SHOP'],
    [
      'a shop id of 21 digits',
      `${'1'.repeat(21)} | PREFERRED_CB | ORDERED_IN_SAME_SHOP`,
    ],
    ['a type with a space', '123456789 | PREFERRED CB | ORDERED_IN_SAME_SHOP'],
    ['no type', '123456789 |  | ORDERED_IN_SAME_SHOP'],
    ['no attribution', '123456789 | PREFERRED_CB | '],
    ['a device label', 'mobile'],
    ['a quest rank', '3'],
    ['a number', 123456789],
    ['null', null],
    ['nothing', undefined],
  ])('leaves all three unset for %s', (_label, value) => {
    expect(providerShopFieldsOf(row(value))).toBeNull();
  });

  it.each([
    [
      'Involve offer 5031',
      { source: 'involve', offer_id: 5031, merchant_id: 1 },
    ],
    [
      'merchant 103877 under another offer',
      { source: 'involve', offer_id: 9999, merchant_id: 103877 },
    ],
    ['offer 5031 sent as text', { source: 'involve', offer_id: '5031' }],
    ['a row stored with no source', { offer_id: 5031 }],
    ['a row with a null source', { source: null, merchant_id: 103877 }],
  ])('reads %s', (_label, over) => {
    expect(providerShopFieldsOf({ ...over, adv_sub5: SAME })).toEqual(
      expect.objectContaining({ provider_shop_id: '123456789' }),
    );
  });

  it.each([
    ['Optimise', { source: 'optimise', offer_id: 5031, merchant_id: 103877 }],
    ['AccessTrade', { source: 'accesstrade', offer_id: 5031 }],
    [
      'another Involve programme',
      { source: 'involve', offer_id: 10, merchant_id: 77 },
    ],
    ['a row with no programme', { source: 'involve' }],
  ])('leaves %s alone', (_label, over) => {
    expect(providerShopFieldsOf({ ...over, adv_sub5: SAME })).toBeNull();
  });

  describe('stampProviderShop', () => {
    it('writes the three fields once on the Involve order, guarded on the shop being absent', async () => {
      const updateOne = jest.fn().mockResolvedValue({ modifiedCount: 1 });

      await expect(
        stampProviderShop(
          { updateOne },
          { ...row(SAME), conversion_id: 900003 },
        ),
      ).resolves.toBe('stamped');

      expect(updateOne).toHaveBeenCalledTimes(1);
      expect(updateOne).toHaveBeenCalledWith(
        {
          conversion_id: 900003,
          source: { $in: ['involve', null] },
          provider_shop_id: null,
        },
        {
          $set: {
            provider_shop_id: '123456789',
            provider_shop_type: 'PREFERRED_CB',
            provider_same_shop: true,
          },
        },
        { timestamps: false },
      );
    });

    it('says already_set when the stored order has a shop', async () => {
      const updateOne = jest.fn().mockResolvedValue({ modifiedCount: 0 });
      await expect(
        stampProviderShop(
          { updateOne },
          { ...row(SAME), conversion_id: 900003 },
        ),
      ).resolves.toBe('already_set');
    });

    it('writes nothing for a row it cannot read or one with no conversion id', async () => {
      const updateOne = jest.fn();
      await expect(
        stampProviderShop({ updateOne }, { ...row(''), conversion_id: 900003 }),
      ).resolves.toBe('skipped');
      await expect(stampProviderShop({ updateOne }, row(SAME))).resolves.toBe(
        'skipped',
      );
      expect(updateOne).not.toHaveBeenCalled();
    });
  });
});
