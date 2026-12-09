import { ConflictException, ServiceUnavailableException } from '@nestjs/common';

import { HQ_ACCESS } from '../../scope/admin-geo-scope';
import type { QuarantineEvidenceLookups } from 'src/involve/quarantine-evidence';
import type { MyCashbackObservation } from 'src/user/mycashback-adjudication-observations';

import { AdminMoneyOperationsService } from '../admin-money-operations.service';
import {
  AdminMoneyOperationsPort,
  type MoneyOperationClaimRow,
  type MoneyOperationConversionRow,
  type MoneyOperationOutcome,
  type MoneyOperationPage,
  type MoneyOperationPreviewRow,
  type MoneyOperationRunRow,
  type NewMoneyOperationPreview,
  type NewMoneyOperationRun,
} from '../admin-money-operations.port';
import {
  type AdminMoneyOperationsContractHarness,
  idOf,
  type StoredRow,
} from '../admin-money-operations.port.contract';

/**
 * #6405 Part 4a: `AdminMoneyOperationsService` sends its run journal and
 * preview calls through `AdminMoneyOperationsPort` (the port, its MongoDB
 * adapter and its contract are Part 3). This suite drives the service's own
 * public methods (the "Refresh these conversion IDs" preview and apply, which
 * pass through every journal and preview call) and reads the journal outside
 * the service. It runs on two stores, from the port's two contract specs:
 *
 * - `admin-money-operations.port.contract.fake.spec.ts` (CI): the MongoDB
 *   adapter over the in-memory models of Part 3;
 * - `admin-money-operations.port.contract.mongo.spec.ts`: the MongoDB adapter
 *   on a real replica set (`npm run test:mongo`).
 *
 * The service gets the port behind a guard that throws on anything but a
 * port method, so a service that still reaches a model call itself
 * (`findOne`, `create`, `updateOne`, `updateMany`, `createIndexes`) fails
 * here. Every model and service it must not touch for these routes throws
 * the same way. Our stored Involve statuses and the per-ID re-read are
 * stand-ins: since #6405 Part 4b the status read is a port call, which the
 * stepping port answers from those statuses (the conversion reads have their
 * own suite, `admin-money-operations-conversion-reads-switch.scenarios.ts`).
 */

type Row = Record<string, unknown>;

const ADMIN = { id: 'admin-1', label: 'ops@gogocash.co' };
const OTHER_ADMIN = { id: 'admin-2', label: 'finance@gogocash.co' };
const REASON = 'Involve fixed these approvals (ticket IA-88213)';
const MINUTE = 60_000;
/** The stale time of every run but a month re-read or partner refresh. */
const OPERATION_STALE_MINUTES = 30;
/** The stale time of a partner refresh's run (`REFRESH_LOCK_STALE_MS`). */
const PARTNER_REFRESH_STALE_MINUTES = 90;
const ROUNDS = 5;

const PORT_METHODS = new Set<string>([
  'ensureIndexes',
  'insertPreview',
  'findPreview',
  'findRun',
  'findRunningRun',
  'startRun',
  'pushRunProgress',
  'finishRun',
  'recordLateOutcome',
  'abandonStaleRun',
  // #6405 Part 4b: answered by the stepping port from our stored statuses.
  'findInvolveConversionStatus',
]);

/** The port, with every other member refused: a model call is not a port call. */
function guarded(port: AdminMoneyOperationsPort): AdminMoneyOperationsPort {
  return new Proxy(port, {
    get(target, key) {
      if (typeof key === 'symbol') return undefined;
      if (!PORT_METHODS.has(key)) {
        throw new Error(
          `AdminMoneyOperationsService reached the run or preview model (${key}) itself, not through AdminMoneyOperationsPort`,
        );
      }
      const value = Reflect.get(target, key) as (...args: unknown[]) => unknown;
      return value.bind(target);
    },
  });
}

/** A collaborator these routes must not reach: every member throws. */
function unreachable(name: string): unknown {
  return new Proxy(
    {},
    {
      get(_target, key) {
        if (typeof key === 'symbol') return undefined;
        throw new Error(
          `AdminMoneyOperationsService reached ${name} (${key}) on a route that does not use it`,
        );
      },
    },
  );
}

