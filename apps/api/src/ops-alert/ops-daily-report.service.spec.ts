import { ACTIVE_OFFER_FILTER } from 'src/offer/active-offer-filter';
import { missingOrderNoAnswerFilter } from 'src/offer/missing-order-claim-window';
import {
  memberPurchasePointsOwedFilter,
  purchaseAwardWindow,
} from 'src/point/purchase-payout-repair';
import type { PosthogPersonDeletionSummary } from 'src/analytics/posthog-person-deletion.port';
import { captureEveryLog } from 'src/test-support/capture-every-log';
import { renderOpsAlertEvent } from './ops-alert-event.catalog';
import { MongoAlertLedgerAdapter } from './alert-ledger.mongo.adapter';
import { MongoDailyReportAdapter } from './daily-report.mongo.adapter';
import { OpsAlertService } from './ops-alert.service';
import { type FailedTapsReader } from './failed-taps.reader';
import {
  OpsDailyReportService,
  bangkokDayWindow,
  buildOpsDailyReport,
} from './ops-daily-report.service';

/** What the reader answers while #2873 tap recording is not live. */
const NOT_RECORDED_YET: FailedTapsReader = {
  failedTaps: async () => ({ available: false }),
  droppedTaps: async () => 0,
};

/** #3133 C1 — yesterday's Involve order notices, as the notice log counts them. */
const NOTICE_TOTALS = {
  partner: 'involve',
  total: 12,
  saved: 10,
  held: 1,
  dropped: 0,
  save_failed: 1,
};

/** #6645: a queue with nothing in it. */
const EMPTY_QUEUE: PosthogPersonDeletionSummary = {
  waiting: {
    count: 0,
    oldestRequestedAt: null,
    olderThan14Days: 0,
    withErrors: 0,
    asked: 0,
    notAsked: 0,
    withoutRequestedAt: 0,
  },
  closed: {
    proven: 0,
    noPersonFound: 0,
    personAbsentEventsUnverified: 0,
    unchecked: 0,
  },
  failed: 0,
  other: 0,
};

// 06:00 Bangkok on 28 Sep 2026 is 23:00 UTC on 27 Sep.
const NOW = new Date('2026-09-27T23:00:00.000Z');
const DAY_MS = 24 * 60 * 60 * 1000;
// 05:00 Bangkok today: the multi-link refresh.
const REFRESHED_AT = new Date('2026-09-27T22:00:10.000Z');
// Yesterday afternoon, Bangkok: stale for a daily refresh.
const STALE_AT = new Date('2026-09-27T08:00:00.000Z');
// A week ago: the last time a link that keeps failing was refreshed.
const WEEK_AGO = new Date('2026-09-20T22:00:10.000Z');

function offer(over: Record<string, unknown>) {
  return {
    source: 'involve',
    countries_iso: ['TH'],
    partner_availability: 'available',
    ...over,
  };
}

// Main's grouping is the Brand (`brand_id`, #2875), the same rule the 05:00
// refresh uses to pick the links it owns.
const LAZADA_INVOLVE = offer({
  _id: 'a1',
  brand_id: 'brand-lazada',
  offer_name: 'Lazada TH - CPS',
  partner_last_synced_at: REFRESHED_AT,
  partner_last_sync_state: 'succeeded',
  updatedAt: REFRESHED_AT,
});
// #2881: a failure records only its state and code. `partner_last_synced_at`
// stays the last SUCCESS, so a failure is dated by `updatedAt`.
const LAZADA_OPTIMISE = offer({
  _id: 'a2',
  brand_id: 'brand-lazada',
  source: 'optimise',
  offer_name: 'Lazada Thailand',
  partner_last_synced_at: WEEK_AGO,
  partner_last_sync_state: 'failed',
  partner_last_sync_error: 'provider_request_failed',
  updatedAt: REFRESHED_AT,
});
const SHOPEE_A = offer({
  _id: 'b1',
  brand_id: 'brand-shopee',
  offer_name: 'Shopee TH (KOL) - CPS',
  partner_last_synced_at: STALE_AT,
  partner_last_sync_state: 'succeeded',
  updatedAt: STALE_AT,
});
const SHOPEE_B = offer({
  _id: 'b2',
  brand_id: 'brand-shopee',
  offer_name: 'Shopee TH - CPS',
  partner_last_synced_at: REFRESHED_AT,
  partner_last_sync_state: 'succeeded',
  updatedAt: REFRESHED_AT,
});
// A single-link brand: not part of the multi-partner section.
const SOLO = offer({
  _id: 'c1',
  brand_id: 'brand-adidas',
  offer_name: 'Adidas TH',
});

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
  /** #3115: rows for the near-deadline read (its $match has purchase_date). */
  claimsDue?: unknown[];
  /** #3115: rows for the no-answer read (its $match has partner_submitted_at). */
  claimsNoAnswer?: unknown[];
  claimsNoAnswerError?: Error;
  claimsError?: Error;
  failedTaps?: FailedTapsReader;
  dispatchStatus?: string;
  opsAlerts?: OpsAlertService;
  noticeTotals?: jest.Mock;
  /** #3100: what the owed-points counts answer, keyed by their cutoff. */
  owed?: { overdue?: number; tooOld?: number };
  owedError?: Error;
  /** #3107 D36: the notice log's waiting postbacks for the window. */
  awaitingPull?: jest.Mock;
  /** #3107 D36: the order rows the confirmed check reads. */
  awaitingPullOrders?: unknown[];
  awaitingPullOrdersError?: Error;
  /** #6645: what the privacy-deletion queue summary answers. */
  queue?: PosthogPersonDeletionSummary;
  queueError?: Error;
}) {
  const aggregate = jest.fn((pipeline: Array<Record<string, any>>) => ({
    toArray: async () => {
      if (opts?.claimsError) throw opts.claimsError;
      if (pipeline[0]?.$match?.partner_submitted_at) {
        if (opts?.claimsNoAnswerError) throw opts.claimsNoAnswerError;
        return opts?.claimsNoAnswer ?? [];
      }
      if (pipeline[0]?.$match?.purchase_date) return opts?.claimsDue ?? [];
      return opts?.claims ?? CLAIM_GROUPS;
    },
  }));
  // #3100: the two owed-points counts are told apart by their `$nor` cutoff.
  const countDocuments = jest.fn(async (filter: Record<string, any>) => {
    if (opts?.owedError) throw opts.owedError;
    const cutoff: Date =
      filter.$and[1].$nor[0].$or[0].lifecycle_occurred_at.$gte;
    if (cutoff.getTime() === NOW.getTime() - 2 * DAY_MS) {
      return opts?.owed?.overdue ?? 0;
    }
    if (cutoff.getTime() === NOW.getTime() - 90 * DAY_MS) {
      return opts?.owed?.tooOld ?? 0;
    }
    return 0;
  });
  // #3107 D36: the order rows behind yesterday's waiting postbacks.
  const conversionFind = jest.fn(() => ({
    toArray: async () => {
      if (opts?.awaitingPullOrdersError) throw opts.awaitingPullOrdersError;
      return opts?.awaitingPullOrders ?? [];
    },
  }));
  const collection = jest.fn((name: string) =>
    name === 'conversions'
      ? { countDocuments, find: conversionFind }
      : { aggregate },
  );
  const select = jest.fn(() => ({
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
  }));
  const find = jest.fn(() => ({ select }));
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
  const noticeTotals =
    opts?.noticeTotals ?? jest.fn().mockResolvedValue(NOTICE_TOTALS);
  const awaitingPull =
    opts?.awaitingPull ??
    jest.fn().mockResolvedValue({ postbacks: 0, orders: [] });
  const summarize = jest.fn(async () => {
    if (opts?.queueError) throw opts.queueError;
    return opts?.queue ?? EMPTY_QUEUE;
  });
  const service = new OpsDailyReportService(
    new MongoDailyReportAdapter(offerModel as never),
    opts?.opsAlerts ?? ({ dispatch } as never),
    opts?.failedTaps ?? NOT_RECORDED_YET,
    {
      totalsBetween: noticeTotals,
      awaitingPullBetween: awaitingPull,
    } as never,
    { summarize } as never,
  );
  return {
    service,
    dispatch,
    offerModel,
    collection,
    aggregate,
    find,
    select,
    noticeTotals,
    countDocuments,
    awaitingPull,
    conversionFind,
    summarize,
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

  it('keeps one day identity from Bangkok midnight to the next midnight', () => {
    expect(bangkokDayWindow(new Date('2026-09-27T17:00:00.000Z')).day).toBe(
      '28-09-2026',
    );
    expect(bangkokDayWindow(new Date('2026-09-28T16:59:59.999Z')).day).toBe(
      '28-09-2026',
    );
    expect(bangkokDayWindow(new Date('2026-09-28T17:00:00.000Z')).day).toBe(
      '29-09-2026',
    );
  });
});

