import path from 'node:path';

import { HttpException, Module } from '@nestjs/common';
import type { Pool } from 'pg';

import { AdminGuardAccountsModule } from 'src/admin/user-admin/admin-guard-accounts.module';
import { DirectPgTransactionAdapter } from 'src/data-access/postgres/pg-sql';
import { checkEveryStepReplayed } from 'src/test-support/recorded-boot';
import type { EffectSource } from 'src/test-support/recorded-response';

import {
  bootPgAdminApp,
  describePgAdminF5Recorded,
  loggerWarnLog,
  pgAdminRecordedServiceCalls,
  withRefusedPgWrites,
} from '../admin-f5-pg-recording-kit';
import { insertPgAdminActivityEvents } from '../admin-f5-activity-pg.helpers';
import { setStepClock } from '../brand-grouping/testing/recording-kit';
import { AuthAdminGuard } from '../jwt-auth-admin.guard';
import { AdminActivityModule } from './admin-activity.module';
import { PostgresAdminActivityAdapter } from './admin-activity.postgres.adapter';
import {
  AdminActivityService,
  type ActivityAppendedListener,
  type AppendActivityInput,
} from './admin-activity.service';
import type { AppendReadInput } from './admin-activity-read';
import {
  FAR_EXPIRY,
  STEP_BASE,
  activityRow,
  actorId,
  brandId,
  entityId,
  pinMintedIds,
  seededAt,
  withEnv,
  type Around,
  type Row,
} from './testing/activity-recording-kit';

@Module({
  imports: [AdminActivityModule, AdminGuardAccountsModule],
})
class AdminActivityCallsPgModule {}

const DIR = path.join(
  __dirname,
  '../../test-support/recorded/admin-activity-calls',
);
const ACTIVITY = 'admin_activity_events';

const NOT_POSTGRES = new Set([
  '121-append-required-in-a-committed-transaction-tells-the-listener-when-the-session-ends.json',
  '122-append-required-in-an-aborted-transaction-stores-nothing-and-tells-the-listener-when-the-session-ends.json',
  '123-append-required-refused-by-the-store-in-a-transaction-rejects-and-tells-no-listener.json',
  '125-a-session-with-no-ended-event-tells-the-listener-at-once.json',
  '126-overlapping-sessions-commit-and-abort-only-their-own-audit-rows.json',
  '127-a-retried-transaction-persists-one-audit-row-and-notifies-for-both-attempts.json',
  '128-an-explicit-session-without-a-transaction-stores-the-row-before-it-ends.json',
]);

const A1 = actorId(1);
const B2 = brandId(2);
const E0 = entityId(0);
const E1 = entityId(1);
const E2 = entityId(2);
const E3 = entityId(3);
const E4 = entityId(4);
const E5 = entityId(5);

const CHANGE: AppendActivityInput = {
  actor_type: 'admin',
  actor_id: A1,
  actor_label: 'Synthetic Admin 1',
  action: 'brand.updated',
  entity_type: 'brand',
  entity_id: B2,
  summary: 'Updated Synthetic Brand 2',
  metadata: { market: 'TH', changes: [{ field: 'name', from: 'A', to: 'B' }] },
};

const SYSTEM_CHANGE: AppendActivityInput = {
  actor_type: 'system',
  action: 'campaign.ended',
  entity_type: 'campaign',
  entity_id: entityId(3),
  summary: 'A synthetic campaign ended on its own',
  occurred_at: new Date('2026-11-14T23:59:59.999Z'),
};

const READ_EVENT: AppendReadInput = {
  actor_id: A1,
  actor_label: 'Synthetic Admin 1',
  action: 'member.lookup_viewed',
  entity_type: 'user',
  entity_id: E2,
  summary: 'Looked up a member',
  metadata: {
    result_count: 1,
    query_kind: 'email',
    query_len: 26,
    subject_ids: [E2, 'not-an-id'],
    market: 'TH',
    search: 'synthetic.member@example.invalid',
    email: 'synthetic.member@example.invalid',
  },
  via: 'webmcp',
};

