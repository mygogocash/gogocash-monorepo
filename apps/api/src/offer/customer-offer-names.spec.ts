import { Types } from 'mongoose';

import {
  customerOfferName,
  loadLinkedBrandNames,
  withCustomerOfferName,
} from './customer-offer-names';

function brandModelReturning(rows: unknown[]) {
  const lean = jest.fn().mockResolvedValue(rows);
  const select = jest.fn(() => ({ lean }));
  return { find: jest.fn(() => ({ select })), select, lean };
}

describe('customer offer names (#2839)', () => {
  const brandId = new Types.ObjectId();

  it('loadLinkedBrandNames > reads only the enabled Brands the offers link to, once', async () => {
    const model = brandModelReturning([
      { _id: brandId, brand_name: '  Shopee Official  ' },
    ]);

    const names = await loadLinkedBrandNames(model, [
      { brand_id: brandId },
      { brand_id: brandId.toHexString() },
      { brand_id: { _id: brandId } },
      { brand_id: 'not-an-id' },
      { brand_id: null },
      null,
    ]);

    expect(model.find).toHaveBeenCalledTimes(1);
    expect(model.find).toHaveBeenCalledWith({
      _id: { $in: [brandId.toHexString()] },
      disabled: { $ne: true },
    });
    expect(model.select).toHaveBeenCalledWith('brand_name');
    expect([...names]).toEqual([[brandId.toHexString(), 'Shopee Official']]);
  });

  it('loadLinkedBrandNames > with no linked offers or no model > issues no query', async () => {
    const model = brandModelReturning([]);
    expect((await loadLinkedBrandNames(model, [{}])).size).toBe(0);
    expect(model.find).not.toHaveBeenCalled();
    expect(
      (await loadLinkedBrandNames(undefined, [{ brand_id: brandId }])).size,
    ).toBe(0);
  });

  it('loadLinkedBrandNames > keeps only a row with a truthy _id and a non-blank string name', async () => {
    const kept = new Types.ObjectId();
    const model = brandModelReturning([
      { _id: 0, brand_name: 'Zero' },
      { _id: '', brand_name: 'Empty' },
      { _id: null, brand_name: 'Null' },
      { brand_name: 'No id' },
      { _id: new Types.ObjectId(), brand_name: 42 },
      { _id: new Types.ObjectId(), brand_name: '   ' },
      { _id: new Types.ObjectId() },
      { _id: kept, brand_name: ' Kept ' },
    ]);

    const names = await loadLinkedBrandNames(model, [{ brand_id: brandId }]);

    expect([...names]).toEqual([[kept.toHexString(), 'Kept']]);
  });

  it('loadLinkedBrandNames > reads an answer that is not a list as no rows, and lets a failed read reach the caller', async () => {
    const answer = { _id: brandId, brand_name: 'Shopee' };
    expect(
      (
        await loadLinkedBrandNames(brandModelReturning(answer as never), [
          { brand_id: brandId },
        ])
      ).size,
    ).toBe(0);
    expect(
      (
        await loadLinkedBrandNames(brandModelReturning(null as never), [
          { brand_id: brandId },
        ])
      ).size,
    ).toBe(0);

    const failing = {
      find: () => ({
        select: () => ({
          lean: () => Promise.reject(new Error('store down')),
        }),
      }),
    };
    await expect(
      loadLinkedBrandNames(failing, [{ brand_id: brandId }]),
    ).rejects.toThrow('store down');
  });

  it('customerOfferName > prefers the linked Brand, then strips programme text', () => {
    const names = new Map([[brandId.toHexString(), 'Shopee Official']]);
    expect(
      customerOfferName(
        { offer_name: 'Shopee TH (KOL) - CPS', brand_id: brandId },
        names,
      ),
    ).toBe('Shopee Official');
    // A Brand that is not in the map (disabled or unnamed) does not win.
    expect(
      customerOfferName({
        offer_name_display: 'Adidas MY - CPS',
        brand_id: brandId,
      }),
    ).toBe('Adidas');
    expect(customerOfferName({ offer_name: 'Watsons Malaysia' })).toBe(
      'Watsons Malaysia',
    );
    expect(customerOfferName({ offer_name_display: 42 })).toBe('');
    expect(customerOfferName(null)).toBe('');
  });

  it('withCustomerOfferName > rewrites the display name only', () => {
    const offer = {
      _id: 'o1',
      offer_name: 'Uniqlo MY - CPS',
      offer_name_display: 'Uniqlo MY - CPS',
    };
    expect(withCustomerOfferName(offer)).toEqual({
      _id: 'o1',
      offer_name: 'Uniqlo MY - CPS',
      offer_name_display: 'Uniqlo',
    });
    // The input row is not mutated.
    expect(offer.offer_name_display).toBe('Uniqlo MY - CPS');
  });
});
