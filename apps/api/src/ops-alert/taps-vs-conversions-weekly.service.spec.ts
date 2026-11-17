import { MongoTapReportsAdapter } from './tap-reports.mongo.adapter';
import { TapsVsConversionsWeeklyService } from './taps-vs-conversions-weekly.service';

/** Monday 12 Oct 2026, 06:45 Bangkok: the cron's own moment; 2026-W41 just ended. */
const MONDAY_0645 = new Date('2026-10-11T23:45:00.000Z');
/** Sunday 11 Oct 2026, 23:59:59.999 Bangkok: 2026-W41 is still running. */
const SUNDAY_LAST_MS = new Date('2026-10-11T16:59:59.999Z');
const W41_START = '2026-10-04T17:00:00.000Z';
const W41_END = '2026-10-11T17:00:00.000Z';
const SWITCH = 'TAPS_VS_CONVERSIONS_WEEKLY_ENABLED';

interface HarnessOptions {
  olderTap?: unknown;
  tapBuckets?: unknown[];
  conversionBuckets?: unknown[];
  offers?: unknown[];
  dispatch?: jest.Mock;
}

function harness(opts: HarnessOptions = {}) {
  const tapsCollection = {
    findOne: jest
      .fn()
      .mockResolvedValue('olderTap' in opts ? opts.olderTap : { _id: 'older' }),
    aggregate: jest.fn().mockReturnValue({
      toArray: jest.fn().mockResolvedValue(opts.tapBuckets ?? []),
    }),
  };
  const offerModel = {
    db: { collection: jest.fn().mockReturnValue(tapsCollection) },
    find: jest.fn().mockReturnValue({
      select: () => ({
        lean: () => ({ exec: () => Promise.resolve(opts.offers ?? []) }),
      }),
    }),
  };
  const conversionModel = {
    aggregate: jest.fn().mockReturnValue({
      exec: jest.fn().mockResolvedValue(opts.conversionBuckets ?? []),
    }),
  };
  const dispatch =
    opts.dispatch ?? jest.fn().mockResolvedValue({ status: 'sent' });
  const service = new TapsVsConversionsWeeklyService(
    new MongoTapReportsAdapter(offerModel as never, conversionModel as never),
    { dispatch } as never,
  );
  return { service, dispatch, tapsCollection, offerModel, conversionModel };
}

const tapBucket = (source: string, offerId: number, count: number) => ({
  _id: { source, offer_id: offerId },
  count,
});

const conversionBucket = (
  source: string,
  offerId: number,
  count: number,
  more: {
    offer_name?: string;
    catalog_offer_source?: string;
    catalog_offer_id?: unknown;
  } = {},
) => ({
  _id: {
    source,
    offer_id: offerId,
    catalog_offer_source: more.catalog_offer_source ?? null,
    catalog_offer_id: more.catalog_offer_id ?? null,
  },
  count,
  ...(more.offer_name ? { offer_name: more.offer_name } : {}),
});

