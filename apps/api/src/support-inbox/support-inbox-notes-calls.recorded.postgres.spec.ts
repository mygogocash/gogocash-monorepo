import path from 'node:path';

import { ADMIN_V2_INBOX_SAVED_REPLIES_MAX } from '@gogocash/contracts';
import { HttpException, Logger } from '@nestjs/common';
import { Types } from 'mongoose';

import { HQ_ACCESS } from '../admin/scope/admin-geo-scope';
import { pgSql } from '../data-access/postgres/pg-sql';
import { PostgresSupportInboxMemberAdapter } from './support-inbox-member.postgres.adapter';
import { PostgresSupportInboxNotesAdapter } from './support-inbox-notes.postgres.adapter';
import {
  SupportInboxNotesService,
  type SupportInboxNoteActor,
} from './support-inbox-notes.service';
import {
  assertAllStepsReplayed,
  createSupportRecordedPgGate,
  readRecordedJson,
  seedFullUserRow,
  startSupportRecordedPgEnv,
  type SupportRecordedPgEnv,
} from './testing/support-inbox-recorded-pg';

const FROZEN = new Date('2026-11-15T05:00:00.000Z');
const MEMBER = '64b0000000000000000000a1';
const ACTOR: SupportInboxNoteActor = {
  id: 'recorder-admin',
  label: 'recorder@gogocash.co',
};
const RECORDINGS_DIR = path.join(
  __dirname,
  '../test-support/recorded/support-inbox-notes-calls',
);

const { describePostgres } = createSupportRecordedPgGate(
  'support-inbox-notes-calls',
);

const g = globalThis as unknown as { __notesCallsPgCounter?: number };
jest.mock('node:crypto', () => {
  const actual =
    jest.requireActual<typeof import('node:crypto')>('node:crypto');
  return {
    ...actual,
    randomBytes: (size: number) => {
      if (size === 12) {
        const next = (g.__notesCallsPgCounter ?? 0) + 1;
        g.__notesCallsPgCounter = next;
        return Buffer.from(
          `6af93c500102030405${next.toString(16).padStart(6, '0')}`,
          'hex',
        );
      }
      return actual.randomBytes(size);
    },
  };
});