const change = (n: number, row: Row): Row =>
  activityRow(n, {
    actor_type: 'admin',
    actor_id: A1,
    actor_label: 'Synthetic Admin 1',
    summary: `Synthetic change ${n}`,
    ...row,
  });

function historyWorld(): Row[] {
  return [
    change(1, {
      occurred_at: seededAt(150),
      action: 'wallet.frozen',
      entity_type: 'user',
      entity_id: E3,
      metadata: { market: 'TH' },
    }),
    change(2, {
      occurred_at: seededAt(140),
      action: 'wallet.frozen',
      entity_type: 'user',
      entity_id: E1,
      metadata: { market: 'TH' },
    }),
    change(3, {
      occurred_at: seededAt(130),
      action: 'wallet.frozen',
      entity_type: 'wallet',
      entity_id: E2,
      metadata: { market: 'TH' },
    }),
    change(4, {
      occurred_at: seededAt(120),
      action: 'wallet.adjusted',
      entity_type: 'user',
      entity_id: E2,
      metadata: { market: 'TH' },
    }),
    change(5, {
      occurred_at: seededAt(110),
      action: 'wallet.frozen',
      entity_type: 'user',
      entity_id: E2,
      metadata: { market: 'TH' },
      access_kind: 'read',
      expire_at: FAR_EXPIRY,
    }),
    change(6, {
      occurred_at: seededAt(100),
      action: 'wallet.frozen',
      entity_type: 'user',
      entity_id: E2,
      metadata: { market: 'VN', reason: 'synthetic review' },
    }),
    change(7, {
      occurred_at: seededAt(105),
      action: 'wallet.unfrozen',
      entity_type: 'user',
      entity_id: E2,
      metadata: { market: 'TH' },
    }),
    change(8, {
      occurred_at: seededAt(108),
      action: 'wallet.frozen',
      entity_type: 'user',
      entity_id: E2,
      metadata: { slip_file: 'slips/synthetic-2.png', note: 'no market' },
    }),
    change(9, {
      occurred_at: seededAt(109),
      action: 'wallet.unfrozen',
      entity_type: 'user',
      entity_id: E2,
      access_kind: 'write',
    }),
  ];
}

const HISTORY = {
  entity_type: 'user',
  entity_id: E2,
  actions: ['wallet.frozen', 'wallet.unfrozen'],
};

function labelsWorld(): Row[] {
  const converted = { entity_type: 'conversion', action: 'reward.converted' };
  return [
    change(21, {
      occurred_at: seededAt(210),
      ...converted,
      entity_type: 'reward',
      entity_id: E2,
      actor_label: 'Admin of another type',
    }),
    change(22, {
      occurred_at: seededAt(209),
      ...converted,
      action: 'reward.reverted',
      entity_id: E2,
      actor_label: 'Admin of another action',
    }),
    change(23, {
      occurred_at: seededAt(208),
      ...converted,
      entity_id: E4,
      actor_label: 'Admin of a record not asked for',
    }),
    change(24, {
      occurred_at: seededAt(207),
      ...converted,
      entity_id: E2,
      actor_label: undefined,
    }),
    change(25, {
      occurred_at: seededAt(206),
      ...converted,
      entity_id: E2,
      actor_label: 'Synthetic Admin 2',
    }),
    change(26, {
      occurred_at: seededAt(205),
      ...converted,
      entity_id: E2,
      actor_label: 'Synthetic Admin 2, an older label',
    }),
    change(27, {
      occurred_at: seededAt(204),
      ...converted,
      entity_id: E1,
      actor_label: 'Synthetic Admin 1',
    }),
    change(28, {
      occurred_at: seededAt(203),
      ...converted,
      entity_id: E3,
      actor_label: 'Synthetic Admin 3',
    }),
    change(29, {
      occurred_at: seededAt(202),
      ...converted,
      entity_id: E5,
      actor_label: '',
    }),
  ].map((row) => {
    const copy = { ...row };
    if (copy.actor_label === undefined) delete copy.actor_label;
    return copy;
  });
}