describe('TapsVsConversionsWeeklyService (#3096)', () => {
  const OLD_SWITCH = process.env[SWITCH];
  afterEach(() => {
    if (OLD_SWITCH === undefined) delete process.env[SWITCH];
    else process.env[SWITCH] = OLD_SWITCH;
  });

  describe('reportForLastCompletedWeek', () => {
    it('reports the last completed Bangkok week and reads it with bounded queries (A)', async () => {
      const { service, tapsCollection, offerModel, conversionModel } =
        harness();

      const report = await service.reportForLastCompletedWeek(MONDAY_0645);

      expect(report).toEqual(
        expect.objectContaining({
          week: '2026-W41',
          starts_on: '2026-10-05',
          ends_on: '2026-10-11',
          taps_available: true,
        }),
      );
      expect(offerModel.db.collection).toHaveBeenCalledWith('tracking_taps');

      const [coverFilter, coverOptions] = tapsCollection.findOne.mock.calls[0];
      expect(Object.keys(coverFilter)).toEqual(['occurred_at']);
      expect(coverFilter.occurred_at.$lt.toISOString()).toBe(W41_START);
      expect(coverOptions).toEqual({ projection: { _id: 1 } });

      const tapPipeline = tapsCollection.aggregate.mock.calls[0][0];
      const tapMatch = tapPipeline[0].$match;
      expect(tapMatch.result).toBe('success');
      expect(tapMatch.occurred_at.$gte.toISOString()).toBe(W41_START);
      expect(tapMatch.occurred_at.$lt.toISOString()).toBe(W41_END);
      expect(tapMatch.offer_id).toEqual({ $type: 'number' });
      expect(tapPipeline[1].$group._id).toEqual({
        source: '$partner',
        offer_id: '$offer_id',
      });

      const conversionPipeline = conversionModel.aggregate.mock.calls[0][0];
      const conversionMatch = conversionPipeline[0].$match;
      expect(conversionMatch.datetime_conversion.$gte.toISOString()).toBe(
        W41_START,
      );
      expect(conversionMatch.datetime_conversion.$lt.toISOString()).toBe(
        W41_END,
      );
      expect(conversionMatch.offer_id).toEqual({ $type: 'number' });
      expect(conversionMatch.quest_synthetic_reward).toEqual({ $ne: true });
      expect(conversionMatch.offer_name).toEqual({
        $nin: ['reward_conversion_quest', 'referral_bonus_conversion'],
      });
      expect(conversionPipeline[1].$group._id).toEqual({
        source: '$source',
        offer_id: '$offer_id',
        catalog_offer_source: '$catalog_offer_source',
        catalog_offer_id: '$catalog_offer_id',
      });

      expect(JSON.stringify([tapPipeline, conversionPipeline])).not.toMatch(
        /user_id|aff_sub/,
      );
    });

    it('never reports a week that is still in progress (B)', async () => {
      const { service } = harness();

      const report = await service.reportForLastCompletedWeek(SUNDAY_LAST_MS);

      expect(report).toEqual(
        expect.objectContaining({
          week: '2026-W40',
          starts_on: '2026-09-28',
          ends_on: '2026-10-04',
        }),
      );
    });

    it('joins one programme and names it from the offer (C)', async () => {
      const { service } = harness({
        tapBuckets: [tapBucket('involve', 5031, 50)],
        conversionBuckets: [
          conversionBucket('involve', 5031, 30, {
            offer_name: 'Shopee from conversion',
          }),
        ],
        offers: [
          {
            offer_id: 5031,
            source: 'involve',
            offer_name: 'Shopee TH',
            offer_name_display: 'Shopee TH - CPS',
          },
        ],
      });

      const report = await service.reportForLastCompletedWeek(MONDAY_0645);

      expect(report.rows).toEqual([
        {
          source: 'involve',
          network: 'Involve Asia',
          offer_id: 5031,
          shop: 'Shopee TH - CPS',
          taps: 50,
          conversions: 30,
          conversions_per_tap: '60%',
        },
      ]);
      expect(report.total_taps).toBe(50);
      expect(report.total_conversions).toBe(30);
      expect(report.shops).toBe(1);
      expect(report.trimmed).toBe(0);
    });

    it('joins a manual programme to its own taps, not to the partner offer (D)', async () => {
      const { service } = harness({
        tapBuckets: [
          tapBucket('involve', 5031, 20),
          tapBucket('manual', 900001, 8),
        ],
        conversionBuckets: [
          conversionBucket('involve', 5031, 10, {
            offer_name: 'Shopee TH - CPS',
          }),
          conversionBucket('involve', 5031, 6, {
            offer_name: 'Shopee TH - CPS',
            catalog_offer_source: 'manual',
            catalog_offer_id: 900001,
          }),
        ],
        offers: [
          {
            offer_id: 5031,
            source: 'involve',
            offer_name_display: 'Shopee TH - CPS',
          },
          {
            offer_id: 900001,
            source: 'manual',
            offer_name: 'Shopee manual link',
          },
        ],
      });

      const report = await service.reportForLastCompletedWeek(MONDAY_0645);

      expect(report.rows).toEqual([
        {
          source: 'involve',
          network: 'Involve Asia',
          offer_id: 5031,
          shop: 'Shopee TH - CPS',
          taps: 20,
          conversions: 10,
          conversions_per_tap: '50%',
        },
        {
          source: 'manual',
          network: 'Manual link',
          offer_id: 900001,
          shop: 'Shopee manual link',
          taps: 8,
          conversions: 6,
          conversions_per_tap: '75%',
        },
      ]);
      expect(report.total_conversions).toBe(16);
    });

    it('reads no taps when recording did not cover the whole week (E)', async () => {
      const { service, tapsCollection } = harness({
        olderTap: null,
        tapBuckets: [tapBucket('involve', 1, 9)],
        conversionBuckets: [
          conversionBucket('involve', 1, 4, { offer_name: 'Lazada' }),
        ],
      });

      const report = await service.reportForLastCompletedWeek(MONDAY_0645);

      expect(report.taps_available).toBe(false);
      expect(report.total_taps).toBe(0);
      expect(tapsCollection.aggregate).not.toHaveBeenCalled();
      expect(report.rows).toEqual([
        expect.objectContaining({ taps: 0, conversions: 4 }),
      ]);
    });

    it('names a shop from its conversion, or reads Offer <id> when nothing names it (F)', async () => {
      const { service } = harness({
        conversionBuckets: [
          conversionBucket('involve', 123, 2),
          conversionBucket('involve', 124, 2, {
            offer_name: 'From conversion',
          }),
        ],
      });

      const report = await service.reportForLastCompletedWeek(MONDAY_0645);

      expect(report.rows.map((row) => row.shop).sort()).toEqual([
        'From conversion',
        'Offer 123',
      ]);
    });
  });

  describe('sendWeeklyReport', () => {
    beforeEach(() => {
      process.env[SWITCH] = '1';
    });

    it('sends one email keyed by the week, with counts and names only (G)', async () => {
      const { service, dispatch } = harness({
        tapBuckets: [tapBucket('involve', 5031, 10)],
        conversionBuckets: [
          conversionBucket('involve', 5031, 7, {
            offer_name: 'Shopee TH - CPS',
          }),
        ],
        offers: [
          {
            offer_id: 5031,
            source: 'involve',
            offer_name_display: 'Shopee TH - CPS',
          },
        ],
      });

      await expect(service.sendWeeklyReport(MONDAY_0645)).resolves.toEqual({
        shops: 1,
        status: 'sent',
      });
      expect(dispatch).toHaveBeenCalledTimes(1);
      expect(dispatch).toHaveBeenCalledWith({
        event: 'ops.tracking.taps_vs_conversions',
        occurrenceId: 'taps-vs-conversions:2026-W41',
        batchSize: 1,
        vars: {
          week: '05-10-2026 to 11-10-2026',
          count: '1',
          recordedTaps: '10',
          trackedConversions: '7',
        },
        table: [['Involve Asia', 'Shopee TH - CPS', '10', '7', '70%']],
      });
      expect(JSON.stringify(dispatch.mock.calls)).not.toMatch(
        /user_id|aff_sub|@|http/i,
      );
    });

    it('prints Not available yet for the tap figures while recording did not cover the week (E2)', async () => {
      const { service, dispatch } = harness({
        olderTap: null,
        tapBuckets: [tapBucket('involve', 1, 9)],
        conversionBuckets: [
          conversionBucket('involve', 1, 4, { offer_name: 'Lazada' }),
        ],
      });

      await service.sendWeeklyReport(MONDAY_0645);

      expect(dispatch).toHaveBeenCalledTimes(1);
      const [payload] = dispatch.mock.calls[0];
      expect(payload.vars.recordedTaps).toBe('Not available yet');
      expect(payload.vars.trackedConversions).toBe('4');
      expect(payload.table).toEqual([
        [
          'Involve Asia',
          'Lazada',
          'Not available yet',
          '4',
          'Not available yet',
        ],
      ]);
    });

    it('lists the 60 busiest shops and counts the rest as overflow (H)', async () => {
      const conversionBuckets = Array.from({ length: 61 }, (_, index) => {
        const id = index + 1;
        return conversionBucket('involve', id, 101 - id, {
          offer_name: `Shop ${id}`,
        });
      });
      const { service, dispatch } = harness({ conversionBuckets });

      await expect(service.sendWeeklyReport(MONDAY_0645)).resolves.toEqual({
        shops: 61,
        status: 'sent',
      });
      expect(dispatch).toHaveBeenCalledTimes(1);
      const [payload] = dispatch.mock.calls[0];
      expect(payload.batchSize).toBe(61);
      expect(payload.vars).toEqual({
        week: '05-10-2026 to 11-10-2026',
        count: '60',
        overflowCount: '1',
        recordedTaps: '0',
        trackedConversions: '4270',
      });
      expect(payload.table).toHaveLength(60);
      expect(payload.table[0]).toEqual([
        'Involve Asia',
        'Shop 1',
        '0',
        '100',
        'No taps',
      ]);
      expect(payload.table[59][1]).toBe('Shop 60');
    });

    it('does nothing when there is nothing to report (I)', async () => {
      const { service, dispatch } = harness();

      await expect(service.sendWeeklyReport(MONDAY_0645)).resolves.toEqual({
        shops: 0,
        status: 'noop',
      });
      expect(dispatch).not.toHaveBeenCalled();
    });

    it.each([undefined, '0', 'true', 'TRUE', ' 1 '])(
      'reads nothing while the switch is %p (J)',
      async (value) => {
        if (value === undefined) delete process.env[SWITCH];
        else process.env[SWITCH] = value;
        const { service, offerModel, conversionModel, dispatch } = harness();

        await expect(service.sendWeeklyReport(MONDAY_0645)).resolves.toEqual({
          shops: 0,
          status: 'disabled',
        });
        expect(offerModel.db.collection).not.toHaveBeenCalled();
        expect(conversionModel.aggregate).not.toHaveBeenCalled();
        expect(dispatch).not.toHaveBeenCalled();
      },
    );

    it.each([
      ['skipped_duplicate', 'skipped'],
      ['skipped_not_configured', 'skipped'],
      ['failed', 'failed'],
    ])('maps a %s delivery to %s (K)', async (delivered, status) => {
      const { service } = harness({
        tapBuckets: [tapBucket('involve', 5031, 10)],
        conversionBuckets: [
          conversionBucket('involve', 5031, 7, {
            offer_name: 'Shopee TH - CPS',
          }),
        ],
        dispatch: jest.fn().mockResolvedValue({ status: delivered }),
      });

      await expect(service.sendWeeklyReport(MONDAY_0645)).resolves.toEqual({
        shops: 1,
        status,
      });
    });

    it('resolves, and never rejects, when the database is down (K)', async () => {
      const { service, offerModel } = harness({
        tapBuckets: [tapBucket('involve', 5031, 10)],
        conversionBuckets: [
          conversionBucket('involve', 5031, 7, {
            offer_name: 'Shopee TH - CPS',
          }),
        ],
      });
      offerModel.db.collection.mockImplementation(() => {
        throw new Error('db down');
      });

      await expect(service.sendWeeklyReport(MONDAY_0645)).resolves.toEqual({
        shops: 0,
        status: 'failed',
      });
    });
  });
});
