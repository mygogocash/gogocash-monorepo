import type { PgConnection } from 'src/data-access/postgres/pg-sql';

import { PostgresCouponInsightsAdapter } from './coupon-insights.postgres.adapter';

describe('PostgresCouponInsightsAdapter single-roundtrip joins', () => {
  it('findCouponOfferScope reads coupon + offer in one LEFT JOIN query', async () => {
    const query = jest.fn().mockResolvedValue({
      rows: [
        {
          id: '64b000000000000000000001',
          offer_id: '64b000000000000000000002',
          offer_id_present: true,
          matched_offer_id: '64b000000000000000000002',
          offer_countries_iso: ['TH'],
          offer_countries: 'TH',
        },
      ],
      rowCount: 1,
    });
    const adapter = new PostgresCouponInsightsAdapter({
      query,
    } as unknown as PgConnection);

    const scope = await adapter.findCouponOfferScope(
      '64b000000000000000000001',
    );

    expect(query).toHaveBeenCalledTimes(1);
    expect(String(query.mock.calls[0]?.[0])).toContain('LEFT JOIN');
    expect(scope).toEqual({
      _id: '64b000000000000000000001',
      offer_id: {
        _id: '64b000000000000000000002',
        countries_iso: ['TH'],
        countries: 'TH',
      },
    });
  });

  it('findCouponForInsights reads coupon + offer in one LEFT JOIN query and preserves null offer_id on dangling refs', async () => {
    const query = jest.fn().mockResolvedValue({
      rows: [
        {
          id: '64b000000000000000000001',
          name: 'Save 10',
          code: 'SAVE10',
          discount: '10.5',
          quantity_used: 3,
          offer_id: '64b000000000000000000099',
          offer_id_present: true,
          matched_offer_id: null,
          offer_name: null,
          offer_name_display: null,
          offer_countries_iso: null,
          offer_countries: null,
        },
      ],
      rowCount: 1,
    });
    const adapter = new PostgresCouponInsightsAdapter({
      query,
    } as unknown as PgConnection);

    const coupon = await adapter.findCouponForInsights(
      '64b000000000000000000001',
    );

    expect(query).toHaveBeenCalledTimes(1);
    expect(String(query.mock.calls[0]?.[0])).toContain('LEFT JOIN');
    expect(coupon).toEqual({
      _id: '64b000000000000000000001',
      name: 'Save 10',
      code: 'SAVE10',
      discount: 10.5,
      quantity_used: 3,
      offer_id: null,
    });
  });
});
