import { readFileSync } from 'node:fs';
import path from 'node:path';

import {
  ADMIN_V2_INBOX_SAVED_REPLIES_MAX,
  ADMIN_V2_INBOX_SAVED_REPLIES_PATH,
  adminV2InboxMemberNotePath,
  adminV2InboxMemberNotesPath,
  adminV2InboxSavedReplyPath,
} from '@gogocash/contracts';
import {
  Global,
  Logger,
  Module,
  ValidationPipe,
  type CanActivate,
  type ExecutionContext,
  type INestApplication,
} from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { Types } from 'mongoose';
import request from 'supertest';

import { AdminActivityPort } from '../admin/activity/admin-activity.port';
import { PostgresAdminActivityAdapter } from '../admin/activity/admin-activity.postgres.adapter';
import { AdminActivityService } from '../admin/activity/admin-activity.service';
import { AuthAdminGuard } from '../admin/jwt-auth-admin.guard';
import { RolesGuard } from '../admin/roles.guard';
import { resolveAccessFromUser } from '../admin/scope/admin-geo-scope';
import { AdminScopeService } from '../admin/scope/admin-scope.service';
import { SanitisedExceptionFilter } from '../common/sanitised-exception.filter';
import { GLOBAL_VALIDATION_PIPE_OPTIONS } from '../common/validation-pipe.options';
import { pgSql } from '../data-access/postgres/pg-sql';
import type { RecordedRequest } from '../test-support/recorded-response';
import { AdminSupportInboxNotesController } from './admin-support-inbox-notes.controller';
import { SupportInboxMemberPort } from './support-inbox-member.port';
import { PostgresSupportInboxMemberAdapter } from './support-inbox-member.postgres.adapter';
import { SupportInboxNotesPort } from './support-inbox-notes.port';
import { PostgresSupportInboxNotesAdapter } from './support-inbox-notes.postgres.adapter';
import { SupportInboxNotesService } from './support-inbox-notes.service';
import {
  assertAllStepsReplayed,
  createSupportRecordedPgGate,
  readRecordedJson,
  seedFullUserRow,
  startSupportRecordedPgEnv,
  type SupportRecordedPgEnv,
} from './testing/support-inbox-recorded-pg';

const FROZEN = new Date('2026-11-15T05:00:00.000Z');
const RECORDING_DIR = path.join(
  __dirname,
  '../test-support/recorded/support-inbox-notes',
);
const TRANSPORT_HEADERS = new Set(['connection', 'date', 'keep-alive']);

const MEMBER = '64b0000000000000000000a1';
const MISSING = '64b0000000000000000000b2';
const BAD_MERGE = '64b0000000000000000000c3';
const ERASED = '64b0000000000000000000d4';
const ABSENT_NOTE = '64b0000000000000000000ee';
const ABSENT_REPLY = '64b0000000000000000000ff';

const { describePostgres } = createSupportRecordedPgGate('support-inbox-notes');

const g = globalThis as unknown as { __notesHttpPgCounter?: number };
jest.mock('node:crypto', () => {
  const actual =
    jest.requireActual<typeof import('node:crypto')>('node:crypto');
  return {
    ...actual,
    randomBytes: (size: number) => {
      if (size === 12) {
        const next = (g.__notesHttpPgCounter ?? 0) + 1;
        g.__notesHttpPgCounter = next;
        return Buffer.from(
          `6af93c500102030405${next.toString(16).padStart(6, '0')}`,
          'hex',
        );
      }
      return actual.randomBytes(size);
    },
  };
});

const actor: {
  sub: string;
  email: string;
  role: string;
  scope: { kind: 'hq' } | { kind: 'country'; countryCodes: string[] };
} = {
  sub: 'recorder-admin',
  email: 'recorder@gogocash.co',
  role: 'super_admin',
  scope: { kind: 'hq' },
};

const COUNTRY_STEPS = new Set(['21-country-saved-reply-refused']);

function recordedId(step: string): string {
  const file = path.join(RECORDING_DIR, `${step}.json`);
  const recorded = JSON.parse(readFileSync(file, 'utf8')) as {
    response?: { body?: { id?: unknown } };
  };
  const id = recorded.response?.body?.id;
  if (typeof id !== 'string' || id.length === 0) {
    throw new Error(`${step} recorded no id`);
  }
  return id;
}

