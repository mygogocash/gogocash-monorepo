import {
  pickPublicOfferDetail,
  pickPublicOfferListItem,
  toPublicProductTypeRows,
} from './public-offer-fields';

/*
 * #3130 slice A. A stored product-type row can hold the partner's own link
 * (`deeplink`, `tracking_link`, `url`) with no member tag, plus fields no
 * public response should show. A public response keeps only the fields the
 * customer app reads from a row (`ProductTypeCashbackRow`), on every route
 * that serves an offer.
 */

const RAW_ROW_LINK = 'https://invl.us/raw-1';

/** The seven keys `ProductTypeCashbackRow` declares. */
const APP_ROW_KEYS = [
  'amount',
  'commission_info',
  'currency',
  'is_tagline',
  'minimum',
  'name',
  'pay_in',
];

/** The app fields of `storedRow`, exactly as a public row should read them. */
const APP_ROW = {
  name: 'Oppo phones',
  is_tagline: false,
  pay_in: 'cashback',
  commission_info: '14.7',
  minimum: '1',
  amount: 0,
  currency: 'THB',
};

/**
 * A stored row: the app's fields, the partner's raw links, a raw commission, a
 * description and an unknown field. None of the extra fields reaches a public row.
 */
function storedRow(name: string) {
  return {
    ...APP_ROW,
    name,
    deeplink: RAW_ROW_LINK,
    tracking_link: RAW_ROW_LINK,
    url: RAW_ROW_LINK,
    commission_raw: '21',
    description: 'subtitle',
    future_internal: 'admin-only',
  };
}

function storedOffer() {
  return {
    _id: '65a000000000000000005130',
    offer_id: 5130,
    merchant_id: 1001,
    source: 'involve',
    offer_name: 'Oppo',
    offer_name_display: 'Oppo',
    product_type: [storedRow('Oppo phones')],
    upsize_product_types: [storedRow('Oppo phones')],
  };
}

describe('public product-type rows (#3130 slice A)', () => {
  it('GET /offer rows keep exactly the app fields on product_type', () => {
    const [row] = pickPublicOfferListItem(storedOffer()).product_type;

    expect(Object.keys(row).sort()).toEqual(APP_ROW_KEYS);
    expect(row).toEqual(APP_ROW);
  });

  it('GET /offer/:id rows keep exactly the app fields on product_type and upsize_product_types', () => {
    const picked = pickPublicOfferDetail(storedOffer());

    for (const rows of [picked.product_type, picked.upsize_product_types]) {
      expect(rows).toHaveLength(1);
      expect(Object.keys(rows[0]).sort()).toEqual(APP_ROW_KEYS);
      expect(rows[0]).toEqual(APP_ROW);
    }
  });

  it.each([
    ['GET /offer', () => pickPublicOfferListItem(storedOffer())],
    ['GET /offer/:id', () => pickPublicOfferDetail(storedOffer())],
  ])(
    '%s serialises no partner link, deeplink or unknown row field',
    (_route, pick) => {
      const json = JSON.stringify(pick());

      expect(json).not.toContain('invl.us');
      expect(json).not.toContain('deeplink');
      expect(json).not.toContain('future_internal');
    },
  );

  it('leaves an absent product-type field absent', () => {
    const picked = pickPublicOfferDetail({
      ...storedOffer(),
      product_type: undefined,
      upsize_product_types: undefined,
    });

    expect(picked).not.toHaveProperty('product_type');
    expect(picked).not.toHaveProperty('upsize_product_types');
  });

  it('a product_type that is not an array picks as [] on both routes', () => {
    const notAnArray = JSON.stringify([storedRow('x')]);

    expect(
      pickPublicOfferListItem({ ...storedOffer(), product_type: notAnArray })
        .product_type,
    ).toEqual([]);
    expect(
      pickPublicOfferDetail({ ...storedOffer(), product_type: notAnArray })
        ?.product_type,
    ).toEqual([]);
  });
});

describe('toPublicProductTypeRows (#3130 slice A)', () => {
  it('gives no rows for a value that is not an array', () => {
    expect(toPublicProductTypeRows(undefined)).toEqual([]);
    expect(toPublicProductTypeRows(null)).toEqual([]);
    expect(toPublicProductTypeRows({ name: 'Plan' })).toEqual([]);
    expect(toPublicProductTypeRows(RAW_ROW_LINK)).toEqual([]);
  });

  it('drops a non-object row and reduces each object row to the app fields', () => {
    expect(
      toPublicProductTypeRows([
        null,
        RAW_ROW_LINK,
        7,
        ['name'],
        { name: 'Plan', deeplink: RAW_ROW_LINK },
      ]),
    ).toEqual([{ name: 'Plan' }]);
  });

  it('keeps only plain values under an allowed key, so no object or array carries a link', () => {
    const rows = toPublicProductTypeRows([
      {
        name: { deeplink: RAW_ROW_LINK },
        commission_info: [RAW_ROW_LINK],
      },
    ]);

    expect(rows).toEqual([{}]);
    expect(JSON.stringify(rows)).not.toContain('invl.us');
  });

  it('keeps a null amount, so a cash row keeps its blank amount', () => {
    expect(
      toPublicProductTypeRows([
        { pay_in: 'cash', amount: null, currency: 'THB' },
      ]),
    ).toEqual([{ pay_in: 'cash', amount: null, currency: 'THB' }]);
  });
});
