import path from 'node:path';

import { HttpException, Logger } from '@nestjs/common';

import { PostgresSupportInboxListAdapter } from './support-inbox-list.postgres.adapter';
import { PostgresSupportInboxMemberRecordsAdapter } from './support-inbox-member-records.postgres.adapter';
import { PostgresSupportInboxMemberAdapter } from './support-inbox-member.postgres.adapter';
import { PostgresSupportInboxSendAdapter } from './support-inbox-send.postgres.adapter';
import { PostgresSupportInboxStoreAdapter } from './support-inbox-store.postgres.adapter';
import { PostgresSupportInboxThreadAdapter } from './support-inbox-thread.postgres.adapter';
import { SupportInboxService } from './support-inbox.service';
import { PostgresSupportLineAutoAckAdapter } from './support-line-auto-ack.postgres.adapter';
import {
  readAllThreadRows,
  seedThreadRow,
} from './testing/support-inbox-postgres-harness';
import {
  assertAllStepsReplayed,
  createSupportRecordedPgGate,
  readRecordedJson,
  startSupportRecordedPgEnv,
  type SupportRecordedPgEnv,
} from './testing/support-inbox-recorded-pg';

const NOW = new Date('2026-11-15T05:00:00.000Z');
const MINUTE_MS = 60 * 1000;
const ago = (minutes: number) => new Date(NOW.getTime() - minutes * MINUTE_MS);

const MEMBER = '64b5000000000000000000a1';
const OTHER_MEMBER = '64b5000000000000000000a2';
const DECOY_MEMBER = '64b5000000000000000000a9';
const MEMBER_THREAD = '64b5000000000000000000c1';
const DECOY_IN_APP_THREAD = '64b5000000000000000000c8';
const DECOY_LINE_THREAD = '64b5000000000000000000c9';
const NEW_THREAD = '<new thread>';

const RECORDINGS_DIR = path.join(
  __dirname,
  '../test-support/recorded/support-inbox-member-thread',
);

const { describePostgres } = createSupportRecordedPgGate(
  'support-inbox-member-thread',
);

type ThreadSeed = Parameters<typeof seedThreadRow>[1];

const inAppThread = (
  id: string,
  member: string,
  over: Partial<ThreadSeed> = {},
): ThreadSeed => ({
  _id: id,
  channel: 'in_app',
  channel_user_id: member,
  gogocash_user_id: member,
  linked_how: 'app_session',
  status: 'open',
  last_inbound_at: ago(60),
  messaging_window_ends_at: null,
  last_message_at: ago(60),
  retain_until: ago(-60 * 24 * 700),
  createdAt: ago(60 * 24),
  updatedAt: ago(60),
  ...over,
});

const DECOYS: ThreadSeed[] = [
  inAppThread(DECOY_IN_APP_THREAD, DECOY_MEMBER),
  {
    _id: DECOY_LINE_THREAD,
    channel: 'line_oa',
    channel_user_id: MEMBER,
    gogocash_user_id: null,
    linked_how: null,
    status: 'open',
    last_inbound_at: ago(30),
    messaging_window_ends_at: null,
    last_message_at: ago(30),
    retain_until: ago(-60 * 24 * 700),
    createdAt: ago(60 * 24),
    updatedAt: ago(30),
  },
];

const refusal = (code: unknown) => () =>
  Object.assign(new Error('made-up refusal of the chat write'), { code });

type Step = {
  name: string;
  member: string;
  stored?: ThreadSeed[];
  upsertFails?: () => Error & { code?: unknown };
  readFails?: () => Error;
};