describe('OpsDailyReportService.sendDailyReport', () => {
  it('sends one report per Bangkok day with all three sections', async () => {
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
    });
  });

  it('lists claims per shop with the partner name, never a member', async () => {
    const { service, dispatch, aggregate } = harness();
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
          'AccessTrade',
          '—',
          '1 claim, oldest 26-09-2026 (17:00)',
        ],
      ]),
    );
    // PDPA: the claim query never reaches for the member or their contact.
    expect(JSON.stringify(aggregate.mock.calls)).not.toMatch(
      /customer|user_id|email|phone/,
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

  /*
   * #3115 — the daily deadline alert. Involve accepts a claim up to 90 days
   * after the purchase; claims still at New within 7 days of that are listed
   * per shop with the nearest deadline.
   */
  it('#3115 > reads claims at New whose partner deadline is 7 days away or less, and leaves out orders the partner already reported', async () => {
    const { service, aggregate } = harness();
    await service.sendDailyReport(NOW);

    const pipelines = aggregate.mock.calls.map(
      (call) => (call as unknown[])[0] as Array<Record<string, any>>,
    );
    const due = pipelines.find((p) => p[0]?.$match?.purchase_date);
    // NOW is 06:00 Bangkok on 28-09-2026: deadlines from now to 7 days on are
    // purchases from 90 to 83 days ago.
    expect(due?.[0]).toEqual({
      $match: {
        status: 'pending',
        purchase_date: {
          $gte: new Date(NOW.getTime() - 90 * 86_400_000),
          $lt: new Date(NOW.getTime() - 83 * 86_400_000),
        },
        partner_record_status: null,
      },
    });
    expect(JSON.stringify(due)).not.toMatch(/customer|user_id|email|phone/);
  });

  it('#3115 > lists the near-deadline claims per shop with the nearest deadline', async () => {
    const { service, dispatch } = harness({
      claimsDue: [
        {
          _id: 'o1',
          count: 2,
          firstPurchase: new Date('2026-07-01T00:00:00.000Z'),
          snapshotName: 'Shopee TH - CPS',
          snapshotSource: 'involve',
        },
      ],
    });
    await service.sendDailyReport(NOW);
    const { vars, table } = dispatch.mock.calls[0][0];

    expect(vars).toMatchObject({
      claimsDueSoon: '2',
      claimsDueFirst: '29-09-2026',
    });
    expect(table).toContainEqual([
      'Claim deadline',
      'Shopee TH - CPS',
      'Involve Asia',
      '—',
      '2 claims due, first deadline 29-09-2026',
    ]);
  });

  it('#3115 > given no claim near its deadline > then it reports zero', async () => {
    const { service, dispatch } = harness();
    await service.sendDailyReport(NOW);

    expect(dispatch.mock.calls[0][0].vars.claimsDueSoon).toBe('0');
  });

  /*
   * #3115 (D27): the no-answer alert. A claim sent to the partner 30 or more
   * days ago that still has no partner record is listed per shop with the
   * oldest send. The read is the admin list's own filter.
   */
  it('#3115 > reads claims sent to the partner 30 or more days ago that have no partner record, and nothing about the member', async () => {
    const { service, aggregate, collection } = harness();
    await service.sendDailyReport(NOW);

    const pipelines = aggregate.mock.calls.map(
      (call) => (call as unknown[])[0] as Array<Record<string, any>>,
    );
    const noAnswer = pipelines.find((p) => p[0]?.$match?.partner_submitted_at);
    expect(noAnswer?.[0]).toEqual({
      $match: {
        status: { $in: ['under_review', 'investigating'] },
        partner_submitted_at: {
          $type: 'date',
          $lte: new Date(NOW.getTime() - 30 * DAY_MS),
        },
        partner_record_status: null,
      },
    });
    expect(noAnswer?.[1]).toEqual({
      $group: {
        _id: '$offer_id',
        count: { $sum: 1 },
        oldestSent: { $min: '$partner_submitted_at' },
        snapshotName: { $first: '$offer_snapshot.name' },
        snapshotSource: { $first: '$offer_snapshot.source' },
      },
    });
    expect(JSON.stringify(noAnswer)).not.toMatch(
      /customer|user_id|email|phone/,
    );
    expect(collection).toHaveBeenCalledWith('missionorders');
  });

  /*
   * #3115 review LOW after #4294: pin the whole no-answer pipeline, not only
   * $match/$group. The $match must be missingOrderNoAnswerFilter (same as the
   * admin list), then group → offer lookup → project → oldest-send sort.
   * A dropped $sort or a hand-rolled $match that drifts from the shared helper
   * fails this pin.
   */
  it('#3115 > the no-answer report pipeline is the shared filter, then group, lookup, project, oldest-send sort', async () => {
    const { service, aggregate } = harness();
    await service.sendDailyReport(NOW);

    const pipelines = aggregate.mock.calls.map(
      (call) => (call as unknown[])[0] as Array<Record<string, any>>,
    );
    const noAnswer = pipelines.find((p) => p[0]?.$match?.partner_submitted_at);
    expect(noAnswer).toEqual([
      { $match: missingOrderNoAnswerFilter(NOW) },
      {
        $group: {
          _id: '$offer_id',
          count: { $sum: 1 },
          oldestSent: { $min: '$partner_submitted_at' },
          snapshotName: { $first: '$offer_snapshot.name' },
          snapshotSource: { $first: '$offer_snapshot.source' },
        },
      },
      {
        $lookup: {
          from: 'offers',
          localField: '_id',
          foreignField: '_id',
          as: 'offer',
        },
      },
      {
        $project: {
          count: 1,
          oldestSent: 1,
          snapshotName: 1,
          snapshotSource: 1,
          offerName: {
            $ifNull: [
              { $arrayElemAt: ['$offer.offer_name_display', 0] },
              { $arrayElemAt: ['$offer.offer_name', 0] },
            ],
          },
          offerSource: { $arrayElemAt: ['$offer.source', 0] },
        },
      },
      { $sort: { oldestSent: 1, count: -1 } },
    ]);
  });

  it('#3115 > lists the claims with no partner answer per shop with the oldest send', async () => {
    const { service, dispatch } = harness({
      claimsNoAnswer: [
        {
          _id: 'o1',
          count: 3,
          oldestSent: new Date('2026-08-27T20:00:00.000Z'),
          snapshotName: 'Shopee TH - CPS',
          snapshotSource: 'involve',
        },
        {
          _id: 'o2',
          count: 1,
          oldestSent: new Date('2026-08-29T03:00:00.000Z'),
          snapshotName: null,
          snapshotSource: null,
          offerName: 'Banana IT',
          offerSource: 'accesstrade',
        },
      ],
    });
    await service.sendDailyReport(NOW);
    const { vars, table } = dispatch.mock.calls[0][0];

    expect(vars).toMatchObject({
      claimsNoAnswer: '4',
      claimsNoAnswerOldest: '28-08-2026',
    });
    expect(table).toContainEqual([
      'No partner answer',
      'Shopee TH - CPS',
      'Involve Asia',
      '—',
      '3 claims, oldest sent 28-08-2026',
    ]);
    expect(table).toContainEqual([
      'No partner answer',
      'Banana IT',
      'AccessTrade',
      '—',
      '1 claim, oldest sent 29-08-2026',
    ]);
  });

  it('#3115 > given no claim waiting 30 days for the partner > then it reports zero and adds no row', async () => {
    const { service, dispatch } = harness();
    await service.sendDailyReport(NOW);
    const { vars, table } = dispatch.mock.calls[0][0];

    expect(vars.claimsNoAnswer).toBe('0');
    expect(
      table.filter((row: unknown[]) => row[0] === 'No partner answer'),
    ).toEqual([]);
  });

  it('#3115 > given the no-answer read fails > then it says so and still sends the rest', async () => {
    const { service, dispatch } = harness({
      claimsNoAnswerError: new Error('mongo timeout'),
    });

    await expect(service.sendDailyReport(NOW)).resolves.toEqual({
      status: 'sent',
    });
    const vars = dispatch.mock.calls[0][0].vars;
    expect(vars.claimsNoAnswer).toBe('Could not be read');
    expect(vars.unsentClaims).toBe('4');
  });

  it('finds the multi-partner links with the 05:00 refresh rule: live, a partner source, and grouped under a brand', async () => {
    const { service, find, select } = harness();
    await service.sendDailyReport(NOW);

    expect(find).toHaveBeenCalledWith({
      ...ACTIVE_OFFER_FILTER,
      source: { $in: ['involve', 'optimise', 'accesstrade'] },
      brand_id: { $ne: null },
    });
    // The fields the brand page's country and liveness rules read, plus the
    // three the refresh writes and the time a failure is dated by.
    const fields = String((select.mock.calls[0] as unknown[])[0]).split(/\s+/);
    for (const field of [
      'brand_id',
      'countries',
      'countries_iso',
      'is_global',
      'cashback_allowed',
      'partner_last_synced_at',
      'partner_last_sync_state',
      'partner_last_sync_error',
      'updatedAt',
    ]) {
      expect(fields).toContain(field);
    }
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
    // The single-link brand is not a multi-partner brand.
    expect(JSON.stringify(table)).not.toContain('Adidas');
  });

  it('dates a failure by when it was saved, so a failure from an earlier day reads as not refreshed today', async () => {
    const { service, dispatch } = harness({
      offers: [LAZADA_INVOLVE, { ...LAZADA_OPTIMISE, updatedAt: STALE_AT }],
    });
    await service.sendDailyReport(NOW);
    const input = dispatch.mock.calls[0][0];

    expect(input.vars).toMatchObject({
      refreshLinks: '2',
      refreshOk: '1',
      refreshFailed: '0',
      refreshNotRun: '1',
    });
    expect(input.table).toEqual(
      expect.arrayContaining([
        [
          'Rate refresh',
          'Lazada Thailand',
          'Optimise',
          'TH',
          'Not refreshed today',
        ],
      ]),
    );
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
    const { service, dispatch } = harness({
      failedTaps: { failedTaps, droppedTaps: async () => 0 },
    });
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

  it('counts the taps not recorded yesterday (Bangkok day) and asks for a developer (#3109)', async () => {
    const droppedTaps = jest.fn().mockResolvedValue(3);
    const { service, dispatch } = harness({
      failedTaps: {
        failedTaps: async () => ({ available: false }),
        droppedTaps,
      },
    });
    await service.sendDailyReport(NOW);

    expect(droppedTaps).toHaveBeenCalledWith(
      new Date('2026-09-26T17:00:00.000Z'),
    );
    const input = dispatch.mock.calls[0][0];
    expect(input.vars.droppedTaps).toBe('3');
    const rendered = renderOpsAlertEvent('ops.daily.report', input.vars);
    expect(rendered.subject).toContain('3 tap(s) not recorded');
    expect(rendered.rows).toEqual(
      expect.arrayContaining([
        {
          label: 'Taps not recorded yesterday (server busy)',
          value: '3',
          group: 3,
        },
      ]),
    );
    expect(rendered.closingLines?.join(' ')).toContain('Taps not recorded');
  });

  it('says the dropped-tap count could not be read, and still sends (#3109)', async () => {
    const { service, dispatch } = harness({
      failedTaps: {
        failedTaps: async () => ({ available: false }),
        droppedTaps: async () => {
          throw new Error('mongo timeout');
        },
      },
    });
    await expect(service.sendDailyReport(NOW)).resolves.toEqual({
      status: 'sent',
    });
    const input = dispatch.mock.calls[0][0];
    expect(input.vars.droppedTaps).toBe('Could not be read');
    expect(input.vars.refreshLinks).toBe('4');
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

  it("#3133 > counts yesterday's Involve order notices by outcome, Bangkok day", async () => {
    const { service, dispatch, noticeTotals } = harness();
    await service.sendDailyReport(NOW);

    expect(noticeTotals).toHaveBeenCalledWith(
      'involve',
      new Date('2026-09-26T17:00:00.000Z'),
      new Date('2026-09-27T17:00:00.000Z'),
    );
    expect(dispatch.mock.calls[0][0].vars).toMatchObject({
      involveNotices: '12',
      involveNoticesSaved: '10',
      involveNoticesHeld: '1',
      involveNoticesDropped: '0',
      involveNoticesSaveFailed: '1',
    });
    // Counts only: the notice section adds no rows, so no conversion id.
    expect(JSON.stringify(dispatch.mock.calls[0][0].table)).not.toMatch(
      /notice/i,
    );
  });

  it('#3133 > still sends the other sections when the notice log cannot be read', async () => {
    const { service, dispatch } = harness({
      noticeTotals: jest.fn().mockRejectedValue(new Error('mongo timeout')),
    });
    await expect(service.sendDailyReport(NOW)).resolves.toEqual({
      status: 'sent',
    });
    const { vars } = dispatch.mock.calls[0][0];
    expect(vars.involveNotices).toBe('Could not be read');
    expect(vars.involveNoticesSaved).toBeUndefined();
    expect(vars.unsentClaims).toBe('4');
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

/**
 * At most one email per Bangkok day, through the REAL dispatcher: the Bangkok
 * date is the occurrence id, and the delivery ledger's unique key turns a
 * re-run or a second worker into a duplicate instead of a second email.
 */
describe('OpsDailyReportService > one email per Bangkok day', () => {
  function realDispatcher() {
    const claimed = new Set<string>();
    const deliveryModel = {
      create: jest.fn(async (row: { idempotency_key: string }) => {
        if (claimed.has(row.idempotency_key)) {
          throw Object.assign(new Error('E11000 duplicate key'), {
            code: 11000,
          });
        }
        claimed.add(row.idempotency_key);
        return row;
      }),
      updateOne: jest.fn().mockResolvedValue({}),
    };
    const sendEmail = jest
      .fn()
      .mockResolvedValue({ providerMessageId: 'msg-1' });
    const opsAlerts = new OpsAlertService(
      new MongoAlertLedgerAdapter(deliveryModel as never),
      { sendEmail } as never,
      { renderOpsAlert: jest.fn().mockResolvedValue('<html></html>') } as never,
      {
        recipientsFor: jest.fn().mockResolvedValue(['ops@example.com']),
      } as never,
      { get: () => 'ops@example.com' } as never,
    );
    return { opsAlerts, sendEmail, deliveryModel };
  }

  it('sends once when two workers run the same morning at the same time', async () => {
    const { opsAlerts, sendEmail } = realDispatcher();
    const first = harness({ opsAlerts }).service;
    const second = harness({ opsAlerts }).service;

    const results = await Promise.all([
      first.sendDailyReport(NOW),
      second.sendDailyReport(NOW),
    ]);

    expect(results.map((r) => r.status).sort()).toEqual(['sent', 'skipped']);
    expect(sendEmail).toHaveBeenCalledTimes(1);
  });

  it('does not send again on a re-run later the same Bangkok day, and sends the next day', async () => {
    const { opsAlerts, sendEmail } = realDispatcher();
    const { service } = harness({ opsAlerts });

    await expect(service.sendDailyReport(NOW)).resolves.toEqual({
      status: 'sent',
    });
    // 15:00 Bangkok the same day.
    await expect(
      service.sendDailyReport(new Date('2026-09-28T08:00:00.000Z')),
    ).resolves.toEqual({ status: 'skipped' });
    expect(sendEmail).toHaveBeenCalledTimes(1);

    // 06:00 Bangkok the next day.
    await expect(
      service.sendDailyReport(new Date('2026-09-28T23:00:00.000Z')),
    ).resolves.toEqual({ status: 'sent' });
    expect(sendEmail).toHaveBeenCalledTimes(2);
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
    });
    expect(table).toHaveLength(60);
    expect(vars.overflowCount).toBe('10');
  });

  it('#3133 > leaves the notice section out when it is not handed, and marks it when it could not be read', () => {
    const base = {
      claims: { total: 0, shops: [] },
      refresh: { pairs: 0, rows: [] },
      failedTaps: { available: false as const },
    };
    expect(buildOpsDailyReport(base).vars.involveNotices).toBeUndefined();
    expect(
      buildOpsDailyReport({ ...base, involveNotices: null }).vars
        .involveNotices,
    ).toBe('Could not be read');
  });

  it('names an unknown partner as itself and an empty one as a dash', () => {
    const { table } = buildOpsDailyReport({
      claims: {
        total: 2,
        shops: [
          { shop: 'Manual shop', source: 'manual', count: 1 },
          { shop: 'No partner', source: '', count: 1 },
        ],
      },
      refresh: { pairs: 0, rows: [] },
      failedTaps: { available: false },
    });
    expect(table.map((r) => r[2])).toEqual(['Manual link', '—']);
  });
});

/*
 * #3100: the 06:00 report counts the approved member purchases still without
 * their GGQ points. It reports the count only and never pays.
 */
describe('#3100 > purchases still without their GGQ points', () => {
  let savedRepair: string | undefined;
  beforeEach(() => {
    savedRepair = process.env.PURCHASE_PAYOUT_REPAIR;
  });
  afterEach(() => {
    if (savedRepair === undefined) delete process.env.PURCHASE_PAYOUT_REPAIR;
    else process.env.PURCHASE_PAYOUT_REPAIR = savedRepair;
  });

  it('counts approved purchases still without points, and those too old for the nightly job', async () => {
    process.env.PURCHASE_PAYOUT_REPAIR = 'dry';
    const { service, dispatch, collection, countDocuments, offerModel } =
      harness({ owed: { overdue: 12, tooOld: 5 } });

    await expect(service.sendDailyReport(NOW)).resolves.toEqual({
      status: 'sent',
    });

    expect(dispatch.mock.calls[0][0].vars).toMatchObject({
      pointsOwed: '12',
      pointsOwedTooOld: '5',
      pointsJob:
        'Reporting only: stamps nothing, pays rows already stamped ready',
    });
    expect(collection).toHaveBeenCalledWith('conversions');
    // Both counts carry a time limit, so a slow read degrades instead of stalling the report.
    expect(countDocuments).toHaveBeenCalledWith(
      {
        $and: [
          memberPurchasePointsOwedFilter(),
          { $nor: [purchaseAwardWindow({ now: NOW, windowDays: 2 })] },
        ],
      },
      { maxTimeMS: 20000 },
    );
    expect(countDocuments).toHaveBeenCalledWith(
      {
        $and: [
          memberPurchasePointsOwedFilter(),
          { $nor: [purchaseAwardWindow({ now: NOW, windowDays: 90 })] },
        ],
      },
      { maxTimeMS: 20000 },
    );
    expect(offerModel.updateOne).not.toHaveBeenCalled();
    expect(offerModel.updateMany).not.toHaveBeenCalled();
  });

  it('given apply, the job reads as paying; given nothing set, as off', async () => {
    process.env.PURCHASE_PAYOUT_REPAIR = 'apply';
    const applied = harness({ owed: { overdue: 1, tooOld: 0 } });
    await applied.service.sendDailyReport(NOW);
    expect(applied.dispatch.mock.calls[0][0].vars.pointsJob).toBe('Paying');
    expect(applied.offerModel.updateOne).not.toHaveBeenCalled();

    delete process.env.PURCHASE_PAYOUT_REPAIR;
    const unset = harness();
    await unset.service.sendDailyReport(NOW);
    expect(unset.dispatch.mock.calls[0][0].vars.pointsJob).toBe(
      'Off: stamps nothing, pays rows already stamped ready',
    );
  });

  it('still sends the other sections when the owed count cannot be read', async () => {
    process.env.PURCHASE_PAYOUT_REPAIR = 'dry';
    const { service, dispatch } = harness({
      owedError: new Error('read failed'),
    });

    await expect(service.sendDailyReport(NOW)).resolves.toEqual({
      status: 'sent',
    });
    const vars = dispatch.mock.calls[0][0].vars;
    expect(vars.pointsOwed).toBe('Could not be read');
    expect(vars.unsentClaims).toBe('4');
  });
});

describe('buildOpsDailyReport > #3100 owed points', () => {
  const base = {
    claims: { total: 0, shops: [] },
    refresh: { pairs: 0, rows: [] },
    failedTaps: { available: false as const },
  };

  it('leaves the section out when not handed, and marks it when it could not be read', () => {
    expect(buildOpsDailyReport(base).vars.pointsOwed).toBeUndefined();
    expect(
      buildOpsDailyReport({ ...base, pointsOwed: null }).vars.pointsOwed,
    ).toBe('Could not be read');
  });

  it('states the counts and the job in words, and adds no table row', () => {
    const { vars, table } = buildOpsDailyReport({
      ...base,
      pointsOwed: { overdue: 3, tooOld: 1, job: 'apply' },
    });
    expect(vars).toMatchObject({
      pointsOwed: '3',
      pointsOwedTooOld: '1',
      pointsJob: 'Paying',
    });
    expect(table).toEqual([]);
  });
});

/*
 * #3115 (D27): the report says whether the partner-record sync is on, because
 * while it is off an order the partner reported is not linked to its claim.
 */
describe('#3115 > the partner-record sync line', () => {
  let savedSync: string | undefined;
  beforeEach(() => {
    savedSync = process.env.MISSING_ORDER_PARTNER_RECORD_SYNC_ENABLED;
  });
  afterEach(() => {
    if (savedSync === undefined) {
      delete process.env.MISSING_ORDER_PARTNER_RECORD_SYNC_ENABLED;
    } else {
      process.env.MISSING_ORDER_PARTNER_RECORD_SYNC_ENABLED = savedSync;
    }
  });

  it.each([
    ['1', 'On'],
    ['dry-run', 'Counting only: links no claim'],
    [undefined, 'Off: links no claim'],
    ['true', 'Off: links no claim'],
  ])(
    'given the sync flag %s > then the report says %s',
    async (flag, words) => {
      if (flag === undefined) {
        delete process.env.MISSING_ORDER_PARTNER_RECORD_SYNC_ENABLED;
      } else {
        process.env.MISSING_ORDER_PARTNER_RECORD_SYNC_ENABLED = flag;
      }
      const { service, dispatch } = harness();

      await service.sendDailyReport(NOW);

      expect(dispatch.mock.calls[0][0].vars.partnerRecordSync).toBe(words);
    },
  );
});

describe('buildOpsDailyReport > #3115 no partner answer', () => {
  const base = {
    claims: { total: 0, shops: [] },
    refresh: { pairs: 0, rows: [] },
    failedTaps: { available: false as const },
  };

  it('leaves the no-answer count and the sync line out when not handed, and marks the count when it could not be read', () => {
    const built = buildOpsDailyReport(base);
    expect(built.vars.claimsNoAnswer).toBeUndefined();
    expect(built.vars.partnerRecordSync).toBeUndefined();
    expect(
      buildOpsDailyReport({ ...base, claimsNoAnswer: null }).vars
        .claimsNoAnswer,
    ).toBe('Could not be read');
  });
});

/*
 * #3107 D36: an Involve postback that would approve an order we store, or mark
 * it paid, waits for the nightly re-read. The 06:00 report counts yesterday's
 * waiting postbacks, the orders they name, and how many of those the re-read
 * has confirmed since. Counts only; it never writes.
 */
describe('#3107 D36 > Involve postbacks that waited for the daily pull', () => {
  // 03:30 Bangkok on 28 Sep: the nightly re-read, after every one of yesterday's postbacks.
  const REREAD_AT = new Date('2026-09-27T20:30:00.000Z');
  const LONG_AGO = new Date('2026-08-01T00:00:00.000Z');
  const LATEST = new Date('2026-09-27T05:00:00.000Z');
  const BEFORE = new Date(LATEST.getTime() - 1);
  // Six postbacks on five orders (9102 got two).
  const AWAITING_PULL = {
    postbacks: 6,
    orders: [
      {
        conversion_id: '9101',
        latest_at: new Date('2026-09-27T03:00:00.000Z'),
      },
      {
        conversion_id: '9102',
        latest_at: new Date('2026-09-27T05:00:00.000Z'),
      },
      {
        conversion_id: '9103',
        latest_at: new Date('2026-09-27T06:00:00.000Z'),
      },
      {
        conversion_id: '9104',
        latest_at: new Date('2026-09-27T07:00:00.000Z'),
      },
      {
        conversion_id: '9105',
        latest_at: new Date('2026-09-27T08:00:00.000Z'),
      },
    ],
  };
  const AWAITING_PULL_ROWS = [
    // An approval that waited; the re-read approved the order after it.
    {
      conversion_id: 9101,
      source: 'involve',
      conversion_status: 'approved',
      partner_status: 'approved',
      partner_approved_at: REREAD_AT,
    },
    // Involve's paid word for an order approved long ago; the re-read has since read paid.
    {
      conversion_id: 9102,
      source: 'involve',
      conversion_status: 'approved',
      partner_status: 'paid',
      partner_approved_at: LONG_AGO,
      partner_paid_at: REREAD_AT,
    },
    // The re-read has not approved it.
    { conversion_id: 9103, source: 'involve', conversion_status: 'pending' },
    // An order approved long ago; the re-read has not read it as paid.
    {
      conversion_id: 9104,
      source: 'involve',
      conversion_status: 'approved',
      partner_status: 'approved',
      partner_approved_at: LONG_AGO,
    },
    // The re-read read it as rejected (a legacy row with no source).
    { conversion_id: 9105, source: null, conversion_status: 'rejected' },
  ];
  const oneOrder = (conversionId: string) =>
    jest.fn().mockResolvedValue({
      postbacks: 1,
      orders: [{ conversion_id: conversionId, latest_at: LATEST }],
    });

  it("counts yesterday's waiting postbacks, the orders they name, and how many of those the re-read has confirmed since", async () => {
    const { service, dispatch, awaitingPull, conversionFind, offerModel } =
      harness({
        awaitingPull: jest.fn().mockResolvedValue(AWAITING_PULL),
        awaitingPullOrders: AWAITING_PULL_ROWS,
      });

    await expect(service.sendDailyReport(NOW)).resolves.toEqual({
      status: 'sent',
    });

    expect(awaitingPull).toHaveBeenCalledWith(
      'involve',
      new Date('2026-09-26T17:00:00.000Z'),
      new Date('2026-09-27T17:00:00.000Z'),
    );
    expect(dispatch.mock.calls[0][0].vars).toMatchObject({
      postbacksAwaitingPull: '6',
      postbacksAwaitingPullOrders: '5',
      postbacksAwaitingPullConfirmed: '2',
    });
    // One read: Involve and no-source rows, status and stamps only, with a time limit.
    expect(conversionFind).toHaveBeenCalledTimes(1);
    expect(conversionFind).toHaveBeenCalledWith(
      {
        conversion_id: { $in: [9101, 9102, 9103, 9104, 9105] },
        source: { $in: ['involve', null] },
      },
      {
        projection: {
          _id: 0,
          conversion_id: 1,
          source: 1,
          conversion_status: 1,
          partner_status: 1,
          partner_paid_at: 1,
          partner_approved_at: 1,
        },
        maxTimeMS: 20000,
      },
    );
    // Counts only: no order id in the table, and nothing is written.
    expect(JSON.stringify(dispatch.mock.calls[0][0].table)).not.toMatch(
      /910[1-5]/,
    );
    expect(offerModel.updateOne).not.toHaveBeenCalled();
    expect(offerModel.updateMany).not.toHaveBeenCalled();
  });

  it.each<[string, string, Record<string, unknown> | null]>([
    [
      'approved by the re-read after the postback',
      '1',
      { conversion_status: 'approved', partner_approved_at: REREAD_AT },
    ],
    [
      'approved at the instant of the latest postback',
      '1',
      { conversion_status: 'approved', partner_approved_at: LATEST },
    ],
    [
      'approved before the postback and not paid',
      '0',
      { conversion_status: 'approved', partner_approved_at: BEFORE },
    ],
    [
      'approved before the postback and since read as paid',
      '1',
      {
        conversion_status: 'approved',
        partner_approved_at: BEFORE,
        partner_paid_at: REREAD_AT,
      },
    ],
    [
      'approved with the paid word but no paid time',
      '1',
      { conversion_status: 'approved', partner_status: 'paid' },
    ],
    ['stored as the legacy paid status', '1', { conversion_status: 'paid' }],
    ['approved with no approval time', '0', { conversion_status: 'approved' }],
    ['still open', '0', { conversion_status: 'pending' }],
    [
      'held, with an approval time',
      '0',
      { conversion_status: 'quarantined', partner_approved_at: REREAD_AT },
    ],
    [
      'rejected after Involve once paid it',
      '0',
      { conversion_status: 'rejected', partner_paid_at: BEFORE },
    ],
    ['no longer stored', '0', null],
  ])(
    'given an order %s > then confirmed since is %s',
    async (_label, confirmed, row) => {
      const { service, dispatch } = harness({
        awaitingPull: oneOrder('9301'),
        awaitingPullOrders: row
          ? [{ conversion_id: 9301, source: 'involve', ...row }]
          : [],
      });

      await service.sendDailyReport(NOW);

      expect(dispatch.mock.calls[0][0].vars).toMatchObject({
        postbacksAwaitingPull: '1',
        postbacksAwaitingPullOrders: '1',
        postbacksAwaitingPullConfirmed: confirmed,
      });
    },
  );

  it('given two rows stored under one conversion id > then the order counts as confirmed only when both are', async () => {
    const { service, dispatch } = harness({
      awaitingPull: oneOrder('9301'),
      awaitingPullOrders: [
        {
          conversion_id: 9301,
          source: 'involve',
          conversion_status: 'approved',
          partner_approved_at: REREAD_AT,
        },
        { conversion_id: 9301, source: null, conversion_status: 'pending' },
      ],
    });

    await service.sendDailyReport(NOW);

    expect(dispatch.mock.calls[0][0].vars).toMatchObject({
      postbacksAwaitingPullOrders: '1',
      postbacksAwaitingPullConfirmed: '0',
    });
  });

  it('given no postback waited yesterday > then it reports zeros and reads no order', async () => {
    const { service, dispatch, conversionFind } = harness();

    await service.sendDailyReport(NOW);

    expect(dispatch.mock.calls[0][0].vars).toMatchObject({
      postbacksAwaitingPull: '0',
      postbacksAwaitingPullOrders: '0',
      postbacksAwaitingPullConfirmed: '0',
    });
    expect(conversionFind).not.toHaveBeenCalled();
  });

  it('given the order read fails > then the confirmed count could not be read, and the rest still goes out', async () => {
    const { service, dispatch } = harness({
      awaitingPull: jest.fn().mockResolvedValue(AWAITING_PULL),
      awaitingPullOrdersError: new Error('mongo timeout'),
    });

    await expect(service.sendDailyReport(NOW)).resolves.toEqual({
      status: 'sent',
    });

    expect(dispatch.mock.calls[0][0].vars).toMatchObject({
      postbacksAwaitingPull: '6',
      postbacksAwaitingPullOrders: '5',
      postbacksAwaitingPullConfirmed: 'Could not be read',
      involveNotices: '12',
      unsentClaims: '4',
    });
  });

  it('given the notice log cannot be read > then the waiting count could not be read, and the rest still goes out', async () => {
    const { service, dispatch, conversionFind } = harness({
      awaitingPull: jest.fn().mockRejectedValue(new Error('mongo timeout')),
    });

    await expect(service.sendDailyReport(NOW)).resolves.toEqual({
      status: 'sent',
    });

    const { vars } = dispatch.mock.calls[0][0];
    expect(vars.postbacksAwaitingPull).toBe('Could not be read');
    expect(vars.postbacksAwaitingPullOrders).toBeUndefined();
    expect(vars.postbacksAwaitingPullConfirmed).toBeUndefined();
    expect(vars.involveNotices).toBe('12');
    expect(conversionFind).not.toHaveBeenCalled();
  });

  it('given order ids that are not positive whole numbers > then they count as not confirmed and are never queried', async () => {
    const { service, dispatch, conversionFind } = harness({
      awaitingPull: jest.fn().mockResolvedValue({
        postbacks: 2,
        orders: [
          { conversion_id: 'AB-12', latest_at: LATEST },
          { conversion_id: '0', latest_at: LATEST },
        ],
      }),
    });

    await service.sendDailyReport(NOW);

    expect(dispatch.mock.calls[0][0].vars).toMatchObject({
      postbacksAwaitingPull: '2',
      postbacksAwaitingPullOrders: '2',
      postbacksAwaitingPullConfirmed: '0',
    });
    expect(conversionFind).not.toHaveBeenCalled();
  });
});

describe('buildOpsDailyReport > #3107 D36 waiting postbacks', () => {
  const base = {
    claims: { total: 0, shops: [] },
    refresh: { pairs: 0, rows: [] },
    failedTaps: { available: false as const },
  };

  it('leaves the section out when not handed, marks it when the notice log could not be read, and marks only the confirmed count when the order read failed', () => {
    expect(
      buildOpsDailyReport(base).vars.postbacksAwaitingPull,
    ).toBeUndefined();
    expect(
      buildOpsDailyReport({ ...base, awaitingPull: null }).vars,
    ).toMatchObject({ postbacksAwaitingPull: 'Could not be read' });
    expect(
      buildOpsDailyReport({
        ...base,
        awaitingPull: { postbacks: 2, orders: 1, confirmed: null },
      }).vars,
    ).toMatchObject({
      postbacksAwaitingPull: '2',
      postbacksAwaitingPullOrders: '1',
      postbacksAwaitingPullConfirmed: 'Could not be read',
    });
    const { vars, table } = buildOpsDailyReport({
      ...base,
      awaitingPull: { postbacks: 3, orders: 2, confirmed: 1 },
    });
    expect(vars).toMatchObject({
      postbacksAwaitingPull: '3',
      postbacksAwaitingPullOrders: '2',
      postbacksAwaitingPullConfirmed: '1',
    });
    expect(table).toEqual([]);
  });
});

/**
 * #6645 step 2: the report says when an erased member's analytics deletion is
 * waiting. The drain is run by hand (the provider's key is not on the hosting
 * platform), so this email is the only signal. Counts and ages only.
 */
describe('#6645 > privacy deletions in the daily report', () => {
  const DAY = 24 * 60 * 60 * 1000;
  const queue = (
    over: Partial<{
      waiting: Partial<PosthogPersonDeletionSummary['waiting']>;
      closed: Partial<PosthogPersonDeletionSummary['closed']>;
      failed: number;
      other: number;
    }>,
  ): PosthogPersonDeletionSummary => ({
    waiting: { ...EMPTY_QUEUE.waiting, ...over.waiting },
    closed: { ...EMPTY_QUEUE.closed, ...over.closed },
    failed: over.failed ?? 0,
    other: over.other ?? 0,
  });

  /** Every other section quiet, so only this section decides the closing lines. */
  const QUIET_DAY = {
    claims: [],
    offers: [SOLO],
    failedTaps: {
      failedTaps: async () => ({
        available: true as const,
        total: 0,
        groups: [],
      }),
      droppedTaps: async () => 0,
    } as FailedTapsReader,
    noticeTotals: jest.fn().mockResolvedValue({
      ...NOTICE_TOTALS,
      total: 3,
      saved: 3,
      held: 0,
      dropped: 0,
      save_failed: 0,
    }),
  };

  /** The report as the reader gets it: the vars, rendered, for this section. */
  async function render(opts: Parameters<typeof harness>[0]) {
    const { service, dispatch, summarize } = harness(opts);
    await service.sendDailyReport(NOW);
    const input = dispatch.mock.calls[0][0];
    const rendered = renderOpsAlertEvent(
      'ops.daily.report',
      input.vars,
      input.table,
    );
    const rows = rendered.rows
      .filter((r) => r.group === 6)
      .map((r) => `${r.label} : ${r.value}`);
    return { input, rendered, rows, summarize };
  }

  const WAITING_LINES = {
    over14:
      '4 are past 14 days, the limit the operating document sets: "Any row older than 14 days is a PDPA SLA breach".',
    // Rows not yet asked, or with an error: a run today moves them.
    runNow:
      "Run the privacy deletion drain now: some rows have not been asked of the analytics provider yet, or ended in an error. The provider's key is kept off the hosting platform, so nothing runs it by itself. Steps: docs/runbooks/posthog-deletion-drain.md. Send this email to a developer (ticket #6645).",
    // Rows asked and waiting for the provider's weekend batch: a run today adds nothing.
    afterWeekend:
      "Rows already asked are waiting for the analytics provider's weekend batch, so a run today gains nothing for them. Run the drain once after the weekend to collect the answer: docs/runbooks/posthog-deletion-drain.md. Send this email to a developer (ticket #6645).",
  };

  it('given rows waiting > then every number is in the message, with the line that says to run the drain by hand', async () => {
    const { input, rendered, rows, summarize } = await render({
      ...QUIET_DAY,
      queue: queue({
        waiting: {
          count: 9,
          // 20 days and 3 hours: 20 whole days.
          oldestRequestedAt: new Date(NOW.getTime() - 20 * DAY - 3 * 3600_000),
          olderThan14Days: 4,
          withErrors: 2,
          asked: 5,
          notAsked: 4,
        },
      }),
    });

    expect(summarize).toHaveBeenCalledWith(NOW);
    expect(input.vars).toMatchObject({
      privacyDeletionsWaiting: '9',
      privacyDeletionsOldestDays: '20',
      privacyDeletionsOver14: '4',
      privacyDeletionsWithErrors: '2',
      privacyDeletionsNotAsked: '4',
    });
    expect(rows).toEqual([
      'Erased members waiting for analytics deletion : 9',
      'Oldest has waited (whole days) : 20',
      'Waiting more than 14 days : 4',
      'Waiting with errors : 2',
      'Not yet asked of the analytics provider : 4',
    ]);
    expect(rendered.subject).toContain('9 privacy deletion(s) waiting');
    // Rows not yet asked wait on us, not on the provider.
    expect(rendered.subject).not.toContain('analytics provider');
    // 4 never asked and 2 with errors: run now. At least 3 asked rows
    // (5 asked, 2 errors at most among them) wait for the provider.
    expect(rendered.closingLines).toEqual([
      WAITING_LINES.over14,
      WAITING_LINES.runNow,
      WAITING_LINES.afterWeekend,
    ]);
    // Counts only: no member, id, hash or token reaches the report.
    expect(JSON.stringify(input)).not.toMatch(/distinct|hash|token|uuid/i);
  });

  it('given rows waiting but none past 14 days > then it leaves the 14-day line out and still says to run the drain', async () => {
    const { input, rendered } = await render({
      ...QUIET_DAY,
      queue: queue({
        waiting: {
          count: 1,
          oldestRequestedAt: new Date(NOW.getTime() - 2 * DAY),
          notAsked: 1,
        },
      }),
    });
    expect(input.vars.privacyDeletionsOver14).toBe('0');
    expect(input.vars.privacyDeletionsOldestDays).toBe('2');
    expect(rendered.closingLines).toEqual([WAITING_LINES.runNow]);
  });

  it('given nothing waiting and nothing closed without proof > then it shows one count of zero and the report says nothing needs action', async () => {
    const { input, rendered, rows } = await render({
      ...QUIET_DAY,
      queue: queue({ closed: { proven: 12 } }),
    });
    expect(input.vars.privacyDeletionsWaiting).toBe('0');
    for (const key of [
      'privacyDeletionsOldestDays',
      'privacyDeletionsOver14',
      'privacyDeletionsWithErrors',
      'privacyDeletionsNotAsked',
      'privacyDeletionsNoPerson',
      'privacyDeletionsEventsUnverified',
      'privacyDeletionsUnchecked',
      'privacyDeletionsFailed',
    ]) {
      expect(input.vars[key]).toBeUndefined();
    }
    expect(rows).toEqual(['Erased members waiting for analytics deletion : 0']);
    expect(rendered.subject).not.toContain('privacy deletion');
    expect(rendered.closingLines).toEqual(['Nothing needs action today.']);
  });

  it('given only rows closed without proof > then it counts each kind with one line on what it means, and does not call the day quiet of them', async () => {
    const { input, rendered, rows } = await render({
      ...QUIET_DAY,
      queue: queue({
        closed: {
          proven: 30,
          noPersonFound: 3,
          personAbsentEventsUnverified: 2,
          unchecked: 11,
        },
      }),
    });
    expect(input.vars).toMatchObject({
      privacyDeletionsWaiting: '0',
      privacyDeletionsNoPerson: '3',
      privacyDeletionsEventsUnverified: '2',
      privacyDeletionsUnchecked: '11',
    });
    expect(input.vars.privacyDeletionsFailed).toBeUndefined();
    expect(rows).toEqual([
      'Erased members waiting for analytics deletion : 0',
      'Closed without proof, no person found : 3',
      'Closed without proof, person gone but events not checked : 2',
      'Closed with no check : 11',
    ]);
    expect(rendered.closingLines).toEqual([
      'Nothing needs action today.',
      'Closed without proof, no person found: twice, a day apart, the analytics provider had no person for these erased members. Their events were not checked, so their deletion is not proven.',
      'Closed without proof, person gone but events not checked: the person is gone at the analytics provider, but the deletion of their events could not be confirmed.',
      'Closed with no recorded check: these were closed without a recorded check, so nothing confirms the deletion.',
    ]);
  });

  it('given only failed rows > then it counts them, says nothing retries them, and asks for a developer', async () => {
    const { input, rendered, rows } = await render({
      ...QUIET_DAY,
      queue: queue({ failed: 3 }),
    });
    expect(input.vars).toMatchObject({
      privacyDeletionsWaiting: '0',
      privacyDeletionsFailed: '3',
    });
    expect(rows).toEqual([
      'Erased members waiting for analytics deletion : 0',
      'Failed deletions : 3',
    ]);
    expect(rendered.subject).toContain('3 privacy deletion(s) failed');
    expect(rendered.closingLines).toEqual([
      'Failed deletions: nothing retries these. Send this email to a developer (ticket #6645).',
    ]);
  });

  it('given only rows with a status the report does not know > then it shows them, says so, and does not call the day quiet', async () => {
    const { input, rendered, rows } = await render({
      ...QUIET_DAY,
      queue: queue({ other: 2 }),
    });
    expect(input.vars).toMatchObject({
      privacyDeletionsWaiting: '0',
      privacyDeletionsOther: '2',
    });
    expect(rows).toEqual([
      'Erased members waiting for analytics deletion : 0',
      'Rows with an unknown status : 2',
    ]);
    expect(rendered.subject).toContain(
      '2 privacy deletion(s) with an unknown status',
    );
    expect(rendered.subject).not.toContain('nothing needs action');
    expect(rendered.closingLines).toEqual([
      'Rows with an unknown status: these rows have a status the report does not know. Send this email to a developer (ticket #6645).',
    ]);
  });

  it('given waiting rows with no request date > then it counts them, says their age is unknown, and still says to run the drain', async () => {
    const { input, rendered, rows } = await render({
      ...QUIET_DAY,
      queue: queue({
        waiting: {
          count: 2,
          oldestRequestedAt: null,
          withoutRequestedAt: 2,
          notAsked: 2,
        },
      }),
    });
    expect(input.vars).toMatchObject({
      privacyDeletionsWaiting: '2',
      privacyDeletionsNoDate: '2',
      privacyDeletionsOver14: '0',
    });
    expect(input.vars.privacyDeletionsOldestDays).toBeUndefined();
    expect(rows).toEqual([
      'Erased members waiting for analytics deletion : 2',
      'Waiting more than 14 days : 0',
      'Waiting with errors : 0',
      'Not yet asked of the analytics provider : 2',
      'Waiting with no request date : 2',
    ]);
    expect(rendered.closingLines).toEqual([
      'Waiting with no request date: their age is unknown, so they may already be past 14 days.',
      WAITING_LINES.runNow,
    ]);
  });

  it('given every waiting row was asked and none has an error > then it says to run once after the weekend and not to run now', async () => {
    const { rendered } = await render({
      ...QUIET_DAY,
      queue: queue({
        waiting: {
          count: 3,
          oldestRequestedAt: new Date(NOW.getTime() - 2 * DAY),
          asked: 3,
          notAsked: 0,
          withErrors: 0,
        },
      }),
    });
    expect(rendered.closingLines).toEqual([WAITING_LINES.afterWeekend]);
    expect(rendered.closingLines?.join(' ')).not.toContain('drain now');
  });

  it('given every waiting row was asked and every one has an error > then it says to run now and not to wait for the weekend', async () => {
    const { rendered } = await render({
      ...QUIET_DAY,
      queue: queue({
        waiting: {
          count: 2,
          oldestRequestedAt: new Date(NOW.getTime() - 2 * DAY),
          asked: 2,
          notAsked: 0,
          withErrors: 2,
        },
      }),
    });
    expect(rendered.closingLines).toEqual([WAITING_LINES.runNow]);
    expect(rendered.closingLines?.join(' ')).not.toContain('weekend');
  });

  it('given rows both not asked and asked without error > then both lines name the runbook file and the 14-day line stays first', async () => {
    const { rendered } = await render({
      ...QUIET_DAY,
      queue: queue({
        waiting: {
          count: 6,
          oldestRequestedAt: new Date(NOW.getTime() - 20 * DAY),
          olderThan14Days: 4,
          asked: 4,
          notAsked: 2,
          withErrors: 0,
        },
      }),
    });
    expect(rendered.closingLines).toEqual([
      WAITING_LINES.over14,
      WAITING_LINES.runNow,
      WAITING_LINES.afterWeekend,
    ]);
    for (const line of rendered.closingLines?.slice(1) ?? []) {
      expect(line).toContain('docs/runbooks/posthog-deletion-drain.md');
    }
  });

  it('given the queue cannot be read > then the report still goes out and says the section could not be read', async () => {
    const { service, dispatch } = harness({
      queueError: new Error('mongo timeout'),
    });
    await expect(service.sendDailyReport(NOW)).resolves.toEqual({
      status: 'sent',
    });
    const input = dispatch.mock.calls[0][0];
    expect(input.vars.privacyDeletionsWaiting).toBe('Could not be read');
    expect(input.vars.privacyDeletionsOldestDays).toBeUndefined();
    expect(input.vars.unsentClaims).toBe('4');
    const rendered = renderOpsAlertEvent(
      'ops.daily.report',
      input.vars,
      input.table,
    );
    expect(rendered.text).toContain(
      'Erased members waiting for analytics deletion : Could not be read',
    );
    expect(rendered.closingLines).toContain(
      'Some numbers could not be read. The worker logs say why. Send this email to a developer.',
    );
  });

  it('keeps the table to what it listed before: this section adds no row', async () => {
    const withQueue = harness({
      queue: queue({
        waiting: { count: 2, oldestRequestedAt: NOW, notAsked: 2 },
        failed: 1,
      }),
    });
    const without = harness();
    await withQueue.service.sendDailyReport(NOW);
    await without.service.sendDailyReport(NOW);
    expect(withQueue.dispatch.mock.calls[0][0].table).toEqual(
      without.dispatch.mock.calls[0][0].table,
    );
  });

  it('buildOpsDailyReport > leaves the section out when not handed, and marks it when it could not be read', () => {
    const base = {
      claims: { total: 0, shops: [] },
      refresh: { pairs: 0, rows: [] },
      failedTaps: { available: false as const },
    };
    expect(
      buildOpsDailyReport(base).vars.privacyDeletionsWaiting,
    ).toBeUndefined();
    expect(
      buildOpsDailyReport({ ...base, privacyDeletions: null }).vars
        .privacyDeletionsWaiting,
    ).toBe('Could not be read');
  });
});

describe('OpsDailyReportService > what it logs (#6401 Part 8)', () => {
  const ORDERS_NAMED = {
    postbacks: 1,
    orders: [{ conversion_id: '9301', latest_at: NOW }],
  };

  it('logs nothing on any channel when every read succeeds, whatever the rows hold', async () => {
    const { service } = harness({
      awaitingPull: jest.fn().mockResolvedValue(ORDERS_NAMED),
      awaitingPullOrders: [
        {
          conversion_id: 9301,
          source: 'involve',
          conversion_status: 'approved',
          partner_approved_at: NOW,
        },
      ],
    });
    const capture = captureEveryLog();
    try {
      await service.sendDailyReport(NOW);

      expect(capture.calls).toEqual([]);
      expect(capture.writes).toEqual([]);
    } finally {
      capture.restore();
    }
  });

  it('logs one error line with the stack when a section cannot be read, and nothing else on any channel', async () => {
    const { service, dispatch } = harness({
      owedError: new Error('read failed'),
    });
    const capture = captureEveryLog();
    try {
      await service.sendDailyReport(NOW);

      expect(capture.calls).toEqual([
        {
          via: 'Logger.prototype.error',
          args: [
            'Daily ops report: purchases owed points could not be read.',
            expect.stringContaining('read failed'),
          ],
        },
      ]);
      expect(capture.writes).toEqual([]);
      expect(dispatch).toHaveBeenCalledTimes(1);
    } finally {
      capture.restore();
    }
  });

  it('logs one error line with the stack when the orders a postback names cannot be read, and nothing else on any channel', async () => {
    const { service } = harness({
      awaitingPull: jest.fn().mockResolvedValue(ORDERS_NAMED),
      awaitingPullOrdersError: new Error('mongo timeout'),
    });
    const capture = captureEveryLog();
    try {
      await service.sendDailyReport(NOW);

      expect(capture.calls).toEqual([
        {
          via: 'Logger.prototype.error',
          args: [
            'Daily ops report: the orders named by waiting postbacks could not be read.',
            expect.stringContaining('mongo timeout'),
          ],
        },
      ]);
      expect(capture.writes).toEqual([]);
    } finally {
      capture.restore();
    }
  });

  it('logs one error line for each claim read that cannot be read, in the order the sections run, and nothing else', async () => {
    const { service } = harness({ claimsError: new Error('mongo timeout') });
    const capture = captureEveryLog();
    try {
      await service.sendDailyReport(NOW);

      expect(capture.calls.map((call) => [call.via, call.args[0]])).toEqual([
        [
          'Logger.prototype.error',
          'Daily ops report: unsent claims could not be read.',
        ],
        [
          'Logger.prototype.error',
          'Daily ops report: claims near the partner deadline could not be read.',
        ],
        [
          'Logger.prototype.error',
          'Daily ops report: claims with no partner answer could not be read.',
        ],
      ]);
      expect(capture.writes).toEqual([]);
    } finally {
      capture.restore();
    }
  });
});
