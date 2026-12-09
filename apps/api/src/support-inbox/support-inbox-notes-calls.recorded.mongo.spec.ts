import path from 'node:path';

import { HttpException, Logger } from '@nestjs/common';
import mongoose, { Types, type Connection, type Model } from 'mongoose';
import { ADMIN_V2_INBOX_SAVED_REPLIES_MAX } from '@gogocash/contracts';

import { HQ_ACCESS } from '../admin/scope/admin-geo-scope';
import { createFailingView } from '../test-support/mongo-port-contract';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from '../test-support/local-mongo-uri';
import type { EffectSource } from '../test-support/recorded-response';
import { changedRowsIn } from '../test-support/recorded-rows';
import {
  loggerWarningLog,
  recordedServiceCalls,
} from '../test-support/recorded-service-call';
import { User, UserSchema } from '../user/schemas/user.schema';

import {
  SupportMemberNote,
  SupportMemberNoteSchema,
  type SupportMemberNoteDocument,
} from './schemas/support-member-note.schema';
import {
  SupportSavedReply,
  SupportSavedReplySchema,
  type SupportSavedReplyDocument,
} from './schemas/support-saved-reply.schema';
import { MongoSupportInboxNotesAdapter } from './support-inbox-notes.mongo.adapter';
import {
  SupportInboxNotesService,
  type SupportInboxNoteActor,
} from './support-inbox-notes.service';
import { MongoSupportInboxMemberAdapter } from './support-inbox-member.mongo.adapter';

/**
 * #6468 Part 1. Service calls the seven routes do not show on their own:
 * erasure (`deleteForUser`), a full saved-reply list, a store that fails,
 * and a cap back-out whose delete throws. Recorded on the code before the
 * move. The route recording lives in `support-inbox-notes`.
 *
 * 12:00 on 15 Nov 2026 in Bangkok is the frozen clock. The ObjectId generator
 * is reset so a minted id is the same on replay. Commands drop `$db`, `lsid`
 * and `txnNumber`. A store error's message names the database, which changes
 * every run, so that name is rewritten to `recorded_db` before the compare.
 * The cap back-out stands in for a second count that is already over the cap
 * and a delete that throws before it sends a command.
 */
const FROZEN = new Date('2026-11-15T05:00:00.000Z');
const MEMBER = '64b0000000000000000000a1';
const ACTOR: SupportInboxNoteActor = {
  id: 'recorder-admin',
  label: 'recorder@gogocash.co',
};
const NOTES = 'support_member_notes';
const REPLIES = 'support_saved_replies';
const FAILING_NOTES = 'support_member_notes_failing';
const FAILING_SOURCE = 'support_member_notes_failing_source';
const KEPT_COLLECTIONS = [NOTES, REPLIES, FAILING_NOTES, 'users'];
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

const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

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
    const boxed = value as { _bsontype?: string; toString?: () => string };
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
 * Driver commands for these calls. Empty-filter finds stay: the saved-reply
 * list is one. The failing view is included so a read against it is visible.
 */
