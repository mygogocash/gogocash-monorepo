import { CompareService } from './compare.service';

describe('CompareService quotes', () => {
  it('ranks catalog offers by conversion-net for a spend amount', async () => {
    const offerModel = {
      find: jest.fn(() => ({
        select: () => ({
          limit: () => ({
            lean: async () => [
              {
                merchant_id: 11,
                offer_name: 'Agoda',
                offer_name_display: 'Agoda',
                commission_store: 5,
                max_cap: 200,
              },
              {
                merchant_id: 22,
                offer_name: 'Booking.com',
                offer_name_display: 'Booking.com',
                commission_store: 8,
                max_cap: 50,
              },
            ],
          }),
        }),
      })),
    };
    const feeRateModel = {
      findOne: jest.fn(() => ({
        select: () => ({
          lean: async () => ({ system: 30, max_cap: 500 }),
        }),
      })),
    };
    const service = new CompareService(
      offerModel as never,
      feeRateModel as never,
    );
    const quotes = await service.quotes('ago', 100_000);
    expect(quotes[0].offer_name).toBe('Booking.com');
    expect(quotes[0].estimated_net_minor).toBe(5000);
    expect(quotes[1].offer_name).toBe('Agoda');
    expect(quotes[1].estimated_net_minor).toBe(3500);
    expect(quotes.map((row) => row.href)).toEqual(['/offer/22', '/offer/11']);
  });

  it('returns nothing for a one-character query', async () => {
    const service = new CompareService(
      { find: jest.fn() } as never,
      { findOne: jest.fn() } as never,
    );
    await expect(service.quotes('a')).resolves.toEqual([]);
  });

  it('searches merchant_domains as well as offer names', async () => {
    const offerModel = {
      find: jest.fn(() => ({
        select: () => ({
          limit: () => ({
            lean: async () => [
              {
                merchant_id: 33,
                offer_name: 'Agoda',
                offer_name_display: 'Agoda',
                commission_store: 4,
                merchant_domains: ['agoda.com'],
              },
            ],
          }),
        }),
      })),
    };
    const service = new CompareService(
      offerModel as never,
      {
        findOne: jest.fn(() => ({
          select: () => ({ lean: async () => ({ system: 0, max_cap: 0 }) }),
        })),
      } as never,
    );
    const quotes = await service.quotes('agoda.com');
    expect(quotes).toHaveLength(1);
    expect(offerModel.find).toHaveBeenCalledWith(
      expect.objectContaining({
        $or: expect.arrayContaining([
          expect.objectContaining({
            merchant_domains: expect.anything(),
          }),
        ]),
      }),
    );
  });
});
