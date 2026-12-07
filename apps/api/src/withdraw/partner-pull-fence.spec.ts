import { readFileSync } from 'node:fs';
import path from 'node:path';

import { Logger } from '@nestjs/common';
import mongoose, { Types } from 'mongoose';

import { registerSchedulerLockHolder } from 'src/common/legacy-cron-gate';
import {
  type WriteFence,
  WriteFenceLostError,
  currentWriteFence,
  registerSchedulerFenceSource,
} from 'src/common/scheduler-lock/scheduler-fence';
import { renderOpsAlertEvent } from 'src/ops-alert/ops-alert-event.catalog';
import { CURRENT_QUEST_SCORE_SCOPE } from 'src/tasks/quest-conversion-score-operator';

import { JobService, rereadRunForOutput } from './cronjob/job.service';
import {
  PARTNER_REREAD_ORDER_ALERT_AFTER,
  PARTNER_REREAD_ORDER_FORGET_AFTER_MS,
  foldFailedOrders,
} from './cronjob/partner-reread-health';
import { PartnerRereadHealthService } from './cronjob/partner-reread-health.service';
import { MongoPartnerRereadHealthAdapter } from './cronjob/partner-reread-health.mongo.adapter';
import { MongoQuestProvisionalScoreReconciliationAdapter } from './quest-provisional-score-reconciliation.mongo.adapter';
import { QuestProvisionalScoreReconciliationService } from './quest-provisional-score-reconciliation.service';
import { TasksService } from './tasksService';

/**
 * #6358 Part 2 A4, without a database (CI runs these; the takeover itself is
 * proven on a real replica set in `partner-pull-takeover.mongo.spec.ts`):
 * - the partner pull and the nightly re-read run under the scheduler fence
 *   captured once, when the run starts, and a refused fence ends the run as
 *   a warning, not a failure;
 * - the re-read lets the refusal through its row and month catches;
 * - the quest score re-pull runs each call under a fence of its own lease,
 *   only with SCHEDULER_LOCK_ENABLED=1, and stops on a refusal without
 *   backing off a lease that is no longer its own;
 * - (A3 review M1) the 12-hour pull passes its rows on one by one: a row
 *   that fails no longer stops the rows after it, only a refused fence ends
 *   the run, and an order that fails again is emailed to ops once.
 */
const FENCE: WriteFence = Object.freeze({
  assertInSession: () => Promise.resolve(),
  assertHeld: () => Promise.resolve(),
});
const SWITCHES = [
  'SCHEDULER_LOCK_ENABLED',
  'CRON_ENABLED',
  'INVOLVE_RECONCILIATION_ENABLED',
  'PARTNER_REREAD_BY_STATUS_ENABLED',
  'PARTNER_REREAD_OTHER_NETWORKS_ENABLED',
  'QUEST_PROVISIONAL_SCORE_MODE',
  'QUEST_PROVISIONAL_SCORE_CONSUMER_ENABLED',
  'QUEST_PROVISIONAL_SCORE_QUEST_IDS',
] as const;

