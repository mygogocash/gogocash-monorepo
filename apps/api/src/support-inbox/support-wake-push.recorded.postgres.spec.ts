import path from 'node:path';

import { Logger } from '@nestjs/common';

import { PostgresSupportInboxMemberAdapter } from './support-inbox-member.postgres.adapter';
import {
  SUPPORT_WAKE_PUSH_COALESCE_MS,
  SupportWakePushService,
  type SupportWakePushResult,
} from './support-wake-push';
import { PostgresSupportWakePushAdapter } from './support-wake-push.postgres.adapter';
import {
  readAllThreadRows,
  seedThreadRow,
} from './testing/support-inbox-postgres-harness';
import {
  assertAllStepsReplayed,
  createSupportRecordedPgGate,
  readRecordedJson,
  seedFullUserRow,
  startSupportRecordedPgEnv,
  type SupportRecordedPgEnv,
} from './testing/support-inbox-recorded-pg';

const NOW = new Date('2026-11-15T05:00:00.000Z');
const MEMBER = '64b0000000000000000000a1';
const OUTSIDER = '64b0000000000000000000a2';
const MISSING_MEMBER = '64b0000000000000000000a3';
const THREAD = '64b0000000000000000000c1';
const ABSENT_THREAD = '64b0000000000000000000c9';
const DECOY_THREAD = '64b0000000000000000000c0';
const DECOY_OWNER = '64b0000000000000000000a9';

const RECORDINGS_DIR = path.join(
  __dirname,
  '../test-support/recorded/support-wake-push',
);

const { describePostgres } = createSupportRecordedPgGate('support-wake-push');

type DispatchRequest = {
  userId: string;
  dedupeKey: string;
  payload: (locale: 'en' | 'th' | 'vi') => unknown;
};

type DispatchOutcome =
  | { status: 'sent' | 'skipped_no_devices' }
  | { throws: { code: string; message: string } };

function asciiOnly(text: string): string {
  return text.replace(
    /[^\u0020-\u007e]/g,
    (ch) => `\\u{${ch.codePointAt(0)!.toString(16)}}`,
  );
}

function plain(value: unknown): unknown {
  if (value instanceof Date) return { $date: value.toISOString() };
  if (Array.isArray(value)) return value.map(plain);
  if (value && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    if (
      record._bsontype === 'ObjectId' &&
      typeof (record as { toHexString?: unknown }).toHexString === 'function'
    ) {
      return { $oid: (record as { toHexString: () => string }).toHexString() };
    }
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(record).sort()) {
      const inner = record[key];
      if (inner !== undefined) out[key] = plain(inner);
    }
    return out;
  }
  return value;
}