const getNotes = (userId: string): RecordedRequest => ({
  method: 'GET',
  path: adminV2InboxMemberNotesPath(userId),
});
const postNotes = (userId: string, body: unknown): RecordedRequest => ({
  method: 'POST',
  path: adminV2InboxMemberNotesPath(userId),
  body,
});
const deleteNote = (userId: string, noteId: string): RecordedRequest => ({
  method: 'DELETE',
  path: adminV2InboxMemberNotePath(userId, noteId),
});
const postReply = (body: unknown): RecordedRequest => ({
  method: 'POST',
  path: ADMIN_V2_INBOX_SAVED_REPLIES_PATH,
  body,
});
const putReply = (replyId: string, body: unknown): RecordedRequest => ({
  method: 'PUT',
  path: adminV2InboxSavedReplyPath(replyId),
  body,
});
const deleteReply = (replyId: string): RecordedRequest => ({
  method: 'DELETE',
  path: adminV2InboxSavedReplyPath(replyId),
});

const STEPS: Array<[string, () => RecordedRequest]> = [
  ['01-notes-invalid-user', () => getNotes('not-an-id')],
  ['02-notes-missing-member', () => getNotes(MISSING)],
  ['03-notes-erased-member', () => getNotes(ERASED)],
  ['04-notes-bad-merge', () => getNotes(BAD_MERGE)],
  ['05-notes-empty', () => getNotes(MEMBER)],
  ['06-notes-post-empty', () => postNotes(MEMBER, {})],
  [
    '07-notes-post',
    () => postNotes(MEMBER, { text: ' Keep this member on the gold desk. ' }),
  ],
  ['08-notes-found', () => getNotes(MEMBER)],
  ['09-notes-delete-bad-id', () => deleteNote(MEMBER, 'nope')],
  ['10-notes-delete-absent', () => deleteNote(MEMBER, ABSENT_NOTE)],
  ['11-notes-delete', () => deleteNote(MEMBER, recordedId('07-notes-post'))],
  [
    '12-replies-empty',
    () => ({ method: 'GET', path: ADMIN_V2_INBOX_SAVED_REPLIES_PATH }),
  ],
  ['13-replies-post-empty', () => postReply({})],
  [
    '14-replies-post',
    () =>
      postReply({ title: ' Desk greeting ', body: ' Hello from the desk. ' }),
  ],
  [
    '15-replies-list',
    () => ({ method: 'GET', path: ADMIN_V2_INBOX_SAVED_REPLIES_PATH }),
  ],
  [
    '16-replies-put',
    () =>
      putReply(recordedId('14-replies-post'), {
        title: 'Desk greeting',
        body: 'Updated desk line.',
      }),
  ],
  [
    '17-replies-put-missing',
    () =>
      putReply(ABSENT_REPLY, {
        title: 'Missing',
        body: 'Nobody stored this.',
      }),
  ],
  [
    '18-replies-put-bad-id',
    () => putReply('nope', { title: 'Bad', body: 'Not an id.' }),
  ],
  ['19-replies-delete', () => deleteReply(recordedId('14-replies-post'))],
  ['20-replies-delete-missing', () => deleteReply(ABSENT_REPLY)],
  [
    '21-country-saved-reply-refused',
    () => postReply({ title: 'Local only', body: 'A country admin.' }),
  ],
];