const STEPS: Step[] = [
  { name: '01-creates-the-members-first-chat', member: MEMBER },
  {
    name: '02-finds-the-members-chat-and-moves-its-retention',
    member: MEMBER,
    stored: [
      inAppThread(MEMBER_THREAD, MEMBER, { retain_until: ago(60 * 24 * 30) }),
    ],
  },
  {
    name: '03-finds-the-members-chat-and-keeps-a-later-retention',
    member: MEMBER,
    stored: [inAppThread(MEMBER_THREAD, MEMBER)],
  },
  {
    name: '04-a-lost-race-reads-the-winners-chat',
    member: MEMBER,
    stored: [inAppThread(MEMBER_THREAD, MEMBER)],
    upsertFails: refusal(11000),
  },
  {
    name: '05-a-lost-race-whose-winner-is-gone-is-404',
    member: MEMBER,
    upsertFails: refusal(11000),
  },
  {
    name: '06-a-lost-race-to-another-members-chat-is-404',
    member: MEMBER,
    stored: [
      inAppThread(MEMBER_THREAD, MEMBER, {
        gogocash_user_id: OTHER_MEMBER,
      }),
    ],
    upsertFails: refusal(11000),
  },
  {
    name: '07-a-refusal-with-11001-is-thrown',
    member: MEMBER,
    upsertFails: refusal(11001),
  },
  {
    name: '08-a-refusal-with-11000-as-text-is-thrown',
    member: MEMBER,
    upsertFails: refusal('11000'),
  },
  {
    name: '09-a-store-failure-is-thrown',
    member: MEMBER,
    upsertFails: () => new Error('made-up failure: the chat write is down'),
  },
  {
    name: '10-another-members-chat-under-the-key-is-404',
    member: MEMBER,
    stored: [
      inAppThread(MEMBER_THREAD, MEMBER, {
        gogocash_user_id: OTHER_MEMBER,
      }),
    ],
  },
  {
    name: '11-an-unlinked-chat-under-the-key-is-404',
    member: MEMBER,
    stored: [
      inAppThread(MEMBER_THREAD, MEMBER, {
        gogocash_user_id: null,
        linked_how: null,
      }),
    ],
  },
  {
    name: '12-a-member-id-in-capitals-makes-a-chat-then-is-404',
    member: MEMBER.toUpperCase(),
  },
  {
    name: '13-an-id-that-is-not-an-id-is-404-before-any-read',
    member: 'not-a-member-id',
  },
  {
    name: '14-a-link-stored-as-the-members-id-in-text-is-found',
    member: MEMBER,
    stored: [inAppThread(MEMBER_THREAD, MEMBER, { gogocash_user_id: MEMBER })],
  },
  {
    name: '15-the-read-after-a-lost-race-fails',
    member: MEMBER,
    stored: [inAppThread(MEMBER_THREAD, MEMBER)],
    upsertFails: refusal(11000),
    readFails: () => new Error('made-up failure: the chat read is down'),
  },
];

function sortedKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortedKeys);
  if (value !== null && typeof value === 'object') {
    const rec = value as Record<string, unknown>;
    if (
      rec._bsontype === 'ObjectId' &&
      typeof (rec as { toHexString?: unknown }).toHexString === 'function'
    ) {
      return { $oid: (rec as { toHexString: () => string }).toHexString() };
    }
    if (value instanceof Date) return { $date: value.toISOString() };
    return Object.fromEntries(
      Object.keys(rec)
        .sort()
        .map((key) => [key, sortedKeys(rec[key])]),
    );
  }
  return value;
}

