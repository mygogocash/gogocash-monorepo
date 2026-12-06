import path from 'node:path';

import { HttpException } from '@nestjs/common';
import { MongooseModule, getConnectionToken } from '@nestjs/mongoose';
import { Test, type TestingModule } from '@nestjs/testing';
import type { CommandStartedEvent } from 'mongodb';
import { mongo, type ClientSession, type Connection } from 'mongoose';

import { everyLogEffect } from 'src/offer/testing/every-log-effect';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import {
  checkEveryStepReplayed,
  jestRunFilter,
} from 'src/test-support/recorded-boot';
import type { EffectSource } from 'src/test-support/recorded-response';
import { recordedServiceCalls } from 'src/test-support/recorded-service-call';

import { rowChanges } from '../brand-grouping/testing/recorded-effects';
import { setStepClock } from '../brand-grouping/testing/recording-kit';
import { AuthAdminGuard } from '../jwt-auth-admin.guard';
import { storeFailures } from '../member-activity/testing/recorded-effects';
import { AdminActivityModule } from './admin-activity.module';
import {
  AdminActivityService,
  type ActivityAppendedListener,
  type AppendActivityInput,
} from './admin-activity.service';
import type { AppendReadInput } from './admin-activity-read';
import { AdminActivityEvent } from './schemas/admin-activity-event.schema';
import {
  FAR_EXPIRY,
  STEP_BASE,
  activityRow,
  actorId,
  brandId,
  entityId,
  holdReadRowExpiry,
  orderedCommands,
  pinMintedIds,
  refuseInserts,
  replaceRows,
  seededAt,
  sideConnection,
  wireTexts,
  withEnv,
  type Around,
  type Row,
} from './testing/activity-recording-kit';
import { AdminGuardAccountsModule } from 'src/admin/user-admin/admin-guard-accounts.module';

/**
 * #6402 Part 2: what `AdminActivityService` returns, writes, logs and tells
 * its listeners when it is called directly, recorded on today's code before
 * Part 3 moves its ten calls behind the data-access layer. These are the
 * calls no route of the module makes (`append`, `appendRead` with any read
 * action, `appendRequired` with and without a transaction,
 * `listEntityHistory`, `actorLabelsFor`), the arms of `list` that the routes'
 * query checks never let through (text page numbers, a text
 * `include_reads`, the service's own length check: on a route the query DTO
 * refuses such a value first), and two `exportCsv` calls at the row cap,
 * whose output is summarized here instead of kept as a 10,000-line file. The
 * routes are in `admin-activity.recorded.mongo.spec.ts`.
 *
 * The service is the one the real `AdminActivityModule` provides, booted on a
 * database of its own, so a replay after the move runs the module's own
 * wiring. Only the admin sign-in guard is replaced (no request is made).
 *
 * KEPT, per step: the call, what it returned or threw (an `HttpException` as
 * its class, status and message; any other error as its class, code and
 * message), and the effects of the kit (`testing/activity-recording-kit.ts`):
 * the driver commands in order with their transaction, the wire texts, the
 * row changes, the log lines, the injected store failures, and `heard`: what
 * each listener registered with `onAppended` was handed, in order.
 *
 * THE LISTENERS. A listener hears a change through a promise, after the
 * write; with a transaction session, once the session ends. A step that
 * registers listeners stops them after it. A transaction step returns how
 * many calls the listeners had heard while the transaction was open, after
 * its commit or abort, and after the session ended.
 *
 * THE DECOYS. The entity history (`entity_type`, `entity_id`, `action` in a
 * list, not a read) has a twin of another entity stored first, a lower
 * entity, another type, another action, a read row, and targets for each of
 * the two actions with and without a market. The actor labels (`entity_type`,
 * `entity_id` in a list, `action`; the first label returned wins): see
 * `labelsWorld`.
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

const DIR = path.join(
  __dirname,
  '../../test-support/recorded/admin-activity-calls',
);
const ACTIVITY = 'admin_activity_events';

// A retry carries the last reply's cluster time. Keep the field, but use a
// stable value so the wire text replays with a fresh server.
const CLUSTER_TIME =
  /"afterClusterTime":\{"\$bson":"Timestamp","value":"\d+"\}/g;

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

/** A change no admin made, with its own time and no metadata. */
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

/** A row the history and the labels read: an admin's change on one record. */
const change = (n: number, row: Row): Row =>
  activityRow(n, {
    actor_type: 'admin',
    actor_id: A1,
    actor_label: 'Synthetic Admin 1',
    summary: `Synthetic change ${n}`,
    ...row,
  });