/** Every port call passes through; a test may step in before one. */
class SteppingPort extends AdminMoneyOperationsPort {
  beforeEnsureIndexes: (() => Promise<void>) | null = null;
  beforeStartRun: ((row: NewMoneyOperationRun) => Promise<void>) | null = null;

  constructor(
    private readonly inner: AdminMoneyOperationsPort,
    /** Our stored Involve status per conversion_id. */
    private readonly statuses: Map<string, string>,
  ) {
    super();
  }

  async ensureIndexes(): Promise<void> {
    const step = this.beforeEnsureIndexes;
    this.beforeEnsureIndexes = null;
    if (step) await step();
    return this.inner.ensureIndexes();
  }
  insertPreview(row: NewMoneyOperationPreview): Promise<void> {
    return this.inner.insertPreview(row);
  }
  findPreview(token: string): Promise<MoneyOperationPreviewRow | null> {
    return this.inner.findPreview(token);
  }
  findRun(key: string): Promise<MoneyOperationRunRow | null> {
    return this.inner.findRun(key);
  }
  findRunningRun(lockKey: string): Promise<MoneyOperationRunRow | null> {
    return this.inner.findRunningRun(lockKey);
  }
  async startRun(row: NewMoneyOperationRun): Promise<'started' | 'duplicate'> {
    const step = this.beforeStartRun;
    this.beforeStartRun = null;
    if (step) await step(row);
    return this.inner.startRun(row);
  }
  pushRunProgress(key: string, entry: Record<string, unknown>): Promise<void> {
    return this.inner.pushRunProgress(key, entry);
  }
  finishRun(
    key: string,
    outcome: MoneyOperationOutcome,
  ): Promise<'finished' | 'not_running'> {
    return this.inner.finishRun(key, outcome);
  }
  recordLateOutcome(
    key: string,
    outcome: MoneyOperationOutcome,
  ): Promise<void> {
    return this.inner.recordLateOutcome(key, outcome);
  }
  abandonStaleRun(key: string, startedBefore: Date, now: Date): Promise<void> {
    return this.inner.abandonStaleRun(key, startedBefore, now);
  }
  async findInvolveConversionStatus(
    conversionId: number,
  ): Promise<{ conversion_status?: unknown } | null> {
    const status = this.statuses.get(String(conversionId));
    return status === undefined ? null : { conversion_status: status };
  }
  findHeldConversions(
    reasons: readonly string[],
    limit: number,
  ): Promise<MoneyOperationConversionRow[]> {
    return this.inner.findHeldConversions(reasons, limit);
  }
  findHeldConversionPage(
    flagReason: string,
    page: MoneyOperationPage,
  ): Promise<{ rows: MoneyOperationConversionRow[]; total: number }> {
    return this.inner.findHeldConversionPage(flagReason, page);
  }
  findOpenClaims(
    limit: number,
    maxTimeMs: number,
  ): Promise<MoneyOperationClaimRow[]> {
    return this.inner.findOpenClaims(limit, maxTimeMs);
  }
  findInvolveConversionOrderKeys(
    conversionId: string,
  ): Promise<MoneyOperationConversionRow | null> {
    return this.inner.findInvolveConversionOrderKeys(conversionId);
  }
  countConversionsMadeBetween(filter: {
    source: string;
    from: Date;
    to: Date;
    offerId?: number;
  }): Promise<number> {
    return this.inner.countConversionsMadeBetween(filter);
  }
  findConversion(
    conversionId: string,
  ): Promise<MoneyOperationConversionRow | null> {
    return this.inner.findConversion(conversionId);
  }
  aggregateCohortStats(cohort: string): Promise<Record<string, unknown>[]> {
    return this.inner.aggregateCohortStats(cohort);
  }
  listStrandedMyCashbackAccounts(): Promise<Record<string, unknown>[]> {
    return this.inner.listStrandedMyCashbackAccounts();
  }
  findMemberUsernamesByIds(
    ids: readonly unknown[],
  ): Promise<Array<{ _id: unknown; username?: unknown }>> {
    return this.inner.findMemberUsernamesByIds(ids);
  }
  findContestUsersByIds(
    ids: readonly string[],
  ): Promise<Record<string, unknown>[]> {
    return this.inner.findContestUsersByIds(ids);
  }
  quarantineEvidenceLookups(clicks: boolean): QuarantineEvidenceLookups {
    return this.inner.quarantineEvidenceLookups(clicks);
  }
  observeMyCashbackAccount(accountId: string): Promise<MyCashbackObservation> {
    return this.inner.observeMyCashbackAccount(accountId);
  }
  runInTransaction<T>(work: (txSession: unknown) => Promise<T>): Promise<T> {
    return this.inner.runInTransaction(work);
  }
  adjudicateMyCashbackLink(input: {
    userId: string;
    accountId: string;
    linkedBy: string;
    afterLink?: (txSession: unknown) => Promise<void>;
  }): Promise<'linked' | 'user_gained_link' | 'account_already_owned'> {
    return this.inner.adjudicateMyCashbackLink(input);
  }
}

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