describePostgres(
  'SupportInboxService.getOrCreateMemberThread (recorded postgres)',
  () => {
    let env: SupportRecordedPgEnv;
    let service: SupportInboxService;
    const replayed = new Set<string>();

    beforeAll(async () => {
      env = await startSupportRecordedPgEnv('support_member_thread_rec');
      await env.reset();
      service = new SupportInboxService(
        new PostgresSupportInboxMemberAdapter(env.pool),
        new PostgresSupportInboxMemberRecordsAdapter(env.pool),
        new PostgresSupportLineAutoAckAdapter(env.pool),
        new PostgresSupportInboxListAdapter(env.pool),
        new PostgresSupportInboxThreadAdapter(env.pool),
        new PostgresSupportInboxSendAdapter(env.pool),
        new PostgresSupportInboxStoreAdapter(env.pool),
      );
    }, 60_000);

    afterAll(async () => {
      try {
        assertAllStepsReplayed(RECORDINGS_DIR, replayed);
      } finally {
        await env?.close();
      }
    });

    async function snapshotThreads(): Promise<Map<string, string>> {
      const rows = await readAllThreadRows(env.pool, {
        idAsObjectId: true,
        nullMessagingWindow: true,
      });
      const out = new Map<string, string>();
      for (const r of rows) {
        const id = String(
          (r._id as { toHexString?: () => string })?.toHexString?.() ?? r._id,
        );
        const copy: Record<string, unknown> = { ...r };
        delete copy.__v;
        out.set(id, JSON.stringify(sortedKeys(copy)));
      }
      return out;
    }

    it.each(STEPS.map((step) => [step.name, step] as const))(
      '%s',
      async (name, step) => {
        replayed.add(`${name}.json`);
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

        const spies: jest.SpyInstance[] = [];
        try {
          await env.pool.query('TRUNCATE TABLE support_threads CASCADE');
          const allSeeds = [...DECOYS, ...(step.stored ?? [])];
          for (const seed of allSeeds) {
            await seedThreadRow(env.pool, seed, {
              stringLinkIsText:
                seed.gogocash_user_id === MEMBER && step.name.startsWith('14-'),
            });
          }
          const storedBefore = new Set(allSeeds.map((s) => s._id));
          const isNew = (id: string) => !storedBefore.has(id);

          const logs: string[][] = [];
          spies.push(
            jest
              .spyOn(Logger.prototype, 'log')
              .mockImplementation((...args: unknown[]) => {
                logs.push(args.map((a) => String(a)));
              }),
          );

          if (step.upsertFails) {
            const errFactory = step.upsertFails;
            spies.push(
              jest
                .spyOn(
                  PostgresSupportInboxThreadAdapter.prototype,
                  'openMemberThread',
                )
                .mockImplementationOnce(async () => {
                  const err = errFactory();
                  if (err.code === 11000) return 'duplicate';
                  throw err;
                }),
            );
          }
          if (step.readFails) {
            const errFactory = step.readFails;
            spies.push(
              jest
                .spyOn(
                  PostgresSupportInboxThreadAdapter.prototype,
                  'findMemberThread',
                )
                .mockImplementationOnce(async () => {
                  throw errFactory();
                }),
            );
          }

          const beforeThreads = await snapshotThreads();
          let liveOutput: Record<string, unknown>;
          try {
            const thread = await service.getOrCreateMemberThread(
              step.member,
              new Date(),
            );
            const id = String(thread._id);
            liveOutput = { threadId: isNew(id) ? NEW_THREAD : id };
          } catch (error) {
            const thrown = error as Error & { code?: unknown };
            liveOutput = {
              throws: {
                name: thrown.constructor.name,
                message: thrown.message,
                ...(error instanceof HttpException
                  ? { status: error.getStatus(), body: error.getResponse() }
                  : {}),
                ...(thrown.code === undefined ? {} : { code: thrown.code }),
              },
            };
          }
          const afterThreads = await snapshotThreads();

          const threadOps: Array<{ op: 'inserted' | 'updated'; row: unknown }> =
            [];
          for (const [id, json] of afterThreads.entries()) {
            const text = isNew(id) ? json.split(id).join(NEW_THREAD) : json;
            const prev = beforeThreads.get(id);
            if (prev === undefined) {
              const rowObj = JSON.parse(text) as Record<string, unknown>;
              for (const nullField of [
                'assigned_admin_id',
                'closed_at',
                'closed_by_admin_id',
                'csat',
                'last_auto_ack_at',
                'last_member_push_at',
                'member_last_read_at',
                'member_last_read_id',
                'resolved_via',
                'staff_alerts_muted',
                'staff_following',
                'staff_last_read_at',
                'staff_marked_unread',
                'support_block',
                'support_blocked_until',
              ]) {
                if (!(nullField in rowObj)) rowObj[nullField] = null;
              }
              threadOps.push({ op: 'inserted', row: sortedKeys(rowObj) });
            } else if (prev !== json) {
              threadOps.push({ op: 'updated', row: JSON.parse(text) });
            }
          }

          const recorded = readRecordedJson<{
            call: Record<string, unknown>;
            output: Record<string, unknown>;
            effects: {
              logs: string[][];
              threads: Array<{ op: string; row: Record<string, unknown> }>;
            };
          }>(RECORDINGS_DIR, name);

          expect({
            method: 'getOrCreateMemberThread',
            member: step.member,
          }).toStrictEqual(recorded.call);
          expect(liveOutput).toStrictEqual(recorded.output);
          expect(logs).toStrictEqual(recorded.effects.logs);
          expect(threadOps).toStrictEqual(recorded.effects.threads);
        } finally {
          for (const spy of spies) spy.mockRestore();
          jest.useRealTimers();
        }
      },
    );
  },
);
