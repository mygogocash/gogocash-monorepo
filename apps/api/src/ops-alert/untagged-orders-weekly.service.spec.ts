import { MEMBER_TAG_PATTERN } from './untagged-orders';
import { UntaggedOrdersWeeklyService } from './untagged-orders-weekly.service';

type DayRow = {
  _id: { source: string; offer_id: number; day: string };
  count: number;
  offer_name: string;
};

function day(
  offerId: number,
  offerName: string,
  dayKey: string,
  count: number,
  source = 'involve',
): DayRow {
  return {
    _id: { source, offer_id: offerId, day: dayKey },
    count,
    offer_name: offerName,
  };
}

/**
 * #3130 slice C — the weekly untagged-order count per shop, and the alert.
 *
 * An untagged order reached the partner with no member tag, so the partner pays
 * GoGoCash and no member is credited. 62 of the 73 seen this year came in one
 * burst and nothing told the team; this is the count and the alarm.
 */
describe('UntaggedOrdersWeeklyService', () => {
  // Thursday 1 Oct 2026, 12:00 Bangkok: inside 2026-W40 (28 Sep to 4 Oct).
  const now = new Date('2026-10-01T05:00:00.000Z');
  const ENV_KEYS = [
    'UNTAGGED_ORDER_WEEKLY_THRESHOLD',
    'UNTAGGED_ORDER_ALERT_ENABLED',
  ] as const;
  const saved: Record<string, string | undefined> = {};

  beforeEach(() => {
    for (const key of ENV_KEYS) {
      saved[key] = process.env[key];
      delete process.env[key];
    }
  });
  afterEach(() => {
    for (const key of ENV_KEYS) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
  });

  function build(rows: DayRow[] | Error, dispatchStatus = 'sent') {
    const exec =
      rows instanceof Error
        ? jest.fn().mockRejectedValue(rows)
        : jest.fn().mockResolvedValue(rows);
    const aggregate = jest.fn().mockReturnValue({ exec });
    const dispatch = jest.fn().mockResolvedValue({ status: dispatchStatus });
    const service = new UntaggedOrdersWeeklyService(
      { aggregate } as never,
      { dispatch } as never,
    );
    return { service, aggregate, dispatch };
  }

  // Lazada Talent: 6 this week (Mon + Thu), 1 last week.
  // Shopee: 3 on Sunday 27 Sep, which is LAST week on the Bangkok calendar.
  const burst = [
    day(5030, 'Lazada Talent', '2026-09-28', 4),
    day(5030, 'Lazada Talent', '2026-10-01', 2),
    day(5030, 'Lazada Talent', '2026-09-22', 1),
    day(7, 'Shopee TH', '2026-09-27', 3),
  ];

  describe('weeklyReport', () => {
    it('reads only orders with no member tag, grouped by the Bangkok day', async () => {
      const { service, aggregate } = build([]);
      await service.weeklyReport(now, 12);

      const [pipeline] = aggregate.mock.calls[0];
      expect(pipeline[0]).toEqual({
        $match: {
          user_id: null,
          aff_sub1: { $not: MEMBER_TAG_PATTERN },
          // 12 weeks shown plus the week before the oldest, for its trend:
          // Monday 6 Jul 2026 00:00 Bangkok up to Monday 5 Oct 00:00 Bangkok.
          datetime_conversion: {
            $gte: new Date('2026-07-05T17:00:00.000Z'),
            $lt: new Date('2026-10-04T17:00:00.000Z'),
          },
        },
      });
      expect(pipeline[1].$group._id.day.$dateToString).toEqual({
        format: '%Y-%m-%d',
        date: '$datetime_conversion',
        timezone: 'Asia/Bangkok',
      });
    });

    it('adds the days into ISO weeks per shop, with the week before for the trend', async () => {
      const { service } = build(burst);
      const report = await service.weeklyReport(now, 12);

      expect(report.rows).toEqual([
        {
          week: '2026-W40',
          network: 'Involve Asia',
          offer_id: 5030,
          shop: 'Lazada Talent',
          count: 6,
          previous_count: 1,
        },
        {
          week: '2026-W39',
          network: 'Involve Asia',
          offer_id: 7,
          shop: 'Shopee TH',
          count: 3,
          previous_count: 0,
        },
        {
          week: '2026-W39',
          network: 'Involve Asia',
          offer_id: 5030,
          shop: 'Lazada Talent',
          count: 1,
          previous_count: 0,
        },
      ]);
    });

    it('lists every week newest first, quiet ones included, with a total', async () => {
      const { service } = build(burst);
      const report = await service.weeklyReport(now, 12);

      expect(report.weeks).toHaveLength(12);
      expect(report.weeks[0]).toEqual({
        week: '2026-W40',
        starts_on: '2026-09-28',
        ends_on: '2026-10-04',
        total: 6,
        in_progress: true,
      });
      expect(report.weeks[1]).toEqual({
        week: '2026-W39',
        starts_on: '2026-09-21',
        ends_on: '2026-09-27',
        total: 4,
        in_progress: false,
      });
      expect(report.weeks[11]).toMatchObject({ week: '2026-W29', total: 0 });
    });

    it('does not list a shop for the extra week it only reads for the trend', async () => {
      const { service } = build([day(9, 'Agoda', '2026-07-06', 2)]);
      const report = await service.weeklyReport(now, 12);

      expect(report.rows).toEqual([]);
    });

    it('keeps the same offer id apart on two networks', async () => {
      const { service } = build([
        day(42, 'Shop A', '2026-09-29', 1, 'involve'),
        day(42, 'Shop A', '2026-09-29', 2, 'optimise'),
      ]);
      const report = await service.weeklyReport(now, 1);

      expect(report.rows.map((r) => [r.network, r.count])).toEqual([
        ['Optimise', 2],
        ['Involve Asia', 1],
      ]);
    });

    it('carries counts only: no order number, no member id, no tag', async () => {
      const { service } = build(burst);
      const report = await service.weeklyReport(now, 12);

      for (const row of report.rows) {
        expect(Object.keys(row).sort()).toEqual([
          'count',
          'network',
          'offer_id',
          'previous_count',
          'shop',
          'week',
        ]);
      }
      expect(JSON.stringify(report)).not.toMatch(
        /conversion_id|user_id|aff_sub/,
      );
    });

    it('reports the alert level and whether the alert email is switched on', async () => {
      const { service } = build([]);
      expect(await service.weeklyReport(now, 1)).toMatchObject({
        timezone: 'Asia/Bangkok',
        threshold: 5,
        alert_enabled: false,
      });

      process.env.UNTAGGED_ORDER_WEEKLY_THRESHOLD = '8';
      process.env.UNTAGGED_ORDER_ALERT_ENABLED = 'true';
      expect(await service.weeklyReport(now, 1)).toMatchObject({
        threshold: 8,
        alert_enabled: true,
      });
    });
  });

  describe('sweepAndAlert', () => {
    it('sends nothing when no shop reached the alert level', async () => {
      const { service, dispatch } = build([
        day(7, 'Shopee TH', '2026-09-29', 4),
      ]);

      await expect(service.sweepAndAlert(now)).resolves.toEqual({
        shops: 0,
        status: 'noop',
      });
      expect(dispatch).not.toHaveBeenCalled();
    });

    it('alerts once for the week, listing each shop at or over the level', async () => {
      const { service, aggregate, dispatch } = build(burst);

      await expect(service.sweepAndAlert(now)).resolves.toEqual({
        shops: 1,
        status: 'sent',
      });
      // This week and last week only.
      expect(aggregate.mock.calls[0][0][0].$match.datetime_conversion).toEqual({
        $gte: new Date('2026-09-13T17:00:00.000Z'),
        $lt: new Date('2026-10-04T17:00:00.000Z'),
      });
      expect(dispatch).toHaveBeenCalledTimes(1);
      const input = dispatch.mock.calls[0][0];
      expect(input).toMatchObject({
        event: 'ops.conversion.untagged_orders',
        vars: {
          count: '1',
          threshold: '5',
          week: '28-09-2026 to 04-10-2026',
        },
        table: [['Involve Asia', 'Lazada Talent', '6', '1']],
        batchSize: 1,
      });
      expect(input.occurrenceId).toMatch(
        /^untagged-orders:2026-W40:[0-9a-f]{16}$/,
      );
    });

    it('does not send the same shops twice in a week, but does when another shop joins', async () => {
      const first = build(burst);
      await first.service.sweepAndAlert(now);
      const again = build([
        ...burst,
        day(5030, 'Lazada Talent', '2026-10-02', 5),
      ]);
      await again.service.sweepAndAlert(now);
      const joined = build([...burst, day(11, 'TikTok Shop', '2026-09-30', 5)]);
      await joined.service.sweepAndAlert(now);

      const id = (d: jest.Mock) => d.mock.calls[0][0].occurrenceId;
      expect(id(again.dispatch)).toBe(id(first.dispatch));
      expect(id(joined.dispatch)).not.toBe(id(first.dispatch));
      expect(joined.dispatch.mock.calls[0][0].table).toEqual([
        ['Involve Asia', 'Lazada Talent', '6', '1'],
        ['Involve Asia', 'TikTok Shop', '5', '0'],
      ]);
    });

    it('checks last week too, so orders that arrived late still alert', async () => {
      process.env.UNTAGGED_ORDER_WEEKLY_THRESHOLD = '3';
      const { service, dispatch } = build(burst);

      await expect(service.sweepAndAlert(now)).resolves.toEqual({
        shops: 2,
        status: 'sent',
      });
      expect(dispatch).toHaveBeenCalledTimes(2);
      expect(dispatch.mock.calls[1][0]).toMatchObject({
        occurrenceId: expect.stringMatching(/^untagged-orders:2026-W39:/),
        vars: { count: '1', threshold: '3', week: '21-09-2026 to 27-09-2026' },
        table: [['Involve Asia', 'Shopee TH', '3', '0']],
      });
    });

    it('falls back to 5 when the level setting is unusable', async () => {
      process.env.UNTAGGED_ORDER_WEEKLY_THRESHOLD = 'five';
      const { service, dispatch } = build(burst);

      await service.sweepAndAlert(now);
      expect(dispatch.mock.calls[0][0].vars.threshold).toBe('5');
    });

    it('reports a duplicate as skipped', async () => {
      const { service } = build(burst, 'skipped_duplicate');
      await expect(service.sweepAndAlert(now)).resolves.toEqual({
        shops: 1,
        status: 'skipped',
      });
    });

    it('reports an unsent alert as failed', async () => {
      const { service } = build(burst, 'skipped_not_configured');
      await expect(service.sweepAndAlert(now)).resolves.toEqual({
        shops: 1,
        status: 'failed',
      });
    });

    it('never throws when the read fails', async () => {
      const { service, dispatch } = build(new Error('mongo down'));
      await expect(service.sweepAndAlert(now)).resolves.toEqual({
        shops: 0,
        status: 'failed',
      });
      expect(dispatch).not.toHaveBeenCalled();
    });
  });
});
