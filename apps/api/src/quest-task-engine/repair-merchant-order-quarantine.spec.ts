import { createHash } from 'node:crypto';

import {
  MERCHANT_ORDER_IDENTITY_CONFLICT,
  planMerchantOrderQuarantineRepair,
  runMerchantOrderQuarantineRepair,
  type MerchantOrderQuarantineReader,
  type MerchantOrderQuarantineRow,
} from './repair-merchant-order-quarantine';
import { merchantOrderClaim } from './merchant-order-claim';

/**
 * #3093 repair for approvals the old fence parked. It never moves money: the
 * partner re-read does that through the lifecycle, with forward-only
 * statuses. This only reports each parked row, and on apply marks the rows the
 * partner has since settled as resolved, so the conflict count means "real
 * repeats" again.
 */
describe('repair-merchant-order-quarantine (#3093)', () => {
  const shopeePayload = {
    source: 'involve',
    provider_account: 'publisher-th',
    provider_conversion_id: '742855124',
    conversion_id: 742855124,
    merchant_id: 5031,
    offer_name: 'Shopee TH - CPS',
    aff_sub1: 'user_id:68bf99fed9667685c1637607',
    adv_sub1: '11100001 | 260224GR68U4U3',
    adv_sub2: 'Popular phone case',
    conversion_status: 'approved',
  };

  function row(
    overrides: Partial<MerchantOrderQuarantineRow> = {},
    payload: Record<string, unknown> = shopeePayload,
  ): MerchantOrderQuarantineRow {
    return {
      _id: 'q-1',
      status: 'pending',
      reason: MERCHANT_ORDER_IDENTITY_CONFLICT,
      source: String(payload.source),
      provider_account: String(payload.provider_account),
      provider_conversion_id: String(payload.provider_conversion_id),
      payload,
      ...overrides,
    };
  }

  function reader(
    conversions: Record<string, unknown>[] = [],
    claims: Record<string, string> = {},
  ): MerchantOrderQuarantineReader & {
    findOne: jest.Mock;
    claimOwner: jest.Mock;
  } {
    const matches = (
      candidate: Record<string, unknown>,
      filter: Record<string, unknown>,
    ): boolean =>
      Object.entries(filter).every(([field, condition]) => {
        if (field === '$or' && Array.isArray(condition)) {
          return condition.some((clause) =>
            matches(candidate, clause as Record<string, unknown>),
          );
        }
        if (
          condition &&
          typeof condition === 'object' &&
          '$exists' in (condition as Record<string, unknown>)
        ) {
          return (
            (candidate[field] !== undefined) ===
            (condition as { $exists: boolean }).$exists
          );
        }
        return candidate[field] === condition;
      });
    return {
      findOne: jest.fn((filter: Record<string, unknown>) =>
        Promise.resolve(conversions.find((c) => matches(c, filter)) ?? null),
      ),
      claimOwner: jest.fn((claimId: string) =>
        Promise.resolve(claims[claimId] ?? null),
      ),
    };
  }

  it('marks a parked Shopee approval for a partner re-read while its conversion is still Pending', async () => {
    const plans = await planMerchantOrderQuarantineRepair(
      [row()],
      reader([{ ...shopeePayload, conversion_status: 'pending' }]),
    );

    expect(plans).toEqual([
      expect.objectContaining({
        quarantineId: 'q-1',
        providerConversionId: '742855124',
        merchantId: 5031,
        strategy: 'shopee_adv_sub1',
        fence: 'clear',
        conversion: 'pending',
        action: 'needs_partner_reread',
      }),
    ]);
  });

  it("marks a parked Lotus's TH sibling line for a partner re-read, not a review", async () => {
    const sibling = {
      source: 'involve',
      provider_account: 'publisher-th',
      provider_conversion_id: '880000002',
      conversion_id: 880000002,
      merchant_id: 103606,
      offer_name: "Lotus's TH - CPS",
      adv_sub1: 'LTTH0000000001',
      adv_sub2: '123a45b67c890d123456ef7g8901h2',
      adv_sub3: '23456789',
      conversion_status: 'approved',
    };
    // The whole-order (v1) claim the old fence made for this order, held by line 880000001.
    // The fixed fence never reads it for a line; it checks the sibling's own product claim.
    const wholeOrderClaim = `merchant-order:v1:${createHash('sha256')
      .update('v1\u0000103606\u0000123a45b67c890d123456ef7g8901h2')
      .digest('hex')}`;
    const productClaim = `merchant-order:v2:${createHash('sha256')
      .update(
        'v2\u0000103606\u0000123a45b67c890d123456ef7g8901h2\u0000product:23456789',
      )
      .digest('hex')}`;
    const deps = reader([{ ...sibling, conversion_status: 'pending' }], {
      [wholeOrderClaim]: 'involve:publisher-th:880000001',
    });

    const plans = await planMerchantOrderQuarantineRepair(
      [row({}, sibling)],
      deps,
    );

    expect(deps.claimOwner).toHaveBeenCalledWith(productClaim);
    expect(plans).toEqual([
      expect.objectContaining({
        quarantineId: 'q-1',
        providerConversionId: '880000002',
        merchantId: 103606,
        strategy: 'adv_sub2_line',
        fence: 'clear',
        conversion: 'pending',
        action: 'needs_partner_reread',
      }),
    ]);
  });

  it('marks a parked approval whose conversion was never stored for a partner re-read', async () => {
    const plans = await planMerchantOrderQuarantineRepair([row()], reader());

    expect(plans[0]).toMatchObject({
      conversion: 'missing',
      action: 'needs_partner_reread',
    });
  });

  it('resolves a row the partner has since settled, linking the settling transition', async () => {
    for (const status of ['approved', 'Paid', 'rejected']) {
      const plans = await planMerchantOrderQuarantineRepair(
        [row()],
        reader([
          {
            ...shopeePayload,
            conversion_status: status,
            lifecycle_transition_id:
              'conversion:involve:publisher-th:742855124:transition:v3',
          },
        ]),
      );

      expect(plans[0]).toMatchObject({
        action: 'resolve',
        resolutionTransitionId:
          'conversion:involve:publisher-th:742855124:transition:v3',
      });
    }
  });

  it('finds a legacy row stored by conversion id alone', async () => {
    const legacy = {
      conversion_id: 742855124,
      source: 'involve',
      merchant_id: 5031,
      conversion_status: 'approved',
    };

    const plans = await planMerchantOrderQuarantineRepair(
      [row()],
      reader([legacy]),
    );

    expect(plans[0]).toMatchObject({
      conversion: 'approved',
      action: 'resolve',
    });
  });

  it('sends a row the fixed fence still sees as a repeat to review, even when its conversion is settled', async () => {
    const claim = merchantOrderClaim(shopeePayload)!;
    const plans = await planMerchantOrderQuarantineRepair(
      [row()],
      reader([{ ...shopeePayload, conversion_status: 'approved' }], {
        [claim.claimId]: 'involve:default:742855124',
      }),
    );

    expect(plans[0]).toMatchObject({
      fence: 'conflict',
      action: 'needs_review',
    });
  });

  it('sends a Trip.com booking already held by another row to review', async () => {
    const tripPayload = {
      source: 'involve',
      provider_account: 'publisher-th',
      provider_conversion_id: '782778421',
      conversion_id: 782778421,
      merchant_id: 103949,
      offer_name: 'Trip.com - CPS',
      adv_sub1: '1128471234567',
      adv_sub2: 'FlightInternate',
      conversion_status: 'approved',
    };
    const manual = {
      source: 'involve',
      provider_account: 'default',
      provider_conversion_id: 'admin-order:def',
      merchant_id: 103949,
      adv_sub2: '1128471234567',
      conversion_status: 'pending',
    };

    const plans = await planMerchantOrderQuarantineRepair(
      [row({}, tripPayload)],
      reader([manual]),
    );

    expect(plans[0]).toMatchObject({
      strategy: 'trip_booking',
      fence: 'conflict',
      action: 'needs_review',
    });
  });

  it("sends a parked Lotus's line whose product claim another identity holds to review", async () => {
    const reissue = {
      source: 'involve',
      provider_account: 'publisher-th',
      provider_conversion_id: '880000003',
      conversion_id: 880000003,
      merchant_id: 103606,
      offer_name: "Lotus's TH - CPS",
      adv_sub1: 'LTTH0000000001',
      adv_sub2: '123a45b67c890d123456ef7g8901h2',
      adv_sub3: '12345678',
      conversion_status: 'approved',
    };
    // Line 880000001 holds this order's claim for product 12345678.
    const productClaim = `merchant-order:v2:${createHash('sha256')
      .update(
        'v2\u0000103606\u0000123a45b67c890d123456ef7g8901h2\u0000product:12345678',
      )
      .digest('hex')}`;

    const plans = await planMerchantOrderQuarantineRepair(
      [row({}, reissue)],
      reader([{ ...reissue, conversion_status: 'pending' }], {
        [productClaim]: 'involve:publisher-th:880000001',
      }),
    );

    expect(plans[0]).toMatchObject({
      strategy: 'adv_sub2_line',
      fence: 'conflict',
      action: 'needs_review',
    });
  });

  it("sends a parked Lotus's line whose order an admin entered by hand to review", async () => {
    const line = {
      source: 'involve',
      provider_account: 'publisher-th',
      provider_conversion_id: '880000002',
      conversion_id: 880000002,
      merchant_id: 103606,
      offer_name: "Lotus's TH - CPS",
      adv_sub1: 'LTTH0000000001',
      adv_sub2: '123a45b67c890d123456ef7g8901h2',
      adv_sub3: '23456789',
      conversion_status: 'approved',
    };
    // The manual admin row for the same order, which the line-item filter finds.
    const manual = {
      provider_conversion_id: 'admin-order:abc',
      provider_account: 'default',
      source: 'involve',
      conversion_id: -1,
      merchant_id: 103606,
      adv_sub2: '123a45b67c890d123456ef7g8901h2',
      conversion_status: 'pending',
    };

    const plans = await planMerchantOrderQuarantineRepair([row({}, line)], {
      findOne: jest.fn((filter: Record<string, unknown>) =>
        Promise.resolve(
          (filter.provider_conversion_id as { $regex?: string } | undefined)
            ?.$regex === '^admin-order:'
            ? manual
            : { ...line, conversion_status: 'pending' },
        ),
      ),
      claimOwner: jest.fn(() => Promise.resolve(null)),
    });

    expect(plans[0]).toMatchObject({
      fence: 'conflict',
      action: 'needs_review',
    });
  });

  it('sends an unreadable payload or an unexpected conversion status to review', async () => {
    const plans = await planMerchantOrderQuarantineRepair(
      [row({ _id: 'q-1', payload: null }), row({ _id: 'q-2' })],
      reader([{ ...shopeePayload, conversion_status: 'quarantined' }]),
    );

    expect(plans.map((plan) => [plan.quarantineId, plan.action])).toEqual([
      ['q-1', 'needs_review'],
      ['q-2', 'needs_review'],
    ]);
    expect(plans[0]).toMatchObject({ fence: 'unreadable' });
    expect(plans[1]).toMatchObject({ conversion: 'other' });
  });

  it('ignores rows that are not pending merchant-order conflicts', async () => {
    const plans = await planMerchantOrderQuarantineRepair(
      [
        row({ _id: 'resolved', status: 'resolved' }),
        row({ _id: 'other-reason', reason: 'immutable_attribution_conflict' }),
      ],
      reader(),
    );

    expect(plans).toEqual([]);
  });

  it('dry-run reports counts and review rows and writes nothing', async () => {
    const markResolved = jest.fn();
    const report = await runMerchantOrderQuarantineRepair(
      [row(), row({ _id: 'skip', status: 'dismissed' })],
      { apply: false },
      {
        ...reader([{ ...shopeePayload, conversion_status: 'approved' }]),
        markResolved,
      },
    );

    expect(report).toMatchObject({
      mode: 'dry-run',
      scanned: 2,
      planned: 1,
      skipped: 1,
      byAction: { resolve: 1, needs_partner_reread: 0, needs_review: 0 },
      byStrategy: { shopee_adv_sub1: 1 },
      resolved: 0,
      review: [],
    });
    expect(markResolved).not.toHaveBeenCalled();
    // PDPA: no order number, product name or member in the receipt.
    const receipt = JSON.stringify(report);
    expect(receipt).not.toContain('260224GR68U4U3');
    expect(receipt).not.toContain('Popular phone case');
    expect(receipt).not.toContain('68bf99fed9667685c1637607');
  });

  it('apply resolves only settled rows, is idempotent, and never re-ingests a payload', async () => {
    const markResolved = jest
      .fn()
      .mockResolvedValueOnce(true)
      .mockResolvedValueOnce(false);
    const deps = {
      ...reader([
        {
          ...shopeePayload,
          conversion_status: 'approved',
          lifecycle_transition_id: 'transition-v3',
        },
      ]),
      markResolved,
    };
    const rows = [
      row({ _id: 'settled' }),
      row(
        { _id: 'still-pending' },
        {
          ...shopeePayload,
          provider_conversion_id: '755367943',
          conversion_id: 755367943,
        },
      ),
    ];

    const first = await runMerchantOrderQuarantineRepair(
      rows,
      { apply: true },
      deps,
    );
    const second = await runMerchantOrderQuarantineRepair(
      rows,
      { apply: true },
      deps,
    );

    expect(markResolved).toHaveBeenNthCalledWith(1, 'settled', 'transition-v3');
    expect(markResolved).toHaveBeenCalledTimes(2);
    expect(first).toMatchObject({
      mode: 'apply',
      resolved: 1,
      unchanged: 0,
      byAction: { resolve: 1, needs_partner_reread: 1, needs_review: 0 },
    });
    // The second pass finds the row already resolved by the first.
    expect(second).toMatchObject({ resolved: 0, unchanged: 1, failed: 0 });
    expect(Object.keys(deps)).not.toContain('ingest');
  });

  it('counts a failed resolve write without stopping the run', async () => {
    const markResolved = jest
      .fn()
      .mockRejectedValueOnce(new Error('network'))
      .mockResolvedValueOnce(true);
    const settled = {
      ...shopeePayload,
      conversion_status: 'approved',
    };

    const report = await runMerchantOrderQuarantineRepair(
      [
        row({ _id: 'a' }),
        row(
          { _id: 'b' },
          {
            ...shopeePayload,
            provider_conversion_id: '755367943',
            conversion_id: 755367943,
          },
        ),
      ],
      { apply: true },
      {
        ...reader([
          settled,
          {
            ...settled,
            provider_conversion_id: '755367943',
            conversion_id: 755367943,
          },
        ]),
        markResolved,
      },
    );

    expect(report).toMatchObject({ resolved: 1, failed: 1 });
  });
});
