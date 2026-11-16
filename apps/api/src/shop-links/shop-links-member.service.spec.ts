import { BadRequestException } from '@nestjs/common';
import { Types } from 'mongoose';

import { ACTIVE_OFFER_FILTER } from 'src/offer/active-offer-filter';

import { MongoShopLinksMemberAdapter } from './shop-links-member.mongo.adapter';
import { ShopLinksMemberService } from './shop-links-member.service';

const ENV = 'SHOP_LINKS_MEMBER_ENABLED';
const OFFER_OID = new Types.ObjectId();
const SHOPEE_TH = {
  _id: OFFER_OID,
  source: 'involve',
  offer_id: 5031,
  merchant_id: 103877,
  offer_name: 'Shopee TH - CPS',
  countries_iso: ['TH'],
  merchant_domains: ['shopee.co.th'],
};
const XIAOMI = {
  _id: new Types.ObjectId(),
  shop_name: 'Xiaomi Thailand',
  marketplace: 'shopee',
  country: 'TH',
  shop_url: 'https://shopee.co.th/xiaomi.thailand',
  logo_url: null,
};
const QUERY = { source: 'involve', offer_id: 5031, merchant_id: 103877 };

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

function build(opts: {
  offer?: Record<string, unknown> | null;
  rows?: Record<string, unknown>[];
}) {
  const offer = opts.offer === undefined ? SHOPEE_TH : opts.offer;
  const offerSelect = jest.fn((fields: string) => ({
    lean: jest.fn().mockResolvedValue(project(offer, fields)),
  }));
  const offerFindOne = jest.fn().mockReturnValue({ select: offerSelect });
  const rowsLean = jest.fn().mockResolvedValue(opts.rows ?? [XIAOMI]);
  const rowsLimit = jest.fn().mockReturnValue({ lean: rowsLean });
  const rowsSort = jest.fn().mockReturnValue({ limit: rowsLimit });
  const rowsSelect = jest.fn().mockReturnValue({ sort: rowsSort });
  const shopFind = jest.fn().mockReturnValue({ select: rowsSelect });
  const service = new ShopLinksMemberService(
    new MongoShopLinksMemberAdapter(
      { find: shopFind } as never,
      { findOne: offerFindOne } as never,
    ),
  );
  return { service, offerFindOne, shopFind, rowsLimit, rowsSort };
}

const original = process.env[ENV];
afterEach(() => {
  if (original === undefined) delete process.env[ENV];
  else process.env[ENV] = original;
});

