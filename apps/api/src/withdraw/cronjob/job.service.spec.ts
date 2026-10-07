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

    it('with includeByStatus, pulls Pending + Confirmed 30d + Rejected 90d + open claims (#3110)', async () => {
      const involveService = {
        getConversionRange: jest.fn().mockResolvedValue({
          data: { data: [], nextPage: false },
        }),
      };
      const conversionIngestService = {
        upsertFromAuthoritativePull: jest.fn(),
      };
      // Four aggregate calls: pending, confirmed-recent, rejected-recent.
      const conversionModel = {
        aggregate: jest
          .fn()
          .mockReturnValueOnce({
            exec: jest
              .fn()
              .mockResolvedValue([{ _id: '2026-01' }, { _id: '2026-05' }]),
          })
          .mockReturnValueOnce({
            exec: jest.fn().mockResolvedValue([{ _id: '2026-09' }]),
          })
          .mockReturnValueOnce({
            exec: jest.fn().mockResolvedValue([{ _id: '2026-08' }]),
          }),
      };
      const missionOrderModel = {
        aggregate: jest.fn().mockReturnValue({
          exec: jest.fn().mockResolvedValue([{ _id: '2026-03' }]),
        }),
      };
      const partnerHealth = { recordRun: jest.fn().mockResolvedValue({ alert: null }) };
      const service = new JobService(
        involveService as never,
        conversionIngestService as never,
        {} as never,
        undefined,
        undefined,
        conversionModel as never,
        missionOrderModel as never,
        partnerHealth as never,
      );

      jest.useFakeTimers();
      jest.setSystemTime(new Date('2026-10-07T12:00:00.000Z'));
      try {
        const result = await service.reconcileInvolveHistoricalCohorts({
          includeByStatus: true,
        });

        expect(result.selectedCohorts).toEqual([
          '2026-01',
          '2026-03',
          '2026-05',
          '2026-08',
          '2026-09',
        ]);
        expect(involveService.getConversionRange).toHaveBeenCalledTimes(5);
        expect(involveService.getConversionRange).toHaveBeenCalledWith(
          { page: 1, limit: 100 },
          { start_date: '2026-01-01', end_date: '2026-01-31' },
          undefined,
        );
        expect(partnerHealth.recordRun).toHaveBeenCalledWith({
          kind: 'ok',
          ingested: 0,
        });
      } finally {
        jest.useRealTimers();
      }
    });

    it('includeAllPending remains a synonym for status-based selection (#3098 compat)', async () => {
      const involveService = {
        getConversionRange: jest.fn().mockResolvedValue({
          data: { data: [], nextPage: false },
        }),
      };
      const conversionModel = {
        aggregate: jest
          .fn()
          .mockReturnValue({
            exec: jest.fn().mockResolvedValue([{ _id: '2026-01' }]),
          }),
      };
      const missionOrderModel = {
        aggregate: jest.fn().mockReturnValue({
          exec: jest.fn().mockResolvedValue([]),
        }),
      };
      const service = new JobService(
        involveService as never,
        { upsertFromAuthoritativePull: jest.fn() } as never,
        {} as never,
        undefined,
        undefined,
        conversionModel as never,
        missionOrderModel as never,
      );

      jest.useFakeTimers();
      jest.setSystemTime(new Date('2026-10-07T12:00:00.000Z'));
      try {
        const result = await service.reconcileInvolveHistoricalCohorts({
          includeAllPending: true,
        });
        expect(result.selectedCohorts).toContain('2026-01');
        // No 4-month blanket — Confirmed/Rejected only via their windows.
        expect(result.selectedCohorts).not.toContain('2026-07');
      } finally {
        jest.useRealTimers();
      }
    });

    it('fails the whole run when one cohort month fails (#3110)', async () => {
      const involveService = {
        getConversionRange: jest
          .fn()
          .mockResolvedValueOnce({
            data: { data: [], nextPage: false },
          })
          .mockRejectedValueOnce(new Error('Involve 502')),
      };
      const partnerHealth = {
        recordRun: jest.fn().mockResolvedValue({ alert: null }),
      };
      const service = new JobService(
        involveService as never,
        { upsertFromAuthoritativePull: jest.fn() } as never,
        {} as never,
        undefined,
        undefined,
        undefined,
        undefined,
        partnerHealth as never,
      );

      await expect(
        service.reconcileInvolveHistoricalCohorts({
          cohorts: ['2026-01', '2026-02'],
        }),
      ).rejects.toThrow('Involve 502');
      expect(partnerHealth.recordRun).toHaveBeenCalledWith({
        kind: 'failed',
        reason: 'Involve 502',
      });
    });

    it('reconcileInvolveCohortRange pulls an exact inclusive range for one-offs', async () => {
      const involveService = {
        getConversionRange: jest.fn().mockResolvedValue({
          data: { data: [], nextPage: false },
        }),
      };
      const service = new JobService(
        involveService as never,
        { upsertFromAuthoritativePull: jest.fn() } as never,
        {} as never,
      );

      const result = await service.reconcileInvolveCohortRange(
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
      expect(involveService.getConversionRange).toHaveBeenCalledTimes(5);
    });
  });
});
