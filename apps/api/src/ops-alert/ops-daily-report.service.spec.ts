import { renderOpsAlertEvent } from './ops-alert-event.catalog';
import { type FailedTapsReader } from './failed-taps.reader';

/** What the reader answers while #2873 tap recording is not live. */
const NOT_RECORDED_YET: FailedTapsReader = {
  failedTaps: async () => ({ available: false }),
};
import {
  OpsDailyReportService,
  bangkokDayWindow,
  buildOpsDailyReport,
} from './ops-daily-report.service';

// 06:00 Bangkok on 28 Sep 2026 is 23:00 UTC on 27 Sep.
const NOW = new Date('2026-09-27T23:00:00.000Z');
// 05:00 Bangkok today: the multi-link refresh.
const REFRESHED_AT = new Date('2026-09-27T22:00:10.000Z');
// Yesterday afternoon, Bangkok: stale for a daily refresh.
const STALE_AT = new Date('2026-09-27T08:00:00.000Z');

function offer(over: Record<string, unknown>) {
  return {
    source: 'involve',
    countries_iso: ['TH'],
    merchant_domains: [],
    partner_availability: 'available',
    ...over,
  };
}

const LAZADA_INVOLVE = offer({
  _id: 'a1',
  offer_name: 'Lazada TH - CPS',
  merchant_domains: ['lazada.co.th'],
  partner_last_synced_at: REFRESHED_AT,
  partner_last_sync_state: 'succeeded',
});
const LAZADA_OPTIMISE = offer({
  _id: 'a2',
  source: 'optimise',
  offer_name: 'Lazada Thailand',
  merchant_domains: ['https://www.lazada.co.th/'],
  partner_last_synced_at: REFRESHED_AT,
  partner_last_sync_state: 'failed',
  partner_last_sync_error: 'provider_request_failed',
});
const SHOPEE_A = offer({
  _id: 'b1',
  offer_name: 'Shopee TH (KOL) - CPS',
  partner_last_synced_at: STALE_AT,
  partner_last_sync_state: 'succeeded',
});
const SHOPEE_B = offer({
  _id: 'b2',
  offer_name: 'Shopee TH - CPS',
  partner_last_synced_at: REFRESHED_AT,
  partner_last_sync_state: 'succeeded',
});
// A single-link shop: not part of the multi-partner section.
const SOLO = offer({ _id: 'c1', offer_name: 'Adidas TH' });

const CLAIM_GROUPS = [
  {
    _id: 'o1',
    count: 3,
    oldest: new Date('2026-09-20T03:12:00.000Z'),
    snapshotName: 'Shopee TH - CPS',
    snapshotSource: 'involve',
  },
  {
    _id: 'o2',
    count: 1,
    oldest: new Date('2026-09-26T10:00:00.000Z'),
    snapshotName: null,
    snapshotSource: null,
    offerName: 'Banana IT',
    offerSource: 'accesstrade',
  },
];

function harness(opts?: {
  offers?: unknown[];
  claims?: unknown[];
  claimsError?: Error;
  failedTaps?: FailedTapsReader;
  dispatchStatus?: string;
}) {
  const aggregate = jest.fn(() => ({
    toArray: async () => {
      if (opts?.claimsError) throw opts.claimsError;
      return opts?.claims ?? CLAIM_GROUPS;
    },
  }));
  // #3109 — drop-count collection is read by name (findOne), not aggregate.
  const collection = jest.fn((name: string) => {
    if (name === 'tracking_tap_drop_counts') {
      return { findOne: async () => null };
    }
    return { aggregate };
  });
  const find = jest.fn(() => ({
    select: () => ({
      lean: () => ({
        exec: async () =>
          opts?.offers ?? [
            LAZADA_INVOLVE,
            LAZADA_OPTIMISE,
            SHOPEE_A,
            SHOPEE_B,
            SOLO,
          ],
      }),
    }),
  }));
  const offerModel = {
    find,
    updateOne: jest.fn(),
    updateMany: jest.fn(),
    collection: { name: 'offers' },
    db: { collection },
  };
  const dispatch = jest
    .fn()
    .mockResolvedValue({ status: opts?.dispatchStatus ?? 'sent' });
  const partnerNotices = {
    dailyTotals: jest.fn().mockResolvedValue({
      day: '2026-09-27',
      partner: 'involve',
      total: 12,
      saved: 10,
      held: 1,
      dropped: 0,
      save_failed: 1,
    }),
  };
  const service = new OpsDailyReportService(
    offerModel as never,
    { dispatch } as never,
    opts?.failedTaps ?? NOT_RECORDED_YET,
    partnerNotices as never,
  );
  return {
    service,
    dispatch,
    offerModel,
    collection,
    aggregate,
    partnerNotices,
  };
}

