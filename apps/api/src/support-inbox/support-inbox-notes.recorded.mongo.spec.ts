import { readFileSync } from 'node:fs';
import path from 'node:path';

import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { Types, type Connection } from 'mongoose';
import {
  ADMIN_V2_INBOX_SAVED_REPLIES_MAX,
  ADMIN_V2_INBOX_SAVED_REPLIES_PATH,
  adminV2InboxMemberNotePath,
  adminV2InboxMemberNotesPath,
  adminV2InboxSavedReplyPath,
} from '@gogocash/contracts';

import { ADMIN_ACTIVITY_PORT_PROVIDER } from '../admin/activity/admin-activity.mongo.adapter';
import { AdminActivityService } from '../admin/activity/admin-activity.service';
import {
  AdminActivityEvent,
  AdminActivityEventSchema,
} from '../admin/activity/schemas/admin-activity-event.schema';
import { AuthAdminGuard } from '../admin/jwt-auth-admin.guard';
import { RolesGuard } from '../admin/roles.guard';
import { AdminScopeModule } from '../admin/scope/admin-scope.module';
import { optionalLocalMongoUri } from '../test-support/local-mongo-uri';
import {
  useRecordedApp,
  type RecordedRequest,
} from '../test-support/recorded-response';
import { changedRowsIn } from '../test-support/recorded-rows';
import { loggerWarningLog } from '../test-support/recorded-service-call';
import { User, UserSchema } from '../user/schemas/user.schema';

import { AdminSupportInboxNotesController } from './admin-support-inbox-notes.controller';
import {
  SupportMemberNote,
  SupportMemberNoteSchema,
} from './schemas/support-member-note.schema';
import {
  SupportSavedReply,
  SupportSavedReplySchema,
} from './schemas/support-saved-reply.schema';
import { SUPPORT_INBOX_MEMBER_PORT_PROVIDER } from './support-inbox-member.mongo.adapter';
import { SUPPORT_INBOX_NOTES_PORT_PROVIDER } from './support-inbox-notes.mongo.adapter';
import { SupportInboxNotesService } from './support-inbox-notes.service';

/**
 * #6468 Part 1. The seven notes and saved-reply routes, recorded on the code
 * before the move: status, body, warnings, row changes, and the driver
 * commands (session fields left out). Recorded once, then left unchanged.
 *
 * A thin module: the inbox module also boots chat, and the activity module
 * registers a controller this recording does not call. Guards are stubbed.
 * The ObjectId generator is reset so a minted id is the same on replay.
 */
@Module({
  imports: [
    MongooseModule.forFeature([
      { name: SupportMemberNote.name, schema: SupportMemberNoteSchema },
      { name: SupportSavedReply.name, schema: SupportSavedReplySchema },
      { name: User.name, schema: UserSchema },
      { name: AdminActivityEvent.name, schema: AdminActivityEventSchema },
    ]),
    AdminScopeModule,
  ],
  controllers: [AdminSupportInboxNotesController],
  providers: [
    SUPPORT_INBOX_NOTES_PORT_PROVIDER,
    // #6468 Part 10a: the services read members through it.
    SUPPORT_INBOX_MEMBER_PORT_PROVIDER,
    SupportInboxNotesService,
    AdminActivityService,
    ADMIN_ACTIVITY_PORT_PROVIDER,
  ],
})
class SupportInboxNotesRecordedModule {}

const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

const RECORDING_DIR = path.join(
  __dirname,
  '../test-support/recorded/support-inbox-notes',
);

const MEMBER = '64b0000000000000000000a1';
const MISSING = '64b0000000000000000000b2';
const BAD_MERGE = '64b0000000000000000000c3';
const ERASED = '64b0000000000000000000d4';
const ABSENT_NOTE = '64b0000000000000000000ee';
const ABSENT_REPLY = '64b0000000000000000000ff';

const NOTES = 'support_member_notes';
const REPLIES = 'support_saved_replies';
const ACTIVITY = 'admin_activity_events';

const KEPT_COLLECTIONS = [NOTES, REPLIES, ACTIVITY, 'users'];
const DROPPED_COMMAND_FIELDS = new Set([
  '$clusterTime',
  '$db',
  '$readPreference',
  'lsid',
  'txnNumber',
]);
const COLLECTION_KEYS = [
  'find',
  'count',
  'aggregate',
  'insert',
  'update',
  'delete',
  'findAndModify',
  'createIndexes',
] as const;

const actor: {
  sub: string;
  username: string;
  role: string;
  scope: { kind: string; countryCodes?: string[] };
} = {
  sub: 'recorder-admin',
  username: 'recorder@gogocash.co',
  role: 'superadmin',
  scope: { kind: 'hq' },
};

const COUNTRY_STEPS = new Set(['21-country-saved-reply-refused']);

function isObjectId(value: unknown): value is { toHexString(): string } {
  return (
    typeof value === 'object' &&
    value !== null &&
    (value as { _bsontype?: unknown })._bsontype === 'ObjectId' &&
    typeof (value as { toHexString?: unknown }).toHexString === 'function'
  );
}