describePostgres('AdminSupportInboxNotesController (recorded postgres)', () => {
  let env: SupportRecordedPgEnv;
  let app: INestApplication;
  const replayed = new Set<string>();

  beforeAll(async () => {
    process.env.JWT_ADMIN_SECRET = 'recorded-secret';
    env = await startSupportRecordedPgEnv('support_notes_http_rec');
    await env.reset();

    const objectId = Types.ObjectId as unknown as {
      PROCESS_UNIQUE: Uint8Array;
      index: number;
    };
    objectId.PROCESS_UNIQUE = new Uint8Array([1, 2, 3, 4, 5]);
    objectId.index = 0;
    g.__notesHttpPgCounter = 1; // 07-notes-post expects ...000002

    await seedFullUserRow(env.pool, {
      _id: MEMBER,
      id_firebase: 'recorded-member',
      market: 'TH',
      anonymized_at: null,
    });
    await seedFullUserRow(env.pool, {
      _id: BAD_MERGE,
      id_firebase: 'recorded-bad-merge',
      market: 'TH',
      anonymized_at: null,
      merged_into_user_id: 'not-an-id',
    });
    await seedFullUserRow(env.pool, {
      _id: ERASED,
      id_firebase: 'recorded-erased',
      market: 'TH',
      anonymized_at: new Date('2026-01-01T00:00:00.000Z'),
    });

    @Global()
    @Module({
      controllers: [AdminSupportInboxNotesController],
      providers: [
        {
          provide: SupportInboxNotesPort,
          useValue: new PostgresSupportInboxNotesAdapter(env.pool),
        },
        {
          provide: SupportInboxMemberPort,
          useValue: new PostgresSupportInboxMemberAdapter(env.pool),
        },
        {
          provide: AdminActivityPort,
          useValue: new PostgresAdminActivityAdapter(env.pool),
        },
        {
          provide: AdminScopeService,
          useValue: {
            resolveFromRequest: async () => resolveAccessFromUser(actor, null),
          },
        },
        SupportInboxNotesService,
        AdminActivityService,
      ],
    })
    class NotesPgRecordedModule {}

    const allowGuard: CanActivate = {
      canActivate(context: ExecutionContext) {
        const req = context.switchToHttp().getRequest<{ user?: unknown }>();
        req.user = actor;
        return true;
      },
    };

    const moduleRef = await Test.createTestingModule({
      imports: [NotesPgRecordedModule],
    })
      .overrideGuard(AuthAdminGuard)
      .useValue(allowGuard)
      .overrideGuard(RolesGuard)
      .useValue(allowGuard)
      .compile();

    app = moduleRef.createNestApplication({ logger: false });
    app.useGlobalPipes(new ValidationPipe(GLOBAL_VALIDATION_PIPE_OPTIONS));
    app.useGlobalFilters(new SanitisedExceptionFilter());
    await app.init();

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
  }, 60_000);

  afterAll(async () => {
    jest.restoreAllMocks();
    jest.useRealTimers();
    delete process.env.JWT_ADMIN_SECRET;
    try {
      assertAllStepsReplayed(RECORDING_DIR, replayed);
    } finally {
      if (app) await app.close();
      await env?.close();
    }
  });

  async function replay(name: string, req: RecordedRequest): Promise<void> {
    replayed.add(`${name}.json`);
    const warnings: string[][] = [];
    const warnSpy = jest
      .spyOn(Logger.prototype, 'warn')
      .mockImplementation((...args: unknown[]) => {
        warnings.push(args.map((a) => String(a)));
      });

    let res: request.Response;
    try {
      const method = req.method.toLowerCase() as
        'get' | 'post' | 'put' | 'patch' | 'delete';
      const call = request(app.getHttpServer())[method](req.path);
      for (const [header, value] of Object.entries(req.headers ?? {})) {
        call.set(header, value);
      }
      res = await (req.body === undefined
        ? call
        : call.send(req.body as object));
    } finally {
      warnSpy.mockRestore();
    }

    const json = /\bjson\b/.test(String(res.headers['content-type']));
    const liveResponse = {
      status: res.status,
      headers: Object.fromEntries(
        Object.keys(res.headers)
          .filter((h) => !TRANSPORT_HEADERS.has(h))
          .sort()
          .map((h) => [h, res.headers[h]]),
      ),
      body: json ? JSON.parse(res.text) : res.text,
    };

    const recorded = readRecordedJson<{
      request: RecordedRequest;
      response: {
        status: number;
        headers: Record<string, unknown>;
        body: unknown;
      };
      effects: { warnings: string[][] };
    }>(RECORDING_DIR, name);

    expect(req).toStrictEqual(recorded.request);
    expect(liveResponse).toStrictEqual(recorded.response);
    expect(res.text).toBe(
      json ? JSON.stringify(recorded.response.body) : recorded.response.body,
    );
    expect(warnings).toStrictEqual(recorded.effects.warnings);
  }

  it.each(STEPS)('%s', async (name, requestOf) => {
    if (name === '14-replies-post') {
      g.__notesHttpPgCounter = 5;
    }
    const country = COUNTRY_STEPS.has(name);
    if (country) actor.scope = { kind: 'country', countryCodes: ['TH'] };
    try {
      await replay(name, requestOf());
    } finally {
      if (country) actor.scope = { kind: 'hq' };
    }
  });

  it('22-saved-replies-full', async () => {
    for (let index = 0; index < ADMIN_V2_INBOX_SAVED_REPLIES_MAX; index++) {
      const id = (index + 1).toString(16).padStart(24, 'a');
      const q = pgSql`
        INSERT INTO support_saved_replies (
          id, title, body, updated_by_admin_id, updated_by_label,
          created_at, updated_at
        ) VALUES (
          ${id}, ${`Seed ${index + 1}`}, ${'Seeded reply.'},
          ${'recorder-admin'}, ${'recorder@gogocash.co'},
          ${FROZEN.toISOString()}::timestamptz,
          ${FROZEN.toISOString()}::timestamptz
        )
      `.compile();
      await env.pool.query(q.text, q.values);
    }
    await replay(
      '22-saved-replies-full',
      postReply({ title: 'One more', body: 'Past the cap.' }),
    );
  });
});