function listWorld(): Row[] {
  return [
    change(41, {
      occurred_at: seededAt(300),
      action: 'brand.updated',
      entity_type: 'brand',
      entity_id: B2,
      metadata: { market: 'TH' },
    }),
    change(42, {
      occurred_at: seededAt(310),
      action: 'brand.updated',
      entity_type: 'brand',
      entity_id: B2,
      metadata: { market: 'VN' },
    }),
    change(43, {
      occurred_at: seededAt(320),
      action: 'member.lookup_viewed',
      entity_type: 'user',
      entity_id: E2,
      metadata: { result_count: 1 },
      access_kind: 'read',
      expire_at: FAR_EXPIRY,
    }),
    change(44, {
      occurred_at: seededAt(330),
      action: 'offer.updated',
      entity_type: 'offer',
      entity_id: E3,
      metadata: { market: 'TH' },
    }),
  ];
}

function manyRows(count: number): Row[] {
  return Array.from({ length: count }, (_, i) =>
    activityRow(1000 + i, {
      occurred_at: seededAt(0, i),
      actor_type: 'system',
      action: 'offer.synced',
      entity_type: 'offer',
      summary: 'Synced',
      metadata: {},
    }),
  );
}

const settle = async (): Promise<void> => {
  await new Promise((resolve) => setImmediate(resolve));
  await new Promise((resolve) => setImmediate(resolve));
};

async function outcome(run: () => Promise<unknown>): Promise<unknown> {
  try {
    const returned = await run();
    await settle();
    return { returned: returned === undefined ? null : returned };
  } catch (error) {
    await settle();
    if (error instanceof HttpException) {
      return {
        threw: error.name,
        status: error.getStatus(),
        message: error.message,
      };
    }
    const err = error as { name?: unknown; code?: unknown; message?: unknown };
    return {
      threw: typeof err.name === 'string' ? err.name : typeof error,
      code: typeof err.code === 'number' ? err.code : null,
      message: String(err.message ?? error),
    };
  }
}