/** Extended JSON, keys sorted, so a second run records the same bytes. */
function plain(value: unknown): unknown {
  if (value instanceof Date) return { $date: value.toISOString() };
  if (value instanceof RegExp) {
    return { $regex: value.source, $options: value.flags };
  }
  if (isObjectId(value)) return { $oid: value.toHexString() };
  if (Array.isArray(value)) return value.map(plain);
  if (value && typeof value === 'object') {
    const boxed = value as {
      _bsontype?: string;
      toString?: () => string;
    };
    if (boxed._bsontype && typeof boxed.toString === 'function') {
      return { $bson: boxed._bsontype, value: boxed.toString() };
    }
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      out[key] = plain((value as Record<string, unknown>)[key]);
    }
    return out;
  }
  return value;
}

function commandCollection(
  command: Record<string, unknown>,
): string | undefined {
  for (const key of COLLECTION_KEYS) {
    const value = command[key];
    if (typeof value === 'string') return value;
  }
  return undefined;
}

/**
 * Driver commands for the notes routes. Empty-filter finds stay: the saved
 * reply list is one. `admin_regions` is a scope read and is left out.
 */
function keptCommands(connection: () => Connection) {
  const names = new Set(KEPT_COLLECTIONS);
  const seen: unknown[] = [];
  let listener:
    | ((event: {
        commandName: string;
        command: Record<string, unknown>;
      }) => void)
    | undefined;
  const client = () => connection().getClient();
  return {
    begin() {
      seen.length = 0;
      if (listener) client().off('commandStarted', listener);
      listener = (event) => {
        if (event.commandName === 'getMore') return;
        const collection = commandCollection(event.command);
        if (!collection || !names.has(collection)) return;
        const kept: Record<string, unknown> = {
          commandName: event.commandName,
        };
        for (const key of Object.keys(event.command).sort()) {
          if (DROPPED_COMMAND_FIELDS.has(key)) continue;
          kept[key] = plain(event.command[key]);
        }
        seen.push(kept);
      };
      client().on('commandStarted', listener);
    },
    end() {
      if (listener) client().off('commandStarted', listener);
      listener = undefined;
      return seen.splice(0);
    },
  };
}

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

describeLocalMongo('support inbox notes routes, recorded (#6468)', () => {
  jest.setTimeout(120_000);
  const conn = () => connection();
  const { replay, connection } = useRecordedApp(
    'support-inbox-notes',
    baseMongoUri!,
    {
      modules: [SupportInboxNotesRecordedModule],
      guards: [AuthAdminGuard, RolesGuard],
      user: actor,
      env: { JWT_ADMIN_SECRET: 'recorded-secret' },
      mongo: { monitorCommands: true },
      effects: {
        commands: keptCommands(conn),
        warnings: loggerWarningLog(),
        notes: changedRowsIn(conn, NOTES),
        replies: changedRowsIn(conn, REPLIES),
        activity: changedRowsIn(conn, ACTIVITY),
      },
    },
  );

  beforeAll(async () => {
    const objectId = Types.ObjectId as unknown as {
      PROCESS_UNIQUE: Uint8Array;
      index: number;
    };
    objectId.PROCESS_UNIQUE = new Uint8Array([1, 2, 3, 4, 5]);
    objectId.index = 0;
    const users = connection().collection('users');
    await users.insertMany([
      {
        _id: new Types.ObjectId(MEMBER),
        id_firebase: 'recorded-member',
        market: 'TH',
        anonymized_at: null,
      },
      {
        _id: new Types.ObjectId(BAD_MERGE),
        id_firebase: 'recorded-bad-merge',
        market: 'TH',
        anonymized_at: null,
        merged_into_user_id: 'not-an-id',
      },
      {
        _id: new Types.ObjectId(ERASED),
        id_firebase: 'recorded-erased',
        market: 'TH',
        anonymized_at: new Date('2026-01-01T00:00:00.000Z'),
      },
    ]);
  });

  it.each(STEPS)('%s', async (name, requestOf) => {
    const country = COUNTRY_STEPS.has(name);
    if (country) actor.scope = { kind: 'country', countryCodes: ['TH'] };
    try {
      await replay(name, requestOf());
    } finally {
      if (country) actor.scope = { kind: 'hq' };
    }
  });

  it('22-saved-replies-full', async () => {
    const when = new Date('2026-11-15T05:00:00.000Z');
    await connection()
      .collection(REPLIES)
      .insertMany(
        Array.from(
          { length: ADMIN_V2_INBOX_SAVED_REPLIES_MAX },
          (_, index) => ({
            _id: new Types.ObjectId((index + 1).toString(16).padStart(24, 'a')),
            title: `Seed ${index + 1}`,
            body: 'Seeded reply.',
            updated_by_admin_id: 'recorder-admin',
            updated_by_label: 'recorder@gogocash.co',
            createdAt: when,
            updatedAt: when,
          }),
        ),
      );
    await replay(
      '22-saved-replies-full',
      postReply({ title: 'One more', body: 'Past the cap.' }),
    );
  });
});