describe('the partner pull jobs and the write fence (#6358 Part 2 A4)', () => {
  const saved: Partial<Record<(typeof SWITCHES)[number], string>> = {};
  let warn: jest.SpyInstance;

  beforeEach(() => {
    for (const key of SWITCHES) {
      saved[key] = process.env[key];
      delete process.env[key];
    }
    warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => {});
    jest.spyOn(Logger.prototype, 'error').mockImplementation(() => {});
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => {});
  });

  afterEach(() => {
    for (const key of SWITCHES) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
    registerSchedulerFenceSource(null);
    registerSchedulerLockHolder(null);
    jest.restoreAllMocks();
  });

  const refusals = () =>
    warn.mock.calls
      .map(([line]) => String(line))
      .filter((line) => line.startsWith('scheduler_fence_refused'));

  /** The lock held, with `source` as the fence source. */
  function holdLock(source: () => WriteFence | null = () => FENCE) {
    process.env.SCHEDULER_LOCK_ENABLED = '1';
    registerSchedulerLockHolder(() => true);
    const spy = jest.fn(source);
    registerSchedulerFenceSource(spy);
    return spy;
  }

  describe('the partner pull and the nightly re-read (tasksService.ts)', () => {
    /** A job service whose pull and re-read record the fence they run under. */
    function jobsSeeing(seen: Array<WriteFence | null>, error?: Error) {
      const record = async () => {
        seen.push(currentWriteFence());
        await Promise.resolve();
        seen.push(currentWriteFence());
        if (error) throw error;
      };
      return {
        syncConversion: jest.fn(async () => {
          await record();
          return { ingested: 1 };
        }),
        reconcileInvolveHistoricalCohorts: jest.fn(async () => {
          await record();
          return { cohorts: [], totalIngested: 1, failedCohorts: [] };
        }),
      };
    }
    const runs = [
      ['handleCron', 'partner_pull'],
      ['handleHistoricalReconciliation', 'partner_reread'],
    ] as const;

    it.each(runs)(
      '%s, SCHEDULER_LOCK_ENABLED unset: runs with no fence and asks no fence source',
      async (method) => {
        const source = jest.fn(() => FENCE);
        registerSchedulerFenceSource(source);
        const seen: Array<WriteFence | null> = [];
        const tasks = new TasksService(jobsSeeing(seen) as never, {} as never);

        await tasks[method]();

        expect(seen).toEqual([null, null]);
        expect(source).not.toHaveBeenCalled();
      },
    );

    it.each(runs)(
      '%s, SCHEDULER_LOCK_ENABLED=1 and the lock held: runs under the fence captured once, at the start of the run',
      async (method) => {
        const source = holdLock();
        const seen: Array<WriteFence | null> = [];
        const tasks = new TasksService(jobsSeeing(seen) as never, {} as never);

        await tasks[method]();

        expect(seen).toEqual([FENCE, FENCE]);
        expect(source).toHaveBeenCalledTimes(1);
        expect(currentWriteFence()).toBeNull();
      },
    );

    it.each(runs)(
      '%s, a refused fence: the run ends with scheduler_fence_refused as a warning and does not throw',
      async (method, job) => {
        holdLock();
        const tasks = new TasksService(
          jobsSeeing([], new WriteFenceLostError()) as never,
          {} as never,
        );

        await expect(tasks[method]()).resolves.toBeUndefined();

        expect(refusals()).toEqual([`scheduler_fence_refused job=${job}`]);
      },
    );

    it.each(runs)(
      '%s, any other error: still reaches the caller, as before',
      async (method) => {
        holdLock();
        const tasks = new TasksService(
          jobsSeeing([], new Error('partner down')) as never,
          {} as never,
        );

        await expect(tasks[method]()).rejects.toThrow('partner down');
        expect(refusals()).toEqual([]);
      },
    );
  });

  describe('the re-read lets a refused fence through (job.service.ts)', () => {
    /** An Involve month with two rows, and an ingest that answers `outcome` per row. */
    function jobs(...outcomes: Array<Error | null>) {
      const rows = outcomes.map((_, i) => ({
        conversion_id: 9_000 + i,
        conversion_status: 'pending',
      }));
      const involve = {
        getConversionRange: jest.fn(async () => ({
          data: { data: rows, nextPage: false },
        })),
      };
      let call = 0;
      const ingest = {
        upsertFromAuthoritativePull: jest.fn(async () => {
          const outcome = outcomes[call++];
          if (outcome) throw outcome;
          return {};
        }),
      };
      const service = new JobService(
        involve as never,
        ingest as never,
        {} as never,
      );
      return { service, involve, ingest };
    }
    const month = new Date().toISOString().slice(0, 7);

    it('a refused row ends the run: no later row or month, and no failed row or month', async () => {
      const { service, involve, ingest } = jobs(
        new WriteFenceLostError(),
        null,
      );

      await expect(
        service.reconcileInvolveHistoricalCohorts({ monthsBack: 2 }),
      ).rejects.toBeInstanceOf(WriteFenceLostError);

      expect(ingest.upsertFromAuthoritativePull).toHaveBeenCalledTimes(1);
      expect(involve.getConversionRange).toHaveBeenCalledTimes(1);
    });

    it('any other row error is still a failed row, and the run goes on', async () => {
      const { service, ingest } = jobs(new Error('bad row'), null);

      const run = await service.reconcileInvolveHistoricalCohorts({
        cohorts: [month],
      });

      expect(ingest.upsertFromAuthoritativePull).toHaveBeenCalledTimes(2);
      expect(run.cohorts[0]).toMatchObject({ ingested: 1, failedRows: 1 });
      expect(run.failedCohorts).toEqual([]);
    });

    // #6358 Q3 legacy review: the re-read names the orders it could not
    // write, as the 12-hour pull does, so the partner health can email ops
    // about an order only the re-read still reads (a Confirmed order older
    // than the pull's 30 days).
    it('a failed row is named in the run by its partner id, and logged with its error type and code only', async () => {
      const { service, ingest } = jobs(
        null,
        new mongoose.mongo.MongoServerError({
          message:
            'Document failed validation: user_id 5f0000000000000000000001',
          code: 121,
          codeName: 'DocumentValidationFailure',
        }),
        null,
      );
      const error = Logger.prototype.error as unknown as jest.SpyInstance;

      const run = await service.reconcileInvolveHistoricalCohorts({
        cohorts: [month],
      });

      expect(ingest.upsertFromAuthoritativePull).toHaveBeenCalledTimes(3);
      expect(run.failedConversionIds).toEqual(['9001']);
      // Review of #6559: the rows it saved are named too, so the partner
      // health can clear an order that recovered.
      expect(run.savedConversionIds).toEqual(['9000', '9002']);
      expect(run.cohorts[0]).toMatchObject({ ingested: 2, failedRows: 1 });
      const lines = error.mock.calls
        .map(([line]) => String(line))
        .filter((line) => line.startsWith('involve_reconciliation_row_failed'));
      // Never the message, which can carry a stored value.
      expect(lines).toEqual([
        `involve_reconciliation_row_failed cohort=${month} conversion_id=9001 reason=MongoServerError code=121 codeName=DocumentValidationFailure`,
      ]);
    });

    it('a failed row is still named when its month fails later, on a partner read', async () => {
      const involve = {
        getConversionRange: jest
          .fn()
          .mockResolvedValueOnce({
            data: {
              data: [{ conversion_id: 9_100, conversion_status: 'pending' }],
              nextPage: true,
            },
          })
          .mockRejectedValueOnce(new Error('partner down')),
      };
      const service = new JobService(
        involve as never,
        {
          upsertFromAuthoritativePull: jest.fn(async () => {
            throw new Error('bad row');
          }),
        } as never,
        {} as never,
      );

      const run = await service.reconcileInvolveHistoricalCohorts({
        cohorts: [month],
      });

      expect(run.failedCohorts).toEqual([month]);
      expect(run.failedConversionIds).toEqual(['9100']);
    });

    it('a run with no failed row names none', async () => {
      const { service } = jobs(null, null);

      const run = await service.reconcileInvolveHistoricalCohorts({
        cohorts: [month],
      });

      expect(run).not.toHaveProperty('failedConversionIds');
    });

    it('handleHistoricalReconciliation hands the failed orders to the partner health, counted among the orders the partner sent back, and nothing extra when none failed', async () => {
      const recordRun = jest.fn(async () => ({ alert: null }));
      const reread = (result: object) =>
        new TasksService(
          {
            reconcileInvolveHistoricalCohorts: jest.fn(async () => result),
          } as never,
          {} as never,
          undefined,
          { recordRun } as never,
        );

      await reread({
        cohorts: [],
        totalIngested: 2,
        failedCohorts: [],
        failedConversionIds: ['9001'],
        savedConversionIds: ['9000', '9002'],
      }).handleHistoricalReconciliation();
      expect(recordRun).toHaveBeenLastCalledWith('involve', {
        kind: 'ok',
        ingested: 3,
        failedOrders: ['9001'],
        savedOrders: ['9000', '9002'],
      });

      await expect(
        reread({
          cohorts: [],
          totalIngested: 2,
          failedCohorts: ['2026-10'],
          failedConversionIds: ['9001'],
        }).handleHistoricalReconciliation(),
      ).rejects.toThrow('Partner re-read failed for involve (2026-10)');
      expect(recordRun).toHaveBeenLastCalledWith('involve', {
        kind: 'failed',
        failedMonths: ['2026-10'],
        failedOrders: ['9001'],
      });

      await reread({
        cohorts: [],
        totalIngested: 3,
        failedCohorts: [],
      }).handleHistoricalReconciliation();
      expect(recordRun).toHaveBeenLastCalledWith('involve', {
        kind: 'ok',
        ingested: 3,
      });
    });

    // #6358 review of #6550: the Optimise, AccessTrade and Impact re-read
    // names its failed rows and logs them as the Involve re-read does.
    function otherNetwork(outcomes: Array<Error | null>) {
      const rows = outcomes.map((_, i) => ({ conversion_id: `o-${i + 1}` }));
      const optimise = {
        getConversions: jest
          .fn()
          .mockResolvedValueOnce(rows)
          .mockResolvedValue([]),
      };
      let call = 0;
      const ingest = {
        upsertFromAuthoritativePull: jest.fn(async () => {
          const outcome = outcomes[call++];
          if (outcome) throw outcome;
          return {};
        }),
      };
      const service = new JobService(
        {} as never,
        ingest as never,
        {} as never,
        optimise as never,
      );
      return { service, ingest };
    }

    it('the other networks: a failed row is named by its partner id, logged with its error type and code only, and the month goes on', async () => {
      process.env.ENABLE_OPTIMISE_CONVERSION_INGESTION = 'true';
      try {
        const { service, ingest } = otherNetwork([
          new mongoose.mongo.MongoServerError({
            message:
              'Document failed validation: user_id 5f0000000000000000000001',
            code: 121,
            codeName: 'DocumentValidationFailure',
          }),
          null,
        ]);
        const error = Logger.prototype.error as unknown as jest.SpyInstance;

        const [optimise] = await service.reconcileOtherNetworkCohorts();

        expect(ingest.upsertFromAuthoritativePull).toHaveBeenCalledTimes(2);
        expect(optimise).toMatchObject({
          network: 'optimise',
          ingested: 1,
          failedRows: 1,
          failedConversionIds: ['o-1'],
          savedConversionIds: ['o-2'],
        });
        const lines = error.mock.calls
          .map(([line]) => String(line))
          .filter((line) => line.startsWith('partner_reread_row_failed'));
        expect(lines).toEqual([
          expect.stringMatching(
            /^partner_reread_row_failed network=optimise month=\d{4}-\d{2} conversion_id=o-1 reason=MongoServerError code=121 codeName=DocumentValidationFailure$/,
          ),
        ]);
      } finally {
        delete process.env.ENABLE_OPTIMISE_CONVERSION_INGESTION;
      }
    });

    it('the other networks: a network with no failed row names none', async () => {
      process.env.ENABLE_OPTIMISE_CONVERSION_INGESTION = 'true';
      try {
        const { service } = otherNetwork([null]);

        const [optimise] = await service.reconcileOtherNetworkCohorts();

        expect(optimise.ingested).toBe(1);
        expect(optimise).not.toHaveProperty('failedConversionIds');
      } finally {
        delete process.env.ENABLE_OPTIMISE_CONVERSION_INGESTION;
      }
    });

    it('the other networks hand their failed orders to their own partner health record, counted among the orders sent back', async () => {
      process.env.PARTNER_REREAD_OTHER_NETWORKS_ENABLED = '1';
      const recordRun = jest.fn(async () => ({ alert: null }));
      const network = (
        name: 'optimise' | 'accesstrade',
        failedConversionIds?: string[],
        savedConversionIds?: string[],
      ) => ({
        network: name,
        ran: true,
        months: [],
        ingested: 2,
        failedRows: failedConversionIds?.length ?? 0,
        failedMonths: [],
        deferredMonths: [],
        droppedNoCurrency: 0,
        ...(failedConversionIds ? { failedConversionIds } : {}),
        ...(savedConversionIds ? { savedConversionIds } : {}),
      });
      const tasks = new TasksService(
        {
          reconcileInvolveHistoricalCohorts: jest.fn(async () => ({
            cohorts: [],
            totalIngested: 1,
            failedCohorts: [],
            // Review of #6559 (Q3): Involve's saved ids belong to Involve's
            // record only, never to another partner's.
            savedConversionIds: ['9000'],
          })),
          reconcileOtherNetworkCohorts: jest.fn(async () => [
            network('optimise', ['o-1', 'o-2'], ['o-3', 'o-4']),
            network('accesstrade'),
          ]),
        } as never,
        {} as never,
        undefined,
        { recordRun } as never,
      );

      await tasks.handleHistoricalReconciliation();

      expect(recordRun).toHaveBeenCalledWith('optimise', {
        kind: 'ok',
        ingested: 4,
        failedOrders: ['o-1', 'o-2'],
        savedOrders: ['o-3', 'o-4'],
      });
      expect(recordRun).toHaveBeenCalledWith('accesstrade', {
        kind: 'ok',
        ingested: 2,
      });
    });

    it('the other networks: a refused row ends the run instead of failing the month', async () => {
      process.env.ENABLE_OPTIMISE_CONVERSION_INGESTION = 'true';
      try {
        const optimise = {
          getConversions: jest.fn(async () => [{ conversion_id: 'o-1' }]),
        };
        const ingest = {
          upsertFromAuthoritativePull: jest.fn(async () => {
            throw new WriteFenceLostError();
          }),
        };
        const service = new JobService(
          {} as never,
          ingest as never,
          {} as never,
          optimise as never,
        );

        await expect(
          service.reconcileOtherNetworkCohorts(),
        ).rejects.toBeInstanceOf(WriteFenceLostError);
        expect(optimise.getConversions).toHaveBeenCalledTimes(1);
      } finally {
        delete process.env.ENABLE_OPTIMISE_CONVERSION_INGESTION;
      }
    });
  });

  describe('the quest score re-pull fences each call on its own lease', () => {
    const RUN_AT = new Date(
      new Date(CURRENT_QUEST_SCORE_SCOPE.window_end_exclusive_at).getTime() +
        60_000,
    );

    function query<T>(value: T) {
      const q = {
        sort: () => q,
        limit: () => q,
        select: () => q,
        lean: async () => value,
      };
      return q;
    }

    /** The re-pull with one candidate; `sync` is the ingest call. */
    function rePull(sync: () => Promise<unknown>) {
      process.env.QUEST_PROVISIONAL_SCORE_MODE = 'shadow';
      process.env.QUEST_PROVISIONAL_SCORE_CONSUMER_ENABLED = 'true';
      process.env.QUEST_PROVISIONAL_SCORE_QUEST_IDS =
        CURRENT_QUEST_SCORE_SCOPE.quest_id;
      const candidate = { _id: new Types.ObjectId(), conversion_id: 77 };
      const leaseUpdates: Array<{ update: unknown; options: unknown }> = [];
      const leaseModel = {
        findOneAndUpdate: jest.fn(
          async (_filter: unknown, update: { $set: { owner_token: string } }) =>
            ({ owner_token: update.$set.owner_token }) as const,
        ),
        updateOne: jest.fn(
          (_filter: unknown, update: unknown, options?: unknown) => {
            leaseUpdates.push({ update, options });
            const result = Promise.resolve({ matchedCount: 1 });
            return Object.assign(result, {
              maxTimeMS: () => ({ exec: () => result }),
            });
          },
        ),
        exists: jest.fn(() => ({
          maxTimeMS: () => ({ exec: async () => ({ _id: 1 }) }),
        })),
      };
      const service = new QuestProvisionalScoreReconciliationService(
        { findOne: () => query({ _id: 1 }) } as never,
        {
          findOne: () => query(candidate),
          find: () => query([candidate]),
        } as never,
        leaseModel as never,
        { syncConversionByConversionId: jest.fn(sync) } as never,
        new MongoQuestProvisionalScoreReconciliationAdapter(
          leaseModel as never,
        ),
      );
      return { service, leaseModel, leaseUpdates };
    }

    it('SCHEDULER_LOCK_ENABLED unset: the call runs with no fence and no lease write is added', async () => {
      const seen: Array<WriteFence | null> = [];
      const { service, leaseModel, leaseUpdates } = rePull(async () => {
        seen.push(currentWriteFence());
        return { fetched: 1 };
      });

      await expect(service.reconcileOnce(RUN_AT)).resolves.toBe(1);

      expect(seen).toEqual([null]);
      expect(leaseModel.exists).not.toHaveBeenCalled();
      expect(
        leaseUpdates.some(
          ({ options }) => (options as { session?: unknown })?.session,
        ),
      ).toBe(false);
    });

    it('SCHEDULER_LOCK_ENABLED=1: the call runs under a fence of the lease this run took, never the scheduler lock', async () => {
      const source = holdLock();
      const seen: Array<WriteFence | null> = [];
      const { service, leaseModel } = rePull(async () => {
        seen.push(currentWriteFence());
        return { fetched: 1 };
      });

      await expect(service.reconcileOnce(RUN_AT)).resolves.toBe(1);

      expect(seen).toHaveLength(1);
      expect(seen[0]).not.toBeNull();
      expect(seen[0]).not.toBe(FENCE);
      expect(source).not.toHaveBeenCalled();
      // Its read is of this run's own lease.
      await seen[0]!.assertHeld();
      const ownerToken =
        leaseModel.findOneAndUpdate.mock.calls[0][1].$set.owner_token;
      expect(leaseModel.exists).toHaveBeenCalledWith({
        lease_key: 'quest-provisional-score:authoritative-reconciliation:v1',
        owner_token: ownerToken,
      });
    });

    it('a refused fence stops the run without backing off or checkpointing a lease that is no longer its own', async () => {
      process.env.SCHEDULER_LOCK_ENABLED = '1';
      const { service, leaseUpdates } = rePull(async () => {
        throw new WriteFenceLostError();
      });
      leaseUpdates.length = 0;

      await expect(service.reconcileOnce(RUN_AT)).resolves.toBe(0);

      expect(refusals()).toEqual([
        'scheduler_fence_refused job=quest_provisional_score_reconciliation',
      ]);
      // Only the start of the cycle and the renew before the call.
      expect(
        leaseUpdates.map(({ update }) =>
          Object.keys((update as { $set: object }).$set).sort(),
        ),
      ).toEqual([
        ['backoff_attempts', 'expires_at', 'reconciliation_high_water_id'],
        ['expires_at'],
      ]);
    });
  });

  describe('the 12-hour pull passes its rows on one by one (job.service.ts, A3 review M1)', () => {
    /** The pull over `rows`, with an ingest that answers `outcomes` per row. */
    function pull(outcomes: Array<Error | null>) {
      const rows = outcomes.map((_, i) => ({
        conversion_id: 7_000 + i,
        conversion_status: 'pending',
      }));
      const page = { data: { data: rows, nextPage: false } };
      const involve = {
        getConversionRange: jest.fn(async () => page),
        getConversionDataRange: jest.fn(async () => page),
      };
      let call = 0;
      const ingest = {
        upsertFromAuthoritativePull: jest.fn(async () => {
          const outcome = outcomes[call++];
          if (outcome) throw outcome;
          return {};
        }),
      };
      const service = new JobService(
        involve as never,
        ingest as never,
        {} as never,
      );
      return { service, ingest };
    }
    const errors = () =>
      (Logger.prototype.error as unknown as jest.SpyInstance).mock.calls
        .map(([line]) => String(line))
        .filter((line) => line.startsWith('involve_pull_row_failed'));
    const loops = [
      ['syncConversion', (s: JobService) => s.syncConversion()],
      [
        'syncConversionDataRange',
        (s: JobService) => s.syncConversionDataRange(),
      ],
    ] as const;

    it.each(loops)(
      '%s: a row that fails is logged by id and named in the result, and every later row is still passed on',
      async (_name, run) => {
        const { service, ingest } = pull([
          null,
          new Error('document failed validation'),
          null,
        ]);

        await expect(run(service)).resolves.toEqual({
          ingested: 2,
          failedConversionIds: ['7001'],
          // Review of #6559: the rows saved, for the partner health.
          savedConversionIds: ['7000', '7002'],
        });

        expect(ingest.upsertFromAuthoritativePull).toHaveBeenCalledTimes(3);
        // The id and the error's type only: never its message, which can
        // carry a stored value (a duplicate key names the member).
        expect(errors()).toEqual([
          'involve_pull_row_failed conversion_id=7001 reason=Error',
        ]);
      },
    );

    it.each(loops)(
      '%s: a database error is logged with its code and code name, so the log names the error without its message',
      async (_name, run) => {
        const { service } = pull([
          new mongoose.mongo.MongoServerError({
            message:
              'Document failed validation: user_id 5f0000000000000000000001',
            code: 121,
            codeName: 'DocumentValidationFailure',
          }),
          null,
        ]);

        await run(service);

        expect(errors()).toEqual([
          'involve_pull_row_failed conversion_id=7000 reason=MongoServerError code=121 codeName=DocumentValidationFailure',
        ]);
      },
    );

    it.each(loops)(
      '%s: the count of failures in a row starts again after a row that saves, so scattered bad orders never end the run',
      async (_name, run) => {
        const bad = () => new Error('bad order');
        const { service, ingest } = pull([
          ...Array.from({ length: 19 }, bad),
          null,
          ...Array.from({ length: 19 }, bad),
        ]);

        const result = await run(service);

        expect(ingest.upsertFromAuthoritativePull).toHaveBeenCalledTimes(39);
        expect(result).toEqual({
          ingested: 1,
          failedConversionIds: [
            ...Array.from({ length: 19 }, (_, i) => String(7_000 + i)),
            ...Array.from({ length: 19 }, (_, i) => String(7_020 + i)),
          ],
          savedConversionIds: ['7019'],
        });
      },
    );

    it.each(loops)(
      '%s: a refused write fence ends the run at that row, and is not a failed row',
      async (_name, run) => {
        const { service, ingest } = pull([
          null,
          new WriteFenceLostError(),
          null,
        ]);

        await expect(run(service)).rejects.toBeInstanceOf(WriteFenceLostError);

        expect(ingest.upsertFromAuthoritativePull).toHaveBeenCalledTimes(2);
        expect(errors()).toEqual([]);
      },
    );

    it.each(loops)(
      '%s: twenty failed rows in a row end the run, as the re-read does: an outage, not one bad order',
      async (_name, run) => {
        const { service, ingest } = pull(
          Array.from({ length: 25 }, () => new Error('store down')),
        );

        await expect(run(service)).rejects.toThrow(
          'INVOLVE_PULL_ROW_FAILURES: 20 in a row',
        );
        expect(ingest.upsertFromAuthoritativePull).toHaveBeenCalledTimes(20);
      },
    );

    it('handleCron hands the failed orders to the partner health, counted among the orders the partner sent back, and nothing extra when none failed', async () => {
      const recordRun = jest.fn(async () => ({ alert: null }));
      const failing = new TasksService(
        {
          syncConversion: jest.fn(async () => ({
            ingested: 2,
            failedConversionIds: ['7001'],
            savedConversionIds: ['7000', '7002'],
          })),
        } as never,
        {} as never,
        undefined,
        { recordRun } as never,
      );
      await failing.handleCron();
      expect(recordRun).toHaveBeenLastCalledWith('involve', {
        kind: 'ok',
        ingested: 3,
        failedOrders: ['7001'],
        savedOrders: ['7000', '7002'],
      });

      const clean = new TasksService(
        { syncConversion: jest.fn(async () => ({ ingested: 3 })) } as never,
        {} as never,
        undefined,
        { recordRun } as never,
      );
      await clean.handleCron();
      expect(recordRun).toHaveBeenLastCalledWith('involve', {
        kind: 'ok',
        ingested: 3,
      });
    });

    it('a pull where every order failed to save is not a partner that sent back no orders: 24 hours of it never sends the no-orders email', async () => {
      const healthModel = {
        stored: null as Record<string, unknown> | null,
        findById: jest.fn(() => ({
          lean: () => ({ exec: async () => healthModel.stored }),
        })),
        updateOne: jest.fn(
          async (_filter: unknown, update: { $set: object }) => {
            healthModel.stored = { _id: 'involve', ...update.$set };
            return { acknowledged: true };
          },
        ),
      };
      const opsAlerts = {
        dispatch: jest.fn(async (_input: unknown) => ({ status: 'sent' })),
      };
      const tasks = new TasksService(
        {
          syncConversion: jest.fn(async () => ({
            ingested: 0,
            failedConversionIds: ['7001', '7002'],
          })),
        } as never,
        {} as never,
        undefined,
        new PartnerRereadHealthService(
          new MongoPartnerRereadHealthAdapter(healthModel as never),
          opsAlerts as never,
        ),
      );
      // Only the clock is faked: the runs below await promises, no timers.
      jest.useFakeTimers({
        doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'],
      });
      try {
        const start = new Date('2026-11-15T00:00:00.000Z').getTime();
        for (const hours of [0, 12, 24, 36]) {
          jest.setSystemTime(start + hours * 60 * 60 * 1000);
          await tasks.handleCron();
        }
      } finally {
        jest.useRealTimers();
      }

      expect(healthModel.stored).toMatchObject({
        consecutive_zero_row_runs: 0,
        first_zero_row_at: null,
      });
      expect(
        opsAlerts.dispatch.mock.calls.some(([input]) =>
          (input as { occurrenceId: string }).occurrenceId.startsWith(
            'partner-reread-quiet:',
          ),
        ),
      ).toBe(false);
    });
  });

  describe("the re-read's output and the id-less save (review of #6559)", () => {
    it('a row with no partner id that saves never counts as saved, so the stored `(no id)` failure stays', async () => {
      const healthModel = {
        stored: null as Record<string, unknown> | null,
        findById: jest.fn(() => ({
          lean: () => ({ exec: async () => healthModel.stored }),
        })),
        updateOne: jest.fn(
          async (_filter: unknown, update: { $set: object }) => {
            healthModel.stored = { _id: 'involve', ...update.$set };
            return { acknowledged: true };
          },
        ),
      };
      const health = new PartnerRereadHealthService(
        new MongoPartnerRereadHealthAdapter(healthModel as never),
        { dispatch: jest.fn(async () => ({ status: 'sent' })) } as never,
      );
      const recordRun = jest.spyOn(health, 'recordRun');
      // One partner row with no conversion id, and one with an id.
      const rows = [{ conversion_status: 'pending' }, { conversion_id: 7_100 }];
      const involve = {
        getConversionRange: jest.fn(async () => ({
          data: { data: rows, nextPage: false },
        })),
      };
      let failing = true;
      const ingest = {
        upsertFromAuthoritativePull: jest.fn(
          async (row: { conversion_id?: unknown }) => {
            if (failing && row.conversion_id === undefined) {
              throw new Error('bad row');
            }
            return {};
          },
        ),
      };
      const jobs = new JobService(
        involve as never,
        ingest as never,
        {} as never,
      );
      const tasks = new TasksService(jobs, {} as never, undefined, health);

      // Two runs where the id-less row fails, then one where it saves.
      await tasks.handleCron();
      await tasks.handleCron();
      failing = false;
      await tasks.handleCron();

      expect(recordRun.mock.calls.map(([, outcome]) => outcome)).toEqual([
        {
          kind: 'ok',
          ingested: 2,
          failedOrders: ['(no id)'],
          savedOrders: ['7100'],
        },
        {
          kind: 'ok',
          ingested: 2,
          failedOrders: ['(no id)'],
          savedOrders: ['7100'],
        },
        // The id-less save is not a saved order.
        { kind: 'ok', ingested: 2, savedOrders: ['7100'] },
      ]);
      const kept = (healthModel.stored?.failed_orders ?? []) as Array<{
        conversion_id: string;
        runs: number;
      }>;
      expect(
        kept.map(({ conversion_id, runs }) => [conversion_id, runs]),
      ).toEqual([['(no id)', 2]]);
    });

    it('the run output gives a count of saved orders, not every id, and leaves a skipped run as it was', () => {
      expect(
        rereadRunForOutput({
          cohorts: [],
          totalIngested: 3,
          failedCohorts: [],
          failedConversionIds: ['9001'],
          savedConversionIds: ['9000', '9002', '9003'],
        }),
      ).toEqual({
        cohorts: [],
        totalIngested: 3,
        failedCohorts: [],
        failedConversionIds: ['9001'],
        savedCount: 3,
      });
      expect(
        rereadRunForOutput({
          cohorts: [],
          totalIngested: 0,
          failedCohorts: [],
        }),
      ).toEqual({
        cohorts: [],
        totalIngested: 0,
        failedCohorts: [],
        savedCount: 0,
      });
      expect(
        rereadRunForOutput({ cohorts: [], totalIngested: 0, skipped: true }),
      ).toEqual({ cohorts: [], totalIngested: 0, skipped: true });
    });

    it('the founder-run backlog CLI prints the count, not the list', () => {
      const source = readFileSync(
        path.join(
          __dirname,
          '../../scripts/reconcile-involve-pending-cohorts.ts',
        ),
        'utf8',
      );
      expect(source).toContain(
        'console.log(JSON.stringify(rereadRunForOutput(result), null, 2));',
      );
      expect(source).not.toContain('JSON.stringify(result, null, 2)');
    });
  });

  describe('an order that keeps failing is emailed to ops, at most once a day (partner health, A3 review M1)', () => {
    const t0 = new Date('2026-11-15T00:00:00.000Z');
    const HOUR = 60 * 60 * 1000;
    const at = (hours: number) => new Date(t0.getTime() + hours * HOUR);

    it('counts each order per run it failed in and names it on every run from the threshold on', () => {
      expect(PARTNER_REREAD_ORDER_ALERT_AFTER).toBe(2);
      const first = foldFailedOrders([], ['7001', '7002', '7001'], t0);
      expect(first.alertFor).toEqual([]);
      const second = foldFailedOrders(first.streaks, ['7001'], at(12));
      expect(second.alertFor).toEqual(['7001']);
      const third = foldFailedOrders(second.streaks, ['7001'], at(24));
      expect(third.alertFor).toEqual(['7001']);
      expect(
        third.streaks.map(({ conversionId, runs }) => [conversionId, runs]),
      ).toEqual([
        ['7001', 3],
        ['7002', 1],
      ]);
    });

    it('keeps at most 50 orders, the ones already counted first, so a flood of new failures cannot push out an order that keeps failing', () => {
      const ids = (from: number, to: number) =>
        Array.from({ length: to - from }, (_, i) => String(from + i));
      const first = foldFailedOrders([], ids(0, 50), t0);
      expect(first.streaks).toHaveLength(50);
      const second = foldFailedOrders(first.streaks, ids(0, 60), at(12));
      expect(second.streaks).toHaveLength(50);
      expect(second.streaks.map((s) => s.conversionId)).toEqual(ids(0, 50));
      expect(second.alertFor).toEqual(ids(0, 50));
    });

    it('lists every kept order at or past the threshold as stuck, not only the ones failing now, so the first email of a day names the other job’s orders too (#6358 review of #6550)', () => {
      const first = foldFailedOrders([], ['B'], t0);
      const second = foldFailedOrders(first.streaks, ['B', 'A'], at(12));
      // A pull run where only A fails: B, stuck from the re-read, is listed.
      const third = foldFailedOrders(second.streaks, ['A'], at(24));
      expect(third.alertFor).toEqual(['A']);
      expect(third.stuck).toEqual(['A', 'B']);
      // Past the window, B is no longer listed.
      const fourth = foldFailedOrders(third.streaks, ['A'], at(12 + 36));
      expect(fourth.stuck).toEqual(['A']);
    });

    it('drops an order a run saved: it leaves the stored list, and is in neither stuck nor alertFor, even if it also failed in that run (review of #6559)', () => {
      const first = foldFailedOrders([], ['X', 'Y'], t0);
      const second = foldFailedOrders(first.streaks, ['X', 'Y'], at(12));
      expect(second.stuck).toEqual(['X', 'Y']);
      // X is read again and saved; Y fails again.
      const third = foldFailedOrders(second.streaks, ['Y'], at(24), ['X']);
      expect(third.alertFor).toEqual(['Y']);
      expect(third.stuck).toEqual(['Y']);
      expect(third.streaks.map((streak) => streak.conversionId)).toEqual(['Y']);
      // A run that saved X once and also failed it (two months of one
      // re-read): the save wins, so X is not named as stuck.
      const both = foldFailedOrders(second.streaks, ['X', 'Y'], at(24), ['X']);
      expect(both.alertFor).toEqual(['Y']);
      expect(both.stuck).toEqual(['Y']);
      expect(both.streaks.map((streak) => streak.conversionId)).toEqual(['Y']);
    });

    it('forgets an order not seen failing for more than two pulls, so a later failure starts again at 1', () => {
      expect(PARTNER_REREAD_ORDER_FORGET_AFTER_MS).toBe(36 * HOUR);
      const first = foldFailedOrders([], ['7001'], t0);
      const kept = foldFailedOrders(first.streaks, [], at(35));
      expect(kept.streaks).toHaveLength(1);
      const gone = foldFailedOrders(first.streaks, [], at(36));
      expect(gone.streaks).toEqual([]);
      expect(foldFailedOrders(gone.streaks, ['7001'], at(37)).alertFor).toEqual(
        [],
      );
    });

    function health(stored?: Record<string, unknown>) {
      const healthModel = {
        findById: jest.fn().mockReturnValue({
          lean: () => ({
            exec: jest
              .fn()
              .mockResolvedValue(stored ? { _id: 'involve', ...stored } : null),
          }),
        }),
        updateOne: jest.fn().mockResolvedValue({ acknowledged: true }),
      };
      const opsAlerts = {
        dispatch: jest.fn().mockResolvedValue({ status: 'sent' }),
      };
      const service = new PartnerRereadHealthService(
        new MongoPartnerRereadHealthAdapter(healthModel as never),
        opsAlerts as never,
      );
      return { service, healthModel, opsAlerts };
    }
    const savedOrders = (healthModel: { updateOne: jest.Mock }) =>
      healthModel.updateOne.mock.calls[0][1].$set.failed_orders;

    it('a first failure is stored, and no email is sent', async () => {
      const { service, healthModel, opsAlerts } = health();

      await service.recordRun(
        'involve',
        { kind: 'ok', ingested: 2, failedOrders: ['7001'] },
        t0,
      );

      expect(opsAlerts.dispatch).not.toHaveBeenCalled();
      expect(savedOrders(healthModel)).toEqual([
        { conversion_id: '7001', runs: 1, last_failed_at: t0 },
      ]);
    });

    const warnings = () =>
      (Logger.prototype.warn as unknown as jest.SpyInstance).mock.calls.map(
        ([line]) => String(line),
      );

    it('the second failure of the same order sends an email naming its partner id, the runs and the run total, and logs ids and counts only', async () => {
      const { service, opsAlerts } = health({
        failed_orders: [
          { conversion_id: '7001', runs: 1, last_failed_at: at(-12) },
        ],
      });

      const { alert } = await service.recordRun(
        'involve',
        { kind: 'ok', ingested: 2, failedOrders: ['7001'] },
        t0,
      );

      // The run itself is healthy: no run alert.
      expect(alert).toBeNull();
      expect(opsAlerts.dispatch).toHaveBeenCalledTimes(1);
      expect(opsAlerts.dispatch).toHaveBeenCalledWith({
        event: 'ops.conversion.partner_reread_unhealthy',
        occurrenceId: 'partner-reread-stuck-orders:involve:2026-11-15',
        vars: {
          partner: 'Involve Asia',
          stuckOrders: '7001',
          stuckRuns: '2',
          failedThisRun: '1',
          occurredAt: t0.toISOString(),
        },
      });
      expect(warnings()).toContain(
        'partner_reread_orders_stuck partner=involve conversion_ids=7001 stuck=1 runs_at_least=2 failed_this_run=1',
      );
    });

    it('while the order stays stuck it is emailed again on a later Bangkok day: the same day shares one occurrence, so a send that failed on day 1 is retried on day 2', async () => {
      const day1 = health({
        failed_orders: [
          { conversion_id: '7001', runs: 1, last_failed_at: at(-12) },
        ],
      });
      day1.opsAlerts.dispatch.mockResolvedValue({ status: 'failed' });
      await day1.service.recordRun(
        'involve',
        { kind: 'ok', ingested: 2, failedOrders: ['7001'] },
        t0,
      );
      const day1Later = health({
        failed_orders: [{ conversion_id: '7001', runs: 2, last_failed_at: t0 }],
      });
      await day1Later.service.recordRun(
        'involve',
        { kind: 'ok', ingested: 2, failedOrders: ['7001'] },
        at(12),
      );
      const day2 = health({
        failed_orders: [
          { conversion_id: '7001', runs: 3, last_failed_at: at(12) },
        ],
      });
      await day2.service.recordRun(
        'involve',
        { kind: 'ok', ingested: 2, failedOrders: ['7001'] },
        at(24),
      );

      const occurrence = (h: ReturnType<typeof health>) =>
        h.opsAlerts.dispatch.mock.calls.map(
          ([input]) => (input as { occurrenceId: string }).occurrenceId,
        );
      // 00:00Z and 12:00Z on 15 Nov are both 15 Nov in Bangkok; 00:00Z on
      // 16 Nov is the next Bangkok day.
      expect([
        occurrence(day1),
        occurrence(day1Later),
        occurrence(day2),
      ]).toEqual([
        ['partner-reread-stuck-orders:involve:2026-11-15'],
        ['partner-reread-stuck-orders:involve:2026-11-15'],
        ['partner-reread-stuck-orders:involve:2026-11-16'],
      ]);
      expect(day2.opsAlerts.dispatch.mock.calls[0][0]).toMatchObject({
        vars: { stuckOrders: '7001', stuckRuns: '4' },
      });
    });

    it('more stuck orders than the email lists: it names 20, counts the rest, and gives the run total, which shows failures past the 50 kept', async () => {
      const ids = (from: number, to: number) =>
        Array.from({ length: to - from }, (_, i) => String(from + i));
      const { service, opsAlerts } = health({
        failed_orders: ids(0, 50).map((conversion_id) => ({
          conversion_id,
          runs: 1,
          last_failed_at: at(-12),
        })),
      });

      await service.recordRun(
        'involve',
        { kind: 'ok', ingested: 60, failedOrders: ids(0, 60) },
        t0,
      );

      expect(opsAlerts.dispatch.mock.calls[0][0]).toMatchObject({
        vars: {
          stuckOrders: ids(0, 20).join(', '),
          stuckOverflow: '30',
          stuckRuns: '2',
          failedThisRun: '60',
        },
      });
      expect(warnings()).toContain(
        `partner_reread_orders_stuck partner=involve conversion_ids=${ids(0, 20).join(',')} stuck=50 runs_at_least=2 failed_this_run=60`,
      );
    });

    it('a skipped run keeps the stored orders untouched, and a run with no failed order and none stored writes no new field', async () => {
      const stored = [
        { conversion_id: '7001', runs: 1, last_failed_at: at(-1) },
      ];
      const skipped = health({ failed_orders: stored });
      await skipped.service.recordRun(
        'involve',
        { kind: 'skipped', reason: 'switch_on_gate_or_credentials_missing' },
        t0,
      );
      expect(savedOrders(skipped.healthModel)).toEqual(stored);

      const clean = health();
      await clean.service.recordRun('involve', { kind: 'ok', ingested: 1 }, t0);
      expect(
        clean.healthModel.updateOne.mock.calls[0][1].$set,
      ).not.toHaveProperty('failed_orders');
    });

    it('the email names the orders as a list, gives the run total, says nothing was paid or changed, and shows no variable name', () => {
      const rendered = renderOpsAlertEvent(
        'ops.conversion.partner_reread_unhealthy',
        {
          partner: 'Involve Asia',
          stuckOrders: '7001, 7002',
          stuckRuns: '2',
          failedThisRun: '57',
          occurredAt: '2026-11-15T00:00:00.000Z',
        },
      );

      expect(rendered.subject).toBe(
        'Involve Asia: 2 orders could not be saved on 2 or more reads',
      );
      expect(rendered.text).toContain('• 7001');
      expect(rendered.text).toContain('• 7002');
      expect(rendered.rows).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            label: 'Orders that failed on the last read',
            value: '57',
          }),
        ]),
      );
      expect(rendered.text).toContain('Nothing was paid or changed');
      expect(rendered.text).toContain('once a day');
      expect(rendered.text).toContain('error type and its database code');
      expect(rendered.text).not.toContain('Failed runs in a row');
      expect(rendered.text).not.toMatch(/_[A-Za-z]/);
    });
  });
});