describePostgres('SupportWakePushService (recorded postgres)', () => {
  let env: SupportRecordedPgEnv;
  let service: SupportWakePushService;
  let threadsDown: SupportWakePushService;
  let usersDown: SupportWakePushService;
  let preferences = { push: { enabled: true } };
  let dispatch: DispatchOutcome = { status: 'sent' };
  const trace: Array<Record<string, unknown>> = [];
  const replayed = new Set<string>();

  beforeAll(async () => {
    process.env.PUSH_ENABLED = '1';
    process.env.PUSH_ENABLED_MARKETS = 'TH';
    delete process.env.PUSH_INTERNAL_USER_IDS;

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

    env = await startSupportRecordedPgEnv('support_wake_push_rec');
    await env.reset();

    await env.pool.query(`
      CREATE OR REPLACE VIEW "${env.brokenSchema}".support_threads AS
      SELECT
        ''::text COLLATE "C" AS id,
        ''::text COLLATE "C" AS channel,
        ''::text COLLATE "C" AS channel_user_id,
        ''::text COLLATE "C" AS gogocash_user_id,
        NULL::timestamptz AS last_member_push_at,
        '{}'::text[] COLLATE "C" AS stored_null_keys,
        '{}'::text[] COLLATE "C" AS stored_absent_keys,
        NULL::timestamptz AS updated_at
      WHERE (1 / 0) = 0
    `);
    await env.pool.query(`
      CREATE OR REPLACE VIEW "${env.brokenSchema}".users AS
      SELECT
        ''::text COLLATE "C" AS id,
        ''::text COLLATE "C" AS id_firebase,
        ''::text COLLATE "C" AS id_line,
        ''::text COLLATE "C" AS merged_into_user_id,
        NULL::jsonb AS merged_into_user_id_raw,
        '{}'::text[] AS merged_account_ids,
        NULL::jsonb AS merged_account_ids_raw,
        NULL::timestamptz AS anonymized_at,
        NULL::jsonb AS anonymized_at_raw,
        NULL::timestamptz AS deletion_requested_at,
        ''::text AS market,
        ''::text AS country,
        ''::text COLLATE "C" AS country_kind,
        NULL::jsonb AS country_raw,
        ''::text AS locale,
        ''::text COLLATE "C" AS locale_kind,
        NULL::jsonb AS locale_raw,
        0::bigint AS seq,
        '{}'::text[] COLLATE "C" AS stored_null_keys,
        NULL::jsonb AS extra
      WHERE (1 / 0) = 0
    `);

    await seedFullUserRow(env.pool, {
      _id: MEMBER,
      market: 'TH',
      anonymized_at: null,
    });
    await seedFullUserRow(env.pool, {
      _id: OUTSIDER,
      market: 'VN',
      anonymized_at: null,
    });

    const stubPreferences = {
      getPreferences: async (userId: string) => {
        trace.push({ stub: 'preferences.getPreferences', userId });
        return {
          push: { ...preferences.push, available: true, comingSoon: false },
        };
      },
    };
    const stubDispatcher = {
      dispatchToUser: async (request: DispatchRequest) => {
        trace.push({
          stub: 'dispatcher.dispatchToUser',
          userId: request.userId,
          dedupeKey: request.dedupeKey,
          payloads: {
            en: request.payload('en'),
            th: asciiOnly(JSON.stringify(request.payload('th'))),
            vi: request.payload('vi'),
          },
        });
        if ('throws' in dispatch) {
          throw Object.assign(new Error(dispatch.throws.message), {
            code: dispatch.throws.code,
          });
        }
        return {
          status: dispatch.status,
          attempted: 1,
          sent: 1,
          retried: 0,
          pruned: 0,
          failed: 0,
        };
      },
    };

    const makePgExec = (schema: string) => ({
      query: (text: string, values?: unknown[]) =>
        env.pool.query(
          text
            .replace(
              /\bFROM support_threads\b/g,
              `FROM "${schema}".support_threads`,
            )
            .replace(
              /\bUPDATE support_threads\b/g,
              `UPDATE "${schema}".support_threads`,
            )
            .replace(/\bFROM users\b/g, `FROM "${schema}".users`),
          values,
        ),
    });

    service = new SupportWakePushService(
      new PostgresSupportWakePushAdapter(env.pool),
      new PostgresSupportInboxMemberAdapter(env.pool, env.schema),
      stubPreferences as never,
      stubDispatcher as never,
    );
    threadsDown = new SupportWakePushService(
      new PostgresSupportWakePushAdapter(makePgExec(env.brokenSchema) as never),
      new PostgresSupportInboxMemberAdapter(env.pool, env.schema),
      stubPreferences as never,
      stubDispatcher as never,
    );
    usersDown = new SupportWakePushService(
      new PostgresSupportWakePushAdapter(env.pool),
      new PostgresSupportInboxMemberAdapter(env.pool, env.brokenSchema),
      stubPreferences as never,
      stubDispatcher as never,
    );
  }, 60_000);

  afterAll(async () => {
    delete process.env.PUSH_ENABLED;
    delete process.env.PUSH_ENABLED_MARKETS;
    jest.useRealTimers();
    jest.restoreAllMocks();
    try {
      assertAllStepsReplayed(RECORDINGS_DIR, replayed);
    } finally {
      await env?.close();
    }
  });

  function thread(
    overrides: {
      id?: string;
      channel?: string;
      owner?: string;
      gogocashUser?: string | null;
    } = {},
  ) {
    const owner = overrides.owner ?? MEMBER;
    const linked =
      overrides.gogocashUser === undefined ? owner : overrides.gogocashUser;
    return {
      _id: overrides.id ?? THREAD,
      channel: overrides.channel ?? 'in_app',
      channel_user_id: owner,
      gogocash_user_id: linked === null ? null : linked,
    };
  }

  async function seedThread(
    claim: { present: false } | { present: true; at: Date | null },
    owner: string = MEMBER,
  ): Promise<void> {
    await env.pool.query('TRUNCATE TABLE support_threads CASCADE');
    await seedThreadRow(env.pool, {
      _id: DECOY_THREAD,
      channel: 'in_app',
      channel_user_id: DECOY_OWNER,
      gogocash_user_id: DECOY_OWNER,
      linked_how: 'app_session',
      status: 'open',
      last_inbound_at: new Date('2026-11-15T04:00:00.000Z'),
      last_member_push_at: null,
      createdAt: new Date('2026-11-15T03:00:00.000Z'),
      updatedAt: new Date('2026-11-15T04:00:00.000Z'),
    });
    await seedThreadRow(env.pool, {
      _id: THREAD,
      channel: 'in_app',
      channel_user_id: owner,
      gogocash_user_id: owner,
      linked_how: 'app_session',
      status: 'open',
      last_inbound_at: new Date('2026-11-15T04:00:00.000Z'),
      ...(claim.present ? { last_member_push_at: claim.at } : {}),
      createdAt: new Date('2026-11-15T03:00:00.000Z'),
      updatedAt: new Date('2026-11-15T04:00:00.000Z'),
    });
  }

  async function prepare(
    step: number,
    options: {
      claim?: { present: false } | { present: true; at: Date | null };
      noThread?: boolean;
      optedIn?: boolean;
      dispatches?: DispatchOutcome;
    } = {},
  ): Promise<void> {
    jest.setSystemTime(new Date(NOW.getTime() + step * 1000));
    preferences = { push: { enabled: options.optedIn ?? true } };
    dispatch = options.dispatches ?? { status: 'sent' };
    if (options.noThread) {
      await env.pool.query('TRUNCATE TABLE support_threads CASCADE');
      await seedThreadRow(env.pool, {
        _id: DECOY_THREAD,
        channel: 'in_app',
        channel_user_id: DECOY_OWNER,
        gogocash_user_id: DECOY_OWNER,
        linked_how: 'app_session',
        status: 'open',
        last_inbound_at: new Date('2026-11-15T04:00:00.000Z'),
        last_member_push_at: null,
        createdAt: new Date('2026-11-15T03:00:00.000Z'),
        updatedAt: new Date('2026-11-15T04:00:00.000Z'),
      });
    } else {
      await seedThread(options.claim ?? { present: true, at: null });
    }
  }

  async function snapshotThreads(): Promise<Map<string, string>> {
    const rows = await readAllThreadRows(env.pool, { idAsObjectId: true });
    const out = new Map<string, string>();
    for (const r of rows) {
      const id = String(
        (r._id as { toHexString?: () => string })?.toHexString?.() ?? r._id,
      );
      const copy = { ...r };
      delete copy.__v;
      out.set(id, JSON.stringify(plain(copy)));
    }
    return out;
  }

  async function replay(
    name: string,
    callInput: Record<string, unknown>,
    run: () => Promise<SupportWakePushResult>,
    before: () => Promise<void>,
  ): Promise<void> {
    replayed.add(`${name}.json`);
    await before();
    trace.length = 0;
    const logs: string[][] = [];
    const warnings: string[][] = [];
    const logSpy = jest
      .spyOn(Logger.prototype, 'log')
      .mockImplementation((...args: unknown[]) => {
        logs.push(args.map((a) => String(a)));
      });
    const warnSpy = jest
      .spyOn(Logger.prototype, 'warn')
      .mockImplementation((...args: unknown[]) => {
        warnings.push(args.map((a) => String(a)));
      });

    const beforeThreads = await snapshotThreads();
    let liveOutput: Record<string, unknown>;
    try {
      liveOutput = { ok: true, value: await run() };
    } catch (error) {
      liveOutput = {
        ok: false,
        name: error instanceof Error ? error.name : 'unknown',
        message: error instanceof Error ? error.message : String(error),
      };
    } finally {
      logSpy.mockRestore();
      warnSpy.mockRestore();
    }
    const afterThreads = await snapshotThreads();

    const threadOps: Array<{
      op: 'inserted' | 'updated' | 'deleted';
      row: unknown;
    }> = [];
    for (const [id, json] of afterThreads.entries()) {
      const prev = beforeThreads.get(id);
      if (prev === undefined)
        threadOps.push({ op: 'inserted', row: JSON.parse(json) });
      else if (prev !== json)
        threadOps.push({ op: 'updated', row: JSON.parse(json) });
    }

    const recorded = readRecordedJson<{
      call: Record<string, unknown>;
      output: Record<string, unknown>;
      effects: {
        logs: string[][];
        warnings: string[][];
        thread: Array<{ op: string; row: Record<string, unknown> }>;
        trace: Array<Record<string, unknown>>;
      };
    }>(RECORDINGS_DIR, name);

    expect(JSON.parse(JSON.stringify(callInput))).toStrictEqual(recorded.call);
    expect(liveOutput).toStrictEqual(recorded.output);
    expect(logs).toStrictEqual(recorded.effects.logs);
    if (
      recorded.effects.warnings.length === 1 &&
      recorded.effects.warnings[0]?.[0]?.startsWith(
        'support.wake_push_error code=',
      )
    ) {
      expect(warnings).toHaveLength(1);
      expect(warnings[0]?.[0]).toMatch(/^support\.wake_push_error code=\w+$/);
    } else {
      expect(warnings).toStrictEqual(recorded.effects.warnings);
    }
    expect(threadOps).toStrictEqual(recorded.effects.thread);
    expect(trace).toStrictEqual(
      recorded.effects.trace.filter((entry) => 'stub' in entry),
    );
  }

  const call = (
    service_: SupportWakePushService,
    input: {
      thread: ReturnType<typeof thread>;
      messageId: string;
      now?: Date;
    },
  ) => service_.notifyStaffReply(input as never);

  it('01-first-push-sent', async () => {
    const input = { thread: thread(), messageId: 'msg-1', now: NOW };
    await replay(
      '01-first-push-sent',
      input,
      () => call(service, input),
      () => prepare(1),
    );
  });

  it('02-legacy-thread-without-the-field-sent', async () => {
    const input = { thread: thread(), messageId: 'msg-2', now: NOW };
    await replay(
      '02-legacy-thread-without-the-field-sent',
      input,
      () => call(service, input),
      () => prepare(2, { claim: { present: false } }),
    );
  });

  it('03-coalesced-inside-the-window', async () => {
    const input = { thread: thread(), messageId: 'msg-3', now: NOW };
    await replay(
      '03-coalesced-inside-the-window',
      input,
      () => call(service, input),
      () =>
        prepare(3, {
          claim: {
            present: true,
            at: new Date(NOW.getTime() - 60_000),
          },
        }),
    );
  });

  it('04-claimed-exactly-at-the-cutoff', async () => {
    const input = { thread: thread(), messageId: 'msg-4', now: NOW };
    await replay(
      '04-claimed-exactly-at-the-cutoff',
      input,
      () => call(service, input),
      () =>
        prepare(4, {
          claim: {
            present: true,
            at: new Date(NOW.getTime() - SUPPORT_WAKE_PUSH_COALESCE_MS),
          },
        }),
    );
  });

  it('05-coalesced-one-millisecond-inside-the-window', async () => {
    const input = { thread: thread(), messageId: 'msg-5', now: NOW };
    await replay(
      '05-coalesced-one-millisecond-inside-the-window',
      input,
      () => call(service, input),
      () =>
        prepare(5, {
          claim: {
            present: true,
            at: new Date(NOW.getTime() - SUPPORT_WAKE_PUSH_COALESCE_MS + 1),
          },
        }),
    );
  });

  it('06-thread-row-gone', async () => {
    const input = {
      thread: thread({ id: ABSENT_THREAD }),
      messageId: 'msg-6',
      now: NOW,
    };
    await replay(
      '06-thread-row-gone',
      input,
      () => call(service, input),
      () => prepare(6, { noThread: true }),
    );
  });

  it('07-not-an-in-app-thread', async () => {
    const input = {
      thread: thread({ channel: 'line_oa' }),
      messageId: 'msg-7',
      now: NOW,
    };
    await replay(
      '07-not-an-in-app-thread',
      input,
      () => call(service, input),
      () => prepare(7),
    );
  });

  it('08-thread-linked-to-another-member', async () => {
    const input = {
      thread: thread({ gogocashUser: OUTSIDER }),
      messageId: 'msg-8',
      now: NOW,
    };
    await replay(
      '08-thread-linked-to-another-member',
      input,
      () => call(service, input),
      () => prepare(8),
    );
  });

  it('09-push-switched-off', async () => {
    const input = { thread: thread(), messageId: 'msg-9', now: NOW };
    await replay(
      '09-push-switched-off',
      input,
      async () => {
        delete process.env.PUSH_ENABLED;
        try {
          return await call(service, input);
        } finally {
          process.env.PUSH_ENABLED = '1';
        }
      },
      () => prepare(9),
    );
  });

  it('10-member-opted-out', async () => {
    const input = { thread: thread(), messageId: 'msg-10', now: NOW };
    await replay(
      '10-member-opted-out',
      input,
      () => call(service, input),
      () => prepare(10, { optedIn: false }),
    );
  });

  it('11-market-outside-the-rollout', async () => {
    const input = {
      thread: thread({ owner: OUTSIDER }),
      messageId: 'msg-11',
      now: NOW,
    };
    await replay(
      '11-market-outside-the-rollout',
      input,
      () => call(service, input),
      async () => {
        await prepare(11);
        await seedThread({ present: true, at: null }, OUTSIDER);
      },
    );
  });

  it('12-member-row-missing', async () => {
    const input = {
      thread: thread({ owner: MISSING_MEMBER }),
      messageId: 'msg-12',
      now: NOW,
    };
    await replay(
      '12-member-row-missing',
      input,
      () => call(service, input),
      async () => {
        await prepare(12);
        await seedThread({ present: true, at: null }, MISSING_MEMBER);
      },
    );
  });

  it('13-dispatch-throws-after-the-claim', async () => {
    const input = { thread: thread(), messageId: 'msg-13', now: NOW };
    await replay(
      '13-dispatch-throws-after-the-claim',
      input,
      () => call(service, input),
      () =>
        prepare(13, {
          dispatches: { throws: { code: 'E_BOOM', message: 'boom' } },
        }),
    );
  });

  it('14-no-device-still-burns-the-slot', async () => {
    const input = { thread: thread(), messageId: 'msg-14', now: NOW };
    await replay(
      '14-no-device-still-burns-the-slot',
      input,
      () => call(service, input),
      () => prepare(14, { dispatches: { status: 'skipped_no_devices' } }),
    );
  });

  it('15-claim-write-fails', async () => {
    const input = { thread: thread(), messageId: 'msg-15', now: NOW };
    await replay(
      '15-claim-write-fails',
      input,
      () => call(threadsDown, input),
      () => prepare(15),
    );
  });

  it('16-member-read-fails', async () => {
    const input = { thread: thread(), messageId: 'msg-16', now: NOW };
    await replay(
      '16-member-read-fails',
      input,
      () => call(usersDown, input),
      () => prepare(16),
    );
  });

  it('17-now-left-out-reads-the-clock', async () => {
    const input = { thread: thread(), messageId: 'msg-17' };
    await replay(
      '17-now-left-out-reads-the-clock',
      { ...input, now: null },
      () => call(service, input),
      () => prepare(17),
    );
  });
});