describePostgres('SupportInboxNotesService calls (recorded postgres)', () => {
  let env: SupportRecordedPgEnv;
  let notes: SupportInboxNotesService;
  let failing: SupportInboxNotesService;
  let backout: SupportInboxNotesService;
  const replayed = new Set<string>();

  beforeAll(async () => {
    jest.useFakeTimers({
      now: FROZEN,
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
    env = await startSupportRecordedPgEnv('support_notes_calls_rec');
    await env.reset();

    await env.pool.query(`
      CREATE OR REPLACE VIEW "${env.brokenSchema}".support_member_notes AS
      SELECT
        ''::text COLLATE "C" AS id,
        ''::text COLLATE "C" AS user_id,
        ''::text AS text,
        ''::text AS author_id,
        ''::text AS author_label,
        NULL::timestamptz AS created_at,
        NULL::timestamptz AS updated_at,
        NULL::jsonb AS extra
      WHERE (1 / 0) = 0
    `);
    await env.pool.query(`
      CREATE OR REPLACE VIEW "${env.brokenSchema}".support_saved_replies AS
      SELECT
        ''::text COLLATE "C" AS id,
        ''::text AS title,
        ''::text AS body,
        ''::text AS updated_by_admin_id,
        ''::text AS updated_by_label,
        NULL::timestamptz AS created_at,
        NULL::timestamptz AS updated_at,
        NULL::jsonb AS extra
      WHERE (1 / 0) = 0
    `);

    const objectId = Types.ObjectId as unknown as {
      PROCESS_UNIQUE: Uint8Array;
      index: number;
    };
    objectId.PROCESS_UNIQUE = new Uint8Array([1, 2, 3, 4, 5]);
    objectId.index = 0;
    g.__notesCallsPgCounter = 0;

    await seedFullUserRow(env.pool, {
      _id: MEMBER,
      id_firebase: 'recorded-notes-member',
      market: 'TH',
      anonymized_at: null,
    });

    const notesPort = new PostgresSupportInboxNotesAdapter(
      env.pool,
      env.schema,
    );
    const memberPort = new PostgresSupportInboxMemberAdapter(
      env.pool,
      env.schema,
    );
    notes = new SupportInboxNotesService(notesPort, memberPort);
    failing = new SupportInboxNotesService(
      new PostgresSupportInboxNotesAdapter(env.pool, env.brokenSchema),
      memberPort,
    );

    let counts = 0;
    const backoutPort = new Proxy(notesPort, {
      get(target, property, receiver) {
        if (property === 'countSavedReplies') {
          return async () => {
            counts += 1;
            if (counts === 1) return target.countSavedReplies();
            return 101;
          };
        }
        if (property === 'deleteSavedReply') {
          return async () => {
            throw new Error('mongo blip');
          };
        }
        const value: unknown = Reflect.get(target, property, receiver);
        return typeof value === 'function'
          ? (value as (...args: unknown[]) => unknown).bind(target)
          : value;
      },
    });
    backout = new SupportInboxNotesService(backoutPort, memberPort);
  }, 60_000);

  afterAll(async () => {
    jest.useRealTimers();
    try {
      assertAllStepsReplayed(RECORDINGS_DIR, replayed);
    } finally {
      await env?.close();
    }
  });

  async function snapshotNotes(): Promise<Map<string, string>> {
    const res = await env.pool.query<{
      id: string;
      user_id: string;
      text: string;
      author_id: string;
      author_label: string;
      created_at: Date;
      updated_at: Date;
    }>(
      `SELECT id, user_id, text, author_id, author_label, created_at, updated_at
       FROM support_member_notes ORDER BY ctid ASC`,
    );
    const out = new Map<string, string>();
    for (const r of res.rows) {
      out.set(
        r.id,
        JSON.stringify({
          _id: { $oid: r.id },
          user_id: { $oid: r.user_id },
          text: r.text,
          author_id: r.author_id,
          author_label: r.author_label,
          createdAt: { $date: r.created_at.toISOString() },
          updatedAt: { $date: r.updated_at.toISOString() },
        }),
      );
    }
    return out;
  }

  async function snapshotReplies(): Promise<Map<string, string>> {
    const res = await env.pool.query<{
      id: string;
      title: string;
      body: string;
      updated_by_admin_id: string;
      updated_by_label: string;
      created_at: Date;
      updated_at: Date;
    }>(
      `SELECT id, title, body, updated_by_admin_id, updated_by_label, created_at, updated_at
       FROM support_saved_replies ORDER BY ctid ASC`,
    );
    const out = new Map<string, string>();
    for (const r of res.rows) {
      out.set(
        r.id,
        JSON.stringify({
          _id: { $oid: r.id },
          title: r.title,
          body: r.body,
          updated_by_admin_id: r.updated_by_admin_id,
          updated_by_label: r.updated_by_label,
          createdAt: { $date: r.created_at.toISOString() },
          updatedAt: { $date: r.updated_at.toISOString() },
        }),
      );
    }
    return out;
  }

  function diffMap(
    before: Map<string, string>,
    after: Map<string, string>,
  ): Array<{ op: 'inserted' | 'updated' | 'deleted'; row: unknown }> {
    const ops: Array<{ op: 'inserted' | 'updated' | 'deleted'; row: unknown }> =
      [];
    for (const [id, json] of after.entries()) {
      const prev = before.get(id);
      if (prev === undefined)
        ops.push({ op: 'inserted', row: JSON.parse(json) });
      else if (prev !== json)
        ops.push({ op: 'updated', row: JSON.parse(json) });
    }
    for (const [id, json] of before.entries()) {
      if (!after.has(id)) ops.push({ op: 'deleted', row: JSON.parse(json) });
    }
    return ops;
  }

  async function settle(
    run: () => Promise<unknown>,
  ): Promise<Record<string, unknown>> {
    try {
      return { ok: true, value: await run() };
    } catch (error) {
      if (error instanceof HttpException) {
        return {
          ok: false,
          name: error.constructor.name,
          status: error.getStatus(),
          response: error.getResponse(),
        };
      }
      return {
        ok: false,
        name: error instanceof Error ? error.name : 'unknown',
        message: error instanceof Error ? error.message : String(error),
      };
    }
  }

  async function replay(
    name: string,
    callInput: Record<string, unknown>,
    run: () => Promise<Record<string, unknown>>,
    before?: () => Promise<void>,
  ): Promise<void> {
    replayed.add(`${name}.json`);
    if (before) await before();
    const warnings: string[][] = [];
    const errors: string[] = [];
    const warnSpy = jest
      .spyOn(Logger.prototype, 'warn')
      .mockImplementation((...args: unknown[]) => {
        warnings.push(args.map((a) => String(a)));
      });
    const errorSpy = jest
      .spyOn(Logger.prototype, 'error')
      .mockImplementation((...args: unknown[]) => {
        errors.push(String(args[0]));
      });

    const beforeNotes = await snapshotNotes();
    const beforeReplies = await snapshotReplies();
    let liveOutput: Record<string, unknown>;
    try {
      liveOutput = await run();
    } finally {
      warnSpy.mockRestore();
      errorSpy.mockRestore();
    }
    const afterNotes = await snapshotNotes();
    const afterReplies = await snapshotReplies();

    const recorded = readRecordedJson<{
      call: Record<string, unknown>;
      output: Record<string, unknown>;
      effects: {
        warnings: string[][];
        errors: string[];
        notes: unknown[];
        replies: unknown[];
      };
    }>(RECORDINGS_DIR, name);

    expect(callInput).toStrictEqual(recorded.call);
    if (recorded.output.name === 'MongoServerError') {
      expect(liveOutput.ok).toBe(false);
      expect(typeof liveOutput.message).toBe('string');
    } else {
      expect(JSON.parse(JSON.stringify(liveOutput))).toStrictEqual(
        recorded.output,
      );
    }
    expect(warnings).toStrictEqual(
      recorded.effects.warnings.filter(
        (line) => !line[0]?.startsWith('support.index_bootstrap '),
      ),
    );
    expect(errors).toStrictEqual(
      recorded.effects.errors.filter(
        (line) => !line.startsWith('SUPPORT_INDEX_BUILD_FAILED '),
      ),
    );
    expect(diffMap(beforeNotes, afterNotes)).toStrictEqual(
      recorded.effects.notes,
    );
    expect(diffMap(beforeReplies, afterReplies)).toStrictEqual(
      recorded.effects.replies,
    );
  }

  it('01-delete-for-user-none', async () => {
    await replay('01-delete-for-user-none', { userId: MEMBER }, () =>
      settle(() => notes.deleteForUser(new Types.ObjectId(MEMBER))),
    );
  });

  it('02-add-member-note', async () => {
    await replay(
      '02-add-member-note',
      { userId: MEMBER, text: 'Desk note.' },
      () =>
        settle(() =>
          notes.addMemberNote(MEMBER, 'Desk note.', ACTOR, HQ_ACCESS),
        ),
    );
  });

  it('03-delete-for-user', async () => {
    await replay('03-delete-for-user', { userId: MEMBER }, () =>
      settle(() => notes.deleteForUser(new Types.ObjectId(MEMBER))),
    );
  });

  it('04-list-invalid-user', async () => {
    await replay('04-list-invalid-user', { userId: 'not-an-id' }, () =>
      settle(() => notes.listMemberNotes('not-an-id', HQ_ACCESS)),
    );
  });

  it('05-saved-replies-full', async () => {
    await replay(
      '05-saved-replies-full',
      { title: 'One more', body: 'Past the cap.' },
      () =>
        settle(() =>
          notes.addSavedReply(
            { title: 'One more', body: 'Past the cap.' },
            ACTOR,
          ),
        ),
      async () => {
        for (let index = 0; index < ADMIN_V2_INBOX_SAVED_REPLIES_MAX; index++) {
          const id = (index + 1).toString(16).padStart(24, 'b');
          const q = pgSql`
            INSERT INTO support_saved_replies (
              id, title, body, updated_by_admin_id, updated_by_label,
              created_at, updated_at
            ) VALUES (
              ${id}, ${`Seed ${index + 1}`}, ${'Seeded reply.'},
              ${ACTOR.id}, ${ACTOR.label},
              ${FROZEN.toISOString()}::timestamptz,
              ${FROZEN.toISOString()}::timestamptz
            )
          `.compile();
          await env.pool.query(q.text, q.values);
        }
      },
    );
  });

  it('06-list-store-down', async () => {
    await replay('06-list-store-down', { userId: MEMBER }, () =>
      settle(() => failing.listMemberNotes(MEMBER, HQ_ACCESS)),
    );
  });

  it('07-add-store-down', async () => {
    await replay(
      '07-add-store-down',
      { userId: MEMBER, text: 'Desk note.' },
      () =>
        settle(() =>
          failing.addMemberNote(MEMBER, 'Desk note.', ACTOR, HQ_ACCESS),
        ),
    );
  });

  it('08-delete-for-user-store-down', async () => {
    await replay('08-delete-for-user-store-down', { userId: MEMBER }, () =>
      settle(() => failing.deleteForUser(new Types.ObjectId(MEMBER))),
    );
  });

  it('09-saved-reply-backout-failed', async () => {
    await replay(
      '09-saved-reply-backout-failed',
      { title: 'Kept anyway', body: 'The back-out threw.' },
      () =>
        settle(() =>
          backout.addSavedReply(
            { title: 'Kept anyway', body: 'The back-out threw.' },
            ACTOR,
          ),
        ),
      async () => {
        await env.pool.query('TRUNCATE TABLE support_saved_replies CASCADE');
      },
    );
  });
});
