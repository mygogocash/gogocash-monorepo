import { Logger } from '@nestjs/common';
import { Types } from 'mongoose';

import { registerSchedulerLockHolder } from 'src/common/legacy-cron-gate';
import {
  type WriteFence,
  WriteFenceLostError,
  currentWriteFence,
  registerSchedulerFenceSource,
} from 'src/common/scheduler-lock/scheduler-fence';
import { renderOpsAlertEvent } from 'src/ops-alert/ops-alert-event.catalog';
import { CURRENT_QUEST_SCORE_SCOPE } from 'src/tasks/quest-conversion-score-operator';

import { JobService } from './cronjob/job.service';
import {
  PARTNER_REREAD_ORDER_ALERT_AFTER,
  PARTNER_REREAD_ORDER_FORGET_AFTER_MS,
  foldFailedOrders,
} from './cronjob/partner-reread-health';
import { PartnerRereadHealthService } from './cronjob/partner-reread-health.service';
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
        });

        expect(ingest.upsertFromAuthoritativePull).toHaveBeenCalledTimes(3);
        // The id and the error's name only: never its message.
        expect(errors()).toEqual([
          'involve_pull_row_failed conversion_id=7001 reason=Error',
        ]);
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

    it('handleCron hands the failed orders to the partner health, and nothing extra when none failed', async () => {
      const recordRun = jest.fn(async () => ({ alert: null }));
      const failing = new TasksService(
        {
          syncConversion: jest.fn(async () => ({
            ingested: 2,
            failedConversionIds: ['7001'],
          })),
        } as never,
        {} as never,
        undefined,
        { recordRun } as never,
      );
      await failing.handleCron();
      expect(recordRun).toHaveBeenLastCalledWith('involve', {
        kind: 'ok',
        ingested: 2,
        failedOrders: ['7001'],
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
  });

  describe('an order that fails again is emailed to ops once (partner health, A3 review M1)', () => {
    const t0 = new Date('2026-11-15T00:00:00.000Z');
    const HOUR = 60 * 60 * 1000;
    const at = (hours: number) => new Date(t0.getTime() + hours * HOUR);

    it('counts each order per run it failed in and names it once, on the run that reaches the threshold', () => {
      expect(PARTNER_REREAD_ORDER_ALERT_AFTER).toBe(2);
      const first = foldFailedOrders([], ['7001', '7002', '7001'], t0);
      expect(first.alertFor).toEqual([]);
      const second = foldFailedOrders(first.streaks, ['7001'], at(12));
      expect(second.alertFor).toEqual(['7001']);
      const third = foldFailedOrders(second.streaks, ['7001'], at(24));
      expect(third.alertFor).toEqual([]);
      expect(
        third.streaks.map(({ conversionId, runs }) => [conversionId, runs]),
      ).toEqual([
        ['7001', 3],
        ['7002', 1],
      ]);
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
        healthModel as never,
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

    it('the second failure of the same order sends one email naming its partner id and the runs, and logs ids and counts only', async () => {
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
        occurrenceId: expect.stringMatching(
          /^partner-reread-stuck-orders:involve:2026-11-15:[0-9a-f]{16}$/,
        ),
        vars: {
          partner: 'Involve Asia',
          stuckOrders: '7001',
          stuckRuns: '2',
          occurredAt: t0.toISOString(),
        },
      });
      expect(
        (Logger.prototype.warn as unknown as jest.SpyInstance).mock.calls.map(
          ([line]) => String(line),
        ),
      ).toContain(
        'partner_reread_orders_stuck partner=involve conversion_ids=7001 runs=2',
      );
    });

    it('a run where the order fails a third time sends no second email', async () => {
      const { service, opsAlerts } = health({
        failed_orders: [
          { conversion_id: '7001', runs: 2, last_failed_at: at(-12) },
        ],
      });

      await service.recordRun(
        'involve',
        { kind: 'ok', ingested: 2, failedOrders: ['7001'] },
        t0,
      );

      expect(opsAlerts.dispatch).not.toHaveBeenCalled();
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

    it('the email names the orders as a list, says nothing was paid or changed, and shows no variable name', () => {
      const rendered = renderOpsAlertEvent(
        'ops.conversion.partner_reread_unhealthy',
        {
          partner: 'Involve Asia',
          stuckOrders: '7001, 7002',
          stuckRuns: '2',
          occurredAt: '2026-11-15T00:00:00.000Z',
        },
      );

      expect(rendered.subject).toBe(
        'Involve Asia: 2 orders could not be saved on 2 reads in a row',
      );
      expect(rendered.text).toContain('• 7001');
      expect(rendered.text).toContain('• 7002');
      expect(rendered.text).toContain('Nothing was paid or changed');
      expect(rendered.text).not.toContain('Failed runs in a row');
      expect(rendered.text).not.toMatch(/_[A-Za-z]/);
    });
  });
});
