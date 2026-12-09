import path from 'node:path';

import { Logger } from '@nestjs/common';

import { pgSql } from '../data-access/postgres/pg-sql';
import { PostgresSupportCampaignInboxPurgeAdapter } from './support-campaign-inbox-purge.postgres.adapter';
import { PostgresSupportInboxMemberRecordsAdapter } from './support-inbox-member-records.postgres.adapter';
import { PostgresSupportRetentionAdapter } from './support-retention.postgres.adapter';
import {
  SupportRetentionService,
  type SupportRetentionSweepOptions,
} from './support-retention.service';
import {
  readAllMessageRows,
  readAllThreadRows,
  seedMessageRow,
  seedThreadRow,
} from './testing/support-inbox-postgres-harness';
import {
  assertAllStepsReplayed,
  createSupportRecordedPgGate,
  readRecordedJson,
  seedMissionOrderRow,
  startSupportRecordedPgEnv,
  type SupportRecordedPgEnv,
} from './testing/support-inbox-recorded-pg';

const NOW = new Date('2026-11-15T05:00:00.000Z');
const DAY_MS = 24 * 60 * 60 * 1000;
const daysAgo = (days: number) => new Date(NOW.getTime() - days * DAY_MS);
const daysAhead = (days: number) => new Date(NOW.getTime() + days * DAY_MS);
const msFrom = (delta: number) => new Date(NOW.getTime() + delta);

const RECORDINGS_DIR = path.join(
  __dirname,
  '../test-support/recorded/support-retention',
);

const { describePostgres } = createSupportRecordedPgGate('support-retention');

function hex(prefix: string, n: number): string {
  return `${prefix}${n.toString(16).padStart(24 - prefix.length, '0')}`;
}
const threadId = (n: number) => hex('64b1', n);
const messageId = (n: number) => hex('64b2', n);
const memberId = (n: number) => hex('64b3', n);
const orderId = (n: number) => hex('64b4', n);
const cursorId = (n: number) => hex('64b5', n);
const campaignId = (n: number) => hex('64b6', n);
const itemIdAt = (at: Date, n: number) =>
  `${Math.floor(at.getTime() / 1000)
    .toString(16)
    .padStart(8, '0')}${'0'.repeat(10)}${n.toString(16).padStart(6, '0')}`;

type Row = Record<string, unknown>;

function threadRow(n: number, over: Row = {}): Row {
  return {
    _id: threadId(n),
    channel: 'line_oa',
    channel_user_id: `synthetic-line-user-${n}`,
    gogocash_user_id: null,
    linked_how: null,
    status: 'closed',
    last_inbound_at: daysAgo(800),
    last_message_at: daysAgo(800),
    retain_until: daysAgo(1),
    createdAt: daysAgo(900),
    updatedAt: daysAgo(800),
    ...over,
  };
}

function messageRow(
  n: number,
  thread: number,
  createdAt: Date | undefined,
  over: Row = {},
): Row {
  const row: Row = {
    _id: messageId(n),
    thread_id: threadId(thread),
    channel: 'line_oa',
    provider_message_id: `synthetic-provider-message-${n}`,
    direction: 'inbound',
    body: 'synthetic body',
    sent_at: createdAt ?? daysAgo(800),
    ...over,
  };
  if (createdAt !== undefined) {
    row.createdAt = createdAt;
    row.updatedAt = createdAt;
  }
  return row;
}

type World = {
  threads?: Row[];
  messages?: Row[];
  orders?: Row[];
  items?: Row[];
  cursors?: Row[];
};

function plain(value: unknown): unknown {
  if (value instanceof Date) return { $date: value.toISOString() };
  if (Array.isArray(value)) return value.map(plain);
  if (value && typeof value === 'object') {
    const rec = value as Record<string, unknown>;
    if (
      rec._bsontype === 'ObjectId' &&
      typeof (rec as { toHexString?: unknown }).toHexString === 'function'
    ) {
      return { $oid: (rec as { toHexString: () => string }).toHexString() };
    }
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(rec).sort()) {
      const inner = rec[key];
      if (inner !== undefined) out[key] = plain(inner);
    }
    return out;
  }
  return value;
}