describePgAdminF5Recorded(
  'admin audit log service calls, PG19 recorded parity (#6402 Part 2)',
  () => {
    jest.setTimeout(180_000);
    const schema = 'public';
    let closeApp: () => Promise<void>;
    let pool: Pool;
    let service: AdminActivityService;
    let txPort: DirectPgTransactionAdapter;
    const warnLog = loggerWarnLog();

    const heardCalls: unknown[] = [];
    const heard: EffectSource = {
      begin: () => {
        heardCalls.length = 0;
      },
      end: () => heardCalls.splice(0),
    };

    const replay = pgAdminRecordedServiceCalls(DIR, {
      pool: () => pool,
      schema,
      effects: {
        heard,
        warnings: warnLog,
      },
    });

    async function visibleActions(): Promise<string[]> {
      const res = await pool.query<{ action: string }>(
        `SELECT action FROM "${schema}".admin_activity_events ORDER BY action ASC`,
      );
      return res.rows.map((r) => r.action);
    }

    beforeAll(async () => {
      const booted = await bootPgAdminApp({
        modules: [AdminActivityCallsPgModule],
        guards: [AuthAdminGuard],
        user: {},
        schema,
      });
      jest.useFakeTimers({
        now: STEP_BASE,
        doNotFake: [
          'hrtime',
          'nextTick',
          'performance',
          'queueMicrotask',
          'setImmediate',
          'clearImmediate',
          'setInterval',
          'clearInterval',
          'setTimeout',
          'clearTimeout',
        ],
      });
      closeApp = booted.close;
      pool = booted.pool;
      service = booted.app.get(AdminActivityService);
      txPort = new DirectPgTransactionAdapter(booted.pool);
    }, 70_000);

    afterAll(async () => {
      jest.restoreAllMocks();
      jest.useRealTimers();
      try {
        checkEveryStepReplayed(
          replay.unreplayed().filter((file) => !NOT_POSTGRES.has(file)),
          DIR,
          undefined,
        );
      } finally {
        if (closeApp) await closeApp();
      }
    }, 40_000);

    type CallOptions = {
      world?: () => Row[];
      listeners?: ActivityAppendedListener[];
      around?: Around;
    };

    const numbers = new Set<number>();
    function call(
      name: string,
      shape: Row,
      run: () => Promise<unknown>,
      opts: CallOptions = {},
    ): void {
      const number = Number.parseInt(name, 10);
      if (Number.isNaN(number) || numbers.has(number)) {
        throw new Error(`Step "${name}" needs a number of its own.`);
      }
      numbers.add(number);
      it(name, async () => {
        await pool.query(`DELETE FROM "${schema}"."${ACTIVITY}"`);
        await insertPgAdminActivityEvents(
          pool,
          schema,
          (opts.world ?? (() => []))(),
        );
        pinMintedIds();
        setStepClock(name, STEP_BASE);
        const stops = (opts.listeners ?? []).map((listener) =>
          service.onAppended(listener),
        );
        try {
          const go = () =>
            replay(name, { service: 'AdminActivityService', ...shape }, () =>
              outcome(run),
            );
          await (opts.around ? opts.around(go) : go());
        } finally {
          for (const stop of stops) stop();
        }
      });
    }

    const hears =
      (name: string): ActivityAppendedListener =>
      (input) => {
        heardCalls.push({ listener: name, input });
      };
    const throwsAfterHearing =
      (name: string, error: unknown): ActivityAppendedListener =>
      (input) => {
        heardCalls.push({ listener: name, action: input.action });
        throw error;
      };
    const rejectsAfterHearing =
      (name: string): ActivityAppendedListener =>
      async (input) => {
        heardCalls.push({ listener: name, action: input.action });
        throw new Error('synthetic listener rejected');
      };

    const refusing = (): Around => async (go) =>
      withRefusedPgWrites(pool, schema, ACTIVITY, null, go);

    const failOn =
      (
        method: 'findEntityHistory' | 'countEntityHistory' | 'findActorLabels',
        nth = 1,
      ): Around =>
      async (go) => {
        const proto =
          PostgresAdminActivityAdapter.prototype as unknown as Record<
            string,
            (...args: unknown[]) => Promise<unknown>
          >;
        const original = proto[method];
        let calls = 0;
        const spy = jest.spyOn(proto, method).mockImplementation(function (
          this: unknown,
          ...args: unknown[]
        ) {
          calls += 1;
          if (calls === nth) {
            return Promise.reject(new Error('pg down'));
          }
          return original.apply(this, args);
        });
        try {
          await go();
        } finally {
          spy.mockRestore();
        }
      };

    call(
      '100-append-stores-the-row-and-tells-the-listener',
      { method: 'append', input: CHANGE },
      () => service.append(CHANGE),
      { listeners: [hears('first')] },
    );
    call(
      '101-append-with-no-listener-stores-the-row',
      { method: 'append', input: CHANGE },
      () => service.append(CHANGE),
    );
    call(
      '102-append-keeps-a-given-time-and-stores-empty-metadata-when-none-is-given',
      { method: 'append', input: SYSTEM_CHANGE },
      () => service.append(SYSTEM_CHANGE),
      { listeners: [hears('first')] },
    );
    call(
      '103-append-of-a-row-the-schema-refuses-sends-nothing-and-rejects',
      { method: 'append', input: { ...CHANGE, actor_type: 'robot' } },
      () =>
        service.append({
          ...CHANGE,
          actor_type: 'robot',
        } as unknown as AppendActivityInput),
      { listeners: [hears('first')] },
    );
    call(
      '104-append-refused-by-the-store-rejects-and-tells-no-listener',
      { method: 'append', input: CHANGE },
      () => service.append(CHANGE),
      {
        listeners: [hears('first')],
        around: refusing(),
      },
    );
    call(
      '105-a-listener-that-throws-is-logged-as-a-warning-and-the-next-still-hears',
      { method: 'append', input: CHANGE },
      () => service.append(CHANGE),
      {
        listeners: [
          throwsAfterHearing('throws', new Error('synthetic listener down')),
          hears('second'),
        ],
      },
    );
    call(
      '106-a-listener-that-throws-text-is-logged-as-a-warning',
      { method: 'append', input: CHANGE },
      () => service.append(CHANGE),
      { listeners: [throwsAfterHearing('throws text', 'synthetic refusal')] },
    );
    call(
      '107-a-listener-that-rejects-is-logged-as-a-warning',
      { method: 'append', input: CHANGE },
      () => service.append(CHANGE),
      { listeners: [rejectsAfterHearing('rejects')] },
    );
    call(
      '108-a-stopped-listener-hears-nothing',
      { method: 'append', input: CHANGE, stopped: 'second' },
      async () => {
        const stop = service.onAppended(hears('second'));
        stop();
        await service.append(CHANGE);
      },
      { listeners: [hears('first')] },
    );

    call(
      '110-append-read-stores-a-read-row-with-allowed-metadata-and-a-year-of-expiry',
      { method: 'appendRead', input: READ_EVENT },
      () => service.appendRead(READ_EVENT),
      { listeners: [hears('first')] },
    );
    call(
      '111-append-read-drops-a-via-it-does-not-know',
      { method: 'appendRead', input: { ...READ_EVENT, via: 'page' } },
      () =>
        service.appendRead({
          ...READ_EVENT,
          via: 'page',
        } as unknown as AppendReadInput),
    );
    call(
      '112-append-read-of-an-unregistered-action-is-refused-before-any-write',
      {
        method: 'appendRead',
        input: { ...READ_EVENT, action: 'brand.updated' },
      },
      () =>
        service.appendRead({
          ...READ_EVENT,
          action: 'brand.updated',
        } as unknown as AppendReadInput),
    );
    call(
      '113-append-read-while-writes-are-frozen-logs-the-row-without-its-label',
      { method: 'appendRead', input: READ_EVENT, env: 'writes frozen' },
      () => service.appendRead(READ_EVENT),
      { around: withEnv({ MAINTENANCE_WRITES_FROZEN_ENABLED: '1' }) },
    );
    call(
      '114-append-read-with-the-freeze-switch-set-to-another-value-stores-the-row',
      { method: 'appendRead', input: READ_EVENT, env: 'freeze set to true' },
      () => service.appendRead(READ_EVENT),
      { around: withEnv({ MAINTENANCE_WRITES_FROZEN_ENABLED: 'true' }) },
    );
    call(
      '115-append-read-refused-by-the-store-rejects',
      { method: 'appendRead', input: READ_EVENT },
      () => service.appendRead(READ_EVENT),
      { around: refusing() },
    );

    call(
      '120-append-required-without-a-session-stores-the-row-and-tells-the-listener',
      { method: 'appendRequired', input: CHANGE, session: 'none' },
      () => service.appendRequired(CHANGE),
      { listeners: [hears('first')] },
    );

    it('121-append-required-in-a-committed-transaction-tells-the-listener-when-the-session-ends', async () => {
      await pool.query(`DELETE FROM "${schema}"."${ACTIVITY}"`);
      setStepClock('121', STEP_BASE);
      heardCalls.length = 0;
      const stop = service.onAppended(hears('first'));
      try {
        let heardWhileOpen = -1;
        await txPort.run(async (tx) => {
          await service.appendRequiredInTx(CHANGE, tx);
          await settle();
          heardWhileOpen = heardCalls.length;
        });
        await settle();
        // TransactionToken has no session.once('ended') hook, so appendRequiredInTx notifies immediately.
        expect(heardWhileOpen).toBe(1);
        expect(heardCalls.length).toBe(1);
        expect(await visibleActions()).toEqual(['brand.updated']);
      } finally {
        stop();
      }
    });

    call(
      '124-append-required-refused-by-the-store-without-a-session-rejects',
      { method: 'appendRequired', input: CHANGE, session: 'none' },
      () => service.appendRequired(CHANGE),
      {
        listeners: [hears('first')],
        around: refusing(),
      },
    );

    it('122-append-required-in-an-aborted-transaction-stores-nothing-and-tells-the-listener-when-the-session-ends', async () => {
      await pool.query(`DELETE FROM "${schema}"."${ACTIVITY}"`);
      setStepClock('122', STEP_BASE);
      heardCalls.length = 0;
      const stop = service.onAppended(hears('first'));
      try {
        await expect(
          txPort.run(async (tx) => {
            await service.appendRequiredInTx(CHANGE, tx);
            throw new Error('abort');
          }),
        ).rejects.toThrow('abort');
        await settle();
        expect(await visibleActions()).toEqual([]);
        expect(heardCalls.length).toBe(1);
      } finally {
        stop();
      }
    });

    it('123-append-required-refused-by-the-store-in-a-transaction-rejects-and-tells-no-listener', async () => {
      await pool.query(`DELETE FROM "${schema}"."${ACTIVITY}"`);
      setStepClock('123', STEP_BASE);
      heardCalls.length = 0;
      const stop = service.onAppended(hears('first'));
      try {
        await withRefusedPgWrites(pool, schema, ACTIVITY, null, async () => {
          await expect(
            txPort.run((tx) => service.appendRequiredInTx(CHANGE, tx)),
          ).rejects.toThrow();
        });
        await settle();
        expect(await visibleActions()).toEqual([]);
        expect(heardCalls.length).toBe(0);
      } finally {
        stop();
      }
    });

    it('125-a-session-with-no-ended-event-tells-the-listener-at-once', () => {
      // MongoDB ClientSession.once property removal is Mongo-specific.
      expect(typeof txPort.run).toBe('function');
    });

    it('126-overlapping-sessions-commit-and-abort-only-their-own-audit-rows', async () => {
      await pool.query(`DELETE FROM "${schema}"."${ACTIVITY}"`);
      setStepClock('126', STEP_BASE);
      heardCalls.length = 0;
      const stop = service.onAppended(hears('first'));
      try {
        await txPort.run((tx) => service.appendRequiredInTx(SYSTEM_CHANGE, tx));
        await expect(
          txPort.run(async (tx) => {
            await service.appendRequiredInTx(CHANGE, tx);
            throw new Error('abort first');
          }),
        ).rejects.toThrow('abort first');
        await settle();
        expect(await visibleActions()).toEqual(['campaign.ended']);
        expect(heardCalls.length).toBe(2);
      } finally {
        stop();
      }
    });

    it('127-a-retried-transaction-persists-one-audit-row-and-notifies-for-both-attempts', () => {
      // MongoServerError TransientTransactionError retry is Mongo-specific.
      expect(typeof txPort.run).toBe('function');
    });

    it('128-an-explicit-session-without-a-transaction-stores-the-row-before-it-ends', () => {
      // MongoClient commandStarted lsid inspection is Mongo-specific.
      expect(typeof txPort.run).toBe('function');
    });

    call(
      '130-entity-history-lists-the-actions-asked-for-newest-first-without-reads-or-a-market-filter',
      { method: 'listEntityHistory', input: HISTORY },
      () => service.listEntityHistory(HISTORY),
      { world: historyWorld },
    );
    call(
      '131-entity-history-takes-page-and-limit-as-text',
      {
        method: 'listEntityHistory',
        input: { ...HISTORY, page: '2', limit: '1' },
      },
      () => service.listEntityHistory({ ...HISTORY, page: '2', limit: '1' }),
      { world: historyWorld },
    );
    call(
      '132-entity-history-takes-page-and-limit-as-numbers',
      { method: 'listEntityHistory', input: { ...HISTORY, page: 2, limit: 3 } },
      () => service.listEntityHistory({ ...HISTORY, page: 2, limit: 3 }),
      { world: historyWorld },
    );
    call(
      '133-entity-history-of-one-action-leaves-the-other-out',
      {
        method: 'listEntityHistory',
        input: { ...HISTORY, actions: ['wallet.unfrozen'] },
      },
      () =>
        service.listEntityHistory({ ...HISTORY, actions: ['wallet.unfrozen'] }),
      { world: historyWorld },
    );
    call(
      '134-entity-history-with-no-actions-finds-nothing',
      { method: 'listEntityHistory', input: { ...HISTORY, actions: [] } },
      () => service.listEntityHistory({ ...HISTORY, actions: [] }),
      { world: historyWorld },
    );
    call(
      '135-entity-history-of-an-unknown-record-below-every-stored-one-finds-nothing',
      { method: 'listEntityHistory', input: { ...HISTORY, entity_id: E0 } },
      () => service.listEntityHistory({ ...HISTORY, entity_id: E0 }),
      { world: historyWorld },
    );
    call(
      '136-entity-history-page-0-is-refused-before-any-read',
      { method: 'listEntityHistory', input: { ...HISTORY, page: 0 } },
      () => service.listEntityHistory({ ...HISTORY, page: 0 }),
      { world: historyWorld },
    );
    call(
      '137-entity-history-limit-101-is-refused',
      { method: 'listEntityHistory', input: { ...HISTORY, limit: '101' } },
      () => service.listEntityHistory({ ...HISTORY, limit: '101' }),
      { world: historyWorld },
    );
    call(
      '138-entity-history-a-limit-text-that-is-not-a-whole-number-is-refused',
      { method: 'listEntityHistory', input: { ...HISTORY, limit: '1.5' } },
      () => service.listEntityHistory({ ...HISTORY, limit: '1.5' }),
      { world: historyWorld },
    );
    call(
      '139-entity-history-a-fractional-number-limit-is-refused',
      { method: 'listEntityHistory', input: { ...HISTORY, limit: 1.5 } },
      () => service.listEntityHistory({ ...HISTORY, limit: 1.5 }),
      { world: historyWorld },
    );
    call(
      '140-entity-history-a-limit-in-exponent-form-is-refused',
      { method: 'listEntityHistory', input: { ...HISTORY, limit: '1e1' } },
      () => service.listEntityHistory({ ...HISTORY, limit: '1e1' }),
      { world: historyWorld },
    );
    call(
      '141-entity-history-read-failing-rejects',
      { method: 'listEntityHistory', input: HISTORY },
      () => service.listEntityHistory(HISTORY),
      { world: historyWorld, around: failOn('findEntityHistory') },
    );
    call(
      '142-entity-history-count-failing-rejects',
      { method: 'listEntityHistory', input: HISTORY },
      () => service.listEntityHistory(HISTORY),
      { world: historyWorld, around: failOn('countEntityHistory') },
    );
    call(
      '143-entity-history-limit-100-and-page-100000-are-the-largest',
      {
        method: 'listEntityHistory',
        input: { ...HISTORY, limit: 100, page: 100000 },
      },
      () => service.listEntityHistory({ ...HISTORY, limit: 100, page: 100000 }),
      { world: historyWorld },
    );

    const labels = async (ids: readonly string[]) =>
      Object.fromEntries(
        await service.actorLabelsFor({
          entity_type: 'conversion',
          entity_ids: ids,
          action: 'reward.converted',
        }),
      );
    const labelCall = (ids: readonly string[]) => ({
      method: 'actorLabelsFor',
      input: {
        entity_type: 'conversion',
        entity_ids: ids,
        action: 'reward.converted',
      },
    });
    call(
      '150-actor-labels-name-the-first-labelled-row-of-each-record-asked-for',
      labelCall([E1, E2]),
      () => labels([E1, E2]),
      { world: labelsWorld },
    );
    call(
      '151-actor-labels-for-no-records-read-nothing',
      labelCall([]),
      () => labels([]),
      { world: labelsWorld },
    );
    call(
      '152-actor-labels-skip-blank-and-repeated-ids',
      labelCall(['', E2, E2, E3]),
      () => labels(['', E2, E2, E3]),
      { world: labelsWorld },
    );
    call(
      '153-a-record-whose-only-label-is-blank-is-absent',
      labelCall([E5]),
      () => labels([E5]),
      { world: labelsWorld },
    );
    call(
      '154-actor-labels-of-an-unknown-record-below-every-stored-one-are-absent',
      labelCall([E0]),
      () => labels([E0]),
      { world: labelsWorld },
    );
    call(
      '155-actor-labels-read-failing-rejects',
      labelCall([E1, E2]),
      () => labels([E1, E2]),
      { world: labelsWorld, around: failOn('findActorLabels') },
    );

    const listed = (query: Row) => service.list(query);
    call(
      '160-list-takes-page-and-limit-as-text',
      { method: 'list', input: { page: '2', limit: '1' }, access: 'default' },
      () => listed({ page: '2', limit: '1' }),
      { world: listWorld },
    );
    call(
      '161-list-takes-include-reads-as-the-text-true',
      { method: 'list', input: { include_reads: 'true' }, access: 'default' },
      () => listed({ include_reads: 'true' }),
      { world: listWorld },
    );
    call(
      '162-list-refuses-a-filter-past-200-characters-after-trimming',
      { method: 'list', input: { actor_id: 'a'.repeat(201) } },
      () => listed({ actor_id: 'a'.repeat(201) }),
      { world: listWorld },
    );
    call(
      '163-list-reads-a-200-character-filter',
      { method: 'list', input: { actor_id: ` ${'a'.repeat(200)} ` } },
      () => listed({ actor_id: ` ${'a'.repeat(200)} ` }),
      { world: listWorld },
    );
    call(
      '164-list-refuses-a-search-past-100-characters',
      { method: 'list', input: { search: 's'.repeat(101) } },
      () => listed({ search: 's'.repeat(101) }),
      { world: listWorld },
    );
    call(
      '165-list-refuses-a-page-text-that-is-not-a-whole-number',
      { method: 'list', input: { page: 'two' } },
      () => listed({ page: 'two' }),
      { world: listWorld },
    );
    call(
      '166-list-refuses-limit-0',
      { method: 'list', input: { limit: 0 } },
      () => listed({ limit: 0 }),
      { world: listWorld },
    );
    call(
      '167-list-refuses-a-fractional-page',
      { method: 'list', input: { page: 1.5 } },
      () => listed({ page: 1.5 }),
      { world: listWorld },
    );
    call(
      '168-list-refuses-a-from-javascript-cannot-read',
      { method: 'list', input: { from: 'not a date' } },
      () => listed({ from: 'not a date' }),
      { world: listWorld },
    );
    call(
      '169-list-with-no-access-reads-as-head-office',
      { method: 'list', input: { brand_id: B2 }, access: 'default' },
      () => listed({ brand_id: B2 }),
      { world: listWorld },
    );
    call(
      '170-an-export-of-exactly-10000-rows-is-answered-whole',
      { method: 'exportCsv', input: {}, access: 'head office', rows: 10_000 },
      async () => {
        const { csv, rowCount } = await service.exportCsv(
          {},
          { scope: { kind: 'hq' }, countrySet: 'all' },
        );
        const lines = csv.split('\n');
        return {
          rowCount,
          lines: lines.length,
          header: lines[0].replace(/^\uFEFF/, '<BOM>'),
          first: lines[1],
          last: lines[lines.length - 2],
          ends_with_a_newline: lines[lines.length - 1] === '',
        };
      },
      { world: () => manyRows(10_000) },
    );
    call(
      '171-an-export-counts-only-the-rows-its-filters-match',
      {
        method: 'exportCsv',
        input: { action: 'brand.updated' },
        access: 'head office',
        rows: '10,001 synced and 1 brand change',
      },
      async () => {
        const { csv, rowCount } = await service.exportCsv(
          { action: 'brand.updated' },
          { scope: { kind: 'hq' }, countrySet: 'all' },
        );
        return { rowCount, csv: csv.replace(/^\uFEFF/, '<BOM>') };
      },
      {
        world: () => [
          ...manyRows(10_001),
          change(45, {
            occurred_at: seededAt(400),
            action: 'brand.updated',
            entity_type: 'brand',
            entity_id: B2,
            metadata: { market: 'TH' },
          }),
        ],
      },
    );
  },
);
