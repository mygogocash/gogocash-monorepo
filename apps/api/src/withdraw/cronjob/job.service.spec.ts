import { JobService } from './job.service';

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

    expect(res).toEqual({ ingested: 1 });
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
        stored?: Record<number, string>;
        pages?: Record<string, Page[]>;
        failingCohorts?: string[];
        failingRows?: number[];
        onFetch?: () => void;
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
      const conversionModel = {
        aggregate: jest.fn(() => ({
          exec: setup.pendingCohortsError
            ? jest.fn().mockRejectedValue(setup.pendingCohortsError)
            : jest
                .fn()
                .mockResolvedValue(
                  (setup.pendingCohorts ?? []).map((_id) => ({ _id })),
                ),
        })),
        find: jest.fn(
          (filter: { conversion_id: { $in: Array<number | string> } }) => ({
            lean: () => ({
              exec: async () =>
                filter.conversion_id.$in
                  .map(Number)
                  .filter((id) => stored[id] !== undefined)
                  .map((id) => ({
                    conversion_id: id,
                    conversion_status: stored[id],
                  })),
            }),
          }),
        ),
      };
      const service = new JobService(
        involveService as never,
        conversionIngestService as never,
        {} as never,
        undefined,
        undefined,
        conversionModel as never,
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
        fetchedCohorts,
        ingestedIds,
      };
    }

    beforeEach(() => {
      delete process.env.INVOLVE_RECONCILIATION_ENABLED;
      jest.useFakeTimers({
        now: NOW,
        doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'],
      });
    });

    afterEach(() => {
      jest.useRealTimers();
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
