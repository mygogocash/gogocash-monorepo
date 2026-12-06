import { BadGatewayException, Logger } from '@nestjs/common';
import {
  OPTIONAL_DEPS_METADATA,
  PARAMTYPES_METADATA,
} from '@nestjs/common/constants';
import { OpsAlertService } from 'src/ops-alert/ops-alert.service';
import { JobService } from './job.service';
import { MongoWithdrawCronjobAdapter } from './withdraw-cronjob.mongo.adapter';
import {
  awaitingPartnerPaymentMongoMatch,
  openNotPendingConversionMongoMatch,
} from './involve-reconciliation-cohorts';

describe('JobService conversion source writes', () => {
  it('routes provider-paid rows through ConversionIngestService without a bulk status mutation', async () => {
    const conversion = {
      conversion_id: 701,
      conversion_status: 'paid',
      datetime_conversion: new Date('2026-07-17T00:00:00.000Z'),
    };
    const involveService = {
      getConversionRange: jest.fn().mockResolvedValue({
        data: { data: [conversion], nextPage: false },
      }),
    };
    const conversionIngestService = {
      upsertFromAuthoritativePull: jest.fn().mockResolvedValue(undefined),
    };
    const service = new JobService(
      involveService as never,
      conversionIngestService as never,
      {} as never,
    );
    const log = jest.spyOn(console, 'log').mockImplementation(() => undefined);

    try {
      await service.syncConversion();
    } finally {
      log.mockRestore();
    }

    expect(
      conversionIngestService.upsertFromAuthoritativePull,
    ).toHaveBeenCalledTimes(1);
    expect(
      conversionIngestService.upsertFromAuthoritativePull,
    ).toHaveBeenCalledWith(conversion, 'involve');
  });

  it('syncConversionDataRange queries POST /conversions/data-range with second-precision timestamps and ingests authoritatively', async () => {
    const conversion = {
      conversion_id: 801,
      conversion_status: 'approved',
      datetime_conversion: '2026-10-16 10:30:00',
    };
    const involveService = {
      getConversionDataRange: jest.fn().mockResolvedValue({
        data: { data: [conversion], nextPage: null },
      }),
    };
    const conversionIngestService = {
      upsertFromAuthoritativePull: jest.fn().mockResolvedValue(undefined),
    };
    const service = new JobService(
      involveService as never,
      conversionIngestService as never,
      {} as never,
    );

    const res = await service.syncConversionDataRange({
      start_date: '2026-10-15 00:00:00',
      end_date: '2026-10-16 12:00:00',
    });

    // #6358 review of #6559: the saved row is named for the partner health.
    expect(res).toEqual({ ingested: 1, savedConversionIds: ['801'] });
    expect(involveService.getConversionDataRange).toHaveBeenCalledWith(
      { page: 1, limit: 100 },
      {
        start_date: '2026-10-15 00:00:00',
        end_date: '2026-10-16 12:00:00',
      },
      undefined,
    );
    expect(
      conversionIngestService.upsertFromAuthoritativePull,
    ).toHaveBeenCalledWith(conversion, 'involve');
  });

  it('keeps exact-ID reconciliation on the all-conversions endpoint and ingests authoritatively', async () => {
    const conversion = { conversion_id: 701, conversion_status: 'pending' };
    const involveService = {
      getConversionAll: jest
        .fn()
        .mockResolvedValueOnce({
          data: { data: [conversion], nextPage: true },
        })
        .mockResolvedValueOnce({
          data: { data: [], nextPage: false },
        }),
    };
    const conversionIngestService = {
      upsertFromAuthoritativePull: jest.fn().mockResolvedValue(undefined),
    };
    const service = new JobService(
      involveService as never,
      conversionIngestService as never,
      {} as never,
    );

    await expect(service.syncConversionByConversionId('701')).resolves.toEqual({
      fetched: 1,
    });

    expect(involveService.getConversionAll).toHaveBeenNthCalledWith(
      1,
      { page: 1, limit: 10 },
      { conversion_id: '701' },
    );
    expect(involveService.getConversionAll).toHaveBeenNthCalledWith(
      2,
      { page: 2, limit: 10 },
      { conversion_id: '701' },
    );
    expect(
      conversionIngestService.upsertFromAuthoritativePull,
    ).toHaveBeenCalledWith(conversion, 'involve');
  });

  it('fails closed when the provider ignores the exact conversion filter', async () => {
    const involveService = {
      getConversionAll: jest.fn().mockResolvedValue({
        data: {
          data: [{ conversion_id: 999 }],
          nextPage: false,
        },
      }),
    };
    const conversionIngestService = {
      upsertFromAuthoritativePull: jest.fn(),
    };
    const service = new JobService(
      involveService as never,
      conversionIngestService as never,
      {} as never,
    );

    await expect(service.syncConversionByConversionId('701')).rejects.toThrow(
      'INVOLVE_CONVERSION_SYNC_IDENTITY_MISMATCH',
    );
    expect(
      conversionIngestService.upsertFromAuthoritativePull,
    ).not.toHaveBeenCalled();
  });

  it.each([
    ['no', []],
    [
      'duplicate',
      [
        { conversion_id: 701, conversion_status: 'pending' },
        { conversion_id: 701, conversion_status: 'approved' },
      ],
    ],
  ])(
    'validates exact-one cardinality before ingesting %s provider rows',
    async (_label, rows) => {
      const involveService = {
        getConversionAll: jest.fn().mockResolvedValue({
          data: { data: rows, nextPage: false },
        }),
      };
      const conversionIngestService = {
        upsertFromAuthoritativePull: jest.fn(),
      };
      const service = new JobService(
        involveService as never,
        conversionIngestService as never,
        {} as never,
      );

      await expect(service.syncConversionByConversionId('701')).rejects.toThrow(
        'INVOLVE_CONVERSION_SYNC_CARDINALITY_MISMATCH',
      );
      expect(
        conversionIngestService.upsertFromAuthoritativePull,
      ).not.toHaveBeenCalled();
    },
  );

  it('skips syncOptimiseConversions when feature flag is not enabled', async () => {
    delete process.env.ENABLE_OPTIMISE_CONVERSION_INGESTION;
    const optimiseService = {
      getConversions: jest.fn(),
    };
    const conversionIngestService = {
      upsertFromAuthoritativePull: jest.fn(),
    };
    const service = new JobService(
      {} as never,
      conversionIngestService as never,
      {} as never,
      optimiseService as never,
    );

    await service.syncOptimiseConversions();
    expect(optimiseService.getConversions).not.toHaveBeenCalled();
    expect(
      conversionIngestService.upsertFromAuthoritativePull,
    ).not.toHaveBeenCalled();
  });

  it('ingests Optimise conversions when feature flag is enabled', async () => {
    process.env.ENABLE_OPTIMISE_CONVERSION_INGESTION = 'true';
    const optConversion = {
      conversion_id: 12345,
      provider_conversion_id: 'OPT-1',
      source: 'optimise',
    };
    const optimiseService = {
      getConversions: jest.fn().mockResolvedValue([optConversion]),
    };
    const conversionIngestService = {
      upsertFromAuthoritativePull: jest.fn().mockResolvedValue(undefined),
    };
    const service = new JobService(
      {} as never,
      conversionIngestService as never,
      {} as never,
      optimiseService as never,
    );

    await service.syncOptimiseConversions('2026-07-01', '2026-07-20');
    expect(optimiseService.getConversions).toHaveBeenCalledWith(
      '2026-07-01',
      '2026-07-20',
    );
    expect(
      conversionIngestService.upsertFromAuthoritativePull,
    ).toHaveBeenCalledWith(optConversion, 'optimise');
    delete process.env.ENABLE_OPTIMISE_CONVERSION_INGESTION;
  });

  it('skips syncAccesstradeConversions when feature flag is not enabled', async () => {
    delete process.env.ENABLE_ACCESSTRADE_CONVERSION_INGESTION;
    const accesstradeService = {
      getConversions: jest.fn(),
    };
    const conversionIngestService = {
      upsertFromAuthoritativePull: jest.fn(),
    };
    const service = new JobService(
      {} as never,
      conversionIngestService as never,
      {} as never,
      undefined,
      accesstradeService as never,
    );

    await service.syncAccesstradeConversions();
    expect(accesstradeService.getConversions).not.toHaveBeenCalled();
    expect(
      conversionIngestService.upsertFromAuthoritativePull,
    ).not.toHaveBeenCalled();
  });

  it('ingests Accesstrade conversions when feature flag is enabled', async () => {
    process.env.ENABLE_ACCESSTRADE_CONVERSION_INGESTION = 'true';
    const atConversion = {
      conversion_id: 67890,
      provider_conversion_id: 'AT-1',
      source: 'accesstrade',
    };
    const accesstradeService = {
      getConversions: jest.fn().mockResolvedValue([atConversion]),
    };
    const conversionIngestService = {
      upsertFromAuthoritativePull: jest.fn().mockResolvedValue(undefined),
    };
    const service = new JobService(
      {} as never,
      conversionIngestService as never,
      {} as never,
      undefined,
      accesstradeService as never,
    );

    await service.syncAccesstradeConversions('2026-07-01', '2026-07-20');
    expect(accesstradeService.getConversions).toHaveBeenCalledWith(
      '2026-07-01',
      '2026-07-20',
    );
    expect(
      conversionIngestService.upsertFromAuthoritativePull,
    ).toHaveBeenCalledWith(atConversion, 'accesstrade');
    delete process.env.ENABLE_ACCESSTRADE_CONVERSION_INGESTION;
  });

  describe('reconcileInvolveHistoricalCohorts', () => {
    it('queries Involve with custom date range and ingests returned conversions', async () => {
      const conversion = {
        conversion_id: 801,
        conversion_status: 'approved',
        datetime_conversion: new Date('2026-06-15T00:00:00.000Z'),
      };
      const involveService = {
        getConversionRange: jest.fn().mockResolvedValue({
          data: { data: [conversion], nextPage: false },
        }),
      };
      const conversionIngestService = {
        upsertFromAuthoritativePull: jest.fn().mockResolvedValue(undefined),
      };
      const service = new JobService(
        involveService as never,
        conversionIngestService as never,
        {} as never,
      );

      const result = await service.reconcileInvolveHistoricalCohorts(2);

      expect(involveService.getConversionRange).toHaveBeenCalled();
      expect(
        conversionIngestService.upsertFromAuthoritativePull,
      ).toHaveBeenCalledWith(conversion, 'involve');
      expect(result.cohorts.length).toBe(2);
      expect(result.totalIngested).toBeGreaterThan(0);
    });

    it('honors INVOLVE_RECONCILIATION_ENABLED=false kill switch', async () => {
      process.env.INVOLVE_RECONCILIATION_ENABLED = 'false';
      const involveService = {
        getConversionRange: jest.fn(),
      };
      const conversionIngestService = {
        upsertFromAuthoritativePull: jest.fn(),
      };
      const service = new JobService(
        involveService as never,
        conversionIngestService as never,
        {} as never,
      );

      const result = await service.reconcileInvolveHistoricalCohorts(3);

      expect(result.skipped).toBe(true);
      expect(result.totalIngested).toBe(0);
      expect(involveService.getConversionRange).not.toHaveBeenCalled();
      delete process.env.INVOLVE_RECONCILIATION_ENABLED;
    });
  });

  describe('old Pending re-read (#3098)', () => {
    // 03:30 Bangkok on 21 Oct 2026; the 4-month window is Jul-Oct.
    const NOW = new Date('2026-10-20T20:30:00.000Z');
    const RECENT = ['2026-07', '2026-08', '2026-09', '2026-10'];

    type Row = Record<string, unknown>;
    type Page = { rows: Row[]; nextPage?: boolean };

    function harness(
      setup: {
        pendingCohorts?: string[];
        pendingCohortsError?: Error;
        /** #3110: months the Confirmed / Rejected / open-claim lookups find. */
        confirmedCohorts?: string[];
        confirmedCohortsError?: Error;
        rejectedCohorts?: string[];
        claimCohorts?: string[];
        stored?: Record<
          number,
          string | { status: string; updatedAt?: Date; fields?: Row }
        >;
        /** #3107: the until-paid lookups (months with an open or a waiting row). */
        openCohorts?: string[];
        awaitingPaymentCohorts?: string[];
        awaitingPaymentCohortsError?: Error;
        pages?: Record<string, Page[]>;
        failingCohorts?: string[];
        /** Page numbers, per month, whose partner read rejects (#4157 part-way failure). */
        failingPages?: Record<string, number[]>;
        failingRows?: number[];
        onFetch?: () => void;
        /** #4157: the ops alert the floor tripwire dispatches through. */
        opsAlerts?: { dispatch: jest.Mock };
      } = {},
    ) {
      const involveService = {
        getConversionRange: jest.fn(
          async (
            payload: { page: number },
            range: { start_date: string; end_date: string },
          ) => {
            setup.onFetch?.();
            const cohort = range.start_date.slice(0, 7);
            if (setup.failingCohorts?.includes(cohort)) {
              throw new Error('Involve 503');
            }
            if (setup.failingPages?.[cohort]?.includes(payload.page)) {
              throw new Error('Involve 503');
            }
            const page = setup.pages?.[cohort]?.[payload.page - 1];
            return {
              data: { data: page?.rows ?? [], nextPage: page?.nextPage },
            };
          },
        ),
      };
      const conversionIngestService = {
        upsertFromAuthoritativePull: jest.fn(async (row: Row) => {
          if (setup.failingRows?.includes(Number(row.conversion_id))) {
            throw new Error('ingest failed');
          }
          return null;
        }),
      };
      const stored = setup.stored ?? {};
      const months = (list?: string[]) =>
        jest.fn().mockResolvedValue((list ?? []).map((_id) => ({ _id })));
      const conversionModel = {
        // The month lookups differ only in the statuses they match.
        aggregate: jest.fn(
          (pipeline: Array<{ $match?: Record<string, unknown> }>) => {
            const match = pipeline[0]?.$match ?? {};
            // #3107: the until-paid lookups, told apart by their filters.
            if ('partner_paid_at' in match) {
              return {
                exec: setup.awaitingPaymentCohortsError
                  ? jest
                      .fn()
                      .mockRejectedValue(setup.awaitingPaymentCohortsError)
                  : months(setup.awaitingPaymentCohorts),
              };
            }
            if ('$or' in match) {
              return { exec: months(setup.openCohorts) };
            }
            const status = match.conversion_status;
            const statuses =
              typeof status === 'string'
                ? [status]
                : ((status as { $in?: string[] })?.$in ?? []);
            if (statuses.includes('approved')) {
              return {
                exec: setup.confirmedCohortsError
                  ? jest.fn().mockRejectedValue(setup.confirmedCohortsError)
                  : months(setup.confirmedCohorts),
              };
            }
            if (statuses.includes('rejected')) {
              return { exec: months(setup.rejectedCohorts) };
            }
            return {
              exec: setup.pendingCohortsError
                ? jest.fn().mockRejectedValue(setup.pendingCohortsError)
                : months(setup.pendingCohorts),
            };
          },
        ),
        find: jest.fn(
          (filter: { conversion_id: { $in: Array<number | string> } }) => ({
            lean: () => ({
              exec: async () =>
                filter.conversion_id.$in
                  .map(Number)
                  .filter((id) => stored[id] !== undefined)
                  .map((id) => {
                    const entry = stored[id];
                    return typeof entry === 'string'
                      ? { conversion_id: id, conversion_status: entry }
                      : {
                          conversion_id: id,
                          conversion_status: entry.status,
                          updatedAt: entry.updatedAt,
                          ...(entry.fields ?? {}),
                        };
                  }),
            }),
          }),
        ),
      };
      const missionOrderModel = {
        aggregate: jest.fn(() => ({ exec: months(setup.claimCohorts) })),
      };
      const service = new JobService(
        involveService as never,
        conversionIngestService as never,
        {} as never,
        undefined,
        undefined,
        new MongoWithdrawCronjobAdapter(
          conversionModel as never,
          missionOrderModel as never,
        ),
        setup.opsAlerts as never,
      );
      const fetchedCohorts = () =>
        involveService.getConversionRange.mock.calls.map((call) =>
          call[1].start_date.slice(0, 7),
        );
      const ingestedIds = () =>
        conversionIngestService.upsertFromAuthoritativePull.mock.calls.map(
          (call) => call[0].conversion_id,
        );
      return {
        service,
        involveService,
        conversionIngestService,
        conversionModel,
        missionOrderModel,
        fetchedCohorts,
        ingestedIds,
      };
    }

    beforeEach(() => {
      delete process.env.INVOLVE_RECONCILIATION_ENABLED;
      // #3107: every test above the until-paid block pins today's run, with
      // the until-paid re-read braked; that block turns it back on.
      process.env.INVOLVE_REREAD_UNTIL_PAID_ENABLED = 'false';
      jest.useFakeTimers({
        now: NOW,
        doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'],
      });
    });

    afterEach(() => {
      jest.useRealTimers();
      delete process.env.INVOLVE_REREAD_UNTIL_PAID_ENABLED;
    });

    it('re-reads Pending months older than the 4-month window and moves their Pending rows forward', async () => {
      const h = harness({
        pendingCohorts: ['2026-01', '2026-05', '2026-08'],
        stored: { 101: 'pending' },
        pages: {
          '2026-01': [
            { rows: [{ conversion_id: 101, conversion_status: 'approved' }] },
          ],
        },
      });

      const result = await h.service.reconcileInvolveHistoricalCohorts({
        monthsBack: 4,
        includeAllPending: true,
      });

      expect(result.selectedCohorts).toEqual(['2026-01', '2026-05', ...RECENT]);
      expect(h.fetchedCohorts().sort()).toEqual([
        '2026-01',
        '2026-05',
        ...RECENT,
      ]);
      expect(h.involveService.getConversionRange).toHaveBeenCalledWith(
        { page: 1, limit: 100 },
        { start_date: '2026-01-01', end_date: '2026-01-31' },
        undefined,
      );
      expect(h.involveService.getConversionRange).toHaveBeenCalledWith(
        { page: 1, limit: 100 },
        { start_date: '2026-05-01', end_date: '2026-05-31' },
        undefined,
      );
      expect(
        h.conversionIngestService.upsertFromAuthoritativePull,
      ).toHaveBeenCalledWith(
        { conversion_id: 101, conversion_status: 'approved' },
        'involve',
      );
    });

    it('in a month older than the window, passes on only rows still open or never stored', async () => {
      const h = harness({
        pendingCohorts: ['2026-03'],
        stored: {
          201: 'pending',
          202: 'approved',
          203: 'rejected',
          205: 'quarantined',
        },
        pages: {
          '2026-03': [
            {
              rows: [
                { conversion_id: 201, conversion_status: 'approved' },
                { conversion_id: 202, conversion_status: 'rejected' },
                { conversion_id: 203, conversion_status: 'approved' },
                { conversion_id: 204, conversion_status: 'approved' },
                { conversion_id: 205, conversion_status: 'pending' },
              ],
            },
          ],
        },
      });

      const result = await h.service.reconcileInvolveHistoricalCohorts({
        monthsBack: 4,
        includeAllPending: true,
      });

      // Confirmed/Rejected older than 4 months are not re-read (agreed rule).
      expect(h.ingestedIds()).toEqual([201, 204, 205]);
      expect(result.cohorts.find((c) => c.cohort === '2026-03')).toMatchObject({
        ingested: 3,
        skippedFinal: 2,
      });
    });

    it('before the floor month, moves stored rows forward but imports no row it never stored (#4157)', async () => {
      const h = harness({
        pendingCohorts: ['2025-10', '2026-01'],
        stored: { 301: 'pending', 303: 'quarantined' },
        pages: {
          '2025-10': [
            {
              rows: [
                { conversion_id: 301, conversion_status: 'approved' },
                { conversion_id: 302, conversion_status: 'pending' },
                { conversion_id: 303, conversion_status: 'pending' },
              ],
            },
          ],
          '2026-01': [
            { rows: [{ conversion_id: 304, conversion_status: 'pending' }] },
          ],
        },
      });

      const result = await h.service.reconcileInvolveHistoricalCohorts({
        monthsBack: 4,
        includeAllPending: true,
      });

      // 302 is legacy history: never stored, in a month before 2026-01.
      expect(h.ingestedIds()).toEqual([301, 303, 304]);
      expect(result.cohorts.find((c) => c.cohort === '2025-10')).toMatchObject({
        ingested: 2,
        skippedNeverStoredBeforeFloor: 1,
      });
      expect(result.cohorts.find((c) => c.cohort === '2026-01')).toMatchObject({
        ingested: 1,
        skippedNeverStoredBeforeFloor: 0,
      });
    });

    it('floors a never-stored row in a recent-window month before 2026-01 too (#4157)', async () => {
      const h = harness({
        stored: { 311: 'pending' },
        pages: {
          '2025-11': [
            {
              rows: [
                { conversion_id: 311, conversion_status: 'approved' },
                { conversion_id: 312, conversion_status: 'approved' },
              ],
            },
          ],
        },
      });

      // A 12-month window reaches 2025-11, and those months count as inside it.
      const result = await h.service.reconcileInvolveHistoricalCohorts(12);

      expect(h.ingestedIds()).toEqual([311]);
      expect(result.cohorts.find((c) => c.cohort === '2025-11')).toMatchObject({
        ingested: 1,
        skippedNeverStoredBeforeFloor: 1,
      });
    });

    it('finds a held row whose partner id arrives as text, so the floor never skips it (#4157)', async () => {
      const h = harness({
        pendingCohorts: ['2025-10'],
        stored: { 341: 'pending' },
        pages: {
          '2025-10': [
            {
              rows: [{ conversion_id: ' 341', conversion_status: 'approved' }],
            },
          ],
        },
      });

      const result = await h.service.reconcileInvolveHistoricalCohorts({
        monthsBack: 4,
        includeAllPending: true,
      });

      expect(h.ingestedIds()).toEqual([' 341']);
      expect(result.cohorts.find((c) => c.cohort === '2025-10')).toMatchObject({
        ingested: 1,
        skippedNeverStoredBeforeFloor: 0,
      });
    });

    it('never matches a blank partner id to a stored row, even one with id 0 (#4157)', async () => {
      const h = harness({
        pendingCohorts: ['2025-10'],
        stored: { 0: 'pending' },
        pages: {
          '2025-10': [
            {
              rows: [
                { conversion_id: '', conversion_status: 'approved' },
                { conversion_id: null, conversion_status: 'approved' },
              ],
            },
          ],
        },
      });

      const result = await h.service.reconcileInvolveHistoricalCohorts({
        monthsBack: 4,
        includeAllPending: true,
      });

      // Number('') and Number(null) are 0; a blank id must not borrow row 0.
      expect(h.ingestedIds()).toEqual([]);
      expect(result.cohorts.find((c) => c.cohort === '2025-10')).toMatchObject({
        ingested: 0,
        skippedNeverStoredBeforeFloor: 2,
      });
    });

    it('without the Conversion model, never floors a row it could not look up (#4157)', async () => {
      const row = { conversion_id: 331, conversion_status: 'pending' };
      const involveService = {
        getConversionRange: jest.fn(
          async (
            payload: { page: number },
            range: { start_date: string; end_date: string },
          ) => ({
            data: {
              data:
                range.start_date.startsWith('2025-11') && payload.page === 1
                  ? [row]
                  : [],
              nextPage: false,
            },
          }),
        ),
      };
      const conversionIngestService = {
        upsertFromAuthoritativePull: jest.fn().mockResolvedValue(undefined),
      };
      const service = new JobService(
        involveService as never,
        conversionIngestService as never,
        {} as never,
      );

      await service.reconcileInvolveHistoricalCohorts(12);

      expect(
        conversionIngestService.upsertFromAuthoritativePull,
      ).toHaveBeenCalledWith(row, 'involve');
    });

    it('warns when a never-stored row it skips carries a member tag, and logs that no ops alert is wired (#4157 tripwire)', async () => {
      const warn = jest
        .spyOn(Logger.prototype, 'warn')
        .mockImplementation(() => undefined);
      const error = jest
        .spyOn(Logger.prototype, 'error')
        .mockImplementation(() => undefined);
      try {
        const h = harness({
          pendingCohorts: ['2025-10'],
          pages: {
            '2025-10': [
              {
                rows: [
                  {
                    conversion_id: 321,
                    conversion_status: 'pending',
                    aff_sub1: 'abc.00000000000',
                  },
                  {
                    conversion_id: 322,
                    conversion_status: 'pending',
                    aff_sub1: 'user_id:aaaaaaaaaaaaaaaaaaaa4157',
                  },
                ],
              },
            ],
          },
        });

        // No opsAlerts is wired in this run: the month still finishes, and the
        // missing email is logged instead of dropped silently.
        const result = await h.service.reconcileInvolveHistoricalCohorts({
          monthsBack: 4,
          includeAllPending: true,
        });

        expect(h.ingestedIds()).toEqual([]);
        expect(
          warn.mock.calls
            .map(([message]) => String(message))
            .filter((message) =>
              message.startsWith(
                'involve_reconciliation_floor_skipped_member_tag',
              ),
            ),
        ).toEqual([
          'involve_reconciliation_floor_skipped_member_tag cohort=2025-10 conversion_id=322',
        ]);
        expect(result.cohorts.map((c) => c.cohort)).toContain('2025-10');
        expect(result.failedCohorts).toEqual([]);
        expect(error.mock.calls.map(([message]) => String(message))).toContain(
          'involve_reconciliation_floor_alert_failed cohort=2025-10 status=not_wired',
        );
      } finally {
        warn.mockRestore();
        error.mockRestore();
      }
    });

    it('emails ops once for a month whose never-stored rows name a member (#4157 tripwire)', async () => {
      const dispatch = jest.fn().mockResolvedValue({ status: 'sent' });
      const h = harness({
        pendingCohorts: ['2025-10'],
        opsAlerts: { dispatch },
        pages: {
          '2025-10': [
            {
              rows: [
                {
                  conversion_id: 321,
                  conversion_status: 'pending',
                  aff_sub1: 'user_id:aaaaaaaaaaaaaaaaaaaa4157',
                },
                {
                  conversion_id: 322,
                  conversion_status: 'pending',
                  aff_sub1: 'user_id:bbbbbbbbbbbbbbbbbbbb4157',
                },
              ],
            },
          ],
        },
      });

      await h.service.reconcileInvolveHistoricalCohorts({
        monthsBack: 4,
        includeAllPending: true,
      });

      // NOW is 20 Oct 20:30Z, which is 21 Oct in Bangkok: the key uses the
      // Bangkok day, not the UTC day.
      expect(dispatch).toHaveBeenCalledTimes(1);
      expect(dispatch).toHaveBeenCalledWith({
        event: 'ops.conversion.floor_skipped_member_tag',
        occurrenceId: 'floor_skipped_member_tag:2026-10-21:2025-10',
        vars: {
          cohort: '2025-10',
          count: '2',
          items: '321, 322',
          occurredAt: '2026-10-20T20:30:00.000Z',
        },
        batchSize: 2,
      });
    });

    it('does not email ops for an untagged never-stored row before the floor (#4157 tripwire)', async () => {
      const dispatch = jest.fn().mockResolvedValue({ status: 'sent' });
      const h = harness({
        pendingCohorts: ['2025-10'],
        opsAlerts: { dispatch },
        pages: {
          '2025-10': [
            {
              rows: [
                {
                  conversion_id: 321,
                  conversion_status: 'pending',
                  aff_sub1: 'abc.00000000000',
                },
              ],
            },
          ],
        },
      });

      const result = await h.service.reconcileInvolveHistoricalCohorts({
        monthsBack: 4,
        includeAllPending: true,
      });

      expect(result.cohorts.find((c) => c.cohort === '2025-10')).toMatchObject({
        skippedNeverStoredBeforeFloor: 1,
      });
      expect(dispatch).not.toHaveBeenCalled();
    });

    // dispatch() never throws: a send that did not go out comes back as a
    // status, so these cases resolve rather than reject.
    it.each(['failed', 'skipped_not_configured'])(
      'logs an ops alert that did not go out (%s) and still finishes the month (#4157 tripwire)',
      async (status) => {
        const error = jest
          .spyOn(Logger.prototype, 'error')
          .mockImplementation(() => undefined);
        try {
          const dispatch = jest.fn().mockResolvedValue({ status });
          const h = harness({
            pendingCohorts: ['2025-10'],
            stored: { 501: 'pending' },
            opsAlerts: { dispatch },
            pages: {
              '2025-10': [
                {
                  rows: [
                    { conversion_id: 501, conversion_status: 'approved' },
                    {
                      conversion_id: 502,
                      conversion_status: 'pending',
                      aff_sub1: 'user_id:aaaaaaaaaaaaaaaaaaaa4157',
                    },
                  ],
                },
              ],
            },
          });

          const result = await h.service.reconcileInvolveHistoricalCohorts({
            monthsBack: 4,
            includeAllPending: true,
          });

          expect(dispatch).toHaveBeenCalledTimes(1);
          expect(h.ingestedIds()).toEqual([501]);
          expect(
            result.cohorts.find((c) => c.cohort === '2025-10'),
          ).toMatchObject({ ingested: 1, skippedNeverStoredBeforeFloor: 1 });
          expect(
            error.mock.calls.map(([message]) => String(message)),
          ).toContain(
            `involve_reconciliation_floor_alert_failed cohort=2025-10 status=${status}`,
          );
        } finally {
          error.mockRestore();
        }
      },
    );

    it('logs no failure when an earlier run today already emailed the month (#4157 tripwire)', async () => {
      const error = jest
        .spyOn(Logger.prototype, 'error')
        .mockImplementation(() => undefined);
      try {
        const dispatch = jest
          .fn()
          .mockResolvedValue({ status: 'skipped_duplicate' });
        const h = harness({
          pendingCohorts: ['2025-10'],
          stored: { 501: 'pending' },
          opsAlerts: { dispatch },
          pages: {
            '2025-10': [
              {
                rows: [
                  { conversion_id: 501, conversion_status: 'approved' },
                  {
                    conversion_id: 502,
                    conversion_status: 'pending',
                    aff_sub1: 'user_id:aaaaaaaaaaaaaaaaaaaa4157',
                  },
                ],
              },
            ],
          },
        });

        const result = await h.service.reconcileInvolveHistoricalCohorts({
          monthsBack: 4,
          includeAllPending: true,
        });

        expect(dispatch).toHaveBeenCalledTimes(1);
        expect(h.ingestedIds()).toEqual([501]);
        expect(
          result.cohorts.find((c) => c.cohort === '2025-10'),
        ).toMatchObject({ ingested: 1, skippedNeverStoredBeforeFloor: 1 });
        expect(
          error.mock.calls
            .map(([message]) => String(message))
            .filter((message) => message.includes('floor_alert_failed')),
        ).toEqual([]);
      } finally {
        error.mockRestore();
      }
    });

    it('sends one ops email for a month across its pages, and none for a row the floor does not skip (#4157 tripwire)', async () => {
      const dispatch = jest.fn().mockResolvedValue({ status: 'sent' });
      const h = harness({
        pendingCohorts: ['2025-10'],
        stored: { 603: 'pending' },
        opsAlerts: { dispatch },
        pages: {
          '2025-10': [
            {
              nextPage: true,
              rows: [
                {
                  conversion_id: 601,
                  conversion_status: 'pending',
                  aff_sub1: 'user_id:aaaaaaaaaaaaaaaaaaaa0601',
                },
                { conversion_id: 602, conversion_status: 'pending' },
                {
                  conversion_id: 603,
                  conversion_status: 'approved',
                  aff_sub1: 'user_id:aaaaaaaaaaaaaaaaaaaa0603',
                },
              ],
            },
            {
              rows: [
                {
                  conversion_id: 604,
                  conversion_status: 'pending',
                  aff_sub1: 'user_id:aaaaaaaaaaaaaaaaaaaa0604',
                },
              ],
            },
          ],
          '2026-08': [
            {
              rows: [
                {
                  conversion_id: 605,
                  conversion_status: 'approved',
                  aff_sub1: 'user_id:aaaaaaaaaaaaaaaaaaaa0605',
                },
              ],
            },
          ],
        },
      });

      const result = await h.service.reconcileInvolveHistoricalCohorts({
        monthsBack: 4,
        includeAllPending: true,
      });

      // 605 is in 2026-08, after the floor, so it is imported and not counted.
      expect(h.ingestedIds().sort()).toEqual([603, 605]);
      expect(result.cohorts.find((c) => c.cohort === '2025-10')).toMatchObject({
        ingested: 1,
        skippedNeverStoredBeforeFloor: 3,
      });
      expect(dispatch).toHaveBeenCalledTimes(1);
      expect(dispatch).toHaveBeenCalledWith({
        event: 'ops.conversion.floor_skipped_member_tag',
        occurrenceId: 'floor_skipped_member_tag:2026-10-21:2025-10',
        vars: {
          cohort: '2025-10',
          count: '2',
          items: '601, 604',
          occurredAt: '2026-10-20T20:30:00.000Z',
        },
        batchSize: 2,
      });
      expect(dispatch.mock.calls[0][0].vars).not.toHaveProperty(
        'overflowCount',
      );
    });

    it('lists the first 20 member-tagged rows and counts the rest, in one email (#4157 tripwire)', async () => {
      const dispatch = jest.fn().mockResolvedValue({ status: 'sent' });
      const rows = Array.from({ length: 21 }, (_, i) => ({
        conversion_id: 701 + i,
        conversion_status: 'pending',
        aff_sub1: `user_id:${String(701 + i).padStart(24, '0')}`,
      }));
      const h = harness({
        pendingCohorts: ['2025-10'],
        opsAlerts: { dispatch },
        pages: { '2025-10': [{ rows }] },
      });

      await h.service.reconcileInvolveHistoricalCohorts({
        monthsBack: 4,
        includeAllPending: true,
      });

      expect(dispatch).toHaveBeenCalledTimes(1);
      expect(dispatch).toHaveBeenCalledWith({
        event: 'ops.conversion.floor_skipped_member_tag',
        occurrenceId: 'floor_skipped_member_tag:2026-10-21:2025-10',
        vars: {
          cohort: '2025-10',
          count: '21',
          items: Array.from({ length: 20 }, (_, i) => String(701 + i)).join(
            ', ',
          ),
          overflowCount: '1',
          occurredAt: '2026-10-20T20:30:00.000Z',
        },
        batchSize: 21,
      });
    });

    it('still emails ops for the rows read before a month fails part-way, and reports the month failed (#4157 tripwire)', async () => {
      const error = jest
        .spyOn(Logger.prototype, 'error')
        .mockImplementation(() => undefined);
      try {
        const dispatch = jest.fn().mockResolvedValue({ status: 'sent' });
        const h = harness({
          pendingCohorts: ['2025-10'],
          opsAlerts: { dispatch },
          failingPages: { '2025-10': [2] },
          pages: {
            '2025-10': [
              {
                nextPage: true,
                rows: [
                  {
                    conversion_id: 801,
                    conversion_status: 'pending',
                    aff_sub1: 'user_id:aaaaaaaaaaaaaaaaaaaa0801',
                  },
                ],
              },
            ],
          },
        });

        const result = await h.service.reconcileInvolveHistoricalCohorts({
          monthsBack: 4,
          includeAllPending: true,
        });

        // Same as any other month whose partner read fails: recorded, not thrown,
        // with the partner's own error, not one the alert put in its place.
        expect(result.failedCohorts).toEqual(['2025-10']);
        expect(result.cohorts.map((c) => c.cohort)).not.toContain('2025-10');
        expect(error.mock.calls.map(([message]) => String(message))).toContain(
          'Failed to reconcile cohort 2025-10: Involve 503',
        );
        expect(dispatch).toHaveBeenCalledTimes(1);
        expect(dispatch).toHaveBeenCalledWith({
          event: 'ops.conversion.floor_skipped_member_tag',
          occurrenceId: 'floor_skipped_member_tag:2026-10-21:2025-10',
          vars: {
            cohort: '2025-10',
            count: '1',
            items: '801',
            partial: 'yes',
            occurredAt: '2026-10-20T20:30:00.000Z',
          },
          batchSize: 1,
        });
      } finally {
        error.mockRestore();
      }
    });

    it('says the list may be partial when the month stops at the page cap (#4157 tripwire)', async () => {
      const dispatch = jest.fn().mockResolvedValue({ status: 'sent' });
      const h = harness({
        pendingCohorts: ['2025-10'],
        opsAlerts: { dispatch },
        pages: {
          '2025-10': Array.from({ length: 3 }, (_, i) => ({
            nextPage: true,
            rows: [
              {
                conversion_id: 811 + i,
                conversion_status: 'pending',
                aff_sub1: `user_id:${String(811 + i).padStart(24, '0')}`,
              },
            ],
          })),
        },
      });

      const result = await h.service.reconcileInvolveHistoricalCohorts({
        monthsBack: 4,
        includeAllPending: true,
        maxPagesPerCohort: 2,
      });

      expect(result.cohorts).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ cohort: '2025-10', truncated: 'page_cap' }),
        ]),
      );
      expect(dispatch).toHaveBeenCalledTimes(1);
      expect(dispatch.mock.calls[0][0].vars).toMatchObject({
        count: '2',
        items: '811, 812',
        partial: 'yes',
      });
    });

    it('lists exactly 20 member-tagged rows with no overflow count (#4157 tripwire)', async () => {
      const dispatch = jest.fn().mockResolvedValue({ status: 'sent' });
      const rows = Array.from({ length: 20 }, (_, i) => ({
        conversion_id: 721 + i,
        conversion_status: 'pending',
        aff_sub1: `user_id:${String(721 + i).padStart(24, '0')}`,
      }));
      const h = harness({
        pendingCohorts: ['2025-10'],
        opsAlerts: { dispatch },
        pages: { '2025-10': [{ rows }] },
      });

      await h.service.reconcileInvolveHistoricalCohorts({
        monthsBack: 4,
        includeAllPending: true,
      });

      expect(dispatch).toHaveBeenCalledTimes(1);
      const vars = dispatch.mock.calls[0][0].vars;
      expect(vars.count).toBe('20');
      expect(vars.items.split(', ')).toHaveLength(20);
      expect(vars).not.toHaveProperty('overflowCount');
      expect(vars).not.toHaveProperty('partial');
    });

    it('lists a tagged row with a blank or missing id as "(no id)", so Rows and the list agree (#4157 tripwire)', async () => {
      const dispatch = jest.fn().mockResolvedValue({ status: 'sent' });
      const h = harness({
        pendingCohorts: ['2025-10'],
        opsAlerts: { dispatch },
        pages: {
          '2025-10': [
            {
              rows: [
                {
                  conversion_id: '',
                  conversion_status: 'pending',
                  aff_sub1: 'user_id:aaaaaaaaaaaaaaaaaaaa0901',
                },
                {
                  conversion_id: null,
                  conversion_status: 'pending',
                  aff_sub1: 'user_id:aaaaaaaaaaaaaaaaaaaa0902',
                },
                {
                  conversion_id: '   ',
                  conversion_status: 'pending',
                  aff_sub1: 'user_id:aaaaaaaaaaaaaaaaaaaa0903',
                },
              ],
            },
          ],
        },
      });

      await h.service.reconcileInvolveHistoricalCohorts({
        monthsBack: 4,
        includeAllPending: true,
      });

      expect(dispatch).toHaveBeenCalledTimes(1);
      expect(dispatch.mock.calls[0][0].vars).toMatchObject({
        count: '3',
        items: '(no id), (no id), (no id)',
      });
    });

    it('says the list may be partial when the month stops on the time budget (#4157 tripwire)', async () => {
      const dispatch = jest.fn().mockResolvedValue({ status: 'sent' });
      const h = harness({
        pendingCohorts: ['2025-10'],
        opsAlerts: { dispatch },
        pages: {
          '2025-10': Array.from({ length: 3 }, (_, i) => ({
            nextPage: true,
            rows: [
              {
                conversion_id: 831 + i,
                conversion_status: 'pending',
                aff_sub1: `user_id:${String(831 + i).padStart(24, '0')}`,
              },
            ],
          })),
        },
        // Each partner page takes 600 ms of wall clock.
        onFetch: () => jest.setSystemTime(Date.now() + 600),
      });

      const result = await h.service.reconcileInvolveHistoricalCohorts({
        monthsBack: 4,
        includeAllPending: true,
        olderCohortsBudgetMs: 1_000,
      });

      // Page 1 at 0 ms and page 2 at 600 ms; page 3 is past the 1 s budget.
      expect(result.cohorts.find((c) => c.cohort === '2025-10')).toMatchObject({
        truncated: 'budget',
      });
      expect(dispatch).toHaveBeenCalledTimes(1);
      expect(dispatch.mock.calls[0][0].vars).toMatchObject({
        count: '2',
        items: '831, 832',
        partial: 'yes',
      });
    });

    // A Nest preview boot (the route inventory) checks every required
    // constructor dependency, so a module that provides JobService without
    // OpsAlertModule fails CI. @Optional() would hide that again.
    it('requires OpsAlertService in Nest, so a missing OpsAlertModule fails the boot (#4157 tripwire)', () => {
      const types: unknown[] =
        Reflect.getMetadata(PARAMTYPES_METADATA, JobService) ?? [];
      const index = types.indexOf(OpsAlertService);
      expect(index).toBeGreaterThanOrEqual(0);
      const optional: number[] =
        Reflect.getMetadata(OPTIONAL_DEPS_METADATA, JobService) ?? [];
      expect(optional).not.toContain(index);
    });

    it('waits for the ops email before the re-read returns (#4157 tripwire)', async () => {
      let release: (value: { status: string }) => void = () => undefined;
      const dispatch = jest.fn(
        () =>
          new Promise<{ status: string }>((resolve) => {
            release = resolve;
          }),
      );
      const h = harness({
        pendingCohorts: ['2025-10'],
        opsAlerts: { dispatch },
        pages: {
          '2025-10': [
            {
              rows: [
                {
                  conversion_id: 821,
                  conversion_status: 'pending',
                  aff_sub1: 'user_id:aaaaaaaaaaaaaaaaaaaa0821',
                },
              ],
            },
          ],
        },
      });

      let settled = false;
      const run = h.service
        .reconcileInvolveHistoricalCohorts({
          monthsBack: 4,
          includeAllPending: true,
        })
        .then((result) => {
          settled = true;
          return result;
        });
      for (let i = 0; i < 200 && dispatch.mock.calls.length === 0; i += 1) {
        await Promise.resolve();
      }
      for (let i = 0; i < 50; i += 1) await Promise.resolve();

      expect(dispatch).toHaveBeenCalledTimes(1);
      expect(settled).toBe(false);
      release({ status: 'sent' });
      await run;
      expect(settled).toBe(true);
    });

    it('a re-read never moves a final status back to an open one', async () => {
      const h = harness({
        stored: {
          301: 'approved',
          302: 'rejected',
          303: 'pending',
          304: 'approved',
          305: 'Paid',
        },
        pages: {
          '2026-10': [
            {
              rows: [
                { conversion_id: 301, conversion_status: 'pending' },
                { conversion_id: 302 },
                { conversion_id: 303, conversion_status: 'pending' },
                // Between final statuses the partner still decides.
                { conversion_id: 304, conversion_status: 'rejected' },
                { conversion_id: 305, conversion_status: 'paid' },
              ],
            },
          ],
        },
      });

      const result = await h.service.reconcileInvolveHistoricalCohorts(1);

      expect(h.ingestedIds()).toEqual([303, 304, 305]);
      expect(result.cohorts).toEqual([
        expect.objectContaining({
          cohort: '2026-10',
          ingested: 3,
          skippedBackwards: 2,
        }),
      ]);
    });

    it('a partner error on one month, or a failed row, does not abort the rest of the run', async () => {
      const h = harness({
        pendingCohorts: ['2026-01', '2026-02'],
        stored: { 401: 'pending' },
        failingCohorts: ['2026-01', '2026-08'],
        failingRows: [402],
        pages: {
          '2026-02': [{ rows: [{ conversion_id: 401 }] }],
          '2026-09': [
            {
              rows: [
                { conversion_id: 402, conversion_status: 'approved' },
                { conversion_id: 403, conversion_status: 'approved' },
              ],
            },
          ],
        },
      });

      const result = await h.service.reconcileInvolveHistoricalCohorts({
        monthsBack: 4,
        includeAllPending: true,
      });

      expect(result.failedCohorts).toEqual(['2026-01', '2026-08']);
      expect(h.ingestedIds().sort()).toEqual([401, 402, 403]);
      expect(result.cohorts.find((c) => c.cohort === '2026-09')).toMatchObject({
        ingested: 1,
        failedRows: 1,
      });
      expect(h.fetchedCohorts().sort()).toEqual([
        '2026-01',
        '2026-02',
        ...RECENT,
      ]);
    });

    it('still re-reads the recent window when the Pending-month lookup fails', async () => {
      const h = harness({ pendingCohortsError: new Error('mongo down') });

      const result = await h.service.reconcileInvolveHistoricalCohorts({
        monthsBack: 4,
        includeAllPending: true,
      });

      expect(h.fetchedCohorts()).toEqual(RECENT);
      expect(result.selectedCohorts).toEqual(RECENT);
    });

    describe('until-paid re-read (#3107)', () => {
      beforeEach(() => {
        delete process.env.INVOLVE_REREAD_UNTIL_PAID_ENABLED;
      });

      const APPROVED = new Date('2026-07-15T00:00:00.000Z');
      const waiting = (purchased: string) => ({
        status: 'approved',
        updatedAt: APPROVED,
        fields: {
          source: 'involve',
          datetime_conversion: new Date(purchased),
          partner_approved_at: APPROVED,
        },
      });
      const nightly = { monthsBack: 4, includeAllPending: true };

      it("re-reads an older month that holds only an approved order still waiting for Involve's payment, and passes that order on", async () => {
        const h = harness({
          awaitingPaymentCohorts: ['2026-05'],
          stored: { 501: waiting('2026-05-20T00:00:00.000Z') },
          pages: {
            '2026-05': [
              { rows: [{ conversion_id: 501, conversion_status: 'paid' }] },
            ],
          },
        });

        const result =
          await h.service.reconcileInvolveHistoricalCohorts(nightly);

        expect(result.selectedCohorts).toEqual(['2026-05', ...RECENT]);
        expect(h.ingestedIds()).toEqual([501]);
        expect(
          result.cohorts.find((c) => c.cohort === '2026-05'),
        ).toMatchObject({ ingested: 1, skippedFinal: 0 });
      });

      it('leaves a paid, and an unstamped pre-October, approved order in an older month alone', async () => {
        const h = harness({
          pendingCohorts: ['2026-05'],
          stored: {
            601: {
              status: 'approved',
              fields: {
                source: 'involve',
                datetime_conversion: new Date('2026-05-03T00:00:00.000Z'),
                partner_approved_at: APPROVED,
                partner_paid_at: APPROVED,
              },
            },
            602: {
              status: 'approved',
              fields: {
                source: 'involve',
                datetime_conversion: new Date('2026-05-10T00:00:00.000Z'),
              },
            },
            603: 'pending',
          },
          pages: {
            '2026-05': [
              {
                rows: [
                  { conversion_id: 601, conversion_status: 'paid' },
                  { conversion_id: 602, conversion_status: 'paid' },
                  { conversion_id: 603, conversion_status: 'approved' },
                ],
              },
            ],
          },
        });

        const result =
          await h.service.reconcileInvolveHistoricalCohorts(nightly);

        expect(h.ingestedIds()).toEqual([603]);
        expect(
          result.cohorts.find((c) => c.cohort === '2026-05'),
        ).toMatchObject({ ingested: 1, skippedFinal: 2 });
      });

      it('never moves a waiting approved order back to pending', async () => {
        const h = harness({
          awaitingPaymentCohorts: ['2026-05'],
          stored: { 501: waiting('2026-05-20T00:00:00.000Z') },
          pages: {
            '2026-05': [
              { rows: [{ conversion_id: 501, conversion_status: 'pending' }] },
            ],
          },
        });

        const result =
          await h.service.reconcileInvolveHistoricalCohorts(nightly);

        expect(h.ingestedIds()).toEqual([]);
        expect(
          result.cohorts.find((c) => c.cohort === '2026-05'),
        ).toMatchObject({ ingested: 0, skippedBackwards: 1, skippedFinal: 0 });
      });

      it('reads an older month whose only open orders are processing or a hold the pull releases', async () => {
        const h = harness({
          openCohorts: ['2026-03'],
          stored: { 701: 'processing', 702: 'quarantined' },
          pages: {
            '2026-03': [
              {
                rows: [
                  { conversion_id: 701, conversion_status: 'approved' },
                  { conversion_id: 702, conversion_status: 'approved' },
                ],
              },
            ],
          },
        });

        const result =
          await h.service.reconcileInvolveHistoricalCohorts(nightly);

        expect(result.selectedCohorts).toEqual(['2026-03', ...RECENT]);
        expect(h.ingestedIds()).toEqual([701, 702]);
      });

      it("with INVOLVE_REREAD_UNTIL_PAID_ENABLED=false the run is today's", async () => {
        process.env.INVOLVE_REREAD_UNTIL_PAID_ENABLED = 'false';
        const h = harness({
          awaitingPaymentCohorts: ['2026-05'],
          openCohorts: ['2026-03'],
          stored: { 501: waiting('2026-05-20T00:00:00.000Z') },
          pages: {
            '2026-05': [
              { rows: [{ conversion_id: 501, conversion_status: 'paid' }] },
            ],
          },
        });

        const result =
          await h.service.reconcileInvolveHistoricalCohorts(nightly);

        expect(result.selectedCohorts).toEqual(RECENT);
        expect(h.ingestedIds()).toEqual([]);
        const keys = h.conversionModel.aggregate.mock.calls.flatMap((call) =>
          Object.keys(call[0][0]?.$match ?? {}),
        );
        expect(keys).not.toContain('partner_paid_at');
        expect(keys).not.toContain('$or');
      });

      it('an explicit month list never runs the until-paid lookups or re-reads waiting orders', async () => {
        const h = harness({
          stored: { 501: waiting('2026-05-20T00:00:00.000Z') },
          pages: {
            '2026-05': [
              { rows: [{ conversion_id: 501, conversion_status: 'paid' }] },
            ],
          },
        });

        const result = await h.service.reconcileInvolveHistoricalCohorts({
          cohorts: ['2026-05'],
          includeAllPending: true,
        });

        expect(h.ingestedIds()).toEqual([]);
        expect(
          result.cohorts.find((c) => c.cohort === '2026-05'),
        ).toMatchObject({ skippedFinal: 1 });
        expect(h.conversionModel.aggregate).not.toHaveBeenCalled();
      });

      it('the until-paid months share the older-month limit and its rotation', async () => {
        const older = [
          '2025-11',
          '2025-12',
          '2026-01',
          '2026-02',
          '2026-03',
          '2026-04',
          '2026-05',
          '2026-06',
        ];
        const h = harness({ awaitingPaymentCohorts: older });

        const result =
          await h.service.reconcileInvolveHistoricalCohorts(nightly);

        expect(result.deferredCohorts).toHaveLength(2);
        expect(result.selectedCohorts).toHaveLength(10);
        expect(
          [
            ...(result.selectedCohorts ?? []),
            ...(result.deferredCohorts ?? []),
          ].sort(),
        ).toEqual([...older, ...RECENT].sort());
      });

      it('a failed awaiting-payment lookup is a failed discovery, and the rest of the run goes on', async () => {
        const h = harness({
          pendingCohorts: ['2026-05'],
          awaitingPaymentCohortsError: new Error('mongo down'),
        });

        const result =
          await h.service.reconcileInvolveHistoricalCohorts(nightly);

        expect(result.discoveryFailed).toBe(true);
        expect(result.selectedCohorts).toEqual(['2026-05', ...RECENT]);
      });

      it('asks the database with the shared until-paid filters', async () => {
        const h = harness({});

        await h.service.reconcileInvolveHistoricalCohorts(nightly);

        const matches = h.conversionModel.aggregate.mock.calls.map(
          (call) => call[0][0]?.$match,
        );
        expect(matches).toContainEqual(awaitingPartnerPaymentMongoMatch(NOW));
        expect(matches).toContainEqual(openNotPendingConversionMongoMatch());
      });

      it('with the status rule on, the status months and the until-paid months are read together', async () => {
        const h = harness({
          confirmedCohorts: ['2026-04'],
          awaitingPaymentCohorts: ['2026-02'],
          openCohorts: ['2026-01'],
        });

        const result = await h.service.reconcileInvolveHistoricalCohorts({
          ...nightly,
          includeByStatus: true,
        });

        expect(result.selectedCohorts).toEqual([
          '2026-01',
          '2026-02',
          '2026-04',
          ...RECENT,
        ]);
      });

      it("reads the paid and approval fields with each page's stored rows", async () => {
        const h = harness({
          awaitingPaymentCohorts: ['2026-05'],
          stored: { 501: waiting('2026-05-20T00:00:00.000Z') },
          pages: {
            '2026-05': [
              { rows: [{ conversion_id: 501, conversion_status: 'paid' }] },
            ],
          },
        });

        await h.service.reconcileInvolveHistoricalCohorts(nightly);

        expect(
          (h.conversionModel.find.mock.calls[0] as unknown[])[1],
        ).toMatchObject({
          conversion_id: 1,
          conversion_status: 1,
          updatedAt: 1,
          source: 1,
          datetime_conversion: 1,
          partner_approved_at: 1,
          partner_paid_at: 1,
          partner_status: 1,
          offer_name: 1,
          quest_synthetic_reward: 1,
        });
      });

      it("reads the take-back marker with each page's stored rows", async () => {
        const h = harness({
          awaitingPaymentCohorts: ['2026-05'],
          stored: { 501: waiting('2026-05-20T00:00:00.000Z') },
          pages: {
            '2026-05': [
              { rows: [{ conversion_id: 501, conversion_status: 'paid' }] },
            ],
          },
        });

        await h.service.reconcileInvolveHistoricalCohorts(nightly);

        expect(
          (h.conversionModel.find.mock.calls[0] as unknown[])[1],
        ).toMatchObject({ partner_reversal_open_at: 1 });
      });

      it('re-reads a taken-back order in an older month while its take-back is inside the 90-day window', async () => {
        const w = waiting('2026-05-20T00:00:00.000Z');
        const h = harness({
          awaitingPaymentCohorts: ['2026-05'],
          stored: {
            501: {
              ...w,
              fields: {
                ...w.fields,
                partner_reversal_open_at: new Date('2026-10-01T00:00:00.000Z'),
              },
            },
          },
          pages: {
            '2026-05': [
              {
                rows: [{ conversion_id: 501, conversion_status: 'approved' }],
              },
            ],
          },
        });

        await h.service.reconcileInvolveHistoricalCohorts(nightly);

        expect(h.ingestedIds()).toEqual([501]);
      });

      it('leaves a taken-back order alone in an older month once its take-back is older than 90 days', async () => {
        const w = waiting('2026-05-20T00:00:00.000Z');
        const h = harness({
          awaitingPaymentCohorts: ['2026-05'],
          stored: {
            501: {
              ...w,
              fields: {
                ...w.fields,
                partner_reversal_open_at: new Date('2026-07-22T20:29:59.999Z'),
              },
            },
          },
          pages: {
            '2026-05': [
              {
                rows: [{ conversion_id: 501, conversion_status: 'approved' }],
              },
            ],
          },
        });

        const result =
          await h.service.reconcileInvolveHistoricalCohorts(nightly);

        expect(h.ingestedIds()).toEqual([]);
        expect(
          result.cohorts.find((c) => c.cohort === '2026-05'),
        ).toMatchObject({ ingested: 0, skippedFinal: 1 });
      });

      const oldTakeBack = () => {
        const w = waiting('2026-05-20T00:00:00.000Z');
        return {
          ...w,
          fields: {
            ...w.fields,
            partner_reversal_open_at: new Date('2026-07-22T20:29:59.999Z'),
          },
        };
      };

      it('a Refresh from partner re-reads an open take-back older than 90 days and leaves a plain final sibling alone', async () => {
        const plain = waiting('2026-05-21T00:00:00.000Z');
        const h = harness({
          stored: {
            501: oldTakeBack(),
            502: plain,
            503: {
              ...plain,
              fields: {
                ...plain.fields,
                partner_reversal_open_at: '2026-07-22T20:29:59.999Z',
              },
            },
          },
          pages: {
            '2026-05': [
              {
                rows: [
                  { conversion_id: 501, conversion_status: 'approved' },
                  { conversion_id: 502, conversion_status: 'approved' },
                  { conversion_id: 503, conversion_status: 'approved' },
                ],
              },
            ],
          },
        });

        const result = await h.service.reconcileInvolveHistoricalCohorts({
          cohorts: ['2026-05'],
          reReadOpenTakeBack: true,
        });

        expect(h.ingestedIds()).toEqual([501]);
        expect(
          result.cohorts.find((c) => c.cohort === '2026-05'),
        ).toMatchObject({ ingested: 1, skippedFinal: 2 });
        expect(h.conversionModel.aggregate).not.toHaveBeenCalled();
      });

      it('an explicit month list without the refresh flag still leaves an old take-back alone', async () => {
        const h = harness({
          stored: { 501: oldTakeBack() },
          pages: {
            '2026-05': [
              {
                rows: [{ conversion_id: 501, conversion_status: 'approved' }],
              },
            ],
          },
        });

        const result = await h.service.reconcileInvolveHistoricalCohorts({
          cohorts: ['2026-05'],
        });

        expect(h.ingestedIds()).toEqual([]);
        expect(
          result.cohorts.find((c) => c.cohort === '2026-05'),
        ).toMatchObject({ ingested: 0, skippedFinal: 1 });
      });

      it('a Refresh re-read still skips a partner row that would move the taken-back order back to pending', async () => {
        const h = harness({
          stored: { 501: oldTakeBack() },
          pages: {
            '2026-05': [
              {
                rows: [{ conversion_id: 501, conversion_status: 'pending' }],
              },
            ],
          },
        });

        const result = await h.service.reconcileInvolveHistoricalCohorts({
          cohorts: ['2026-05'],
          reReadOpenTakeBack: true,
        });

        expect(h.ingestedIds()).toEqual([]);
        expect(
          result.cohorts.find((c) => c.cohort === '2026-05'),
        ).toMatchObject({ ingested: 0, skippedBackwards: 1, skippedFinal: 0 });
      });

      it("asks the month lookup for the take-back window at the run's instant", async () => {
        const h = harness({});

        await h.service.reconcileInvolveHistoricalCohorts(nightly);

        const waitingMatch = h.conversionModel.aggregate.mock.calls
          .map((call) => call[0][0]?.$match)
          .find((match) => match && 'partner_paid_at' in match);
        expect(waitingMatch?.partner_reversal_open_at).toEqual({
          $not: { $lt: new Date('2026-07-22T20:30:00.000Z') },
        });
      });

      it('does not re-read an older month for a Create Reward payout, which Involve never issued', async () => {
        const h = harness({
          pendingCohorts: ['2026-05'],
          stored: {
            801: {
              status: 'approved',
              updatedAt: APPROVED,
              fields: {
                source: 'involve',
                datetime_conversion: new Date('2026-10-20T00:00:00.000Z'),
                offer_name: 'reward_conversion_quest',
                quest_synthetic_reward: true,
              },
            },
          },
          pages: {
            '2026-05': [
              { rows: [{ conversion_id: 801, conversion_status: 'approved' }] },
            ],
          },
        });

        const result =
          await h.service.reconcileInvolveHistoricalCohorts(nightly);

        expect(h.ingestedIds()).toEqual([]);
        expect(
          result.cohorts.find((c) => c.cohort === '2026-05'),
        ).toMatchObject({ ingested: 0, skippedFinal: 1 });
      });

      it("with nothing waiting, the run selects and passes on what today's run does", async () => {
        const h = harness({
          pendingCohorts: ['2026-01', '2026-05'],
          stored: { 101: 'pending' },
          pages: {
            '2026-01': [
              { rows: [{ conversion_id: 101, conversion_status: 'approved' }] },
            ],
          },
        });

        const result =
          await h.service.reconcileInvolveHistoricalCohorts(nightly);

        expect(result.selectedCohorts).toEqual([
          '2026-01',
          '2026-05',
          ...RECENT,
        ]);
        expect(h.ingestedIds()).toEqual([101]);
      });
    });

    describe('status-based re-read (#3110)', () => {
      const DAY = 24 * 60 * 60 * 1000;
      const daysAgo = (days: number) => new Date(NOW.getTime() - days * DAY);

      it('adds older months with a recently changed Confirmed or Rejected row, or an open claim', async () => {
        const h = harness({
          pendingCohorts: ['2026-01'],
          confirmedCohorts: ['2026-02', '2026-08'],
          rejectedCohorts: ['2026-04'],
          claimCohorts: ['2026-03'],
        });

        const result = await h.service.reconcileInvolveHistoricalCohorts({
          monthsBack: 4,
          includeAllPending: true,
          includeByStatus: true,
        });

        expect(result.selectedCohorts).toEqual([
          '2026-01',
          '2026-02',
          '2026-03',
          '2026-04',
          ...RECENT,
        ]);
        expect(h.fetchedCohorts().sort()).toEqual(result.selectedCohorts);
        // Confirmed: changed in the last 30 days; Rejected: in the last 90.
        const matches = h.conversionModel.aggregate.mock.calls.map(
          ([pipeline]) => (pipeline as Array<{ $match: Row }>)[0].$match,
        );
        expect(matches).toEqual(
          expect.arrayContaining([
            expect.objectContaining({
              conversion_status: { $in: ['approved', 'paid'] },
              conversion_id: { $gt: 0 },
              updatedAt: { $gte: daysAgo(30) },
            }),
            expect.objectContaining({
              conversion_status: {
                $in: ['rejected', 'reversed', 'cancelled', 'declined'],
              },
              conversion_id: { $gt: 0 },
              updatedAt: { $gte: daysAgo(90) },
            }),
          ]),
        );
        expect(h.missionOrderModel.aggregate).toHaveBeenCalledTimes(1);
      });

      it('in such a month, re-reads a final row only while its window is open, and never backwards', async () => {
        const h = harness({
          confirmedCohorts: ['2026-02'],
          stored: {
            1001: { status: 'approved', updatedAt: daysAgo(5) },
            1002: { status: 'approved', updatedAt: daysAgo(60) },
            1003: { status: 'rejected', updatedAt: daysAgo(40) },
            1004: { status: 'approved', updatedAt: daysAgo(2) },
            1005: 'pending',
          },
          pages: {
            '2026-02': [
              {
                rows: [
                  // The partner reversed a sale it confirmed 5 days ago.
                  { conversion_id: 1001, conversion_status: 'rejected' },
                  // Confirmed 60 days ago: outside the 30-day window.
                  { conversion_id: 1002, conversion_status: 'rejected' },
                  // Rejected 40 days ago: inside the 90-day window.
                  { conversion_id: 1003, conversion_status: 'approved' },
                  // Final back to open is never passed on.
                  { conversion_id: 1004, conversion_status: 'pending' },
                  { conversion_id: 1005, conversion_status: 'approved' },
                  // A late record we have never stored.
                  { conversion_id: 1006, conversion_status: 'pending' },
                ],
              },
            ],
          },
        });

        const result = await h.service.reconcileInvolveHistoricalCohorts({
          monthsBack: 4,
          includeAllPending: true,
          includeByStatus: true,
        });

        expect(h.ingestedIds()).toEqual([1001, 1003, 1005, 1006]);
        expect(
          result.cohorts.find((c) => c.cohort === '2026-02'),
        ).toMatchObject({
          ingested: 4,
          skippedFinal: 1,
          skippedBackwards: 1,
        });
      });

      it('without includeByStatus runs only the Pending lookup and keeps the older-month rule', async () => {
        const h = harness({
          pendingCohorts: ['2026-02'],
          confirmedCohorts: ['2026-03'],
          stored: { 1101: { status: 'approved', updatedAt: daysAgo(1) } },
          pages: {
            '2026-02': [
              {
                rows: [{ conversion_id: 1101, conversion_status: 'rejected' }],
              },
            ],
          },
        });

        const result = await h.service.reconcileInvolveHistoricalCohorts({
          monthsBack: 4,
          includeAllPending: true,
        });

        expect(result.selectedCohorts).toEqual(['2026-02', ...RECENT]);
        expect(h.conversionModel.aggregate).toHaveBeenCalledTimes(1);
        expect(h.missionOrderModel.aggregate).not.toHaveBeenCalled();
        expect(h.ingestedIds()).toEqual([]);
        expect(result.discoveryFailed).toBeUndefined();
      });

      it('reports a failed month lookup and still re-reads everything else', async () => {
        const h = harness({
          pendingCohorts: ['2026-01'],
          confirmedCohortsError: new Error('mongo down'),
          claimCohorts: ['2026-03'],
        });

        const result = await h.service.reconcileInvolveHistoricalCohorts({
          monthsBack: 4,
          includeAllPending: true,
          includeByStatus: true,
        });

        expect(result.discoveryFailed).toBe(true);
        expect(result.selectedCohorts).toEqual([
          '2026-01',
          '2026-03',
          ...RECENT,
        ]);
      });

      it('keeps the per-run limit on older months, whatever found them', async () => {
        const h = harness({
          pendingCohorts: ['2025-10', '2025-11', '2025-12'],
          confirmedCohorts: ['2026-01', '2026-02'],
          rejectedCohorts: ['2026-03', '2026-04'],
          claimCohorts: ['2026-05', '2026-06'],
        });

        const result = await h.service.reconcileInvolveHistoricalCohorts({
          monthsBack: 4,
          includeAllPending: true,
          includeByStatus: true,
        });

        const older = h
          .fetchedCohorts()
          .filter((cohort) => !RECENT.includes(cohort));
        expect(older).toHaveLength(6);
        expect(result.deferredCohorts).toHaveLength(3);
      });
    });

    // #3110: Optimise and AccessTrade were never re-read at all.
    describe('reconcileOtherNetworkCohorts (#3110)', () => {
      const OPTIMISE = 'ENABLE_OPTIMISE_CONVERSION_INGESTION';
      const ACCESSTRADE = 'ENABLE_ACCESSTRADE_CONVERSION_INGESTION';
      const IMPACT = 'ENABLE_IMPACT_CONVERSION_INGESTION';

      function networks(
        setup: {
          rows?: Record<string, Row[]>;
          failing?: string[];
          onFetch?: () => void;
        } = {},
      ) {
        const read = (network: string) =>
          jest.fn(async (start: string) => {
            setup.onFetch?.();
            const key = `${network}:${start.slice(0, 7)}`;
            if (setup.failing?.includes(key)) throw new Error('Bad Gateway');
            return setup.rows?.[key] ?? [];
          });
        const optimiseService = { getConversions: read('optimise') };
        const accesstradeService = { getConversions: read('accesstrade') };
        const impactService = { getConversions: read('impact') };
        const conversionIngestService = {
          upsertFromAuthoritativePull: jest.fn().mockResolvedValue(null),
        };
        const service = new JobService(
          {} as never,
          conversionIngestService as never,
          {} as never,
          optimiseService as never,
          accesstradeService as never,
          undefined,
          undefined,
          impactService as never,
        );
        return {
          service,
          optimiseService,
          accesstradeService,
          impactService,
          conversionIngestService,
        };
      }

      afterEach(() => {
        delete process.env[OPTIMISE];
        delete process.env[ACCESSTRADE];
        delete process.env[IMPACT];
        delete process.env.IMPACT_ACCOUNT_SID;
        delete process.env.IMPACT_AUTH_TOKEN;
        delete process.env.IMPACT_ACTIVE_CONTRACT_GATE;
      });

      it('re-reads each switched-on network month by month over the 4-month window, page-capped, through ingest', async () => {
        process.env[OPTIMISE] = 'true';
        process.env[ACCESSTRADE] = 'true';
        const h = networks({
          rows: {
            'optimise:2026-08': [
              { conversion_id: 1, conversion_status: 'approved' },
            ],
            'accesstrade:2026-10': [
              { conversion_id: 2, conversion_status: 'pending' },
              { conversion_id: 3, conversion_status: 'rejected' },
            ],
          },
        });
        expect(typeof h.service.reconcileOtherNetworkCohorts).toBe('function');

        const result = await h.service.reconcileOtherNetworkCohorts();

        expect(h.optimiseService.getConversions.mock.calls).toEqual([
          ['2026-07-01', '2026-07-31', { maxPages: 50 }],
          ['2026-08-01', '2026-08-31', { maxPages: 50 }],
          ['2026-09-01', '2026-09-30', { maxPages: 50 }],
          // The current month ends today, never in the future.
          ['2026-10-01', '2026-10-20', { maxPages: 50 }],
        ]);
        expect(h.accesstradeService.getConversions).toHaveBeenCalledWith(
          '2026-07-01',
          '2026-07-31',
          { maxPages: 250 },
        );
        expect(
          h.conversionIngestService.upsertFromAuthoritativePull.mock.calls,
        ).toEqual([
          [{ conversion_id: 1, conversion_status: 'approved' }, 'optimise'],
          [{ conversion_id: 2, conversion_status: 'pending' }, 'accesstrade'],
          [{ conversion_id: 3, conversion_status: 'rejected' }, 'accesstrade'],
        ]);
        expect(result).toEqual([
          expect.objectContaining({
            network: 'optimise',
            ran: true,
            months: RECENT,
            ingested: 1,
            failedMonths: [],
          }),
          expect.objectContaining({
            network: 'accesstrade',
            ran: true,
            ingested: 2,
            failedMonths: [],
          }),
          expect.objectContaining({ network: 'impact', ran: false }),
        ]);
      });

      it('leaves a network alone while its ingestion switch is off', async () => {
        process.env[OPTIMISE] = 'true';
        const h = networks();

        const result = await h.service.reconcileOtherNetworkCohorts();

        expect(h.accesstradeService.getConversions).not.toHaveBeenCalled();
        expect(result).toEqual([
          expect.objectContaining({ network: 'optimise', ran: true }),
          expect.objectContaining({ network: 'accesstrade', ran: false }),
          expect.objectContaining({ network: 'impact', ran: false }),
        ]);
      });

      it('reports a failed month, writes nothing for it, and still reads the others', async () => {
        process.env[OPTIMISE] = 'true';
        const h = networks({
          failing: ['optimise:2026-08'],
          rows: {
            'optimise:2026-09': [
              { conversion_id: 4, conversion_status: 'approved' },
            ],
          },
        });

        const [optimise] = await h.service.reconcileOtherNetworkCohorts();

        expect(h.optimiseService.getConversions).toHaveBeenCalledTimes(4);
        expect(optimise).toMatchObject({
          failedMonths: ['2026-08'],
          ingested: 1,
        });
      });

      it('stops between months once its time budget is spent', async () => {
        process.env[OPTIMISE] = 'true';
        const h = networks({
          onFetch: () => jest.setSystemTime(Date.now() + 600),
        });

        const [optimise] = await h.service.reconcileOtherNetworkCohorts({
          budgetMs: 1_000,
        });

        expect(h.optimiseService.getConversions).toHaveBeenCalledTimes(2);
        expect(optimise).toMatchObject({
          deferredMonths: ['2026-09', '2026-10'],
        });
      });

      it('#3111 > re-reads Impact month by month, 20 pages at most, only while its switch is on and Impact is enabled', async () => {
        process.env[IMPACT] = 'true';
        process.env.IMPACT_ACCOUNT_SID = 'IR123';
        process.env.IMPACT_AUTH_TOKEN = 'secret';
        process.env.IMPACT_ACTIVE_CONTRACT_GATE = '1';
        const h = networks({
          rows: {
            'impact:2026-09': [
              { conversion_id: 9, conversion_status: 'approved' },
            ],
          },
        });

        const result = await h.service.reconcileOtherNetworkCohorts();

        expect(h.impactService.getConversions.mock.calls).toEqual([
          [
            '2026-07-01',
            '2026-07-31',
            expect.objectContaining({ maxPages: 20 }),
          ],
          [
            '2026-08-01',
            '2026-08-31',
            expect.objectContaining({ maxPages: 20 }),
          ],
          [
            '2026-09-01',
            '2026-09-30',
            expect.objectContaining({ maxPages: 20 }),
          ],
          // The current month ends today, never in the future.
          [
            '2026-10-01',
            '2026-10-20',
            expect.objectContaining({ maxPages: 20 }),
          ],
        ]);
        expect(
          h.conversionIngestService.upsertFromAuthoritativePull,
        ).toHaveBeenCalledWith(
          { conversion_id: 9, conversion_status: 'approved' },
          'impact',
        );
        expect(result).toContainEqual(
          expect.objectContaining({
            network: 'impact',
            ran: true,
            ingested: 1,
            failedMonths: [],
          }),
        );
      });

      it('#3111 > leaves Impact alone while its credentials or Active-contract gate are missing', async () => {
        process.env[IMPACT] = 'true';
        process.env.IMPACT_ACCOUNT_SID = 'IR123';
        process.env.IMPACT_AUTH_TOKEN = 'secret';
        const h = networks();

        const result = await h.service.reconcileOtherNetworkCohorts();

        expect(h.impactService.getConversions).not.toHaveBeenCalled();
        expect(result).toContainEqual(
          expect.objectContaining({ network: 'impact', ran: false }),
        );
      });

      it.each([
        ['unset', undefined],
        ["'false'", 'false'],
        ["'1'", '1'],
        ["' true '", ' true '],
      ])(
        '#3111 > leaves Impact unread while its switch is %s, even with credentials and the gate set',
        async (_label, value) => {
          if (value === undefined) delete process.env[IMPACT];
          else process.env[IMPACT] = value;
          process.env.IMPACT_ACCOUNT_SID = 'IR123';
          process.env.IMPACT_AUTH_TOKEN = 'secret';
          process.env.IMPACT_ACTIVE_CONTRACT_GATE = '1';
          const h = networks();

          const result = await h.service.reconcileOtherNetworkCohorts();

          expect(h.impactService.getConversions).not.toHaveBeenCalled();
          expect(result).toContainEqual(
            expect.objectContaining({ network: 'impact', ran: false }),
          );
        },
      );

      it('#3111 > logs a failed Impact month with its error code and upstream status, never the body', async () => {
        process.env[IMPACT] = 'true';
        process.env.IMPACT_ACCOUNT_SID = 'IR123';
        process.env.IMPACT_AUTH_TOKEN = 'secret';
        process.env.IMPACT_ACTIVE_CONTRACT_GATE = '1';
        const h = networks();
        h.impactService.getConversions.mockRejectedValueOnce(
          new BadGatewayException({
            code: 'IMPACT_UPSTREAM_ERROR',
            upstreamStatusCode: 403,
          }),
        );
        const error = jest
          .spyOn(h.service['logger'], 'error')
          .mockImplementation(() => undefined);

        const result = await h.service.reconcileOtherNetworkCohorts();

        expect(error).toHaveBeenCalledWith(
          'partner_reread_month_failed network=impact month=2026-07 reason=IMPACT_UPSTREAM_ERROR upstream_status=403',
        );
        expect(result).toContainEqual(
          expect.objectContaining({
            network: 'impact',
            failedMonths: ['2026-07'],
            failureReason: 'IMPACT_UPSTREAM_ERROR upstream_status=403',
          }),
        );
        error.mockRestore();
      });

      it('#3111 > carries the Actions an Impact month dropped for a missing currency into the run result', async () => {
        process.env[IMPACT] = 'true';
        process.env.IMPACT_ACCOUNT_SID = 'IR123';
        process.env.IMPACT_AUTH_TOKEN = 'secret';
        process.env.IMPACT_ACTIVE_CONTRACT_GATE = '1';
        const h = networks();
        h.impactService.getConversions.mockImplementationOnce(
          async (_start: string, _end?: string, options?: unknown) => {
            const report = (
              options as { report?: { droppedNoCurrency: number } } | undefined
            )?.report;
            if (report) report.droppedNoCurrency += 2;
            return [];
          },
        );

        const result = await h.service.reconcileOtherNetworkCohorts();

        expect(result).toContainEqual(
          expect.objectContaining({ network: 'impact', droppedNoCurrency: 2 }),
        );
      });
    });

    it('pulls at most 6 older Pending months per run and rotates the rest in on later days', async () => {
      const older = [
        '2025-10',
        '2025-11',
        '2025-12',
        '2026-01',
        '2026-02',
        '2026-03',
        '2026-04',
        '2026-05',
        '2026-06',
      ];
      const day1 = harness({ pendingCohorts: older });
      const first = await day1.service.reconcileInvolveHistoricalCohorts({
        monthsBack: 4,
        includeAllPending: true,
      });
      const firstOlder = day1
        .fetchedCohorts()
        .filter((cohort) => !RECENT.includes(cohort));
      expect(firstOlder).toHaveLength(6);
      expect(first.deferredCohorts).toHaveLength(3);

      jest.setSystemTime(new Date(NOW.getTime() + 24 * 60 * 60 * 1000));
      const day2 = harness({ pendingCohorts: older });
      await day2.service.reconcileInvolveHistoricalCohorts({
        monthsBack: 4,
        includeAllPending: true,
      });
      const secondOlder = day2
        .fetchedCohorts()
        .filter((cohort) => !RECENT.includes(cohort));
      expect(secondOlder).toHaveLength(6);
      expect(new Set([...firstOlder, ...secondOlder])).toEqual(new Set(older));
    });

    it('stops a month at the page cap even if the partner keeps reporting another page', async () => {
      const h = harness({
        pages: {
          '2026-10': Array.from({ length: 10 }, (_, i) => ({
            rows: [{ conversion_id: 500 + i, conversion_status: 'pending' }],
            nextPage: i < 9,
          })),
        },
      });

      const result = await h.service.reconcileInvolveHistoricalCohorts({
        monthsBack: 1,
        maxPagesPerCohort: 3,
      });

      expect(h.involveService.getConversionRange).toHaveBeenCalledTimes(3);
      expect(h.ingestedIds()).toEqual([500, 501, 502]);
      expect(result.cohorts).toEqual([
        expect.objectContaining({ cohort: '2026-10', truncated: 'page_cap' }),
      ]);
    });

    it('stops older months, mid-month too, once the time budget is spent', async () => {
      const h = harness({
        pendingCohorts: ['2026-01', '2026-02', '2026-03'],
        pages: {
          '2026-02': [{ rows: [], nextPage: true }, { rows: [] }],
        },
        // Each partner page takes 600 ms of wall clock.
        onFetch: () => jest.setSystemTime(Date.now() + 600),
      });

      const result = await h.service.reconcileInvolveHistoricalCohorts({
        monthsBack: 4,
        includeAllPending: true,
        olderCohortsBudgetMs: 1_000,
      });

      // Jan at 0 ms, Feb page 1 at 600 ms; Feb page 2 and Mar are past 1 s.
      expect(h.fetchedCohorts()).toEqual([...RECENT, '2026-01', '2026-02']);
      expect(result.cohorts.find((c) => c.cohort === '2026-02')).toMatchObject({
        truncated: 'budget',
      });
      expect(result.deferredCohorts).toEqual(['2026-02', '2026-03']);
    });

    it('refuses a recent window longer than 24 months', async () => {
      const h = harness();

      await expect(
        h.service.reconcileInvolveHistoricalCohorts(25),
      ).rejects.toThrow('INVALID_LOOKBACK_MONTHS');
      expect(h.involveService.getConversionRange).not.toHaveBeenCalled();
    });

    it('reconcileInvolveCohortRange re-reads an exact month range for a one-off, with the older-month rules', async () => {
      const h = harness({
        stored: { 601: 'pending', 602: 'approved' },
        pages: {
          '2026-02': [
            {
              rows: [
                { conversion_id: 601, conversion_status: 'approved' },
                { conversion_id: 602, conversion_status: 'pending' },
              ],
            },
          ],
        },
      });
      expect(typeof h.service.reconcileInvolveCohortRange).toBe('function');

      const result = await h.service.reconcileInvolveCohortRange(
        '2026-01',
        '2026-05',
      );

      expect(result.selectedCohorts).toEqual([
        '2026-01',
        '2026-02',
        '2026-03',
        '2026-04',
        '2026-05',
      ]);
      expect(h.fetchedCohorts()).toEqual(result.selectedCohorts);
      expect(h.ingestedIds()).toEqual([601]);
    });

    // #2889 — the admin "Refresh from partner" preview reads a month the way
    // the apply would, and writes nothing.
    describe('previewInvolveCohortReRead', () => {
      it('classifies each partner row by the re-read rule and ingests nothing', async () => {
        const h = harness({
          stored: { 801: 'pending', 802: 'approved' },
          pages: {
            '2026-08': [
              {
                rows: [
                  { conversion_id: 801, conversion_status: 'approved' },
                  { conversion_id: 802, conversion_status: 'pending' },
                ],
                nextPage: true,
              },
              { rows: [{ conversion_id: 803, conversion_status: 'pending' }] },
            ],
          },
        });

        const preview = await h.service.previewInvolveCohortReRead('2026-08', {
          maxPages: 10,
        });

        expect(h.ingestedIds()).toEqual([]);
        expect(preview).toMatchObject({
          cohort: '2026-08',
          start: '2026-08-01',
          end: '2026-08-31',
          cohortInLookback: true,
          pagesRead: 2,
        });
        expect(preview.truncated).toBeUndefined();
        expect(
          preview.rows.map((entry) => [
            entry.row.conversion_id,
            entry.storedStatus,
            entry.decision,
          ]),
        ).toEqual([
          [801, 'pending', 'ingest'],
          [802, 'approved', 'skip_backwards'],
          [803, undefined, 'ingest'],
        ]);
      });

      it('applies the older-month rule outside the lookback', async () => {
        const h = harness({
          stored: { 901: 'approved', 902: 'pending' },
          pages: {
            '2026-02': [
              {
                rows: [
                  { conversion_id: 901, conversion_status: 'approved' },
                  { conversion_id: 902, conversion_status: 'approved' },
                ],
              },
            ],
          },
        });

        const preview = await h.service.previewInvolveCohortReRead('2026-02', {
          maxPages: 10,
        });

        expect(preview.cohortInLookback).toBe(false);
        expect(preview.rows.map((entry) => entry.decision)).toEqual([
          'skip_final_outside_lookback',
          'ingest',
        ]);
      });

      it('classifies an open take-back in an older month as ingest and a plain final row as left alone', async () => {
        const purchased = new Date('2026-05-20T00:00:00.000Z');
        const approvedAt = new Date('2026-07-15T00:00:00.000Z');
        const h = harness({
          stored: {
            501: {
              status: 'approved',
              updatedAt: approvedAt,
              fields: {
                source: 'involve',
                datetime_conversion: purchased,
                partner_approved_at: approvedAt,
                partner_reversal_open_at: new Date('2026-07-22T20:29:59.999Z'),
              },
            },
            502: 'approved',
          },
          pages: {
            '2026-05': [
              {
                rows: [
                  { conversion_id: 501, conversion_status: 'approved' },
                  { conversion_id: 502, conversion_status: 'approved' },
                ],
              },
            ],
          },
        });

        const preview = await h.service.previewInvolveCohortReRead('2026-05', {
          maxPages: 10,
        });

        expect(h.ingestedIds()).toEqual([]);
        expect(preview.cohortInLookback).toBe(false);
        expect(
          preview.rows.map((entry) => [
            entry.row.conversion_id,
            entry.decision,
          ]),
        ).toEqual([
          [501, 'ingest'],
          [502, 'skip_final_outside_lookback'],
        ]);
      });

      it('shows a never-stored row before the floor month as skipped, like the re-read (#4157)', async () => {
        const h = harness({
          stored: { 401: 'pending' },
          pages: {
            '2025-11': [
              {
                rows: [
                  { conversion_id: 401, conversion_status: 'approved' },
                  { conversion_id: 402, conversion_status: 'approved' },
                ],
              },
            ],
          },
        });

        const preview = await h.service.previewInvolveCohortReRead('2025-11', {
          maxPages: 10,
        });

        expect(
          preview.rows.map((entry) => [
            entry.row.conversion_id,
            entry.decision,
          ]),
        ).toEqual([
          [401, 'ingest'],
          [402, 'skip_never_stored_before_floor'],
        ]);
      });

      it('finds a held row whose partner id arrives as text, like the re-read (#4157)', async () => {
        const h = harness({
          stored: { 411: 'pending' },
          pages: {
            '2025-11': [
              {
                rows: [
                  { conversion_id: ' 411', conversion_status: 'approved' },
                ],
              },
            ],
          },
        });

        const preview = await h.service.previewInvolveCohortReRead('2025-11', {
          maxPages: 10,
        });

        expect(
          preview.rows.map((entry) => [entry.storedStatus, entry.decision]),
        ).toEqual([['pending', 'ingest']]);
      });

      it('stops at its page cap and says so', async () => {
        const h = harness({
          pages: {
            '2026-10': Array.from({ length: 10 }, (_, i) => ({
              rows: [{ conversion_id: 700 + i, conversion_status: 'pending' }],
              nextPage: true,
            })),
          },
        });

        const preview = await h.service.previewInvolveCohortReRead('2026-10', {
          maxPages: 3,
        });

        expect(h.involveService.getConversionRange).toHaveBeenCalledTimes(3);
        expect(preview).toMatchObject({ pagesRead: 3, truncated: 'page_cap' });
        expect(preview.rows).toHaveLength(3);
        expect(h.ingestedIds()).toEqual([]);
      });
    });
  });
});