/** The member E2's wallet history and its decoys, in insertion order. */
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

/**
 * Who converted rewards E1 to E5. The read has no sort, so the first label is
 * the first row the server returns: through the `entity_type, entity_id,
 * occurred_at` index that is each record's newest row first, and in a
 * collection scan the first stored. The rows are stored newest first, so both
 * orders agree and the decoys come before the target either way: a row of
 * another type, one of another action, a record not asked for, then a row
 * with no label, the target, and an older label of the same record.
 */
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
    // A key set to undefined would be stored as null: leave it out instead.
    const copy = { ...row };
    if (copy.actor_label === undefined) delete copy.actor_label;
    return copy;
  });
}

/** A few changes and reads for the direct calls of `list`. */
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

/** `count` rows every export matches, a millisecond apart. */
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

/** A store error names the run's database; the recording keeps a marker. */
const scrub = (text: string): string =>
  text.replace(/recorded_[a-z0-9_]+_\d+_\d+/g, '<database>');

/** Lets listener promises and their catches run (setImmediate is real). */
const settle = async (): Promise<void> => {
  await new Promise((resolve) => setImmediate(resolve));
  await new Promise((resolve) => setImmediate(resolve));
};

/** What a call returned, or what it threw. */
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
      message: scrub(String(err.message ?? error)),
    };
  }
}

