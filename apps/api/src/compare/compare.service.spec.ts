import { CompareService } from './compare.service';

function offerDoc(overrides: Record<string, unknown> = {}) {
  return {
    _id: { toString: () => 'offer-mongo-1' },
    offer_id: 11,
    merchant_id: 22,
    source: 'involve',
    offer_name: 'Shopee',
    offer_name_display: 'Shopee',
    lookup_value: 'shopee',
    commission_store: 7,
    commissions: [],
    max_cap: 200,
    ...overrides,
  };
}

describe('CompareService.rank', () => {
  const offerFind = jest.fn();
  const feeFindOne = jest.fn();

  const service = new CompareService(
    {
      find: (...args: unknown[]) => {
        offerFind(...args);
        return {
          select: () => ({
            limit: () => ({
              lean: async () => [offerDoc()],
            }),
          }),
        };
      },
    } as never,
    { findOne: () => ({ lean: feeFindOne }) } as never,
  );

  beforeEach(() => {
    offerFind.mockClear();
    feeFindOne.mockReset();
    feeFindOne.mockResolvedValue({ system: 30, max_cap: 500 });
  });

  it('hides baht estimates for guests and still matches a catalog offer', async () => {
    const result = await service.rank({
      authenticated: false,
      items: [
        {
          url: 'https://shopee.co.th/product/1',
          sticker_minor: 100_000,
        },
      ],
    });
    expect(result.estimates_visible).toBe(false);
    expect(result.items[0]).toMatchObject({
      status: 'matched',
      brand_token: 'shopee',
      mintable: true,
      expected_cb_minor: null,
      net_pay_minor: null,
      max_cap_minor: null,
      is_winner: false,
    });
  });

  it('computes จ่ายสุทธิ with conversion-net for a signed-in member', async () => {
    const result = await service.rank({
      authenticated: true,
      items: [
        {
          url: 'https://shopee.co.th/product/1',
          sticker_minor: 100_000,
        },
      ],
    });
    expect(result.estimates_visible).toBe(true);
    expect(result.items[0].expected_cb_minor).toBe(7_000);
    expect(result.items[0].net_pay_minor).toBe(93_000);
    expect(result.items[0].max_cap_minor).toBe(20_000);
    expect(result.items[0].is_winner).toBe(true);
  });

  it('rejects hosts that would require a scrape or SSRF fetch', async () => {
    const result = await service.rank({
      authenticated: true,
      items: [{ url: 'https://evil.example/item', sticker_minor: 100_000 }],
    });
    expect(result.items[0].status).toBe('invalid_url');
    expect(offerFind).not.toHaveBeenCalled();
  });
});