const tick = () => new Promise((resolve) => setImmediate(resolve));

/** Index shapes as comparable strings, in any order. */
const sorted = (shapes: unknown[]) =>
  shapes.map((shape) => JSON.stringify(shape)).sort();

/** The answer's `code`, from a ConflictException's body, or the error. */
async function refusal(answer: Promise<unknown>): Promise<Row> {
  try {
    await answer;
  } catch (error) {
    if (error instanceof ConflictException) {
      return error.getResponse() as Row;
    }
    throw error;
  }
  throw new Error('expected a refusal, got an answer');
}

function pick(row: Row | undefined, keys: readonly string[]): Row {
  const out: Row = {};
  for (const key of keys) {
    if (row && Object.prototype.hasOwnProperty.call(row, key)) {
      out[key] = row[key];
    }
  }
  return out;
}

const RUN_FIELDS = [
  'idempotency_key',
  'operation',
  'lock_key',
  'status',
  'actor_id',
  'actor_label',
  'reason',
  'params_key',
  'preview_token',
] as const;

const paramsKeyOf = (ids: readonly string[]) =>
  `{"conversion_ids":[${ids.map((id) => JSON.stringify(id)).join(',')}]}`;
const lockKeyOf = (ids: readonly string[]) =>
  `reread:involve:ids:${[...ids].sort().join(',')}`;