describeLocalMongo(
  'admin audit log service calls, recorded (#6402 Part 2)',
  () => {
    jest.setTimeout(180_000);
    const database = `recorded_admin_activity_calls_${process.pid}_${Date.now()}`;
    let moduleRef: TestingModule | undefined;
    let connection: Connection;
    let side: Connection;
    let service: AdminActivityService;
    const conn = () => connection;
    const failures = storeFailures(conn);

    async function visibleActions(): Promise<string[]> {
      const rows = await side
        .collection<{ action: string }>(ACTIVITY)
        .find({}, { projection: { _id: 0, action: 1 } })
        .toArray();
      return rows.map(({ action }) => action).sort();
    }

    /** What the listeners were handed during one step, in order. */
    const heardCalls: unknown[] = [];
    const heard: EffectSource = {
      begin: () => {
        heardCalls.length = 0;
      },
      end: () => heardCalls.splice(0),
    };

    const wire = wireTexts(conn, () => [ACTIVITY]);
    const replay = recordedServiceCalls(DIR, {
      effects: {
        commands: orderedCommands(conn, () => [ACTIVITY]),
        wire: {
          begin: () => wire.begin(),
          async end() {
            return ((await wire.end()) as string[]).map((text) =>
              text.replace(
                CLUSTER_TIME,
                '"afterClusterTime":"<server cluster time>"',
              ),
            );
          },
        },
        rows: rowChanges(
          () => side,
          () => [ACTIVITY],
        ),
        heard,
        logs: everyLogEffect(),
        failures: failures.source,
      },
    });

    beforeAll(async () => {
      // Only Date is faked, as the recorded apps do: the driver's timers run.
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
      moduleRef = await Test.createTestingModule({
        imports: [
          MongooseModule.forRoot(
            localMongoDatabaseUri(baseMongoUri!, database),
            { retryAttempts: 0, monitorCommands: true },
          ),
          AdminActivityModule,
          AdminGuardAccountsModule,
        ],
      })
        .overrideGuard(AuthAdminGuard)
        .useValue({ canActivate: () => true })
        .compile();
      await moduleRef.init();
      connection = moduleRef.get<Connection>(getConnectionToken());
      await Promise.all(
        Object.values(connection.models).map((model) => model.init()),
      );
      if (
        connection.model(AdminActivityEvent.name).collection.collectionName !==
        ACTIVITY
      ) {
        throw new Error('The audit log is not in admin_activity_events.');
      }
      service = moduleRef.get(AdminActivityService);
      side = await sideConnection(baseMongoUri!, connection);
      await holdReadRowExpiry(side, ACTIVITY);
    }, 70_000);

    afterAll(async () => {
      jest.restoreAllMocks();
      jest.useRealTimers();
      await connection?.dropDatabase().catch(() => undefined);
      await side?.close();
      await moduleRef?.close();
      checkEveryStepReplayed(replay.unreplayed(), DIR, jestRunFilter());
    }, 40_000);

    type CallOptions = {
      world?: () => Row[];
      listeners?: ActivityAppendedListener[];
      around?: Around;
    };

    const numbers = new Set<number>();
    /**
     * One recorded call: the audit log is replaced by the step's world (empty
     * by default), the id counter and the clock are pinned, the step's
     * listeners are registered and stopped after.
     */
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
        await replaceRows(side, ACTIVITY, (opts.world ?? (() => []))());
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

    /** A listener that keeps what it is handed. */
    const hears =
      (name: string): ActivityAppendedListener =>
      (input) => {
        heardCalls.push({ listener: name, input });
      };
    /** A listener that keeps the action, then throws `error`. */
    const throwsAfterHearing =
      (name: string, error: unknown): ActivityAppendedListener =>
      (input) => {
        heardCalls.push({ listener: name, action: input.action });
        throw error;
      };
    /** A listener that keeps the action, then rejects. */
    const rejectsAfterHearing =
      (name: string): ActivityAppendedListener =>
      async (input) => {
        heardCalls.push({ listener: name, action: input.action });
        throw new Error('synthetic listener rejected');
      };

    /** Inserts the validator does not match are refused for the step. */
    const refusing =
      (validator: Row): Around =>
      async (go) => {
        const restore = await refuseInserts(side, ACTIVITY, validator);
        try {
          await go();
        } finally {
          await restore();
        }
      };
    /** The nth call of `model[method]` fails when it runs. */
    const failOn =
      (method: string, nth = 1): Around =>
      async (go) => {
        const restore = failures.failOn(AdminActivityEvent, method, nth);
        try {
          await go();
        } finally {
          restore();
        }
      };

    /**
     * `appendRequired` inside a transaction that ends with `finish`, and how
     * many calls the listeners had heard at each point. `prepare` may change
     * the session before the call.
     */
    async function inTransaction(
      input: AppendActivityInput,
      finish: 'commit' | 'abort',
      prepare: (session: ClientSession) => void = () => undefined,
    ) {
      const session = await connection.startSession();
      try {
        session.startTransaction();
        prepare(session);
        let thrown: unknown;
        try {
          await service.appendRequired(input, session);
        } catch (error) {
          thrown = error;
        }
        await settle();
        const heardWhileOpen = heardCalls.length;
        if (finish === 'commit' && thrown === undefined) {
          await session.commitTransaction();
        } else {
          await session.abortTransaction();
        }
        await settle();
        const heardAfterFinish = heardCalls.length;
        await session.endSession();
        await settle();
        if (thrown !== undefined) throw thrown;
        return {
          heard_while_open: heardWhileOpen,
          heard_after_the_transaction_ended: heardAfterFinish,
          heard_after_the_session_ended: heardCalls.length,
        };
      } finally {
        await session.endSession();
      }
    }

    // append: a durable write, then every listener hears it.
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
        around: refusing({ action: { $ne: 'brand.updated' } }),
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

    // appendRead: an access log row, never a listener.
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
      { around: refusing({ access_kind: { $ne: 'read' } }) },
    );

    // appendRequired: the write inside the caller's transaction.
    call(
      '120-append-required-without-a-session-stores-the-row-and-tells-the-listener',
      { method: 'appendRequired', input: CHANGE, session: 'none' },
      () => service.appendRequired(CHANGE),
      { listeners: [hears('first')] },
    );
    call(
      '121-append-required-in-a-committed-transaction-tells-the-listener-when-the-session-ends',
      { method: 'appendRequired', input: CHANGE, session: 'committed' },
      () => inTransaction(CHANGE, 'commit'),
      { listeners: [hears('first')] },
    );
    call(
      '122-append-required-in-an-aborted-transaction-stores-nothing-and-tells-the-listener-when-the-session-ends',
      { method: 'appendRequired', input: CHANGE, session: 'aborted' },
      () => inTransaction(CHANGE, 'abort'),
      { listeners: [hears('first')] },
    );
    call(
      '123-append-required-refused-by-the-store-in-a-transaction-rejects-and-tells-no-listener',
      {
        method: 'appendRequired',
        input: CHANGE,
        session: 'aborted after the refusal',
      },
      () => inTransaction(CHANGE, 'commit'),
      {
        listeners: [hears('first')],
        around: refusing({ action: { $ne: 'brand.updated' } }),
      },
    );
    call(
      '124-append-required-refused-by-the-store-without-a-session-rejects',
      { method: 'appendRequired', input: CHANGE, session: 'none' },
      () => service.appendRequired(CHANGE),
      {
        listeners: [hears('first')],
        around: refusing({ action: { $ne: 'brand.updated' } }),
      },
    );
    call(
      '125-a-session-with-no-ended-event-tells-the-listener-at-once',
      {
        method: 'appendRequired',
        input: CHANGE,
        session: 'committed, its once property removed',
      },
      () =>
        inTransaction(CHANGE, 'commit', (session) => {
          Object.defineProperty(session, 'once', {
            value: undefined,
            configurable: true,
          });
        }),
      { listeners: [hears('first')] },
    );

    // #6402 Part 3, PR A: pin the caller-owned session before adding a port.
    call(
      '126-overlapping-sessions-commit-and-abort-only-their-own-audit-rows',
      {
        method: 'appendRequired',
        inputs: [CHANGE, SYSTEM_CHANGE],
        sessions: 'overlap, second commits and first aborts',
      },
      async () => {
        const first = await connection.startSession();
        const second = await connection.startSession();
        try {
          first.startTransaction();
          await service.appendRequired(CHANGE, first);
          second.startTransaction();
          await service.appendRequired(SYSTEM_CHANGE, second);
          await settle();
          const whileOpen = {
            actions: await visibleActions(),
            heard: heardCalls.length,
          };

          await second.commitTransaction();
          await settle();
          const afterCommit = {
            actions: await visibleActions(),
            heard: heardCalls.length,
          };
          await second.endSession();
          await settle();
          const afterSecondEnded = heardCalls.length;

          await first.abortTransaction();
          await settle();
          const afterAbort = {
            actions: await visibleActions(),
            heard: heardCalls.length,
          };
          await first.endSession();
          await settle();
          return {
            whileOpen,
            afterCommit,
            afterSecondEnded,
            afterAbort,
            afterFirstEnded: heardCalls.length,
          };
        } finally {
          await second.endSession();
          await first.endSession();
        }
      },
      { listeners: [hears('first')] },
    );
    call(
      '127-a-retried-transaction-persists-one-audit-row-and-notifies-for-both-attempts',
      {
        method: 'appendRequired',
        input: CHANGE,
        session: 'caller retries after an error following the first insert',
      },
      async () => {
        const session = await connection.startSession();
        const beforeAttempts: { actions: string[]; heard: number }[] = [];
        try {
          await session.withTransaction(async () => {
            await settle();
            beforeAttempts.push({
              actions: await visibleActions(),
              heard: heardCalls.length,
            });
            await service.appendRequired(CHANGE, session);
            if (beforeAttempts.length === 1) {
              // The driver labels write conflicts this way. It aborts the real
              // first insert and runs the callback again on the same session.
              const error = new mongo.MongoServerError({
                message: 'Synthetic failure after the audit insert',
                code: 112,
              });
              error.addErrorLabel('TransientTransactionError');
              throw error;
            }
          });
          await settle();
          const afterCommit = {
            actions: await visibleActions(),
            heard: heardCalls.length,
          };
          await session.endSession();
          await settle();
          return { beforeAttempts, afterCommit, afterEnd: heardCalls.length };
        } finally {
          await session.endSession();
        }
      },
      { listeners: [hears('first')] },
    );
    call(
      '128-an-explicit-session-without-a-transaction-stores-the-row-before-it-ends',
      {
        method: 'appendRequired',
        input: CHANGE,
        session: 'explicit, no open transaction',
      },
      async () => {
        const session = await connection.startSession();
        const client = connection.getClient();
        const usedCallerSession: boolean[] = [];
        const observeInsert = ({
          commandName,
          command,
        }: CommandStartedEvent) => {
          if (commandName === 'insert' && command.insert === ACTIVITY) {
            usedCallerSession.push(
              mongo.BSON.EJSON.stringify(command.lsid) ===
                mongo.BSON.EJSON.stringify(session.id),
            );
          }
        };
        client.on('commandStarted', observeInsert);
        try {
          await service.appendRequired(CHANGE, session);
          await settle();
          const beforeEnd = {
            actions: await visibleActions(),
            heard: heardCalls.length,
          };
          await session.endSession();
          await settle();
          return { usedCallerSession, beforeEnd, afterEnd: heardCalls.length };
        } finally {
          client.off('commandStarted', observeInsert);
          await session.endSession();
        }
      },
      { listeners: [hears('first')] },
    );

    // listEntityHistory: one record's changes of some actions, no market filter.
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
      { world: historyWorld, around: failOn('find') },
    );
    call(
      '142-entity-history-count-failing-rejects',
      { method: 'listEntityHistory', input: HISTORY },
      () => service.listEntityHistory(HISTORY),
      { world: historyWorld, around: failOn('countDocuments') },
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

    // actorLabelsFor: who did an action on each record, first label stored wins.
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
      { world: labelsWorld, around: failOn('find') },
    );

    // list and exportCsv called directly: what the routes' checks never send.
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
