import { TapsVsConversionsWeeklyService } from './taps-vs-conversions-weekly.service';

/**
 * Monday 06:00 Bangkok on 6 Oct 2026 is still ISO week 2026-W41.
 * Last completed week is 2026-W40 (28 Sep – 4 Oct Bangkok).
 */
const MONDAY_AFTER_W40 = new Date('2026-10-05T23:00:00.000Z'); // Tue 06:00 BKK

describe('TapsVsConversionsWeeklyService (#3096)', () => {
  function harness(opts?: {
    tapsBefore?: unknown | null;
    tapBuckets?: unknown[];
    conversionBuckets?: unknown[];
    offers?: unknown[];
    dispatch?: jest.Mock;
  }) {
    const tapsBefore =
      opts && Object.prototype.hasOwnProperty.call(opts, 'tapsBefore')
        ? opts.tapsBefore
        : { _id: 't' };
    const tapsCollection = {
      findOne: jest.fn().mockResolvedValue(tapsBefore),
      aggregate: jest.fn().mockReturnValue({
        toArray: jest.fn().mockResolvedValue(opts?.tapBuckets ?? []),
      }),
    };
    const offerModel = {
      db: { collection: jest.fn().mockReturnValue(tapsCollection) },
      find: jest.fn().mockReturnValue({
        select: () => ({
          lean: () => ({
            exec: () => Promise.resolve(opts?.offers ?? []),
          }),
        }),
      }),
    };
    const conversionModel = {
      aggregate: jest.fn().mockReturnValue({
        exec: jest.fn().mockResolvedValue(opts?.conversionBuckets ?? []),
      }),
    };
    const dispatch =
      opts?.dispatch ?? jest.fn().mockResolvedValue({ status: 'sent' });
    const service = new TapsVsConversionsWeeklyService(
      conversionModel as never,
      offerModel as never,
      { dispatch } as never,
    );
    return { service, dispatch, tapsCollection, conversionModel, offerModel };
  }

  it('reads the last completed Bangkok ISO week, not the week in progress', async () => {
    const { service, tapsCollection, conversionModel } = harness({
      tapBuckets: [
        {
          _id: { source: 'involve', offer_id: 5031 },
          count: 50,
        },
      ],
      conversionBuckets: [
        {
          _id: { source: 'involve', offer_id: 5031 },
          count: 30,
          offer_name: 'Shopee TH - CPS',
        },
      ],
      offers: [
        {
          offer_id: 5031,
          source: 'involve',
          offer_name: 'Shopee TH - CPS',
        },
      ],
    });

    const report = await service.reportForLastCompletedWeek(MONDAY_AFTER_W40);

    expect(report.week).toBe('2026-W40');
    expect(report.starts_on).toBe('2026-09-28');
    expect(report.ends_on).toBe('2026-10-04');
    expect(report.taps_available).toBe(true);
    expect(report.total_taps).toBe(50);
    expect(report.total_conversions).toBe(30);
    expect(report.rows).toEqual([
      expect.objectContaining({
        shop: 'Shopee TH - CPS',
        network: 'Involve Asia',
        taps: 50,
        conversions: 30,
        orders_per_tap: '60%',
      }),
    ]);

    const tapMatch = tapsCollection.aggregate.mock.calls[0][0][0].$match;
    expect(tapMatch.result).toBe('success');
    expect(tapMatch.occurred_at.$gte.toISOString()).toBe(
      '2026-09-27T17:00:00.000Z',
    );
    expect(tapMatch.occurred_at.$lt.toISOString()).toBe(
      '2026-10-04T17:00:00.000Z',
    );

    const convMatch = conversionModel.aggregate.mock.calls[0][0][0].$match;
    expect(convMatch.datetime_conversion.$gte.toISOString()).toBe(
      tapMatch.occurred_at.$gte.toISOString(),
    );
  });

  it('says taps are not available yet when no tap row existed before the week ended', async () => {
    const { service } = harness({
      tapsBefore: null,
      conversionBuckets: [
        {
          _id: { source: 'involve', offer_id: 1 },
          count: 4,
          offer_name: 'Lazada',
        },
      ],
    });

    const report = await service.reportForLastCompletedWeek(MONDAY_AFTER_W40);
    expect(report.taps_available).toBe(false);
    expect(report.total_taps).toBe(0);
    expect(report.total_conversions).toBe(4);
    expect(report.rows[0]?.orders_per_tap).toBe('—');
  });

  it('dispatches one ops email keyed by the week, with counts only', async () => {
    const { service, dispatch } = harness({
      tapBuckets: [{ _id: { source: 'involve', offer_id: 5031 }, count: 10 }],
      conversionBuckets: [
        {
          _id: { source: 'involve', offer_id: 5031 },
          count: 7,
          offer_name: 'Shopee TH - CPS',
        },
      ],
      offers: [
        {
          offer_id: 5031,
          source: 'involve',
          offer_name_display: 'Shopee TH - CPS',
        },
      ],
    });

    await expect(service.sendWeeklyReport(MONDAY_AFTER_W40)).resolves.toEqual({
      shops: 1,
      status: 'sent',
    });

    expect(dispatch).toHaveBeenCalledWith({
      event: 'ops.tracking.taps_vs_conversions',
      occurrenceId: 'taps-vs-conversions:2026-W40',
      vars: {
        week: '28-09-2026 to 04-10-2026',
        count: '1',
        recordedTaps: '10',
        trackedConversions: '7',
      },
      table: [['Involve Asia', 'Shopee TH - CPS', '10', '7', '70%']],
      batchSize: 1,
    });
    expect(JSON.stringify(dispatch.mock.calls)).not.toMatch(
      /user_id|aff_sub|@|http/i,
    );
  });

  it('skips the email when the week has nothing to report', async () => {
    const { service, dispatch } = harness({
      tapBuckets: [],
      conversionBuckets: [],
    });
    await expect(service.sendWeeklyReport(MONDAY_AFTER_W40)).resolves.toEqual({
      shops: 0,
      status: 'noop',
    });
    expect(dispatch).not.toHaveBeenCalled();
  });

  it('maps a duplicate delivery to skipped, and a throw to failed', async () => {
    const dup = harness({
      dispatch: jest.fn().mockResolvedValue({ status: 'skipped_duplicate' }),
      tapBuckets: [{ _id: { source: 'involve', offer_id: 1 }, count: 1 }],
      conversionBuckets: [
        { _id: { source: 'involve', offer_id: 1 }, count: 1 },
      ],
    });
    await expect(
      dup.service.sendWeeklyReport(MONDAY_AFTER_W40),
    ).resolves.toEqual({ shops: 1, status: 'skipped' });

    const boom = harness({});
    boom.offerModel.db.collection.mockImplementation(() => {
      throw new Error('db down');
    });
    await expect(
      boom.service.sendWeeklyReport(MONDAY_AFTER_W40),
    ).resolves.toEqual({ shops: 0, status: 'failed' });
  });
});