export function describeAdminMoneyOperationsJournalSwitch(
  label: string,
  harness: () => AdminMoneyOperationsContractHarness,
): void {
  describe(`AdminMoneyOperationsService sends its journal and preview calls through the port (${label}, #6405 Part 4a)`, () => {
    let h: AdminMoneyOperationsContractHarness;
    let keySeq = 0;
    const key = () => `idem-p4a-${String(++keySeq).padStart(6, '0')}`;

    // A shell that exports INVOLVE_RECONCILIATION_ENABLED=false (the Mongo
    // runner keeps it) would answer 403 before any call reaches the port.
    let originalSwitch: string | undefined;

    beforeEach(async () => {
      originalSwitch = process.env.INVOLVE_RECONCILIATION_ENABLED;
      delete process.env.INVOLVE_RECONCILIATION_ENABLED;
      h = harness();
      await h.reset();
    });

    afterEach(() => {
      if (originalSwitch === undefined) {
        delete process.env.INVOLVE_RECONCILIATION_ENABLED;
      } else {
        process.env.INVOLVE_RECONCILIATION_ENABLED = originalSwitch;
      }
    });

    /** One API process over the store under test. */
    function build() {
      /** Our stored Involve status per conversion_id. */
      const stored = new Map<string, string>();
      const port = new SteppingPort(h.port(), stored);
      const syncCalls: string[] = [];
      const activity: Row[] = [];
      let onSync: (id: string) => Promise<void> = async () => undefined;
      let activityFails = false;
      const jobService = {
        syncConversionByConversionId: async (id: string) => {
          syncCalls.push(id);
          await onSync(id);
        },
      };
      const adminActivity = {
        append: async (entry: Row) => {
          if (activityFails) throw new Error('activity write failed');
          activity.push(entry);
        },
      };
      const service = new AdminMoneyOperationsService(
        guarded(port) as never,
        unreachable('AdminService') as never,
        unreachable('ConversionIngestService') as never,
        jobService as never,
        adminActivity as never,
      );
      return {
        service,
        port,
        stored,
        syncCalls,
        activity,
        set onSync(fn: (id: string) => Promise<void>) {
          onSync = fn;
        },
        failActivity() {
          activityFails = true;
        },
      };
    }

    type Ctx = ReturnType<typeof build>;

    const preview = (ctx: Ctx, ids: string[], actor = ADMIN) =>
      ctx.service.previewInvolveRereadIds(
        { conversion_ids: ids },
        actor,
        HQ_ACCESS,
      );

    const apply = (
      ctx: Ctx,
      ids: string[],
      idempotencyKey: string,
      previewToken: string,
      actor = ADMIN,
    ) =>
      ctx.service.applyInvolveRereadIds(
        {
          conversion_ids: ids,
          reason: REASON,
          confirm: true,
          preview_token: previewToken,
          idempotency_key: idempotencyKey,
        },
        actor,
        HQ_ACCESS,
      );

    /** A run already in the journal, as another process left it. */
    const seedRun = (
      n: number,
      idempotencyKey: string,
      ids: string[],
      fields: Row,
    ) =>
      h.seedRuns([
        {
          id: idOf(n),
          idempotency_key: idempotencyKey,
          operation: 'involve.reread_ids',
          lock_key: lockKeyOf(ids),
          status: 'running',
          actor_id: ADMIN.id,
          actor_label: ADMIN.label,
          reason: REASON,
          params_key: paramsKeyOf(ids),
          preview_token: 'tok-seeded',
          started_at: new Date(),
          progress: [],
          ...fields,
        },
      ]);

    const runOf = async (idempotencyKey: string): Promise<StoredRow> => {
      const found = (await h.storedRuns()).filter(
        (run) => run.idempotency_key === idempotencyKey,
      );
      expect(found).toHaveLength(1);
      return found[0];
    };

    const minutesAgo = (minutes: number) =>
      new Date(Date.now() - minutes * MINUTE);

    describe('previews', () => {
      it('builds the run and preview fences on the first preview, then saves the preview through the port', async () => {
        const built = await h.indexes();
        await h.dropIndexes();
        expect(await h.indexes()).toEqual({ runs: [], previews: [] });
        const ctx = build();

        const answer = await preview(ctx, ['101', '102']);

        const now = await h.indexes();
        expect(sorted(now.runs)).toEqual(sorted(built.runs));
        expect(sorted(now.previews)).toEqual(sorted(built.previews));
        const previews = await h.storedPreviews();
        expect(previews).toHaveLength(1);
        expect(
          pick(previews[0], [
            'token',
            'kind',
            'actor_id',
            'params_key',
            'summary',
          ]),
        ).toEqual({
          token: answer.preview_token,
          kind: 'involve.reread_ids',
          actor_id: ADMIN.id,
          params_key: paramsKeyOf(['101', '102']),
          summary: answer.summary,
        });
        expect(previews[0].state_hash).toMatch(/^[0-9a-f]{64}$/);
        expect((previews[0].expires_at as Date).toISOString()).toBe(
          answer.expires_at,
        );
        expect(await h.storedRuns()).toEqual([]);
      });

      it('answers 503 and saves nothing while the fences cannot be built, then builds them on the next request', async () => {
        const built = await h.indexes();
        expect(built.runs.length).toBeGreaterThan(0);
        expect(built.previews.length).toBeGreaterThan(0);
        await h.dropIndexes();
        expect(await h.indexes()).toEqual({ runs: [], previews: [] });
        const ctx = build();
        ctx.port.beforeEnsureIndexes = async () => {
          throw new Error('index build refused');
        };

        await expect(preview(ctx, ['101'])).rejects.toBeInstanceOf(
          ServiceUnavailableException,
        );
        expect(await h.storedPreviews()).toEqual([]);
        expect(await h.indexes()).toEqual({ runs: [], previews: [] });

        const answer = await preview(ctx, ['101']);
        expect((await h.storedPreviews()).map((row) => row.token)).toEqual([
          answer.preview_token,
        ]);
        const now = await h.indexes();
        expect(sorted(now.runs)).toEqual(sorted(built.runs));
        expect(sorted(now.previews)).toEqual(sorted(built.previews));
      });
    });

    describe('an apply', () => {
      it('runs on its own preview and journals the run: started with its fields, each ID as it lands, then completed', async () => {
        const ctx = build();
        ctx.stored.set('101', 'pending');
        ctx.stored.set('102', 'pending');
        ctx.onSync = async (id) => {
          if (id === '101') ctx.stored.set('101', 'approved');
        };
        const shown = await preview(ctx, ['101', '102']);
        const k = key();

        const answer = await apply(ctx, ['101', '102'], k, shown.preview_token);

        const rows = [
          {
            conversion_id: '101',
            ok: true,
            outcome: 'changed',
            before: 'pending',
            after: 'approved',
          },
          {
            conversion_id: '102',
            ok: true,
            outcome: 'unchanged',
            before: 'pending',
            after: 'pending',
          },
        ];
        expect(answer).toEqual({
          results: rows,
          read: 2,
          operation_status: 'completed',
          idempotency_key: k,
          replayed: false,
        });
        expect(ctx.syncCalls).toEqual(['101', '102']);
        const run = await runOf(k);
        expect(pick(run, RUN_FIELDS)).toEqual({
          idempotency_key: k,
          operation: 'involve.reread_ids',
          lock_key: lockKeyOf(['101', '102']),
          status: 'completed',
          actor_id: ADMIN.id,
          actor_label: ADMIN.label,
          reason: REASON,
          params_key: paramsKeyOf(['101', '102']),
          preview_token: shown.preview_token,
        });
        expect(run.progress).toEqual(rows);
        expect(run.result).toEqual({ results: rows, read: 2 });
        expect(run.before).toEqual({ '101': 'pending', '102': 'pending' });
        expect(run.after).toEqual({ '101': 'approved', '102': 'pending' });
        expect(run.started_at).toBeInstanceOf(Date);
        expect(run.finished_at).toBeInstanceOf(Date);
        expect(run).not.toHaveProperty('error');
      });

      it('keeps each ID on its own run only, in order, while the run is still going', async () => {
        const ctx = build();
        const shownA = await preview(ctx, ['201']);
        const kA = key();
        await apply(ctx, ['201'], kA, shownA.preview_token);
        const kB = key();
        const progressSeen: unknown[] = [];
        ctx.onSync = async (id) => {
          if (id === '302') progressSeen.push((await runOf(kB)).progress);
        };
        const shownB = await preview(ctx, ['301', '302']);

        await apply(ctx, ['301', '302'], kB, shownB.preview_token);

        expect(progressSeen).toEqual([
          [
            {
              conversion_id: '301',
              ok: true,
              outcome: 'not_stored',
              before: null,
              after: null,
            },
          ],
        ]);
        expect(
          ((await runOf(kA)).progress as Row[]).map((row) => row.conversion_id),
        ).toEqual(['201']);
        expect(
          ((await runOf(kB)).progress as Row[]).map((row) => row.conversion_id),
        ).toEqual(['301', '302']);
      });

      it("refuses another admin's preview and a token never saved, and journals nothing", async () => {
        const ctx = build();
        const shown = await preview(ctx, ['101']);

        expect(
          (
            await refusal(
              apply(ctx, ['101'], key(), shown.preview_token, OTHER_ADMIN),
            )
          ).code,
        ).toBe('PREVIEW_REQUIRED');
        expect(
          (await refusal(apply(ctx, ['101'], key(), 'never-saved'))).code,
        ).toBe('PREVIEW_REQUIRED');
        expect(
          (await refusal(apply(ctx, ['102'], key(), shown.preview_token))).code,
        ).toBe('PREVIEW_REQUIRED');

        expect(await h.storedRuns()).toEqual([]);
        expect(ctx.syncCalls).toEqual([]);
      });

      it('journals a run whose work fails as failed with the error, and its request id then answers failed earlier', async () => {
        const ctx = build();
        ctx.failActivity();
        const shown = await preview(ctx, ['101']);
        const k = key();

        await expect(
          apply(ctx, ['101'], k, shown.preview_token),
        ).rejects.toThrow('activity write failed');

        const run = await runOf(k);
        expect(run.status).toBe('failed');
        expect(run.error).toBe('activity write failed');
        expect(run.finished_at).toBeInstanceOf(Date);
        const again = await refusal(
          apply(ctx, ['101'], k, shown.preview_token),
        );
        expect(again).toEqual({
          code: 'OPERATION_FAILED_EARLIER',
          message:
            'This attempt failed earlier. Check the record, then preview it again.',
        });
        expect(ctx.syncCalls).toEqual([]);
      });
    });

    describe('a request id already used', () => {
      it('replays the stored answer without reading again, even once the preview is gone', async () => {
        const ctx = build();
        ctx.stored.set('101', 'pending');
        const shown = await preview(ctx, ['101']);
        const k = key();
        const first = await apply(ctx, ['101'], k, shown.preview_token);

        const second = await apply(ctx, ['101'], k, 'a-token-never-saved');

        expect(second).toEqual({ ...first, replayed: true });
        expect(ctx.syncCalls).toEqual(['101']);
        expect(ctx.activity).toHaveLength(2);
        expect(await h.storedRuns()).toHaveLength(1);
      });

      it('is refused for other IDs and ends nothing', async () => {
        const ctx = build();
        const shownA = await preview(ctx, ['101']);
        const k = key();
        await apply(ctx, ['101'], k, shownA.preview_token);
        const shownB = await preview(ctx, ['102']);

        expect(
          (await refusal(apply(ctx, ['102'], k, shownB.preview_token))).code,
        ).toBe('IDEMPOTENCY_KEY_REUSED');
        expect(ctx.syncCalls).toEqual(['101']);
        expect((await runOf(k)).status).toBe('completed');
      });

      it('ends its own run once it is past its stale time, and answers failed earlier', async () => {
        const ctx = build();
        const k = key();
        await seedRun(1, k, ['101'], {
          started_at: minutesAgo(OPERATION_STALE_MINUTES + 1),
        });

        const answer = await refusal(
          apply(ctx, ['101'], k, 'a-token-never-saved'),
        );

        expect(answer.code).toBe('OPERATION_FAILED_EARLIER');
        expect(answer.message).toContain('stopped before it finished');
        const run = await runOf(k);
        expect(pick(run, ['status', 'error'])).toEqual({
          status: 'abandoned',
          error: 'lock expired',
        });
        expect(run.finished_at).toBeInstanceOf(Date);
        expect(ctx.syncCalls).toEqual([]);
      });

      it('leaves its own run inside its stale time running, and answers still running', async () => {
        const ctx = build();
        const k = key();
        await seedRun(1, k, ['101'], {
          started_at: minutesAgo(OPERATION_STALE_MINUTES - 5),
        });

        const answer = await refusal(
          apply(ctx, ['101'], k, 'a-token-never-saved'),
        );

        expect(answer).toEqual({
          code: 'OPERATION_IN_PROGRESS',
          message:
            'This change is still running. Refresh in a moment to see the result.',
        });
        expect((await runOf(k)).status).toBe('running');
      });
    });

    describe('the one-run-per-target lock', () => {
      it('refuses a second request id on the same IDs while the first runs, and journals only the first', async () => {
        const ctx = build();
        const held = deferred();
        const inWork = deferred();
        ctx.onSync = async () => {
          inWork.resolve();
          await held.promise;
        };
        const shown = await preview(ctx, ['101']);
        const kA = key();
        const first = apply(ctx, ['101'], kA, shown.preview_token);
        await inWork.promise;

        const kB = key();
        const second = await refusal(
          apply(ctx, ['101'], kB, shown.preview_token),
        );
        held.resolve();
        await first;

        expect(second).toEqual({
          code: 'OPERATION_IN_PROGRESS',
          message:
            'Another admin is already running this on the same record. Nothing was written. Refresh and check the result.',
        });
        expect(ctx.syncCalls).toEqual(['101']);
        expect(
          (await h.storedRuns()).map((run) => [
            run.idempotency_key,
            run.status,
          ]),
        ).toEqual([[kA, 'completed']]);
      });

      it('ends a holder past its stale time, then runs the new request id', async () => {
        const ctx = build();
        await seedRun(1, 'crashed-run', ['101'], {
          started_at: minutesAgo(OPERATION_STALE_MINUTES + 1),
        });
        const shown = await preview(ctx, ['101']);
        const k = key();

        const answer = await apply(ctx, ['101'], k, shown.preview_token);

        expect(answer.replayed).toBe(false);
        const crashed = await runOf('crashed-run');
        expect(pick(crashed, ['status', 'error'])).toEqual({
          status: 'abandoned',
          error: 'lock expired',
        });
        expect(crashed.finished_at).toBeInstanceOf(Date);
        expect((await runOf(k)).status).toBe('completed');
        expect(ctx.syncCalls).toEqual(['101']);
      });

      it('lets a partner refresh holding the lock keep it for its own 90 minutes', async () => {
        const ctx = build();
        await seedRun(1, 'refresh-run', ['101'], {
          operation: 'partner.refresh',
          started_at: minutesAgo(OPERATION_STALE_MINUTES + 1),
        });
        const shown = await preview(ctx, ['101']);
        const k = key();

        expect(
          (await refusal(apply(ctx, ['101'], k, shown.preview_token))).code,
        ).toBe('OPERATION_IN_PROGRESS');
        expect((await runOf('refresh-run')).status).toBe('running');
        expect(
          (await h.storedRuns()).map((run) => run.idempotency_key),
        ).toEqual(['refresh-run']);
        expect(ctx.syncCalls).toEqual([]);
      });

      it('still refuses while a partner refresh holding the lock is a minute inside its 90 minutes', async () => {
        const ctx = build();
        await seedRun(1, 'refresh-run', ['101'], {
          operation: 'partner.refresh',
          started_at: minutesAgo(PARTNER_REFRESH_STALE_MINUTES - 1),
        });
        const shown = await preview(ctx, ['101']);

        const answer = await refusal(
          apply(ctx, ['101'], key(), shown.preview_token),
        );

        expect(answer.code).toBe('OPERATION_IN_PROGRESS');
        expect((await runOf('refresh-run')).status).toBe('running');
        expect(ctx.syncCalls).toEqual([]);
      });

      it('ends a partner refresh holding the lock a minute past its 90 minutes, then runs the new request id', async () => {
        const ctx = build();
        await seedRun(1, 'refresh-run', ['101'], {
          operation: 'partner.refresh',
          started_at: minutesAgo(PARTNER_REFRESH_STALE_MINUTES + 1),
        });
        const shown = await preview(ctx, ['101']);
        const k = key();

        const answer = await apply(ctx, ['101'], k, shown.preview_token);

        expect(answer.replayed).toBe(false);
        const holder = await runOf('refresh-run');
        expect(pick(holder, ['status', 'error'])).toEqual({
          status: 'abandoned',
          error: 'lock expired',
        });
        expect(holder.finished_at).toBeInstanceOf(Date);
        expect((await runOf(k)).status).toBe('completed');
        expect(ctx.syncCalls).toEqual(['101']);
      });

      it(`lets one of two request ids sent at once on one target run, and refuses the other (${ROUNDS} rounds)`, async () => {
        for (let round = 0; round < ROUNDS; round += 1) {
          await h.reset();
          const ctx = build();
          const ids = [String(500 + round)];
          const shown = await preview(ctx, ids);
          const opened = deferred();
          let entered = 0;
          ctx.onSync = async () => {
            entered += 1;
            if (entered === 2) opened.resolve();
            await opened.promise;
          };
          const both = [key(), key()].map((k) =>
            apply(ctx, ids, k, shown.preview_token).finally(() =>
              opened.resolve(),
            ),
          );

          const settled = await Promise.allSettled(both);

          const won = settled.filter((s) => s.status === 'fulfilled');
          const lost = settled.filter(
            (s): s is PromiseRejectedResult => s.status === 'rejected',
          );
          expect(won).toHaveLength(1);
          expect(lost).toHaveLength(1);
          expect(lost[0].reason).toBeInstanceOf(ConflictException);
          expect(
            ((lost[0].reason as ConflictException).getResponse() as Row).code,
          ).toBe('OPERATION_IN_PROGRESS');
          expect(ctx.syncCalls).toEqual(ids);
          expect((await h.storedRuns()).map((run) => run.status)).toEqual([
            'completed',
          ]);
        }
      });
    });

    describe('a race on one request id', () => {
      it('answers from the journal when another process started the same request id first', async () => {
        const ctx = build();
        const shown = await preview(ctx, ['101']);
        const k = key();
        const theirs = { read: 1, results: [], by: 'the other process' };
        ctx.port.beforeStartRun = async (row) => {
          const inner = h.port();
          expect(
            await inner.startRun({ ...row, preview_token: 'tok-theirs' }),
          ).toBe('started');
          await inner.finishRun(row.idempotency_key, {
            status: 'completed',
            result: theirs,
            finished_at: new Date(),
          });
        };

        const answer = await apply(ctx, ['101'], k, shown.preview_token);

        expect(answer).toEqual({
          ...theirs,
          operation_status: 'completed',
          idempotency_key: k,
          replayed: true,
        });
        expect(ctx.syncCalls).toEqual([]);
        expect(ctx.activity).toEqual([]);
        expect((await runOf(k)).preview_token).toBe('tok-theirs');
      });

      it(`runs one of two applies of one request id sent at once, and the other runs nothing (${ROUNDS} rounds)`, async () => {
        for (let round = 0; round < ROUNDS; round += 1) {
          await h.reset();
          const ctx = build();
          const ids = [String(700 + round)];
          ctx.onSync = async () => {
            await tick();
          };
          const shown = await preview(ctx, ids);
          const k = key();

          const settled = await Promise.allSettled([
            apply(ctx, ids, k, shown.preview_token),
            apply(ctx, ids, k, shown.preview_token),
          ]);

          const ran = settled.filter(
            (s) =>
              s.status === 'fulfilled' && (s.value as Row).replayed === false,
          );
          expect(ran).toHaveLength(1);
          for (const other of settled) {
            if (other === ran[0]) continue;
            if (other.status === 'fulfilled') {
              expect((other.value as Row).replayed).toBe(true);
            } else {
              expect(
                ((other.reason as ConflictException).getResponse() as Row).code,
              ).toBe('OPERATION_IN_PROGRESS');
            }
          }
          expect(ctx.syncCalls).toEqual(ids);
          expect(
            (await h.storedRuns()).map((run) => [
              run.idempotency_key,
              run.status,
            ]),
          ).toEqual([[k, 'completed']]);
        }
      });
    });

    describe('a run ended as stale while it ran', () => {
      it('stays abandoned; its late finish is kept beside it, and its request id answers that finish', async () => {
        const ctx = build();
        const k = key();
        ctx.stored.set('101', 'pending');
        ctx.onSync = async () => {
          ctx.stored.set('101', 'approved');
          // Another process ends this run as stale while it is still going.
          await h
            .port()
            .abandonStaleRun(k, new Date(Date.now() + MINUTE), new Date());
        };
        const shown = await preview(ctx, ['101']);

        const answer = await apply(ctx, ['101'], k, shown.preview_token);

        const run = await runOf(k);
        expect(pick(run, ['status', 'error'])).toEqual({
          status: 'abandoned',
          error: 'lock expired',
        });
        const late = run.late_outcome as Row;
        expect(pick(late, ['status', 'result', 'before', 'after'])).toEqual({
          status: 'completed',
          result: { results: answer.results, read: 1 },
          before: { '101': 'pending' },
          after: { '101': 'approved' },
        });
        expect(late.finished_at).toBeInstanceOf(Date);

        const again = await apply(ctx, ['101'], k, 'a-token-never-saved');
        expect(again).toEqual({ ...answer, replayed: true });
        expect(ctx.syncCalls).toEqual(['101']);
      });
    });
  });
}