function keptCommands(connection: () => Connection): EffectSource {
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

/** `Logger.error` first argument only. The second is often a stack. */
function loggerErrorFirstLine(): EffectSource {
  let spy: jest.SpyInstance | undefined;
  return {
    begin() {
      spy?.mockRestore();
      spy = jest
        .spyOn(Logger.prototype, 'error')
        .mockImplementation(() => undefined);
    },
    end() {
      const lines = (spy?.mock.calls ?? []).map((call) => String(call[0]));
      spy?.mockRestore();
      spy = undefined;
      return lines;
    },
  };
}

/**
 * The real reply model, except the second count reports 101 without a
 * command and `deleteOne` throws before it sends one. The first count is
 * the model's own.
 */
function repliesWithFailedBackout(
  replies: Model<SupportSavedReplyDocument>,
): Model<SupportSavedReplyDocument> {
  let counts = 0;
  return new Proxy(replies, {
    get(target, property, receiver) {
      if (property === 'countDocuments') {
        return (...args: unknown[]) => {
          counts += 1;
          if (counts === 1) {
            return (target.countDocuments as (...inner: unknown[]) => unknown)(
              ...args,
            );
          }
          return { maxTimeMS: () => Promise.resolve(101) };
        };
      }
      if (property === 'deleteOne') {
        return () => Promise.reject(new Error('mongo blip'));
      }
      const value: unknown = Reflect.get(target, property, receiver);
      return typeof value === 'function'
        ? (value as (...args: unknown[]) => unknown).bind(target)
        : value;
    },
  }) as Model<SupportSavedReplyDocument>;
}

describeLocalMongo(
  'support inbox notes service calls, recorded (#6468)',
  () => {
    jest.setTimeout(120_000);
    let connection: Connection;
    let database = '';
    let notes: SupportInboxNotesService;
    let failing: SupportInboxNotesService;
    let backout: SupportInboxNotesService;
    let replies: Model<SupportSavedReplyDocument>;

    const conn = () => connection;
    const replay = recordedServiceCalls(
      path.join(
        __dirname,
        '../test-support/recorded/support-inbox-notes-calls',
      ),
      {
        effects: {
          warnings: loggerWarningLog(),
          errors: loggerErrorFirstLine(),
          notes: changedRowsIn(conn, NOTES),
          replies: changedRowsIn(conn, REPLIES),
          commands: keptCommands(conn),
        },
      },
    );

    function scrub(message: string): string {
      return database.length > 0
        ? message.split(database).join('recorded_db')
        : message;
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
        const message = error instanceof Error ? error.message : String(error);
        return {
          ok: false,
          name: error instanceof Error ? error.name : 'unknown',
          message: scrub(message),
        };
      }
    }

    beforeAll(async () => {
      const stamp = Date.now();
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
      database = `recorded_support_inbox_notes_calls_${process.pid}_${stamp}`;
      connection = await mongoose
        .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
          autoIndex: false,
          autoCreate: false,
          monitorCommands: true,
        })
        .asPromise();
      const noteModel = connection.model<SupportMemberNoteDocument>(
        SupportMemberNote.name,
        SupportMemberNoteSchema,
      );
      replies = connection.model<SupportSavedReplyDocument>(
        SupportSavedReply.name,
        SupportSavedReplySchema,
      );
      const users = connection.model(User.name, UserSchema);
      await noteModel.createCollection();
      await replies.createCollection();
      await users.createCollection();
      await connection.db!.createCollection(FAILING_SOURCE);
      await createFailingView(connection, FAILING_SOURCE, FAILING_NOTES);
      const failingSchema = SupportMemberNoteSchema.clone();
      failingSchema.set('collection', FAILING_NOTES);
      const failingNotes = connection.model<SupportMemberNoteDocument>(
        'SupportMemberNoteFailing',
        failingSchema,
        FAILING_NOTES,
      );
      if (noteModel.collection.name !== NOTES) {
        throw new Error(`notes collection is ${noteModel.collection.name}`);
      }
      if (replies.collection.name !== REPLIES) {
        throw new Error(`replies collection is ${replies.collection.name}`);
      }
      if (failingNotes.collection.name !== FAILING_NOTES) {
        throw new Error(
          `failing notes collection is ${failingNotes.collection.name}`,
        );
      }
      const objectId = Types.ObjectId as unknown as {
        PROCESS_UNIQUE: Uint8Array;
        index: number;
      };
      objectId.PROCESS_UNIQUE = new Uint8Array([1, 2, 3, 4, 5]);
      objectId.index = 0;
      await users.collection.insertOne({
        _id: new Types.ObjectId(MEMBER),
        id_firebase: 'recorded-notes-member',
        market: 'TH',
        anonymized_at: null,
      });
      notes = new SupportInboxNotesService(
        new MongoSupportInboxNotesAdapter(noteModel, replies),
        new MongoSupportInboxMemberAdapter(users),
      );
      failing = new SupportInboxNotesService(
        new MongoSupportInboxNotesAdapter(failingNotes, replies),
        new MongoSupportInboxMemberAdapter(users),
      );
      backout = new SupportInboxNotesService(
        new MongoSupportInboxNotesAdapter(
          noteModel,
          repliesWithFailedBackout(replies),
        ),
        new MongoSupportInboxMemberAdapter(users),
      );
    });

    afterAll(async () => {
      await connection?.dropDatabase().catch(() => undefined);
      await connection?.close();
      jest.useRealTimers();
      const orphans = replay.unreplayed();
      if (orphans.length > 0) {
        throw new Error(`No step replayed ${orphans.join(', ')}`);
      }
    });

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
          const when = FROZEN;
          await replies.collection.insertMany(
            Array.from(
              { length: ADMIN_V2_INBOX_SAVED_REPLIES_MAX },
              (_, index) => ({
                _id: new Types.ObjectId(
                  (index + 1).toString(16).padStart(24, 'b'),
                ),
                title: `Seed ${index + 1}`,
                body: 'Seeded reply.',
                updated_by_admin_id: ACTOR.id,
                updated_by_label: ACTOR.label,
                createdAt: when,
                updatedAt: when,
              }),
            ),
          );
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
          await replies.deleteMany({});
        },
      );
    });
  },
);