describe('bangkokDayWindow', () => {
  it('gives today and yesterday as Bangkok calendar days', () => {
    const w = bangkokDayWindow(NOW);
    expect(w.day).toBe('28-09-2026');
    expect(w.todayStart.toISOString()).toBe('2026-09-27T17:00:00.000Z');
    expect(w.yesterdayStart.toISOString()).toBe('2026-09-26T17:00:00.000Z');
    expect(w.yesterdayLabel).toBe('27-09-2026');
  });
});

describe('OpsDailyReportService.sendDailyReport', () => {
  it('sends one report per Bangkok day with all four sections', async () => {
    const { service, dispatch } = harness();

    await expect(service.sendDailyReport(NOW)).resolves.toEqual({
      status: 'sent',
    });

    expect(dispatch).toHaveBeenCalledTimes(1);
    const input = dispatch.mock.calls[0][0];
    expect(input.event).toBe('ops.daily.report');
    expect(input.occurrenceId).toBe('ops-daily-report:28-09-2026');
    expect(input.vars).toMatchObject({
      unsentClaims: '4',
      unsentClaimsOldest: '20-09-2026 (10:12)',
      refreshPairs: '2',
      refreshLinks: '4',
      refreshOk: '2',
      refreshFailed: '1',
      refreshNotRun: '1',
      failedTaps: 'Not available yet',
      droppedTaps: '0',
      involveNotices: '12',
      involveNoticesSaved: '10',
      involveNoticesHeld: '1',
      involveNoticesDropped: '0',
      involveNoticesSaveFailed: '1',
    });
  });

  it('lists claims per shop with the partner name, never a member', async () => {
    const { service, dispatch } = harness();
    await service.sendDailyReport(NOW);
    const { table } = dispatch.mock.calls[0][0];

    expect(table).toEqual(
      expect.arrayContaining([
        [
          'Claim not sent',
          'Shopee TH - CPS',
          'Involve Asia',
          '—',
          '3 claims, oldest 20-09-2026 (10:12)',
        ],
        [
          'Claim not sent',
          'Banana IT',
          'Accesstrade',
          '—',
          '1 claim, oldest 26-09-2026 (17:00)',
        ],
      ]),
    );
  });

  it('reads only claims still at New, and never writes', async () => {
    const { service, collection, aggregate, offerModel } = harness();
    await service.sendDailyReport(NOW);

    expect(collection).toHaveBeenCalledWith('missionorders');
    const pipeline = (aggregate.mock.calls[0] as unknown[])[0] as Array<
      Record<string, unknown>
    >;
    expect(pipeline[0]).toEqual({ $match: { status: 'pending' } });
    expect(offerModel.updateOne).not.toHaveBeenCalled();
    expect(offerModel.updateMany).not.toHaveBeenCalled();
  });

  it('reports each multi-partner link as refreshed, failed with a reason, or not refreshed today', async () => {
    const { service, dispatch } = harness();
    await service.sendDailyReport(NOW);
    const { table } = dispatch.mock.calls[0][0];

    expect(table).toEqual(
      expect.arrayContaining([
        [
          'Rate refresh',
          'Lazada Thailand',
          'Optimise',
          'TH',
          'Failed: the partner did not answer',
        ],
        ['Rate refresh', 'Lazada TH - CPS', 'Involve Asia', 'TH', 'Refreshed'],
        [
          'Rate refresh',
          'Shopee TH (KOL) - CPS',
          'Involve Asia',
          'TH',
          'Not refreshed today',
        ],
      ]),
    );
    // The single-link shop is not a multi-partner shop.
    expect(JSON.stringify(table)).not.toContain('Adidas');
  });

  it('lists failures before successes so the rows that need a person come first', async () => {
    const { service, dispatch } = harness();
    await service.sendDailyReport(NOW);
    const refreshRows = (dispatch.mock.calls[0][0].table as string[][]).filter(
      (r) => r[0] === 'Rate refresh',
    );
    expect(refreshRows.map((r) => r[4])).toEqual([
      'Failed: the partner did not answer',
      'Not refreshed today',
      'Refreshed',
      'Refreshed',
    ]);
  });

  it('says failed taps are not available yet while tap recording does not exist', async () => {
    const { service, dispatch } = harness();
    await service.sendDailyReport(NOW);
    const input = dispatch.mock.calls[0][0];
    const rendered = renderOpsAlertEvent(input.event, input.vars, input.table);

    expect(rendered.text).toContain(
      'Failed taps yesterday : Not available yet',
    );
    expect(JSON.stringify(input.table)).not.toContain('Failed tap');
  });

  it('asks the reader for yesterday, Bangkok time, and lists failed taps per shop and partner once they exist', async () => {
    const failedTaps = jest.fn().mockResolvedValue({
      available: true,
      total: 7,
      groups: [
        {
          shop: 'Shopee TH - CPS',
          source: 'involve',
          country: 'TH',
          failed: 5,
          topReason: 'Partner error 503',
        },
        {
          shop: 'Lazada Thailand',
          source: 'optimise',
          country: 'TH',
          failed: 2,
        },
      ],
    });
    const { service, dispatch } = harness({ failedTaps: { failedTaps } });
    await service.sendDailyReport(NOW);

    expect(failedTaps).toHaveBeenCalledWith({
      from: new Date('2026-09-26T17:00:00.000Z'),
      to: new Date('2026-09-27T17:00:00.000Z'),
    });
    const input = dispatch.mock.calls[0][0];
    expect(input.vars.failedTaps).toBe('7');
    expect(input.table).toEqual(
      expect.arrayContaining([
        [
          'Failed taps',
          'Shopee TH - CPS',
          'Involve Asia',
          'TH',
          '5 failed, most often: Partner error 503',
        ],
        ['Failed taps', 'Lazada Thailand', 'Optimise', 'TH', '2 failed'],
      ]),
    );
  });

  it('still sends the other sections when one cannot be read', async () => {
    const { service, dispatch } = harness({
      claimsError: new Error('mongo timeout'),
    });
    await expect(service.sendDailyReport(NOW)).resolves.toEqual({
      status: 'sent',
    });
    const input = dispatch.mock.calls[0][0];
    expect(input.vars.unsentClaims).toBe('Could not be read');
    expect(input.vars.refreshLinks).toBe('4');
  });

  it('reports a duplicate dispatch as skipped and a transport failure as failed', async () => {
    await expect(
      harness({ dispatchStatus: 'skipped_duplicate' }).service.sendDailyReport(
        NOW,
      ),
    ).resolves.toEqual({ status: 'skipped' });
    await expect(
      harness({ dispatchStatus: 'failed' }).service.sendDailyReport(NOW),
    ).resolves.toEqual({ status: 'failed' });
  });

  it('sends even on a quiet day, because a missing report is how a broken worker shows', async () => {
    const { service, dispatch } = harness({ offers: [SOLO], claims: [] });
    await service.sendDailyReport(NOW);
    const input = dispatch.mock.calls[0][0];
    expect(input.vars).toMatchObject({
      unsentClaims: '0',
      refreshPairs: '0',
      refreshLinks: '0',
    });
  });
});

describe('buildOpsDailyReport', () => {
  it('trims a long table and says how many rows are not listed', () => {
    const shops = Array.from({ length: 70 }, (_, i) => ({
      shop: `Shop ${i}`,
      source: 'involve',
      count: 1,
    }));
    const { vars, table } = buildOpsDailyReport({
      claims: { total: 70, shops },
      refresh: { pairs: 0, rows: [] },
      failedTaps: { available: false },
      involveNotices: {
        day: '2026-09-27',
        partner: 'involve',
        total: 0,
        saved: 0,
        held: 0,
        dropped: 0,
        save_failed: 0,
      },
    });
    expect(table).toHaveLength(60);
    expect(vars.overflowCount).toBe('10');
  });
});
