import {
  MERCHANT_ORDER_IDENTITY_CONFLICT,
  planMerchantOrderQuarantineRepair,
  runMerchantOrderQuarantineRepair,
} from './repair-merchant-order-quarantine';

describe('repair-merchant-order-quarantine (#3093)', () => {
  const hash = (value: string) => `hash(${value})`;
  const resolveStrategy = () => 'shopee_adv_sub1';
  const resolveMerchantId = (payload: Record<string, unknown>) =>
    Number(payload.merchant_id) || null;

  it('dry-run plans pending identity-conflict rows without ingesting', async () => {
    const ingest = jest.fn();
    const markResolved = jest.fn();
    const rows = [
      {
        _id: 'q1',
        status: 'pending',
        reason: MERCHANT_ORDER_IDENTITY_CONFLICT,
        source: 'involve',
        provider_account: 'publisher-th',
        provider_conversion_id: '9001',
        payload: {
          merchant_id: 5031,
          offer_name: 'Shopee TH - CPS',
          conversion_status: 'approved',
        },
      },
      {
        _id: 'q2',
        status: 'resolved',
        reason: MERCHANT_ORDER_IDENTITY_CONFLICT,
        payload: { merchant_id: 5031 },
      },
      {
        _id: 'q3',
        status: 'pending',
        reason: 'immutable_attribution_conflict',
        payload: { merchant_id: 1 },
      },
    ];

    const report = await runMerchantOrderQuarantineRepair(
      rows,
      { apply: false },
      {
        hash,
        resolveStrategy,
        resolveMerchantId,
        ingest,
        markResolved,
      },
    );

    expect(report).toMatchObject({
      mode: 'dry-run',
      scanned: 3,
      planned: 1,
      applied: 0,
      skipped: 2,
    });
    expect(report.plans[0]).toMatchObject({
      quarantineId: 'q1',
      strategy: 'shopee_adv_sub1',
      merchantId: 5031,
    });
    expect(JSON.stringify(report)).not.toContain('publisher-th');
    expect(report.plans[0]?.providerConversionIdHash).toBe('hash(9001)');
    expect(report.plans[0]?.providerConversionIdHash).not.toBe('9001');
    expect(ingest).not.toHaveBeenCalled();
    expect(markResolved).not.toHaveBeenCalled();
  });

  it('apply re-ingests and marks resolved on applied or duplicate', async () => {
    const ingest = jest
      .fn()
      .mockResolvedValueOnce({ outcome: 'applied', source_event_id: 'evt-1' })
      .mockResolvedValueOnce({
        outcome: 'duplicate',
        source_event_id: 'evt-2',
      });
    const markResolved = jest.fn().mockResolvedValue(true);
    const rows = [
      {
        _id: 'q1',
        status: 'pending',
        reason: MERCHANT_ORDER_IDENTITY_CONFLICT,
        payload: { merchant_id: 1, conversion_status: 'approved' },
      },
      {
        _id: 'q2',
        status: 'pending',
        reason: MERCHANT_ORDER_IDENTITY_CONFLICT,
        authoritative_payload: {
          merchant_id: 2,
          conversion_status: 'approved',
        },
        authoritative_verified_at: new Date('2026-08-01T00:00:00.000Z'),
      },
    ];

    const report = await runMerchantOrderQuarantineRepair(
      rows,
      { apply: true },
      {
        hash,
        resolveStrategy,
        resolveMerchantId,
        ingest,
        markResolved,
      },
    );

    expect(report).toMatchObject({
      mode: 'apply',
      planned: 2,
      applied: 1,
      duplicates: 1,
      failed: 0,
    });
    expect(ingest).toHaveBeenCalledTimes(2);
    expect(ingest).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ merchant_id: 2 }),
      expect.objectContaining({
        adapter: 'reconciliation',
        authoritative: true,
        occurred_at: new Date('2026-08-01T00:00:00.000Z'),
      }),
    );
    expect(markResolved).toHaveBeenCalledWith('q1', 'evt-1');
    expect(markResolved).toHaveBeenCalledWith('q2', 'evt-2');
  });

  it('plan helpers ignore non-pending rows', () => {
    expect(
      planMerchantOrderQuarantineRepair(
        [
          {
            _id: 'x',
            status: 'dismissed',
            reason: MERCHANT_ORDER_IDENTITY_CONFLICT,
            payload: { merchant_id: 1 },
          },
        ],
        { hash, resolveStrategy, resolveMerchantId },
      ),
    ).toEqual([]);
  });
});