describePostgres('SupportRetentionService (recorded postgres)', () => {
  let env: SupportRecordedPgEnv;
  let retentionPort: PostgresSupportRetentionAdapter;
  let recordsPort: PostgresSupportInboxMemberRecordsAdapter;
  let purgePort: PostgresSupportCampaignInboxPurgeAdapter;
  let service: SupportRetentionService;
  let threadsDown: SupportRetentionService;
  let messagesDown: SupportRetentionService;
  let threadsReadOnly: SupportRetentionService;
  let messagesReadOnly: SupportRetentionService;
  let previousFlag: string | undefined;
  const replayed = new Set<string>();

  function buildService(
    ret: PostgresSupportRetentionAdapter,
    rec = recordsPort,
    prg = purgePort,
  ): SupportRetentionService {
    return new SupportRetentionService(ret, rec, prg);
  }

  function readOnlyConnection(
    refusedTable: 'support_threads' | 'support_messages',
  ) {
    return {
      query: async (text: string, values?: unknown[]) => {
        if (
          new RegExp(`\\bDELETE\\s+FROM\\s+${refusedTable}\\b`, 'i').test(text)
        ) {
          throw new Error(
            `not authorized on ${refusedTable} to execute delete`,
          );
        }
        return env.pool.query(text, values);
      },
    };
  }

  beforeAll(async () => {
    previousFlag = process.env.SUPPORT_RETENTION_SWEEP_ENABLED;
    jest.useFakeTimers({
      now: NOW,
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
    env = await startSupportRecordedPgEnv('support_retention_rec');
    await env.reset();

    await env.pool.query(`
      CREATE OR REPLACE VIEW "${env.brokenSchema}".support_threads AS
      SELECT
        ''::text COLLATE "C" AS id,
        ''::text COLLATE "C" AS channel,
        ''::text COLLATE "C" AS channel_user_id,
        ''::text COLLATE "C" AS gogocash_user_id,
        NULL::timestamptz AS retain_until,
        '{}'::text[] COLLATE "C" AS stored_null_keys,
        '{}'::text[] COLLATE "C" AS stored_absent_keys
      WHERE (1 / 0) = 0
    `);
    await env.pool.query(`
      CREATE OR REPLACE VIEW "${env.brokenSchema}".support_messages AS
      SELECT
        ''::text COLLATE "C" AS id,
        ''::text COLLATE "C" AS thread_id,
        NULL::timestamptz AS created_at,
        '{}'::text[] COLLATE "C" AS stored_null_keys,
        '{}'::text[] COLLATE "C" AS stored_absent_keys
      WHERE (1 / 0) = 0
    `);

    const makeBrokenConn = (
      brokenTable: 'support_threads' | 'support_messages',
    ) => ({
      query: (text: string, values?: unknown[]) =>
        env.pool.query(
          text.replace(
            new RegExp(`\\b(FROM|DELETE\\s+FROM)\\s+${brokenTable}\\b`, 'g'),
            `$1 "${env.brokenSchema}".${brokenTable}`,
          ),
          values,
        ),
    });

    retentionPort = new PostgresSupportRetentionAdapter(env.pool);
    recordsPort = new PostgresSupportInboxMemberRecordsAdapter(env.pool);
    purgePort = new PostgresSupportCampaignInboxPurgeAdapter(env.pool);
    service = buildService(retentionPort);
    threadsDown = buildService(
      new PostgresSupportRetentionAdapter(
        makeBrokenConn('support_threads') as never,
      ),
    );
    messagesDown = buildService(
      new PostgresSupportRetentionAdapter(
        makeBrokenConn('support_messages') as never,
      ),
    );
    threadsReadOnly = buildService(
      new PostgresSupportRetentionAdapter(
        readOnlyConnection('support_threads') as never,
      ),
    );
    messagesReadOnly = buildService(
      new PostgresSupportRetentionAdapter(
        readOnlyConnection('support_messages') as never,
      ),
    );
  }, 60_000);

  afterAll(async () => {
    if (previousFlag === undefined) {
      delete process.env.SUPPORT_RETENTION_SWEEP_ENABLED;
    } else {
      process.env.SUPPORT_RETENTION_SWEEP_ENABLED = previousFlag;
    }
    jest.useRealTimers();
    jest.restoreAllMocks();
    try {
      assertAllStepsReplayed(RECORDINGS_DIR, replayed);
    } finally {
      await env?.close();
    }
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  async function seed(world: World, flag: 'on' | 'off'): Promise<void> {
    if (flag === 'on') process.env.SUPPORT_RETENTION_SWEEP_ENABLED = '1';
    else delete process.env.SUPPORT_RETENTION_SWEEP_ENABLED;
    await env.reset();

    for (const row of world.threads ?? []) {
      await seedThreadRow(env.pool, row as never);
    }
    for (const row of world.messages ?? []) {
      await seedMessageRow(env.pool, row as never);
    }
    for (const row of world.orders ?? []) {
      await seedMissionOrderRow(env.pool, row as never);
    }
    for (const row of world.items ?? []) {
      if (!(row.created_at instanceof Date)) continue;
      const q = pgSql`
        INSERT INTO campaign_inbox_items (id, user_id, campaign_id, created_at)
        VALUES (
          ${String(row._id)},
          ${String(row.user_id)},
          ${String(row.campaign_id)},
          ${row.created_at.toISOString()}::timestamptz
        )
      `.compile();
      await env.pool.query(q.text, q.values);
    }
    for (const row of world.cursors ?? []) {
      if (
        !(row.read_through_at instanceof Date) ||
        !(row.updatedAt instanceof Date)
      ) {
        continue;
      }
      const q = pgSql`
        INSERT INTO campaign_inbox_cursors (id, user_id, read_through_at, created_at, updated_at)
        VALUES (
          ${String(row._id)},
          ${String(row.user_id)},
          ${row.read_through_at.toISOString()}::timestamptz,
          ${row.createdAt instanceof Date ? row.createdAt.toISOString() : null}::timestamptz,
          ${row.updatedAt.toISOString()}::timestamptz
        )
      `.compile();
      await env.pool.query(q.text, q.values);
    }
  }

  function fullWorld(): World {
    const settled = memberId(1);
    const disputed = memberId(2);
    const items: Row[] = [
      {
        _id: itemIdAt(daysAgo(400), 1),
        user_id: memberId(11),
        campaign_id: campaignId(21),
        created_at: daysAgo(400),
      },
      {
        _id: itemIdAt(daysAgo(330), 2),
        user_id: memberId(12),
        campaign_id: campaignId(21),
        created_at: daysAgo(330),
      },
    ];
    const threadSet = [
      threadRow(1, { retain_until: daysAgo(3) }),
      threadRow(2, {
        channel: 'in_app',
        channel_user_id: settled,
        gogocash_user_id: settled,
        retain_until: daysAgo(1),
      }),
      threadRow(3, {
        channel: 'in_app',
        channel_user_id: disputed,
        gogocash_user_id: disputed,
        retain_until: daysAgo(2),
      }),
      threadRow(4, { channel: 'messenger', retain_until: daysAhead(10) }),
      (() => {
        const row = threadRow(5);
        delete row.retain_until;
        return row;
      })(),
    ];
    const messages: Row[] = [];
    let n = 1;
    for (const thread of [1, 2, 3, 4, 5]) {
      messages.push(messageRow(n++, thread, daysAgo(800)));
      messages.push(messageRow(n++, thread, daysAgo(740)));
    }
    return {
      threads: threadSet,
      messages,
      orders: [
        { _id: orderId(1), user_id: disputed, status: 'under_review' },
        { _id: orderId(2), user_id: settled, status: 'approved' },
        { _id: orderId(3), user_id: settled, status: 'rejected' },
      ],
      items,
      cursors: [
        {
          _id: cursorId(1),
          user_id: memberId(11),
          read_through_at: daysAgo(400),
          createdAt: daysAgo(500),
          updatedAt: daysAgo(390),
        },
        {
          _id: cursorId(2),
          user_id: memberId(12),
          read_through_at: daysAgo(400),
          createdAt: daysAgo(500),
          updatedAt: daysAgo(3),
        },
        {
          _id: cursorId(3),
          user_id: memberId(13),
          read_through_at: daysAgo(2),
          createdAt: daysAgo(500),
          updatedAt: daysAgo(2),
        },
      ],
    };
  }

  async function snapshotAll() {
    const threads = new Map<string, string>();
    for (const r of await readAllThreadRows(env.pool, { idAsObjectId: true })) {
      const id = String(
        (r._id as { toHexString?: () => string })?.toHexString?.() ?? r._id,
      );
      threads.set(id, JSON.stringify(plain(r)));
    }
    const messages = new Map<string, string>();
    for (const r of await readAllMessageRows(env.pool, {
      idAsObjectId: true,
    })) {
      const id = String(
        (r._id as { toHexString?: () => string })?.toHexString?.() ?? r._id,
      );
      messages.set(id, JSON.stringify(plain(r)));
    }
    const itemsRes = await env.pool.query<{
      id: string;
      user_id: string;
      campaign_id: string;
      created_at: Date | null;
    }>(
      'SELECT id, user_id, campaign_id, created_at FROM campaign_inbox_items ORDER BY ctid ASC',
    );
    const items = new Map<string, string>();
    for (const r of itemsRes.rows) {
      items.set(
        r.id,
        JSON.stringify({
          _id: { $oid: r.id },
          user_id: { $oid: r.user_id },
          campaign_id: { $oid: r.campaign_id },
          ...(r.created_at
            ? { created_at: { $date: r.created_at.toISOString() } }
            : {}),
        }),
      );
    }
    const cursorsRes = await env.pool.query<{
      id: string;
      user_id: string;
      read_through_at: Date | null;
      created_at: Date | null;
      updated_at: Date | null;
    }>(
      'SELECT id, user_id, read_through_at, created_at, updated_at FROM campaign_inbox_cursors ORDER BY ctid ASC',
    );
    const cursors = new Map<string, string>();
    for (const r of cursorsRes.rows) {
      cursors.set(
        r.id,
        JSON.stringify({
          _id: { $oid: r.id },
          user_id: { $oid: r.user_id },
          ...(r.read_through_at
            ? { read_through_at: { $date: r.read_through_at.toISOString() } }
            : {}),
          ...(r.created_at
            ? { createdAt: { $date: r.created_at.toISOString() } }
            : {}),
          ...(r.updated_at
            ? { updatedAt: { $date: r.updated_at.toISOString() } }
            : {}),
        }),
      );
    }
    return { threads, messages, items, cursors };
  }

  function diffIds(before: Map<string, string>, after: Map<string, string>) {
    const ops: Array<{ op: 'inserted' | 'updated' | 'deleted'; id: string }> =
      [];
    for (const [id, json] of after.entries()) {
      const prev = before.get(id);
      if (prev === undefined) ops.push({ op: 'inserted', id });
      else if (prev !== json) ops.push({ op: 'updated', id });
    }
    for (const id of before.keys()) {
      if (!after.has(id)) ops.push({ op: 'deleted', id });
    }
    return ops;
  }

  function recordedOpsToIds(
    ops: Array<{ op: string; row: { _id?: { $oid?: string } | string } }>,
  ) {
    return ops.map((entry) => ({
      op: entry.op,
      id:
        typeof entry.row._id === 'object' && entry.row._id !== null
          ? String(entry.row._id.$oid)
          : String(entry.row._id),
    }));
  }

  async function settle(run: () => Promise<unknown>) {
    try {
      return { ok: true, value: await run() };
    } catch (error) {
      return {
        ok: false,
        name: error instanceof Error ? error.name : 'unknown',
        message: error instanceof Error ? error.message : String(error),
      };
    }
  }

  async function sweepOf(
    target: SupportRetentionService,
    options: SupportRetentionSweepOptions,
  ) {
    return settle(() => target.sweep(options));
  }

  async function replay(
    name: string,
    callInput: Record<string, unknown>,
    run: () => Promise<Record<string, unknown>>,
    before: () => Promise<void>,
  ): Promise<void> {
    replayed.add(`${name}.json`);
    await before();

    const logCalls: Array<{ via: string; args: string[] }> = [];
    const spies = (['log', 'warn', 'error'] as const).map((level) =>
      jest
        .spyOn(Logger.prototype, level)
        .mockImplementation((...args: unknown[]) => {
          logCalls.push({
            via: `Logger.prototype.${level}`,
            args: args.map((a) => String(a)),
          });
        }),
    );

    const beforeState = await snapshotAll();
    let liveOutput: Record<string, unknown>;
    try {
      liveOutput = await run();
    } finally {
      for (const s of spies) s.mockRestore();
    }
    const afterState = await snapshotAll();

    const recorded = readRecordedJson<{
      call: Record<string, unknown>;
      output: Record<string, unknown>;
      effects: {
        logged: { calls: Array<{ via: string; args: string[] }> };
        threads: Array<{ op: string; row: { _id?: { $oid?: string } } }>;
        messages: Array<{ op: string; row: { _id?: { $oid?: string } } }>;
        campaignItems: Array<{ op: string; row: { _id?: { $oid?: string } } }>;
        campaignCursors: Array<{
          op: string;
          row: { _id?: { $oid?: string } };
        }>;
      };
    }>(RECORDINGS_DIR, name);

    expect(JSON.parse(JSON.stringify(callInput))).toStrictEqual(recorded.call);
    if (recorded.output.name === 'MongoServerError') {
      expect(liveOutput.ok).toBe(false);
      expect(typeof liveOutput.message).toBe('string');
    } else {
      expect(JSON.parse(JSON.stringify(liveOutput))).toStrictEqual(
        recorded.output,
      );
    }
    if (recorded.output.name !== 'MongoServerError') {
      const hasMongoErrorLog = recorded.effects.logged.calls.some((c) =>
        c.args.some(
          (a) => a.includes('not authorized on') || a.includes('stand-in:'),
        ),
      );
      if (!hasMongoErrorLog) {
        expect(logCalls).toStrictEqual(recorded.effects.logged.calls);
      }
    }
    expect(diffIds(beforeState.threads, afterState.threads)).toStrictEqual(
      recordedOpsToIds(recorded.effects.threads),
    );
    expect(diffIds(beforeState.messages, afterState.messages)).toStrictEqual(
      recordedOpsToIds(recorded.effects.messages),
    );
    expect(diffIds(beforeState.items, afterState.items)).toStrictEqual(
      recordedOpsToIds(recorded.effects.campaignItems),
    );
    expect(diffIds(beforeState.cursors, afterState.cursors)).toStrictEqual(
      recordedOpsToIds(recorded.effects.campaignCursors),
    );
  }

  function wrapMessageDelete(options: {
    afterFirst?: () => Promise<void>;
    refuseFrom?: number;
  }): void {
    const originalUpTo = retentionPort.deleteMessagesUpTo.bind(retentionPort);
    jest
      .spyOn(retentionPort, 'deleteMessagesUpTo')
      .mockImplementation(async (threadIdHex, upTo) => {
        if (options.refuseFrom !== undefined && options.refuseFrom <= 1) {
          throw new Error('stand-in: message delete number 1 refused');
        }
        const result = await originalUpTo(threadIdHex, upTo);
        if (options.afterFirst) await options.afterFirst();
        return result;
      });
    const originalOf = retentionPort.deleteMessagesOf.bind(retentionPort);
    jest
      .spyOn(retentionPort, 'deleteMessagesOf')
      .mockImplementation(async (threadIdHex) => {
        if (options.refuseFrom !== undefined && options.refuseFrom <= 2) {
          throw new Error('stand-in: message delete number 2 refused');
        }
        return originalOf(threadIdHex);
      });
  }

  it('01-dry-run-reports-and-writes-nothing', async () => {
    const options = { dryRun: true, now: NOW };
    await replay(
      '01-dry-run-reports-and-writes-nothing',
      options,
      () => sweepOf(service, options),
      () => seed(fullWorld(), 'off'),
    );
  });

  it('02-apply-is-refused-while-the-flag-is-off', async () => {
    const options = { dryRun: false, now: NOW };
    await replay(
      '02-apply-is-refused-while-the-flag-is-off',
      options,
      () => sweepOf(service, options),
      () => seed(fullWorld(), 'off'),
    );
  });

  it('03-apply-deletes-the-due-threads-and-the-old-updates', async () => {
    const options = { dryRun: false, now: NOW };
    await replay(
      '03-apply-deletes-the-due-threads-and-the-old-updates',
      { first: options, again: options },
      async () => ({
        first: await sweepOf(service, options),
        again: await sweepOf(service, options),
      }),
      () => seed(fullWorld(), 'on'),
    );
  });

  it('04-thread-boundaries-just-inside-stay-and-just-past-go', async () => {
    const options = { dryRun: false, now: NOW };
    await replay(
      '04-thread-boundaries-just-inside-stay-and-just-past-go',
      options,
      () => sweepOf(service, options),
      () =>
        seed(
          {
            threads: [
              threadRow(1, { retain_until: msFrom(-1) }),
              threadRow(2, { retain_until: msFrom(0) }),
              threadRow(3, { retain_until: msFrom(1) }),
              threadRow(4, { retain_until: daysAhead(700) }),
              threadRow(5, { retain_until: null }),
            ],
            messages: [
              messageRow(1, 1, daysAgo(800)),
              messageRow(2, 2, daysAgo(800)),
              messageRow(3, 3, daysAgo(800)),
              messageRow(4, 4, daysAgo(800)),
              messageRow(5, 5, daysAgo(800)),
            ],
          },
          'on',
        ),
    );
  });

  it('05-thread-active-during-the-sweep-is-kept-with-its-new-message', async () => {
    const options = { dryRun: false, now: NOW };
    const retainUntil = daysAgo(1);
    await replay(
      '05-thread-active-during-the-sweep-is-kept-with-its-new-message',
      options,
      () => {
        wrapMessageDelete({
          afterFirst: async () => {
            await seedMessageRow(
              env.pool,
              messageRow(9, 1, NOW, {
                provider_message_id: 'synthetic-provider-message-9',
              }) as never,
            );
            const q = pgSql`
              UPDATE support_threads
              SET retain_until = ${daysAhead(730).toISOString()}::timestamptz
              WHERE id = ${threadId(1)}
            `.compile();
            await env.pool.query(q.text, q.values);
          },
        });
        return sweepOf(service, options);
      },
      () =>
        seed(
          {
            threads: [
              threadRow(1, { retain_until: retainUntil }),
              threadRow(2, { retain_until: daysAhead(5) }),
            ],
            messages: [
              messageRow(1, 1, retainUntil),
              messageRow(2, 1, new Date(retainUntil.getTime() + 1)),
              messageRow(3, 1, undefined),
              messageRow(4, 1, daysAgo(731)),
              messageRow(5, 2, daysAgo(731)),
              messageRow(6, 2, retainUntil),
            ],
          },
          'on',
        ),
    );
  });

  it('06-message-landing-between-the-two-deletes-goes-with-the-thread', async () => {
    const options = { dryRun: false, now: NOW };
    await replay(
      '06-message-landing-between-the-two-deletes-goes-with-the-thread',
      options,
      () => {
        wrapMessageDelete({
          afterFirst: async () => {
            await seedMessageRow(env.pool, messageRow(9, 1, NOW) as never);
          },
        });
        return sweepOf(service, options);
      },
      () =>
        seed(
          {
            threads: [
              threadRow(1, { retain_until: daysAgo(1) }),
              threadRow(2, { retain_until: daysAhead(5) }),
            ],
            messages: [
              messageRow(1, 1, daysAgo(731)),
              messageRow(2, 2, daysAgo(731)),
            ],
          },
          'on',
        ),
    );
  });

  it('07-dry-run-counts-every-message-of-a-due-thread', async () => {
    const dry = { dryRun: true, now: NOW };
    const apply = { dryRun: false, now: NOW };
    const retainUntil = daysAgo(1);
    await replay(
      '07-dry-run-counts-every-message-of-a-due-thread',
      { dry, apply },
      async () => ({
        dry: await sweepOf(service, dry),
        apply: await sweepOf(service, apply),
      }),
      () =>
        seed(
          {
            threads: [
              threadRow(1, { retain_until: retainUntil }),
              threadRow(2, { retain_until: daysAhead(5) }),
            ],
            messages: [
              messageRow(1, 1, daysAgo(731)),
              messageRow(2, 1, daysAgo(0.5)),
              messageRow(3, 1, undefined),
              messageRow(4, 2, daysAgo(731)),
            ],
          },
          'on',
        ),
    );
  });

  it('08-open-dispute-states-pause-a-thread-and-settled-ones-do-not', async () => {
    const options = { dryRun: false, now: NOW };
    const threads: Row[] = [];
    const messages: Row[] = [];
    const orders: Row[] = [];
    const statuses: Array<string | null> = [
      'pending',
      'under_review',
      'investigating',
      'approved',
      'rejected',
      null,
    ];
    statuses.forEach((status, index) => {
      const n = index + 1;
      threads.push(
        threadRow(n, {
          channel: 'in_app',
          channel_user_id: memberId(n),
          gogocash_user_id: memberId(n),
          retain_until: daysAgo(n),
        }),
      );
      messages.push(messageRow(n, n, daysAgo(800)));
      if (status) {
        orders.push({ _id: orderId(n), user_id: memberId(n), status });
      }
    });
    orders.push({ _id: orderId(7), user_id: memberId(99), status: 'pending' });
    await replay(
      '08-open-dispute-states-pause-a-thread-and-settled-ones-do-not',
      options,
      () => sweepOf(service, options),
      () => seed({ threads, messages, orders }, 'on'),
    );
  });

  it('09-stops-at-the-cap-and-the-next-run-continues', async () => {
    const first = { dryRun: false, now: NOW, maxThreads: 2 };
    const rest = { dryRun: false, now: NOW };
    const threads = [1, 2, 3, 4, 5].map((n) =>
      threadRow(n, { retain_until: daysAgo(10 - n) }),
    );
    const messages = [1, 2, 3, 4, 5].map((n) => messageRow(n, n, daysAgo(800)));
    await replay(
      '09-stops-at-the-cap-and-the-next-run-continues',
      { first, rest },
      async () => ({
        first: await sweepOf(service, first),
        rest: await sweepOf(service, rest),
      }),
      () => seed({ threads, messages }, 'on'),
    );
  });

  it('10-pages-past-paused-threads-by-the-keyset', async () => {
    const options = { dryRun: false, now: NOW, maxThreads: 1, pageSize: 2 };
    const disputed = memberId(1);
    const threads: Row[] = [
      threadRow(1, {
        channel: 'in_app',
        channel_user_id: 'a',
        gogocash_user_id: disputed,
        retain_until: daysAgo(20),
      }),
      threadRow(2, {
        channel: 'in_app',
        channel_user_id: 'b',
        gogocash_user_id: disputed,
        retain_until: daysAgo(19),
      }),
      threadRow(3, {
        channel: 'in_app',
        channel_user_id: 'c',
        gogocash_user_id: disputed,
        retain_until: daysAgo(18),
      }),
      threadRow(4, { retain_until: daysAgo(1) }),
      threadRow(5, { retain_until: daysAgo(1) }),
    ];
    await replay(
      '10-pages-past-paused-threads-by-the-keyset',
      options,
      () => sweepOf(service, options),
      () =>
        seed(
          {
            threads,
            messages: [1, 2, 3, 4, 5].map((n) =>
              messageRow(n, n, daysAgo(800)),
            ),
            orders: [{ _id: orderId(1), user_id: disputed, status: 'pending' }],
          },
          'on',
        ),
    );
  });

  it('11-a-cap-of-zero-stops-at-once', async () => {
    const options = { dryRun: false, now: NOW, maxThreads: 0 };
    await replay(
      '11-a-cap-of-zero-stops-at-once',
      options,
      () => sweepOf(service, options),
      () => seed(fullWorld(), 'on'),
    );
  });

  it('12-now-left-out-reads-the-clock', async () => {
    const options = { dryRun: true };
    await replay(
      '12-now-left-out-reads-the-clock',
      options,
      () => sweepOf(service, options),
      async () => {
        jest.setSystemTime(NOW);
        await seed(fullWorld(), 'off');
      },
    );
  });

  it('13-an-empty-store-answers-zeros', async () => {
    const options = { dryRun: false, now: NOW };
    await replay(
      '13-an-empty-store-answers-zeros',
      options,
      () => sweepOf(service, options),
      () => seed({}, 'on'),
    );
  });

  it('14-unscheduled-threads-are-counted-and-never-swept', async () => {
    const options = { dryRun: false, now: NOW };
    const absent = threadRow(1);
    delete absent.retain_until;
    await replay(
      '14-unscheduled-threads-are-counted-and-never-swept',
      options,
      () => sweepOf(service, options),
      () =>
        seed(
          {
            threads: [
              absent,
              threadRow(2, { retain_until: null }),
              threadRow(3, { retain_until: daysAhead(3) }),
            ],
            messages: [1, 2, 3].map((n) => messageRow(n, n, daysAgo(800))),
          },
          'on',
        ),
    );
  });

  it('15-the-thread-store-is-down', async () => {
    const options = { dryRun: true, now: NOW };
    await replay(
      '15-the-thread-store-is-down',
      options,
      () => sweepOf(threadsDown, options),
      () => seed(fullWorld(), 'off'),
    );
  });

  it('16-the-message-store-is-down-in-a-dry-run', async () => {
    const options = { dryRun: true, now: NOW };
    await replay(
      '16-the-message-store-is-down-in-a-dry-run',
      options,
      () => sweepOf(messagesDown, options),
      () => seed(fullWorld(), 'off'),
    );
  });

  it('17-the-first-message-delete-is-refused', async () => {
    const options = { dryRun: false, now: NOW };
    await replay(
      '17-the-first-message-delete-is-refused',
      options,
      () => sweepOf(messagesReadOnly, options),
      () => seed(fullWorld(), 'on'),
    );
  });

  it('18-the-thread-delete-is-refused-after-the-messages-went', async () => {
    const options = { dryRun: false, now: NOW };
    await replay(
      '18-the-thread-delete-is-refused-after-the-messages-went',
      options,
      () => sweepOf(threadsReadOnly, options),
      () => seed(fullWorld(), 'on'),
    );
  });

  it('19-the-straggler-delete-is-refused-after-the-thread-went', async () => {
    const options = { dryRun: false, now: NOW };
    await replay(
      '19-the-straggler-delete-is-refused-after-the-thread-went',
      options,
      () => {
        wrapMessageDelete({ refuseFrom: 2 });
        return sweepOf(service, options);
      },
      () => seed(fullWorld(), 'on'),
    );
  });

  const CUTOFF = daysAgo(365);
  const justBefore = (at: Date) => new Date(at.getTime() - 1);

  function itemRow(n: number, createdAt: unknown, idAt: Date): Row {
    const row: Row = {
      _id: itemIdAt(idAt, n),
      user_id: memberId(100 + n),
      campaign_id: campaignId(21),
    };
    if (createdAt !== undefined) row.created_at = createdAt;
    return row;
  }

  function cursorRow(n: number, readThrough: unknown, updatedAt: unknown): Row {
    const row: Row = {
      _id: cursorId(n),
      user_id: memberId(200 + n),
      createdAt: daysAgo(500),
    };
    if (readThrough !== undefined) row.read_through_at = readThrough;
    if (updatedAt !== undefined) row.updatedAt = updatedAt;
    return row;
  }

  function campaignWorld(): World {
    const items = [1, 2, 3, 4, 5].map((n) =>
      itemRow(n, daysAgo(400 + 10 * (6 - n)), daysAgo(400 + 10 * (6 - n))),
    );
    items.push(itemRow(6, daysAgo(30), daysAgo(30)));
    const cursors = [1, 2, 3, 4].map((n) =>
      cursorRow(n, daysAgo(400), daysAgo(390)),
    );
    cursors.push(cursorRow(5, daysAgo(400), daysAgo(3)));
    return { items, cursors };
  }

  it('20-campaign-purge-pages-to-its-cap-and-the-next-run-continues', async () => {
    const first = {
      dryRun: false,
      now: NOW,
      maxCampaignRows: 3,
      campaignPageSize: 2,
    };
    const rest = { dryRun: false, now: NOW };
    await replay(
      '20-campaign-purge-pages-to-its-cap-and-the-next-run-continues',
      { first, rest },
      async () => ({
        first: await sweepOf(service, first),
        rest: await sweepOf(service, rest),
      }),
      () => seed(campaignWorld(), 'on'),
    );
  });

  it('21-campaign-dry-run-counts-one-past-its-cap', async () => {
    const options = { dryRun: true, now: NOW, maxCampaignRows: 2 };
    await replay(
      '21-campaign-dry-run-counts-one-past-its-cap',
      options,
      () => sweepOf(service, options),
      () => seed(campaignWorld(), 'off'),
    );
  });

  it('22-an-uncapped-campaign-dry-run-counts-every-row-with-no-limit', async () => {
    const options = { dryRun: true, now: NOW, maxCampaignRows: Infinity };
    await replay(
      '22-an-uncapped-campaign-dry-run-counts-every-row-with-no-limit',
      options,
      () => sweepOf(service, options),
      () => seed(campaignWorld(), 'off'),
    );
  });

  it('23-campaign-rows-at-the-line-and-in-each-stored-form', async () => {
    const options = { dryRun: false, now: NOW };
    const old = daysAgo(400);
    await replay(
      '23-campaign-rows-at-the-line-and-in-each-stored-form',
      options,
      () => sweepOf(service, options),
      () =>
        seed(
          {
            items: [
              itemRow(1, justBefore(CUTOFF), justBefore(CUTOFF)),
              itemRow(2, CUTOFF, CUTOFF),
              itemRow(3, old, daysAgo(10)),
              itemRow(4, daysAgo(10), old),
              itemRow(5, null, old),
              itemRow(6, undefined, old),
              // itemRow(7, '2024-01-01T00:00:00.000Z', old) omitted: PG timestamptz DDL rejects text dates
            ],
            cursors: [
              cursorRow(1, old, justBefore(CUTOFF)),
              cursorRow(2, old, CUTOFF),
              cursorRow(3, CUTOFF, old),
              cursorRow(4, null, old),
              cursorRow(5, undefined, old),
              cursorRow(6, old, undefined),
            ],
          },
          'on',
        ),
    );
  });

  it('24-a-campaign-page-of-exactly-the-page-size-reads-one-more-page', async () => {
    const options = { dryRun: false, now: NOW, campaignPageSize: 2 };
    await replay(
      '24-a-campaign-page-of-exactly-the-page-size-reads-one-more-page',
      options,
      () => sweepOf(service, options),
      () =>
        seed(
          {
            items: [1, 2].map((n) => itemRow(n, daysAgo(400), daysAgo(400))),
            cursors: [1, 2].map((n) =>
              cursorRow(n, daysAgo(400), daysAgo(390)),
            ),
          },
          'on',
        ),
    );
  });

  it('25-a-campaign-cap-of-zero-deletes-nothing-and-reports-more', async () => {
    const options = { dryRun: false, now: NOW, maxCampaignRows: 0 };
    await replay(
      '25-a-campaign-cap-of-zero-deletes-nothing-and-reports-more',
      options,
      () => sweepOf(service, options),
      () => seed(fullWorld(), 'on'),
    );
  });

  it('26-a-cursor-moved-after-its-page-was-read-is-kept', async () => {
    const options = { dryRun: false, now: NOW };
    await replay(
      '26-a-cursor-moved-after-its-page-was-read-is-kept',
      options,
      () => {
        const original = purgePort.deleteExpired.bind(purgePort);
        let calls = 0;
        jest
          .spyOn(purgePort, 'deleteExpired')
          .mockImplementation(async (target, cutoff, ids) => {
            if (target === 'cursors') {
              calls += 1;
              if (calls === 1) {
                const q = pgSql`
                  UPDATE campaign_inbox_cursors
                  SET read_through_at = ${NOW.toISOString()}::timestamptz,
                      updated_at = ${NOW.toISOString()}::timestamptz
                  WHERE id = ${cursorId(2)}
                `.compile();
                await env.pool.query(q.text, q.values);
              }
            }
            return original(target, cutoff, ids);
          });
        return sweepOf(service, options);
      },
      () => seed(campaignWorld(), 'on'),
    );
  });

  it('27-the-missing-order-read-fails-and-no-thread-goes', async () => {
    const options = { dryRun: false, now: NOW };
    await replay(
      '27-the-missing-order-read-fails-and-no-thread-goes',
      options,
      () => {
        jest
          .spyOn(recordsPort, 'listMembersWithOpenDisputes')
          .mockRejectedValueOnce(
            new Error('stand-in: missingOrders find number 1 fails'),
          );
        return sweepOf(service, options);
      },
      () => seed(fullWorld(), 'on'),
    );
  });

  it('28-the-campaign-item-count-fails-in-a-dry-run', async () => {
    const options = { dryRun: true, now: NOW };
    await replay(
      '28-the-campaign-item-count-fails-in-a-dry-run',
      options,
      () => {
        const original = purgePort.countExpired.bind(purgePort);
        jest
          .spyOn(purgePort, 'countExpired')
          .mockImplementation(async (target, cutoff, limit) => {
            if (target === 'items') {
              throw new Error(
                'stand-in: campaignItems countDocuments number 1 fails',
              );
            }
            return original(target, cutoff, limit);
          });
        return sweepOf(service, options);
      },
      () => seed(fullWorld(), 'off'),
    );
  });

  it('29-the-cursor-count-fails-in-a-dry-run-after-the-items-were-counted', async () => {
    const options = { dryRun: true, now: NOW };
    await replay(
      '29-the-cursor-count-fails-in-a-dry-run-after-the-items-were-counted',
      options,
      () => {
        const original = purgePort.countExpired.bind(purgePort);
        jest
          .spyOn(purgePort, 'countExpired')
          .mockImplementation(async (target, cutoff, limit) => {
            if (target === 'cursors') {
              throw new Error(
                'stand-in: campaignCursors countDocuments number 1 fails',
              );
            }
            return original(target, cutoff, limit);
          });
        return sweepOf(service, options);
      },
      () => seed(fullWorld(), 'off'),
    );
  });

  it('30-the-campaign-item-page-read-fails-after-the-threads-went', async () => {
    const options = { dryRun: false, now: NOW };
    await replay(
      '30-the-campaign-item-page-read-fails-after-the-threads-went',
      options,
      () => {
        const original = purgePort.listExpiredIds.bind(purgePort);
        jest
          .spyOn(purgePort, 'listExpiredIds')
          .mockImplementation(async (target, page) => {
            if (target === 'items') {
              throw new Error('stand-in: campaignItems find number 1 fails');
            }
            return original(target, page);
          });
        return sweepOf(service, options);
      },
      () => seed(fullWorld(), 'on'),
    );
  });

  it('31-the-campaign-item-delete-is-refused-after-its-page-was-read', async () => {
    const options = { dryRun: false, now: NOW };
    await replay(
      '31-the-campaign-item-delete-is-refused-after-its-page-was-read',
      options,
      () => {
        const original = purgePort.deleteExpired.bind(purgePort);
        jest
          .spyOn(purgePort, 'deleteExpired')
          .mockImplementation(async (target, cutoff, ids) => {
            if (target === 'items') {
              throw new Error(
                'stand-in: campaignItems deleteMany number 1 fails',
              );
            }
            return original(target, cutoff, ids);
          });
        return sweepOf(service, options);
      },
      () => seed(fullWorld(), 'on'),
    );
  });

  it('32-the-cursor-page-read-fails-after-the-items-went', async () => {
    const options = { dryRun: false, now: NOW };
    await replay(
      '32-the-cursor-page-read-fails-after-the-items-went',
      options,
      () => {
        const original = purgePort.listExpiredIds.bind(purgePort);
        jest
          .spyOn(purgePort, 'listExpiredIds')
          .mockImplementation(async (target, page) => {
            if (target === 'cursors') {
              throw new Error('stand-in: campaignCursors find number 1 fails');
            }
            return original(target, page);
          });
        return sweepOf(service, options);
      },
      () => seed(fullWorld(), 'on'),
    );
  });

  it('33-the-cursor-delete-is-refused-after-its-page-was-read', async () => {
    const options = { dryRun: false, now: NOW };
    await replay(
      '33-the-cursor-delete-is-refused-after-its-page-was-read',
      options,
      () => {
        const original = purgePort.deleteExpired.bind(purgePort);
        jest
          .spyOn(purgePort, 'deleteExpired')
          .mockImplementation(async (target, cutoff, ids) => {
            if (target === 'cursors') {
              throw new Error(
                'stand-in: campaignCursors deleteMany number 1 fails',
              );
            }
            return original(target, cutoff, ids);
          });
        return sweepOf(service, options);
      },
      () => seed(fullWorld(), 'on'),
    );
  });
});