describe('ShopLinksMemberService.liveShopsFor (#2835)', () => {
  it('switch off (unset): returns no shops and reads nothing', async () => {
    delete process.env[ENV];
    const { service, offerFindOne, shopFind } = build({});

    await expect(service.liveShopsFor(QUERY)).resolves.toEqual({ shops: [] });
    expect(offerFindOne).not.toHaveBeenCalled();
    expect(shopFind).not.toHaveBeenCalled();
  });

  it.each(['0', 'true', ' 1 ', 'yes'])(
    'switch value %p keeps it off and reads nothing',
    async (value) => {
      process.env[ENV] = value;
      const { service, offerFindOne, shopFind } = build({});

      await expect(service.liveShopsFor(QUERY)).resolves.toEqual({ shops: [] });
      expect(offerFindOne).not.toHaveBeenCalled();
      expect(shopFind).not.toHaveBeenCalled();
    },
  );

  it('switch on: returns an enabled shop of a live programme, in the form the member mint accepts', async () => {
    process.env[ENV] = '1';
    const { service } = build({});

    await expect(service.liveShopsFor(QUERY)).resolves.toEqual({
      shops: [
        {
          id: XIAOMI._id.toHexString(),
          shop_name: 'Xiaomi Thailand',
          marketplace: 'shopee',
          country: 'TH',
          shop_url: 'https://shopee.co.th/xiaomi.thailand',
          logo_url: null,
        },
      ],
    });
  });

  it('returns the checked shop page as the deeplink, not the stored text', async () => {
    process.env[ENV] = '1';
    const { service } = build({
      rows: [
        {
          ...XIAOMI,
          shop_url: 'https://shopee.co.th/xiaomi.thailand/?smtt=0.0.9#top',
        },
      ],
    });

    const result = await service.liveShopsFor(QUERY);

    expect(result.shops.map((s) => s.shop_url)).toEqual([
      'https://shopee.co.th/xiaomi.thailand',
    ]);
  });

  it("reads the programme with the member mint's lookup (involve or no source, the ids, ACTIVE_OFFER_FILTER)", async () => {
    process.env[ENV] = '1';
    const { service, offerFindOne } = build({});

    await service.liveShopsFor(QUERY);

    expect(offerFindOne).toHaveBeenCalledWith({
      $or: [{ source: 'involve' }, { source: { $exists: false } }],
      offer_id: 5031,
      merchant_id: 103877,
      ...ACTIVE_OFFER_FILTER,
    });
  });

  it.each(['optimise', 'accesstrade', 'impact'])(
    'a %s source looks up that source only',
    async (source) => {
      process.env[ENV] = '1';
      const { service, offerFindOne } = build({});

      await service.liveShopsFor({ source, offer_id: 77, merchant_id: 88 });

      expect(offerFindOne).toHaveBeenCalledWith({
        source,
        offer_id: 77,
        merchant_id: 88,
        ...ACTIVE_OFFER_FILTER,
      });
    },
  );

  it('reads only enabled shops of that programme, sorted and capped at 50', async () => {
    process.env[ENV] = '1';
    const { service, shopFind, rowsSort, rowsLimit } = build({});

    await service.liveShopsFor(QUERY);

    expect(shopFind).toHaveBeenCalledWith({
      offer_id: OFFER_OID,
      enabled: true,
    });
    expect(rowsSort).toHaveBeenCalledWith({ shop_name: 1, _id: 1 });
    expect(rowsLimit).toHaveBeenCalledWith(50);
  });

  it('no live programme: returns no shops and reads no shop rows', async () => {
    process.env[ENV] = '1';
    const { service, shopFind } = build({ offer: null });

    await expect(service.liveShopsFor(QUERY)).resolves.toEqual({ shops: [] });
    expect(shopFind).not.toHaveBeenCalled();
  });

  it('drops a shop whose country the programme no longer covers', async () => {
    process.env[ENV] = '1';
    const { service } = build({
      offer: { ...SHOPEE_TH, countries_iso: ['SG'] },
    });

    await expect(service.liveShopsFor(QUERY)).resolves.toEqual({ shops: [] });
  });

  it("drops a shop whose site left the programme's merchant domains", async () => {
    process.env[ENV] = '1';
    const { service } = build({
      offer: { ...SHOPEE_TH, merchant_domains: ['shopee.sg'] },
    });

    await expect(service.liveShopsFor(QUERY)).resolves.toEqual({ shops: [] });
  });

  it('drops shops of a programme whose partner terms forbid cashback', async () => {
    process.env[ENV] = '1';
    const { service } = build({
      offer: { ...SHOPEE_TH, cashback_allowed: false },
    });

    await expect(service.liveShopsFor(QUERY)).resolves.toEqual({ shops: [] });
  });

  it('drops a stored shop link that is a product page', async () => {
    process.env[ENV] = '1';
    const { service } = build({
      rows: [
        { ...XIAOMI, shop_url: 'https://shopee.co.th/Phone-i.12345.67890' },
      ],
    });

    await expect(service.liveShopsFor(QUERY)).resolves.toEqual({ shops: [] });
  });

  it('keeps the good shops when one row fails', async () => {
    process.env[ENV] = '1';
    const badId = new Types.ObjectId();
    const { service } = build({
      rows: [
        {
          ...XIAOMI,
          _id: badId,
          shop_url: 'https://shopee.co.th/product/12345/67890',
        },
        XIAOMI,
      ],
    });

    const result = await service.liveShopsFor(QUERY);

    expect(result.shops.map((s) => s.id)).toEqual([XIAOMI._id.toHexString()]);
  });

  it('returns a stored logo and never the cashback rate', async () => {
    process.env[ENV] = '1';
    const { service } = build({
      rows: [
        {
          ...XIAOMI,
          logo_url: ' https://cdn.example.com/x.png ',
          cashback_rate: 9.5,
          source: 'involve_xtra',
          xtra_valid_until: new Date('2026-12-31T00:00:00Z'),
        },
      ],
    });

    const result = await service.liveShopsFor(QUERY);
    expect(result.shops).toHaveLength(1);
    const [shop] = result.shops;

    expect(shop.logo_url).toBe('https://cdn.example.com/x.png');
    expect(Object.keys(shop).sort()).toEqual([
      'country',
      'id',
      'logo_url',
      'marketplace',
      'shop_name',
      'shop_url',
    ]);
  });

  it('refuses an unknown source with 400 before any read', async () => {
    process.env[ENV] = '1';
    const { service, offerFindOne } = build({});

    await expect(
      service.liveShopsFor({ ...QUERY, source: 'manual' }),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(offerFindOne).not.toHaveBeenCalled();
  });

  it('refuses a non-positive id with MINT_IDENTITY_INVALID before any read', async () => {
    process.env[ENV] = '1';
    const { service, offerFindOne } = build({});

    await expect(
      service.liveShopsFor({ ...QUERY, offer_id: 0 }),
    ).rejects.toMatchObject({ response: { code: 'MINT_IDENTITY_INVALID' } });
    await expect(
      service.liveShopsFor({ ...QUERY, merchant_id: 0 }),
    ).rejects.toMatchObject({ response: { code: 'MINT_IDENTITY_INVALID' } });
    expect(offerFindOne).not.toHaveBeenCalled();
  });
});
