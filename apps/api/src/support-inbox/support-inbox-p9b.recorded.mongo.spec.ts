import { createHash, createHmac } from 'node:crypto';
import path from 'node:path';

import { HttpException, Logger } from '@nestjs/common';
import mongoose, { Types, type Connection, type Model } from 'mongoose';

import {
  MissionOrder,
  MissionOrderSchema,
} from '../offer/schemas/missing-order.schema';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from '../test-support/local-mongo-uri';
import { createFailingView } from '../test-support/mongo-port-contract';
import type { EffectSource } from '../test-support/recorded-response';
import { changedRowsIn } from '../test-support/recorded-rows';
import { recordedServiceCalls } from '../test-support/recorded-service-call';
import { User, UserSchema } from '../user/schemas/user.schema';
import {
  Conversion,
  ConversionSchema,
} from '../withdraw/schemas/conversion.schema';

import {
  SupportMemberNote,
  SupportMemberNoteSchema,
} from './schemas/support-member-note.schema';
import {
  SupportMessage,
  SupportMessageSchema,
} from './schemas/support-message.schema';
import {
  SupportSavedReply,
  SupportSavedReplySchema,
} from './schemas/support-saved-reply.schema';
import {
  SupportThread,
  SupportThreadSchema,
} from './schemas/support-thread.schema';
import { MongoSupportInboxListAdapter } from './support-inbox-list.mongo.adapter';
import { MongoSupportInboxMemberRecordsAdapter } from './support-inbox-member-records.mongo.adapter';
import { MongoSupportInboxNotesAdapter } from './support-inbox-notes.mongo.adapter';
import { SupportInboxNotesService } from './support-inbox-notes.service';
import { MongoSupportInboxSendAdapter } from './support-inbox-send.mongo.adapter';
import { MongoSupportInboxStoreAdapter } from './support-inbox-store.mongo.adapter';
import { MongoSupportInboxThreadAdapter } from './support-inbox-thread.mongo.adapter';
import { SupportInboxService } from './support-inbox.service';
import { MongoSupportLineAutoAckAdapter } from './support-line-auto-ack.mongo.adapter';
import { MongoSupportInboxMemberAdapter } from './support-inbox-member.mongo.adapter';

/**
 * A staff reply's claim takes a retry key from randomUUID. A spy installed
 * after the service loads does not see that binding, so this mock is in
 * place before the service loads, and each step resets the counter.
 */
jest.mock('node:crypto', () => {
  const actual =
    jest.requireActual<typeof import('node:crypto')>('node:crypto');
  return {
    ...actual,
    randomUUID: () => {
      const holder = globalThis as { __supportInboxP9bUuid?: number };
      const n = (holder.__supportInboxP9bUuid ?? 0) + 1;
      holder.__supportInboxP9bUuid = n;
      return `00000000-0000-4000-8000-${n.toString(16).padStart(12, '0')}`;
    },
  };
});

/**
 * #6468 Part 9b. The commands `SupportInboxService` sends to store an
 * inbound message (`storeInbound`, the LINE auto-link), to store a page echo
 * (`storeOutboundEcho`, `absorbOwnEcho`), to read one chat for its readers
 * (`requireThread`, which hands the stored chat to the snapshot, the
 * serializer, the staff reply and the chat writes), and to gather and erase a
 * member's chats (`gatherForUser`, `deleteForUser`). Recorded on today's code
 * before those calls move behind the data-access layer.
 *
 * Each step is a service call. It records the call, the answer (dates,
 * ids and a missing value kept typed), every Nest log line at all six
 * levels, the rows changed in the chats, the messages and the notes, and
 * every driver command against those collections and the members,
 * conversions and missing orders, whole and in order (without `lsid`,
 * `txnNumber`, `$clusterTime` and `$db`). A step whose call starts reads
 * together (the thread view) records its commands as a sorted set.
 *
 * Each step sets the clock, then stores its own world, then pins the
 * ObjectId and UUID counters, so it runs alone. Rows that a decoy must
 * not reach are stored before the rows the call wants. Ids the server makes
 * on an upsert change every run and are recorded as `<server id N>`. A
 * fault (a store failure, or a write from elsewhere between two calls)
 * is put on the model the call is sent through: a failed call sends no
 * command, and a write from elsewhere goes through a second connection,
 * whose commands are not recorded. Members, messages and notes are made
 * up; no real member's data is stored here.
 */

const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

const NOW = new Date('2026-11-15T05:00:00.000Z');
const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const RETAIN = new Date('2028-11-14T03:00:00.000Z');
const LATER_RETAIN = new Date('2030-01-01T00:00:00.000Z');

const THREADS = 'support_threads';
const MESSAGES = 'support_messages';
const NOTES = 'support_member_notes';
const FAILING_SOURCE = 'support_p9b_failing_source';
const FAILING_THREADS = 'support_threads_failing';
const FAILING_MESSAGES = 'support_messages_failing';

const MEMBER = '64a1000000000000000000a1';
const OTHER = '64a1000000000000000000b2';
const LINE_MEMBER = '64a1000000000000000000c3';
const DECOY_LINE_MEMBER = '64a1000000000000000000d4';
const LINE_USER = 'U-made-up-line-member';
const PAGE_ID = 'PAGE-made-up';
const RACE_ATTEMPTS = 20;
const RACE_TEST =
  'a messenger message delivered twice at once stores one message';

/**
 * `test:mongo` passes no jest option, so `-t` cannot pick a step. With
 * `SUPPORT_P9B_STEPS` set to step names (comma-separated), only those run
 * and the rest are skipped, which the recordings check excuses; this is how
 * each step is run alone, one process each. Unset, every step runs.
 */
const ONLY_STEPS = (process.env.SUPPORT_P9B_STEPS ?? '')
  .split(',')
  .map((name) => name.trim())
  .filter((name) => name.length > 0);

function runsInThisProcess(name: string): boolean {
  return ONLY_STEPS.length === 0 || ONLY_STEPS.includes(name);
}

const LINE_SIGNING = createHash('sha256')
  .update('made up line signing value')
  .digest('hex');
const FACEBOOK_SIGNING = createHash('sha256')
  .update('made up messenger signing value')
  .digest('hex');

const DROPPED_COMMAND_FIELDS = new Set([
  'lsid',
  'txnNumber',
  '$clusterTime',
  '$db',
]);

type Row = Record<string, unknown>;

function hexId(prefix: string, n: number): string {
  return `${prefix}${String(n).padStart(24 - prefix.length, '0')}`;
}
const chat = (n: number) => hexId('64c0', n);
const msg = (n: number) => hexId('64d0', n);
const note = (n: number) => hexId('64e0', n);
const rec = (n: number) => hexId('64f0', n);
const oid = (hex: string) => new Types.ObjectId(hex);
const at = (offset: number) => new Date(NOW.getTime() + offset);

function without(row: Row, ...keys: string[]): Row {
  const out = { ...row };
  for (const key of keys) delete out[key];
  return out;
}

function thread(n: number, fields: Row = {}): Row {
  return {
    _id: oid(chat(n)),
    channel: 'messenger',
    channel_user_id: `PSID-made-up-${n}`,
    gogocash_user_id: null,
    linked_how: null,
    status: 'open',
    last_inbound_at: at(-2 * HOUR),
    messaging_window_ends_at: at(22 * HOUR),
    last_message_at: at(-2 * HOUR),
    retain_until: RETAIN,
    createdAt: at(-3 * DAY),
    updatedAt: at(-2 * HOUR),
    ...fields,
  };
}

function message(n: number, threadN: number, fields: Row = {}): Row {
  return {
    _id: oid(msg(n)),
    thread_id: oid(chat(threadN)),
    channel: 'messenger',
    provider_message_id: `made-up-mid-${n}`,
    direction: 'inbound',
    body: `made up message ${n}`,
    sent_by_admin_id: null,
    kind: 'text',
    createdAt: at(-2 * HOUR),
    updatedAt: at(-2 * HOUR),
    ...fields,
  };
}

function member(hex: string, fields: Row = {}): Row {
  return {
    _id: oid(hex),
    username: `made-up-${hex.slice(-2)}`,
    country: 'TH',
    createdAt: at(-30 * DAY),
    updatedAt: at(-30 * DAY),
    ...fields,
  };
}

function memberNote(n: number, userId: string): Row {
  return {
    _id: oid(note(n)),
    user_id: oid(userId),
    text: `made up note ${n}`,
    author_id: 'admin-made-up',
    author_label: 'made-up label',
    createdAt: at(-DAY),
    updatedAt: at(-DAY),
  };
}

/**
 * Extended JSON that keeps an ObjectId, a Date and a missing value typed,
 * and keeps key order. A value with toBSON is recorded as what that
 * returns, which is what the driver serializes.
 */
function exact(value: unknown): unknown {
  if (value === undefined) return { $undefined: true };
  if (value instanceof Date) return { $date: value.toISOString() };
  if (value instanceof RegExp) {
    return { $regex: value.source, $flags: value.flags };
  }
  if (value instanceof Map) {
    return Object.fromEntries(
      [...value].map(([key, inner]) => [String(key), exact(inner)]),
    );
  }
  if (Buffer.isBuffer(value)) return { $buffer: value.length };
  if (Array.isArray(value)) return value.map(exact);
  if (value !== null && typeof value === 'object') {
    const bson = value as {
      _bsontype?: string;
      toHexString?: () => string;
      toBSON?: () => unknown;
    };
    if (
      bson._bsontype === 'ObjectId' &&
      typeof bson.toHexString === 'function'
    ) {
      return { $oid: bson.toHexString() };
    }
    if (typeof bson._bsontype === 'string') {
      return { $bson: bson._bsontype, value: String(value) };
    }
    if (typeof bson.toBSON === 'function') return exact(bson.toBSON());
    return Object.fromEntries(
      Object.entries(value).map(([key, inner]) => [key, exact(inner)]),
    );
  }
  return value;
}

/**
 * Ids the server makes on an upsert change every run. Every id this file
 * stores starts with `64`, and the pinned client counter makes ids whose
 * bytes 4 to 8 are 01 02 03 04 05; any other id is recorded as
 * `<server id N>`, N in the order the step's answer and effects first show
 * it (a step makes at most one).
 */
class ServerIds {
  private names = new Map<string, string>();

  reset(): void {
    this.names = new Map();
  }

  scrub(value: unknown): unknown {
    if (Array.isArray(value)) return value.map((inner) => this.scrub(inner));
    if (value && typeof value === 'object') {
      const tagged = value as { $oid?: unknown };
      if (typeof tagged.$oid === 'string') {
        return { $oid: this.name(tagged.$oid) };
      }
      return Object.fromEntries(
        Object.entries(value as Row).map(([key, inner]) => [
          key,
          this.scrub(inner),
        ]),
      );
    }
    if (typeof value === 'string') {
      return value.replace(/[0-9a-f]{24}/g, (hex) => this.name(hex));
    }
    return value;
  }

  private name(hex: string): string {
    if (hex.startsWith('64') || hex.slice(8, 18) === '0102030405') return hex;
    let name = this.names.get(hex);
    if (!name) {
      name = `<server id ${this.names.size + 1}>`;
      this.names.set(hex, name);
    }
    return name;
  }
}

type ModelKey =
  'threads' | 'messages' | 'users' | 'conversions' | 'missionOrders' | 'notes';

type Fault =
  | {
      kind: 'fail';
      model: ModelKey;
      method: string;
      nth: number;
      /** `not-duplicate` throws a MongoServerError-shaped code 11001. */
      error: 'store-down' | 'not-duplicate';
    }
  | {
      kind: 'after';
      model: ModelKey;
      method: string;
      nth: number;
      action: (side: Connection) => Promise<void>;
    };

type World = Partial<Record<ModelKey, Row[]>>;

type Step = {
  name: string;
  world: () => World;
  faults?: Fault[];
  /** Models bound to a view every read and write of which fails. */
  failingViews?: Array<'threads' | 'messages'>;
  /** A service built without the notes service. */
  noNotes?: boolean;
  /** The call starts reads together: commands are recorded as a set. */
  unordered?: boolean;
  env?: Record<string, string | undefined>;
  call: Row;
  run: (service: SupportInboxService) => Promise<unknown>;
};

function storeFault(error: 'store-down' | 'not-duplicate'): Error {
  if (error === 'not-duplicate') {
    return Object.assign(new Error('made up write refusal'), {
      name: 'MongoServerError',
      code: 11001,
    });
  }
  return Object.assign(new Error('made up store failure'), {
    name: 'MongoNetworkError',
    code: 89,
  });
}

function isQuery(value: unknown): value is { exec: () => Promise<unknown> } {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as { exec?: unknown }).exec === 'function' &&
    typeof (value as { getFilter?: unknown }).getFilter === 'function'
  );
}

/**
 * The model with its faults: the nth call of a method fails before it sends
 * a command, or runs a write from elsewhere after it is answered. Every
 * other property is the model's own.
 */
function withFaults<T>(
  model: Model<T>,
  key: ModelKey,
  faults: Fault[],
  side: () => Connection,
): Model<T> {
  const mine = faults.filter((fault) => fault.model === key);
  if (mine.length === 0) return model;
  const counts = new Map<string, number>();
  return new Proxy(model, {
    get(target, property, receiver) {
      const value: unknown = Reflect.get(target, property, receiver);
      if (typeof property !== 'string' || typeof value !== 'function') {
        return value;
      }
      const forMethod = mine.filter((fault) => fault.method === property);
      if (forMethod.length === 0) {
        return (value as (...args: unknown[]) => unknown).bind(target);
      }
      return (...args: unknown[]) => {
        const n = (counts.get(property) ?? 0) + 1;
        counts.set(property, n);
        const fault = forMethod.find((candidate) => candidate.nth === n);
        if (!fault) {
          return (value as (...inner: unknown[]) => unknown).apply(
            target,
            args,
          );
        }
        if (fault.kind === 'fail' && property === 'create') {
          return Promise.reject(storeFault(fault.error));
        }
        const result = (value as (...inner: unknown[]) => unknown).apply(
          target,
          args,
        );
        if (isQuery(result)) {
          const exec = result.exec.bind(result);
          result.exec = async () => {
            if (fault.kind === 'fail') throw storeFault(fault.error);
            const answer = await exec();
            await fault.action(side());
            return answer;
          };
          return result;
        }
        if (fault.kind === 'fail')
          return Promise.reject(storeFault(fault.error));
        return (async () => {
          const answer = await (result as Promise<unknown>);
          await fault.action(side());
          return answer;
        })();
      };
    },
  }) as Model<T>;
}

function lineEvents(
  events: Array<{ userId: string; id: string; text: string; at: Date }>,
): string {
  return JSON.stringify({
    destination: 'made-up-destination',
    events: events.map((event) => ({
      type: 'message',
      mode: 'active',
      timestamp: event.at.getTime(),
      source: { type: 'user', userId: event.userId },
      message: { id: event.id, type: 'text', text: event.text },
    })),
  });
}

type MessengerEvent = {
  psid: string;
  mid: string;
  text: string;
  at: Date;
  echo?: boolean;
  metadata?: string;
};

function messengerEvents(events: MessengerEvent[]): string {
  return JSON.stringify({
    object: 'page',
    entry: [
      {
        id: PAGE_ID,
        time: NOW.getTime(),
        messaging: events.map((event) =>
          event.echo
            ? {
                sender: { id: PAGE_ID },
                recipient: { id: event.psid },
                timestamp: event.at.getTime(),
                message: {
                  mid: event.mid,
                  text: event.text,
                  is_echo: true,
                  ...(event.metadata === undefined
                    ? {}
                    : { metadata: event.metadata }),
                },
              }
            : {
                sender: { id: event.psid },
                recipient: { id: PAGE_ID },
                timestamp: event.at.getTime(),
                message: { mid: event.mid, text: event.text },
              },
        ),
      },
    ],
  });
}

function postLine(
  service: SupportInboxService,
  events: Parameters<typeof lineEvents>[0],
): Promise<unknown> {
  const body = lineEvents(events);
  const rawBody = Buffer.from(body, 'utf8');
  return service.ingestLineWebhook({
    rawBody,
    signature: createHmac('sha256', LINE_SIGNING)
      .update(rawBody)
      .digest('base64'),
    payload: JSON.parse(body) as unknown,
  });
}

function postMessenger(
  service: SupportInboxService,
  events: MessengerEvent[],
): Promise<unknown> {
  const body = messengerEvents(events);
  const rawBody = Buffer.from(body, 'utf8');
  return service.ingestFacebookWebhook({
    rawBody,
    signature: `sha256=${createHmac('sha256', FACEBOOK_SIGNING)
      .update(rawBody)
      .digest('hex')}`,
    payload: JSON.parse(body) as unknown,
  });
}

/**
 * The member's world for the export and the erasure. Decoys come first:
 * another member's linked chat and in-app chat, a LINE chat whose channel
 * user id is the member's id (the in-app key on the wrong channel), and a
 * chat linked to the member's id stored as text. Then the member's chats,
 * in descending id order so their natural order is not their id order: a
 * legacy Messenger chat with only its key, link, status and inbound time
 * (linked by id), a LINE chat linked by id (closed, rated, blocked and
 * muted), and the in-app chat found only by its key (no link stored).
 */
function memberWorld(): World {
  return {
    threads: [
      thread(1, {
        channel: 'line_oa',
        channel_user_id: 'U-made-up-other',
        gogocash_user_id: oid(OTHER),
        linked_how: 'admin',
      }),
      thread(2, {
        channel: 'in_app',
        channel_user_id: OTHER,
        gogocash_user_id: oid(OTHER),
        linked_how: 'app_session',
        messaging_window_ends_at: null,
      }),
      thread(3, {
        channel: 'line_oa',
        channel_user_id: MEMBER,
        messaging_window_ends_at: null,
      }),
      thread(4, {
        channel_user_id: 'PSID-made-up-text-link',
        gogocash_user_id: MEMBER,
        linked_how: 'admin',
      }),
      without(thread(8, { channel_user_id: MEMBER }), 'channel'),
      {
        _id: oid(chat(7)),
        channel: 'messenger',
        channel_user_id: 'PSID-made-up-7',
        gogocash_user_id: oid(MEMBER),
        status: 'waiting_customer',
        last_inbound_at: at(-6 * HOUR),
      },
      thread(6, {
        channel: 'line_oa',
        channel_user_id: 'U-made-up-member',
        gogocash_user_id: oid(MEMBER),
        linked_how: 'id_line',
        status: 'closed',
        messaging_window_ends_at: null,
        closed_at: at(-DAY),
        closed_by_admin_id: 'admin-made-up',
        resolved_via: 'staff',
        csat: { score: 'helpful', reason: null, at: at(-20 * HOUR) },
        support_blocked_until: at(5 * DAY),
        support_block: {
          reason: 'made up block reason',
          at: at(-DAY),
          by_admin_id: 'admin-made-up',
          by_label: 'made-up label',
        },
      }),
      thread(5, {
        channel: 'in_app',
        channel_user_id: MEMBER,
        status: 'self_serve',
        messaging_window_ends_at: null,
      }),
    ],
    messages: [
      message(1, 1, {
        channel: 'line_oa',
        provider_message_id: 'made-up-line-1',
      }),
      message(2, 2, {
        channel: 'in_app',
        provider_message_id: `in_app:${OTHER}:made-up-2`,
      }),
      message(3, 3, {
        channel: 'line_oa',
        provider_message_id: `in_app:${MEMBER}:made-up-3`,
      }),
      message(4, 4),
      message(5, 99, {
        channel: 'in_app',
        provider_message_id: `x-in_app:${MEMBER}:made-up-5`,
      }),
      message(6, 99, {
        channel: 'in_app',
        provider_message_id: `in_app:${MEMBER}:made-up-6`,
      }),
      without(
        message(7, 99, { provider_message_id: `in_app:${MEMBER}:made-up-7` }),
        'channel',
      ),
      without(
        message(20, 6, { channel: 'line_oa', createdAt: at(-3 * HOUR) }),
        'kind',
      ),
      message(12, 5, {
        channel: 'in_app',
        direction: 'outbound',
        provider_message_id: 'out:made-up-12',
        sent_by_admin_id: 'admin-made-up',
        delivery_kind: 'in_app',
        delivery_state: 'pending',
        createdAt: at(-5 * HOUR),
      }),
      message(11, 5, {
        channel: 'in_app',
        direction: 'outbound',
        provider_message_id: 'out:made-up-11',
        sent_by_admin_id: 'admin-made-up',
        createdAt: at(-5 * HOUR),
      }),
      message(13, 5, {
        channel: 'in_app',
        provider_message_id: `in_app:${MEMBER}:made-up-13`,
        delivery_state: 'failed',
        topic: 'missing_cashback',
        createdAt: at(-4 * HOUR),
      }),
      message(14, 7, {
        direction: 'outbound',
        delivery_state: 'failed',
        attachment_ids: ['made-up-a', 'made-up-b'],
        context: {
          type: 'missing_order',
          ref_id: oid(rec(1)),
          snapshot: { shop_name: 'made up shop' },
        },
        outcome: 'helped',
        createdAt: at(-HOUR),
      }),
      without(message(15, 6, { channel: 'line_oa' }), 'createdAt'),
      without(
        message(16, 5, {
          direction: 'outbound',
          kind: 'system',
          system_code: 'made_up_code',
          provider_message_id: 'sys:made-up-16',
          createdAt: at(-2 * HOUR),
        }),
        'channel',
      ),
    ],
    notes: [memberNote(1, OTHER), memberNote(2, MEMBER)],
  };
}

/** A late write during the erasure: a row into a chat it already deleted. */
function lateRows(...rows: Row[]) {
  return async (side: Connection) => {
    await side.collection(MESSAGES).insertMany(rows);
  };
}

function eraseStep(name: string, faults: Fault[]): Step {
  return {
    name,
    world: memberWorld,
    faults,
    call: { method: 'deleteForUser', userId: MEMBER },
    run: (service) => service.deleteForUser(MEMBER),
  };
}

/** A Messenger chat that already holds a conversation. */
function openChat(n: number, fields: Row = {}): Row {
  return thread(n, {
    channel_user_id: `PSID-made-up-${n}`,
    ...fields,
  });
}

const INBOUND_AT = at(-MINUTE);

function inbound(n: number, mid: string, text = `made up inbound ${mid}`) {
  return { psid: `PSID-made-up-${n}`, mid, text, at: INBOUND_AT };
}

function echo(n: number, mid: string, metadata?: string): MessengerEvent {
  return {
    psid: `PSID-made-up-${n}`,
    mid,
    text: `made up page echo ${mid}`,
    at: INBOUND_AT,
    echo: true,
    ...(metadata === undefined ? {} : { metadata }),
  };
}

/** An outbound staff claim in chat `threadN`, keyed `out:<chat>:<key>`. */
function claim(n: number, threadN: number, fields: Row = {}): Row {
  return message(n, threadN, {
    direction: 'outbound',
    provider_message_id: `out:${chat(threadN)}:made-up-${n}`,
    body: `made up staff reply ${n}`,
    sent_by_admin_id: 'admin-made-up',
    delivery_kind: 'messenger',
    delivery_state: 'pending',
    provider_retry_key: `made-up-retry-${n}`,
    ...fields,
  });
}

const STEPS: Step[] = [
  {
    name: 'g01-gather-a-member-id-that-is-not-an-id-reads-nothing',
    world: memberWorld,
    call: { method: 'gatherForUser', userId: 'not-a-member-id' },
    run: (service) => service.gatherForUser('not-a-member-id'),
  },
  {
    name: 'g02-gather-a-member-with-no-chat-reads-the-chats-only',
    world: () => without(memberWorld(), 'messages') as World,
    call: { method: 'gatherForUser', userId: LINE_MEMBER },
    run: (service) => service.gatherForUser(LINE_MEMBER),
  },
  {
    name: 'g03-gather-the-members-chats-and-their-messages-oldest-first',
    world: memberWorld,
    call: { method: 'gatherForUser', userId: MEMBER },
    run: (service) => service.gatherForUser(MEMBER),
  },
  {
    name: 'g04-gather-whose-chat-read-fails-throws',
    world: memberWorld,
    failingViews: ['threads'],
    call: { method: 'gatherForUser', userId: MEMBER, threads: 'failing' },
    run: (service) => service.gatherForUser(MEMBER),
  },
  {
    name: 'g05-gather-whose-message-read-fails-throws',
    world: memberWorld,
    failingViews: ['messages'],
    call: { method: 'gatherForUser', userId: MEMBER, messages: 'failing' },
    run: (service) => service.gatherForUser(MEMBER),
  },
  {
    name: 'd01-erase-a-member-id-that-is-not-an-id-deletes-nothing',
    world: memberWorld,
    call: { method: 'deleteForUser', userId: 'not-a-member-id' },
    run: (service) => service.deleteForUser('not-a-member-id'),
  },
  {
    name: 'd02-erase-without-the-notes-service-throws-before-any-read',
    world: memberWorld,
    noNotes: true,
    call: { method: 'deleteForUser', userId: MEMBER, notes: 'not wired' },
    run: (service) => service.deleteForUser(MEMBER),
  },
  {
    name: 'd03-erase-a-member-with-nothing-stored-writes-nothing-and-logs-nothing',
    world: memberWorld,
    call: { method: 'deleteForUser', userId: LINE_MEMBER },
    run: (service) => service.deleteForUser(LINE_MEMBER),
  },
  eraseStep(
    'd04-erase-the-members-chats-messages-and-notes-and-nothing-else',
    [],
  ),
  eraseStep(
    'd05-erase-a-message-written-into-a-deleted-chat-meanwhile-goes-too',
    [
      {
        kind: 'after',
        model: 'threads',
        method: 'deleteMany',
        nth: 1,
        action: lateRows(
          message(31, 1, {
            channel: 'line_oa',
            provider_message_id: 'made-up-late-31',
          }),
          message(30, 6, {
            channel: 'line_oa',
            provider_message_id: 'made-up-late-30',
          }),
        ),
      },
    ],
  ),
  eraseStep('d06-erase-a-chat-an-inbound-write-re-made-keeps-its-new-message', [
    {
      kind: 'after',
      model: 'threads',
      method: 'deleteMany',
      nth: 1,
      action: async (side) => {
        await side.collection(THREADS).insertOne(
          thread(6, {
            channel: 'line_oa',
            channel_user_id: 'U-made-up-member',
            gogocash_user_id: null,
            linked_how: null,
          }),
        );
        await side.collection(MESSAGES).insertMany([
          message(32, 6, {
            channel: 'line_oa',
            provider_message_id: 'made-up-late-32',
          }),
          message(33, 7, { provider_message_id: 'made-up-late-33' }),
        ]);
      },
    },
  ]),
  eraseStep('d07-erase-whose-chat-read-fails-deletes-nothing', [
    {
      kind: 'fail',
      model: 'threads',
      method: 'find',
      nth: 1,
      error: 'store-down',
    },
  ]),
  eraseStep('d08-erase-whose-message-delete-fails-stops-there', [
    {
      kind: 'fail',
      model: 'messages',
      method: 'deleteMany',
      nth: 1,
      error: 'store-down',
    },
  ]),
  eraseStep('d09-erase-whose-chat-delete-fails-stops-there', [
    {
      kind: 'fail',
      model: 'threads',
      method: 'deleteMany',
      nth: 1,
      error: 'store-down',
    },
  ]),
  eraseStep('d10-erase-whose-second-chat-read-fails-stops-there', [
    {
      kind: 'fail',
      model: 'threads',
      method: 'find',
      nth: 2,
      error: 'store-down',
    },
  ]),
  eraseStep('d11-erase-whose-late-message-delete-fails-stops-there', [
    {
      kind: 'fail',
      model: 'messages',
      method: 'deleteMany',
      nth: 2,
      error: 'store-down',
    },
  ]),
  eraseStep('d12-erase-whose-own-message-delete-fails-stops-there', [
    {
      kind: 'fail',
      model: 'messages',
      method: 'deleteMany',
      nth: 3,
      error: 'store-down',
    },
  ]),
  eraseStep('d13-erase-whose-note-delete-fails-throws-and-logs-nothing', [
    {
      kind: 'fail',
      model: 'notes',
      method: 'deleteMany',
      nth: 1,
      error: 'store-down',
    },
  ]),
  {
    name: 'd14-erase-with-no-chat-but-the-own-messages-deletes-them-and-logs',
    world: () => ({
      threads: [thread(1, { gogocash_user_id: oid(OTHER) })],
      messages: [
        message(2, 99, {
          channel: 'line_oa',
          provider_message_id: `in_app:${MEMBER}:made-up-2`,
        }),
        message(1, 99, {
          channel: 'in_app',
          provider_message_id: `in_app:${MEMBER}:made-up-1`,
        }),
      ],
    }),
    call: { method: 'deleteForUser', userId: MEMBER },
    run: (service) => service.deleteForUser(MEMBER),
  },
  {
    name: 'd15-erase-whose-every-chat-was-re-made-meanwhile-skips-the-late-delete',
    world: () => ({
      threads: [
        thread(1, { gogocash_user_id: oid(OTHER) }),
        thread(6, { gogocash_user_id: oid(MEMBER), linked_how: 'admin' }),
      ],
      messages: [message(1, 1), message(20, 6)],
    }),
    faults: [
      {
        kind: 'after',
        model: 'threads',
        method: 'deleteMany',
        nth: 1,
        action: async (side) => {
          await side.collection(THREADS).insertOne(thread(6));
          await side
            .collection(MESSAGES)
            .insertOne(
              message(34, 6, { provider_message_id: 'made-up-late-34' }),
            );
        },
      },
    ],
    call: { method: 'deleteForUser', userId: MEMBER },
    run: (service) => service.deleteForUser(MEMBER),
  },
  {
    name: 'd16-erase-of-a-member-with-only-a-note-deletes-it-and-logs',
    world: () => ({
      threads: [thread(1, { gogocash_user_id: oid(OTHER) })],
      notes: [memberNote(1, OTHER), memberNote(2, MEMBER)],
    }),
    call: { method: 'deleteForUser', userId: MEMBER },
    run: (service) => service.deleteForUser(MEMBER),
  },
  {
    name: 'd17-erase-of-a-member-with-only-an-empty-chat-deletes-it-and-logs',
    world: () => ({
      threads: [
        thread(1, { gogocash_user_id: oid(OTHER) }),
        thread(6, { gogocash_user_id: oid(MEMBER), linked_how: 'admin' }),
      ],
      messages: [message(1, 1)],
    }),
    call: { method: 'deleteForUser', userId: MEMBER },
    run: (service) => service.deleteForUser(MEMBER),
  },
  {
    name: 's01-inbound-first-message-from-a-new-sender-makes-the-chat',
    world: () => ({
      threads: [
        without(thread(39, { channel_user_id: 'PSID-made-up-41' }), 'channel'),
        thread(40, { channel: 'line_oa', channel_user_id: 'PSID-made-up-41' }),
        thread(42),
      ],
      messages: [
        without(
          message(39, 39, { provider_message_id: 'made-up-mid-new' }),
          'channel',
        ),
        message(40, 40, {
          channel: 'line_oa',
          provider_message_id: 'made-up-mid-new',
        }),
      ],
    }),
    call: {
      method: 'ingestFacebookWebhook',
      events: [inbound(41, 'made-up-mid-new')],
    },
    run: (service) => postMessenger(service, [inbound(41, 'made-up-mid-new')]),
  },
  {
    name: 's02-inbound-next-message-in-an-open-chat-moves-its-times',
    world: () => ({
      threads: [
        thread(43, { channel_user_id: 'PSID-made-up-41', channel: 'line_oa' }),
        openChat(41, {
          status: 'waiting_customer',
          last_inbound_at: at(-2 * DAY),
          messaging_window_ends_at: at(-DAY),
          last_message_at: at(-30 * 1000),
          retain_until: LATER_RETAIN,
        }),
      ],
    }),
    call: {
      method: 'ingestFacebookWebhook',
      events: [inbound(41, 'made-up-mid-next')],
    },
    run: (service) => postMessenger(service, [inbound(41, 'made-up-mid-next')]),
  },
  {
    name: 's03-inbound-redelivered-message-stores-nothing',
    world: () => ({
      threads: [openChat(41)],
      messages: [message(41, 41, { provider_message_id: 'made-up-mid-again' })],
    }),
    call: {
      method: 'ingestFacebookWebhook',
      events: [inbound(41, 'made-up-mid-again')],
    },
    run: (service) =>
      postMessenger(service, [inbound(41, 'made-up-mid-again')]),
  },
  {
    name: 's04-inbound-whose-insert-meets-a-copy-stored-meanwhile-stores-nothing-more',
    world: () => ({ threads: [openChat(41)] }),
    faults: [
      {
        kind: 'after',
        model: 'messages',
        method: 'findOne',
        nth: 1,
        action: async (side) => {
          await side
            .collection(MESSAGES)
            .insertOne(
              message(45, 41, { provider_message_id: 'made-up-mid-raced' }),
            );
        },
      },
    ],
    call: {
      method: 'ingestFacebookWebhook',
      events: [inbound(41, 'made-up-mid-raced')],
    },
    run: (service) =>
      postMessenger(service, [inbound(41, 'made-up-mid-raced')]),
  },
  {
    name: 's05-inbound-whose-insert-fails-otherwise-throws',
    world: () => ({ threads: [openChat(41)] }),
    faults: [
      {
        kind: 'fail',
        model: 'messages',
        method: 'create',
        nth: 1,
        error: 'not-duplicate',
      },
    ],
    call: {
      method: 'ingestFacebookWebhook',
      events: [inbound(41, 'made-up-mid-refused')],
    },
    run: (service) =>
      postMessenger(service, [inbound(41, 'made-up-mid-refused')]),
  },
  {
    name: 's06-inbound-to-a-chat-erased-under-the-insert-re-makes-it-unlinked-under-its-id',
    world: () => ({
      threads: [
        openChat(41, { gogocash_user_id: oid(MEMBER), linked_how: 'admin' }),
      ],
    }),
    faults: [
      {
        kind: 'after',
        model: 'threads',
        method: 'findOneAndUpdate',
        nth: 1,
        action: async (side) => {
          await side.collection(THREADS).deleteOne({ _id: oid(chat(41)) });
        },
      },
    ],
    call: {
      method: 'ingestFacebookWebhook',
      events: [inbound(41, 'made-up-mid-erased')],
    },
    run: (service) =>
      postMessenger(service, [inbound(41, 'made-up-mid-erased')]),
  },
  {
    name: 's07-inbound-to-a-chat-re-made-under-a-new-id-moves-the-message-there',
    world: () => ({
      threads: [openChat(41)],
      messages: [
        message(46, 41, { provider_message_id: 'made-up-mid-earlier' }),
      ],
    }),
    faults: [
      {
        kind: 'after',
        model: 'messages',
        method: 'create',
        nth: 1,
        action: async (side) => {
          await side.collection(THREADS).deleteOne({ _id: oid(chat(41)) });
          await side
            .collection(THREADS)
            .insertOne(openChat(44, { channel_user_id: 'PSID-made-up-41' }));
        },
      },
    ],
    call: {
      method: 'ingestFacebookWebhook',
      events: [inbound(41, 'made-up-mid-moved')],
    },
    run: (service) =>
      postMessenger(service, [inbound(41, 'made-up-mid-moved')]),
  },
  {
    name: 's08-line-first-message-from-a-member-with-that-line-id-links-the-chat',
    world: () => ({
      users: [
        member(DECOY_LINE_MEMBER, { id_line: 'U-made-up-someone-else' }),
        member(LINE_MEMBER, { id_line: LINE_USER }),
      ],
    }),
    call: {
      method: 'ingestLineWebhook',
      userId: LINE_USER,
      id: 'made-up-line-1',
    },
    run: (service) =>
      postLine(service, [
        {
          userId: LINE_USER,
          id: 'made-up-line-1',
          text: 'made up hello',
          at: INBOUND_AT,
        },
      ]),
  },
  {
    name: 's09-line-message-in-a-linked-chat-reads-no-member',
    world: () => ({
      threads: [
        thread(47, {
          channel: 'line_oa',
          channel_user_id: LINE_USER,
          gogocash_user_id: oid(OTHER),
          linked_how: 'admin',
          messaging_window_ends_at: null,
        }),
      ],
      users: [member(LINE_MEMBER, { id_line: LINE_USER })],
    }),
    call: {
      method: 'ingestLineWebhook',
      userId: LINE_USER,
      id: 'made-up-line-2',
    },
    run: (service) =>
      postLine(service, [
        {
          userId: LINE_USER,
          id: 'made-up-line-2',
          text: 'made up again',
          at: INBOUND_AT,
        },
      ]),
  },
  {
    name: 's10-line-message-from-a-sender-no-member-has-links-nothing',
    world: () => ({
      users: [member(DECOY_LINE_MEMBER, { id_line: 'U-made-up-someone-else' })],
    }),
    call: {
      method: 'ingestLineWebhook',
      userId: LINE_USER,
      id: 'made-up-line-3',
    },
    run: (service) =>
      postLine(service, [
        {
          userId: LINE_USER,
          id: 'made-up-line-3',
          text: 'made up hi',
          at: INBOUND_AT,
        },
      ]),
  },
  {
    name: 's11-line-chat-erased-before-its-link-is-written-throws',
    world: () => ({
      threads: [
        thread(48, {
          channel: 'line_oa',
          channel_user_id: LINE_USER,
          messaging_window_ends_at: null,
        }),
      ],
      users: [member(LINE_MEMBER, { id_line: LINE_USER })],
    }),
    faults: [
      {
        kind: 'after',
        model: 'users',
        method: 'findOne',
        nth: 1,
        action: async (side) => {
          await side.collection(THREADS).deleteOne({ _id: oid(chat(48)) });
        },
      },
    ],
    call: {
      method: 'ingestLineWebhook',
      userId: LINE_USER,
      id: 'made-up-line-4',
    },
    run: (service) =>
      postLine(service, [
        {
          userId: LINE_USER,
          id: 'made-up-line-4',
          text: 'made up gone',
          at: INBOUND_AT,
        },
      ]),
  },
  {
    name: 's12-line-chat-linked-by-empty-text-is-linked-by-the-line-id',
    world: () => ({
      threads: [
        thread(49, {
          channel: 'line_oa',
          channel_user_id: LINE_USER,
          gogocash_user_id: '',
          linked_how: 'id_line',
          messaging_window_ends_at: null,
        }),
      ],
      users: [member(LINE_MEMBER, { id_line: LINE_USER })],
    }),
    call: {
      method: 'ingestLineWebhook',
      userId: LINE_USER,
      id: 'made-up-line-5',
    },
    run: (service) =>
      postLine(service, [
        {
          userId: LINE_USER,
          id: 'made-up-line-5',
          text: 'made up blank',
          at: INBOUND_AT,
        },
      ]),
  },
  {
    name: 's13-line-chat-with-a-stored-value-outside-its-schema-fails-the-link',
    world: () => ({
      threads: [
        thread(50, {
          channel: 'line_oa',
          channel_user_id: LINE_USER,
          resolved_via: 'made-up-way',
          messaging_window_ends_at: null,
        }),
      ],
      users: [member(LINE_MEMBER, { id_line: LINE_USER })],
    }),
    call: {
      method: 'ingestLineWebhook',
      userId: LINE_USER,
      id: 'made-up-line-6',
    },
    run: (service) =>
      postLine(service, [
        {
          userId: LINE_USER,
          id: 'made-up-line-6',
          text: 'made up legacy',
          at: INBOUND_AT,
        },
      ]),
  },
  {
    name: 's14-messenger-chat-is-never-linked-by-a-line-id',
    world: () => ({
      users: [member(LINE_MEMBER, { id_line: 'PSID-made-up-41' })],
    }),
    call: {
      method: 'ingestFacebookWebhook',
      events: [inbound(41, 'made-up-mid-psid')],
    },
    run: (service) => postMessenger(service, [inbound(41, 'made-up-mid-psid')]),
  },
  {
    name: 's15-inbound-to-a-legacy-chat-adds-its-times-and-leaves-its-link-missing',
    world: () => ({
      threads: [
        {
          _id: oid(chat(51)),
          channel: 'messenger',
          channel_user_id: 'PSID-made-up-41',
          status: 'waiting_customer',
          last_inbound_at: at(-2 * DAY),
        },
      ],
    }),
    call: {
      method: 'ingestFacebookWebhook',
      events: [inbound(41, 'made-up-mid-legacy')],
    },
    run: (service) =>
      postMessenger(service, [inbound(41, 'made-up-mid-legacy')]),
  },
  {
    name: 's16-line-legacy-chat-with-no-link-field-is-linked-by-the-line-id',
    world: () => ({
      threads: [
        {
          _id: oid(chat(52)),
          channel: 'line_oa',
          channel_user_id: LINE_USER,
          status: 'open',
          last_inbound_at: at(-2 * DAY),
        },
      ],
      users: [member(LINE_MEMBER, { id_line: LINE_USER })],
    }),
    call: {
      method: 'ingestLineWebhook',
      userId: LINE_USER,
      id: 'made-up-line-7',
    },
    run: (service) =>
      postLine(service, [
        {
          userId: LINE_USER,
          id: 'made-up-line-7',
          text: 'made up old chat',
          at: INBOUND_AT,
        },
      ]),
  },
  {
    name: 'e01-echo-of-a-page-message-is-stored-as-outbound',
    world: () => ({
      threads: [
        without(thread(39, { channel_user_id: 'PSID-made-up-41' }), 'channel'),
        thread(43, { channel: 'line_oa', channel_user_id: 'PSID-made-up-41' }),
        openChat(42),
        openChat(41, { last_message_at: at(-HOUR), retain_until: RETAIN }),
      ],
    }),
    call: {
      method: 'ingestFacebookWebhook',
      events: [echo(41, 'made-up-echo-1')],
    },
    run: (service) => postMessenger(service, [echo(41, 'made-up-echo-1')]),
  },
  {
    name: 'e02-echo-for-an-unknown-chat-is-dropped',
    world: () => ({ threads: [openChat(42)] }),
    call: {
      method: 'ingestFacebookWebhook',
      events: [echo(41, 'made-up-echo-2')],
    },
    run: (service) => postMessenger(service, [echo(41, 'made-up-echo-2')]),
  },
  ...(['pending', 'failed', 'sent'] as const).map((state, index): Step => ({
    name: `e0${3 + index}-echo-of-our-own-${state}-reply-${
      state === 'sent' ? 'writes-nothing' : 'marks-it-sent'
    }-and-stores-no-copy`,
    world: () => ({
      threads: [openChat(41)],
      messages: [
        without(
          message(49, 41, {
            provider_message_id: `out:${chat(41)}:made-up-60`,
            direction: 'outbound',
            delivery_state: 'failed',
          }),
          'channel',
        ),
        message(50, 41, {
          channel: 'line_oa',
          provider_message_id: `out:${chat(41)}:made-up-60`,
          direction: 'outbound',
          delivery_state: 'failed',
        }),
        claim(60, 41, { delivery_state: state }),
      ],
    }),
    call: {
      method: 'ingestFacebookWebhook',
      events: [
        echo(41, `made-up-echo-own-${state}`, `out:${chat(41)}:made-up-60`),
      ],
    },
    run: (service) =>
      postMessenger(service, [
        echo(41, `made-up-echo-own-${state}`, `out:${chat(41)}:made-up-60`),
      ]),
  })),
  {
    name: 'e06-echo-of-our-own-reply-with-no-delivery-state-writes-nothing',
    world: () => ({
      threads: [openChat(41)],
      messages: [without(claim(61, 41), 'delivery_state')],
    }),
    call: {
      method: 'ingestFacebookWebhook',
      events: [echo(41, 'made-up-echo-legacy', `out:${chat(41)}:made-up-61`)],
    },
    run: (service) =>
      postMessenger(service, [
        echo(41, 'made-up-echo-legacy', `out:${chat(41)}:made-up-61`),
      ]),
  },
  {
    name: 'e07-echo-whose-claim-is-in-another-chat-is-stored-as-a-new-message',
    world: () => ({
      threads: [openChat(42), openChat(41)],
      messages: [
        claim(62, 42, { provider_message_id: `out:${chat(41)}:made-up-62` }),
      ],
    }),
    call: {
      method: 'ingestFacebookWebhook',
      events: [
        echo(41, 'made-up-echo-other-chat', `out:${chat(41)}:made-up-62`),
      ],
    },
    run: (service) =>
      postMessenger(service, [
        echo(41, 'made-up-echo-other-chat', `out:${chat(41)}:made-up-62`),
      ]),
  },
  {
    name: 'e08-echo-whose-claim-is-inbound-is-stored-as-a-new-message',
    world: () => ({
      threads: [openChat(41)],
      messages: [
        claim(63, 41, { direction: 'inbound', delivery_state: 'pending' }),
      ],
    }),
    call: {
      method: 'ingestFacebookWebhook',
      events: [echo(41, 'made-up-echo-inbound', `out:${chat(41)}:made-up-63`)],
    },
    run: (service) =>
      postMessenger(service, [
        echo(41, 'made-up-echo-inbound', `out:${chat(41)}:made-up-63`),
      ]),
  },
  {
    name: 'e09-echo-with-metadata-that-is-not-a-claim-key-reads-no-claim',
    world: () => ({
      threads: [openChat(41)],
      messages: [claim(64, 41, { provider_message_id: 'made-up-not-a-key' })],
    }),
    call: {
      method: 'ingestFacebookWebhook',
      events: [echo(41, 'made-up-echo-no-key', 'made-up-not-a-key')],
    },
    run: (service) =>
      postMessenger(service, [
        echo(41, 'made-up-echo-no-key', 'made-up-not-a-key'),
      ]),
  },
  {
    name: 'e10-echo-with-a-claim-key-that-matches-nothing-is-stored',
    world: () => ({ threads: [openChat(41)] }),
    call: {
      method: 'ingestFacebookWebhook',
      events: [
        echo(41, 'made-up-echo-no-claim', `out:${chat(41)}:made-up-none`),
      ],
    },
    run: (service) =>
      postMessenger(service, [
        echo(41, 'made-up-echo-no-claim', `out:${chat(41)}:made-up-none`),
      ]),
  },
  {
    name: 'e11-echo-whose-claim-stores-its-chat-as-text-is-absorbed',
    world: () => ({
      threads: [openChat(41)],
      messages: [claim(65, 41, { thread_id: chat(41) })],
    }),
    call: {
      method: 'ingestFacebookWebhook',
      events: [
        echo(41, 'made-up-echo-text-chat', `out:${chat(41)}:made-up-65`),
      ],
    },
    run: (service) =>
      postMessenger(service, [
        echo(41, 'made-up-echo-text-chat', `out:${chat(41)}:made-up-65`),
      ]),
  },
  {
    name: 'e12-echo-for-a-chat-erased-after-its-read-is-dropped',
    world: () => ({ threads: [openChat(41)] }),
    faults: [
      {
        kind: 'after',
        model: 'threads',
        method: 'findOne',
        nth: 1,
        action: async (side) => {
          await side.collection(THREADS).deleteOne({ _id: oid(chat(41)) });
        },
      },
    ],
    call: {
      method: 'ingestFacebookWebhook',
      events: [echo(41, 'made-up-echo-erased')],
    },
    run: (service) => postMessenger(service, [echo(41, 'made-up-echo-erased')]),
  },
  {
    name: 'e13-echo-delivered-again-is-a-silent-duplicate',
    world: () => ({
      threads: [openChat(41, { last_message_at: at(-HOUR) })],
      messages: [
        message(66, 41, {
          direction: 'outbound',
          provider_message_id: 'made-up-echo-again',
        }),
      ],
    }),
    call: {
      method: 'ingestFacebookWebhook',
      events: [echo(41, 'made-up-echo-again')],
    },
    run: (service) => postMessenger(service, [echo(41, 'made-up-echo-again')]),
  },
  {
    name: 'e14-echo-whose-insert-fails-otherwise-throws',
    world: () => ({ threads: [openChat(41, { last_message_at: at(-HOUR) })] }),
    faults: [
      {
        kind: 'fail',
        model: 'messages',
        method: 'create',
        nth: 1,
        error: 'not-duplicate',
      },
    ],
    call: {
      method: 'ingestFacebookWebhook',
      events: [echo(41, 'made-up-echo-refused')],
    },
    run: (service) =>
      postMessenger(service, [echo(41, 'made-up-echo-refused')]),
  },
  {
    name: 'e15-echo-into-a-legacy-chat-adds-its-retention-and-last-message-time',
    world: () => ({
      threads: [
        {
          _id: oid(chat(53)),
          channel: 'messenger',
          channel_user_id: 'PSID-made-up-41',
          status: 'open',
          last_inbound_at: at(-2 * DAY),
        },
      ],
    }),
    call: {
      method: 'ingestFacebookWebhook',
      events: [echo(41, 'made-up-echo-legacy-chat')],
    },
    run: (service) =>
      postMessenger(service, [echo(41, 'made-up-echo-legacy-chat')]),
  },
  ...(['text', 'id'] as const).map((kind, index): Step => ({
    name: `r0${1 + index}-thread-view-of-a-chat-linked-by-${kind}-reads-the-snapshot-by-the-${kind}`,
    world: () => ({
      threads: [
        thread(70, {
          channel: 'line_oa',
          channel_user_id: 'U-made-up-70',
          gogocash_user_id: kind === 'text' ? MEMBER : oid(MEMBER),
          linked_how: 'admin',
          messaging_window_ends_at: null,
        }),
      ],
      messages: [message(70, 70, { channel: 'line_oa' })],
      users: [member(MEMBER, { country: 'vn' })],
      conversions: [
        {
          _id: oid(rec(10)),
          user_id: MEMBER,
          conversion_status: 'pending',
          datetime_conversion: at(-2 * DAY),
          createdAt: at(-2 * DAY),
        },
        {
          _id: oid(rec(11)),
          user_id: oid(MEMBER),
          conversion_status: 'approved',
          datetime_conversion: at(-DAY),
          createdAt: at(-DAY),
        },
      ],
      missionOrders: [
        { _id: oid(rec(20)), user_id: MEMBER, status: 'pending' },
        { _id: oid(rec(21)), user_id: oid(MEMBER), status: 'under_review' },
        { _id: oid(rec(22)), user_id: oid(MEMBER), status: 'pending' },
      ],
    }),
    unordered: true,
    call: { method: 'getThread', threadId: chat(70) },
    run: (service) => service.getThread(chat(70)),
  })),
  {
    name: 'r03-thread-view-of-a-legacy-chat-with-only-its-key-and-inbound-time',
    world: () => ({
      threads: [
        {
          _id: oid(chat(71)),
          channel: 'messenger',
          channel_user_id: 'PSID-made-up-71',
          last_inbound_at: at(-3 * HOUR),
        },
      ],
    }),
    unordered: true,
    call: { method: 'getThread', threadId: chat(71) },
    run: (service) => service.getThread(chat(71)),
  },
  {
    name: 'r04-close-of-a-closed-chat-with-no-closed-time-answers-a-null-time',
    world: () => ({
      threads: [without(thread(72, { status: 'closed' }), 'closed_at')],
    }),
    call: { method: 'closeThread', threadId: chat(72) },
    run: (service) => service.closeThread(chat(72), 'admin-made-up'),
  },
  {
    name: 'r05-thread-view-of-a-chat-whose-inbound-time-is-stored-as-text',
    world: () => ({
      threads: [
        without(
          thread(73, { last_inbound_at: '2026-11-15T02:00:00.000Z' }),
          'last_message_at',
        ),
      ],
    }),
    unordered: true,
    call: { method: 'getThread', threadId: chat(73) },
    run: (service) => service.getThread(chat(73)),
  },
  {
    name: 'r06-mute-of-an-in-app-chat-linked-by-text-answers-the-text',
    world: () => ({
      threads: [
        thread(74, {
          channel: 'in_app',
          channel_user_id: MEMBER,
          gogocash_user_id: MEMBER,
          linked_how: 'app_session',
          messaging_window_ends_at: null,
          support_blocked_until: at(DAY),
        }),
      ],
    }),
    call: { method: 'muteThread', threadId: chat(74), until: null },
    run: (service) => service.muteThread(chat(74), null),
  },
  {
    name: 'r07-link-of-a-line-chat-linked-by-empty-text-is-refused-by-the-write',
    world: () => ({
      threads: [
        thread(75, {
          channel: 'line_oa',
          channel_user_id: 'U-made-up-75',
          gogocash_user_id: '',
          messaging_window_ends_at: null,
        }),
      ],
      users: [member(OTHER)],
    }),
    call: { method: 'linkThread', threadId: chat(75), userId: OTHER },
    run: (service) => service.linkThread(chat(75), OTHER),
  },
  {
    name: 'r08-staff-reply-in-a-chat-whose-inbound-time-is-text-keeps-its-status',
    world: () => ({
      threads: [
        thread(76, {
          channel: 'in_app',
          channel_user_id: MEMBER,
          gogocash_user_id: oid(MEMBER),
          linked_how: 'app_session',
          messaging_window_ends_at: null,
          last_inbound_at: '2026-11-15T02:00:00.000Z',
        }),
      ],
    }),
    call: {
      method: 'sendReply',
      threadId: chat(76),
      clientRequestId: 'made-up-request',
    },
    run: (service) =>
      service.sendReply(
        chat(76),
        'made up staff reply',
        { id: 'admin-made-up' },
        { now: NOW, clientRequestId: 'made-up-request' },
      ),
  },
  {
    name: 'r09-thread-view-of-an-id-that-is-not-an-id-reads-nothing',
    world: () => ({ threads: [thread(77)] }),
    call: { method: 'getThread', threadId: 'not-a-chat-id' },
    run: (service) => service.getThread('not-a-chat-id'),
  },
  {
    name: 'r10-thread-view-of-a-chat-that-is-not-there-answers-404',
    world: () => ({ threads: [thread(77)] }),
    call: { method: 'getThread', threadId: chat(78) },
    run: (service) => service.getThread(chat(78)),
  },
  {
    name: 'r11-block-of-an-in-app-chat-linked-by-text-answers-the-text',
    world: () => ({
      threads: [
        thread(79, {
          channel: 'in_app',
          channel_user_id: MEMBER,
          gogocash_user_id: MEMBER,
          linked_how: 'app_session',
          messaging_window_ends_at: null,
        }),
      ],
    }),
    call: { method: 'blockThread', threadId: chat(79) },
    run: (service) =>
      service.blockThread(
        chat(79),
        'made up reason',
        { id: 'admin-made-up', label: 'made-up label' },
        { now: NOW },
      ),
  },
];

/** Every Nest log line, all six levels, in call order. */
function allLogLines(scrub: (text: string) => string): EffectSource {
  const levels = ['log', 'error', 'warn', 'debug', 'verbose', 'fatal'] as const;
  let spies: jest.SpyInstance[] = [];
  const lines: Array<[string, string]> = [];
  const stop = () => {
    for (const spy of spies) spy.mockRestore();
    spies = [];
  };
  return {
    begin() {
      stop();
      lines.length = 0;
      spies = levels.map((level) =>
        jest
          .spyOn(Logger.prototype, level)
          .mockImplementation((text: unknown) => {
            lines.push([level, scrub(String(text))]);
          }),
      );
    },
    end() {
      stop();
      return lines.splice(0);
    },
  };
}

describeLocalMongo(
  'support inbox store, echo, chat read, gather and erase, recorded (#6468 Part 9b)',
  () => {
    jest.setTimeout(180_000);
    let connection: Connection;
    let side: Connection;
    let database = '';
    let models: Record<ModelKey, Model<never>>;
    let failing: Record<'threads' | 'messages', Model<never>>;
    let replies: Model<never>;
    let collections: Record<ModelKey, string>;
    let service: SupportInboxService;
    let unordered = false;
    const serverIds = new ServerIds();
    const commands: string[] = [];
    let listener:
      ((event: { commandName: string; command: Row }) => void) | undefined;

    const scrubText = (text: string) =>
      database ? text.split(database).join('recorded_db') : text;

    function stopCommands() {
      if (listener) connection.getClient().off('commandStarted', listener);
      listener = undefined;
    }

    const commandLog: EffectSource = {
      begin() {
        commands.length = 0;
        stopCommands();
        const names = new Set([
          ...Object.values(collections),
          FAILING_THREADS,
          FAILING_MESSAGES,
        ]);
        listener = (event) => {
          const target = event.command[event.commandName];
          if (typeof target !== 'string' || !names.has(target)) return;
          const kept: Row = {};
          for (const [key, value] of Object.entries(event.command)) {
            if (!DROPPED_COMMAND_FIELDS.has(key)) kept[key] = value;
          }
          commands.push(JSON.stringify(serverIds.scrub(exact(kept))));
        };
        connection.getClient().on('commandStarted', listener);
      },
      end() {
        stopCommands();
        const out = commands.splice(0);
        return unordered ? [...out].sort() : out;
      },
    };

    const scrubbed = (source: EffectSource): EffectSource => ({
      begin: () => source.begin(),
      end: async () => serverIds.scrub(await source.end()),
    });

    const replay = recordedServiceCalls(
      path.join(__dirname, '../test-support/recorded/support-inbox-store'),
      {
        effects: {
          logs: allLogLines(scrubText),
          threads: scrubbed(changedRowsIn(() => side, THREADS)),
          messages: scrubbed(changedRowsIn(() => side, MESSAGES)),
          notes: changedRowsIn(() => side, NOTES),
          commands: commandLog,
        },
      },
    );

    function describeError(error: unknown): Row {
      if (error instanceof HttpException) {
        return {
          name: error.constructor.name,
          status: error.getStatus(),
          response: exact(error.getResponse()) as Row,
        };
      }
      if (error instanceof Error) {
        const coded = error as Error & { code?: unknown; codeName?: unknown };
        return {
          name: error.name,
          code: coded.code ?? null,
          ...(error.name === 'MongoServerError' && coded.codeName
            ? { codeName: coded.codeName }
            : { message: scrubText(error.message) }),
        };
      }
      return { thrown: String(error) };
    }

    async function settle(run: () => Promise<unknown>): Promise<unknown> {
      try {
        return serverIds.scrub({ ok: true, value: exact(await run()) });
      } catch (error) {
        return serverIds.scrub({ ok: false, error: describeError(error) });
      }
    }

    function buildService(step: Step): SupportInboxService {
      const faults = step.faults ?? [];
      const sideConnection = () => side;
      const pick = (key: ModelKey) => {
        const view = step.failingViews?.find((name) => name === key);
        const base =
          view === 'threads' || view === 'messages'
            ? failing[view]
            : models[key];
        return withFaults(base, key, faults, sideConnection);
      };
      const threads = pick('threads') as never;
      const messages = pick('messages') as never;
      const users = pick('users') as never;
      const notesService = step.noNotes
        ? undefined
        : new SupportInboxNotesService(
            new MongoSupportInboxNotesAdapter(
              pick('notes') as never,
              replies as never,
            ),
            new MongoSupportInboxMemberAdapter(users),
          );
      return new SupportInboxService(
        new MongoSupportInboxMemberAdapter(users),
        new MongoSupportInboxMemberRecordsAdapter(
          pick('missionOrders') as never,
          undefined as never,
          pick('conversions') as never,
        ),
        new MongoSupportLineAutoAckAdapter(threads, messages, users),
        new MongoSupportInboxListAdapter(threads, users),
        new MongoSupportInboxThreadAdapter(threads, messages, users),
        new MongoSupportInboxSendAdapter(threads, messages),
        new MongoSupportInboxStoreAdapter(threads, messages),
        undefined,
        notesService,
      );
    }

    function pinCounters(): void {
      const objectId = Types.ObjectId as unknown as {
        PROCESS_UNIQUE: Uint8Array;
        index: number;
      };
      objectId.PROCESS_UNIQUE = new Uint8Array([1, 2, 3, 4, 5]);
      objectId.index = 0;
      (globalThis as { __supportInboxP9bUuid?: number }).__supportInboxP9bUuid =
        0;
    }

    async function storeTheWorld(world: World): Promise<void> {
      for (const key of Object.keys(collections) as ModelKey[]) {
        await side.collection(collections[key]).deleteMany({});
      }
      for (const key of Object.keys(collections) as ModelKey[]) {
        const rows = world[key] ?? [];
        if (rows.length === 0) continue;
        await side.collection(collections[key]).insertMany(
          rows.map((row) => ({ ...row })),
          { ordered: true },
        );
      }
      serverIds.reset();
    }

    async function prepare(step: Step): Promise<void> {
      process.env.LINE_MESSAGING_CHANNEL_SECRET = LINE_SIGNING;
      process.env.FACEBOOK_MESSENGER_APP_SECRET = FACEBOOK_SIGNING;
      process.env.SUPPORT_CHAT_ENABLED = '1';
      delete process.env.LINE_REPLY_ACK_ENABLED;
      delete process.env.LINE_MESSAGING_CHANNEL_TOKEN;
      delete process.env.FACEBOOK_PAGE_ACCESS_TOKEN;
      delete process.env.PUSH_ENABLED;
      for (const [key, value] of Object.entries(step.env ?? {})) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
      jest.setSystemTime(NOW);
      await storeTheWorld(step.world());
      pinCounters();
      service = buildService(step);
      // Builds the support indexes outside the recorded call, so no step
      // records them and each step runs alone.
      await service.ensureSupportIndexes();
      unordered = step.unordered === true;
    }

    beforeAll(async () => {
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
      database = `recorded_support_p9b_${process.pid}_${Date.now()}`;
      const uri = localMongoDatabaseUri(baseMongoUri!, database);
      connection = await mongoose
        .createConnection(uri, {
          autoIndex: false,
          autoCreate: false,
          monitorCommands: true,
        })
        .asPromise();
      side = await mongoose
        .createConnection(uri, { autoIndex: false, autoCreate: false })
        .asPromise();
      const threadModel = connection.model(
        SupportThread.name,
        SupportThreadSchema,
      );
      const messageModel = connection.model(
        SupportMessage.name,
        SupportMessageSchema,
      );
      models = {
        threads: threadModel,
        messages: messageModel,
        users: connection.model(User.name, UserSchema),
        conversions: connection.model(Conversion.name, ConversionSchema),
        missionOrders: connection.model(MissionOrder.name, MissionOrderSchema),
        notes: connection.model(
          SupportMemberNote.name,
          SupportMemberNoteSchema,
        ),
      } as unknown as Record<ModelKey, Model<never>>;
      replies = connection.model(
        SupportSavedReply.name,
        SupportSavedReplySchema,
      ) as unknown as Model<never>;
      collections = Object.fromEntries(
        Object.entries(models).map(([key, model]) => [
          key,
          model.collection.name,
        ]),
      ) as Record<ModelKey, string>;
      if (
        collections.threads !== THREADS ||
        collections.messages !== MESSAGES
      ) {
        throw new Error(
          'the support collections are not where the spec expects',
        );
      }
      if (collections.notes !== NOTES) {
        throw new Error(`notes collection is ${collections.notes}`);
      }
      for (const model of Object.values(models)) await model.createCollection();
      await connection.db!.createCollection(FAILING_SOURCE);
      await createFailingView(connection, FAILING_SOURCE, FAILING_THREADS);
      await createFailingView(connection, FAILING_SOURCE, FAILING_MESSAGES);
      const failingThreadSchema = SupportThreadSchema.clone();
      failingThreadSchema.set('collection', FAILING_THREADS);
      const failingMessageSchema = SupportMessageSchema.clone();
      failingMessageSchema.set('collection', FAILING_MESSAGES);
      failing = {
        threads: connection.model(
          'SupportThreadFailing',
          failingThreadSchema,
          FAILING_THREADS,
        ) as unknown as Model<never>,
        messages: connection.model(
          'SupportMessageFailing',
          failingMessageSchema,
          FAILING_MESSAGES,
        ) as unknown as Model<never>,
      };
    });

    afterAll(async () => {
      stopCommands();
      jest.useRealTimers();
      await connection?.dropDatabase().catch(() => undefined);
      await connection?.close();
      await side?.close();
    });

    const table = STEPS.map((step) => [step.name, step] as const);
    const chosen = table.filter(([name]) => runsInThisProcess(name));
    const others = table.filter(([name]) => !runsInThisProcess(name));
    const replayStep = async (name: string, step: Step) => {
      await replay(
        name,
        step.call,
        () => settle(() => step.run(service)),
        () => prepare(step),
      );
    };
    if (chosen.length > 0) it.each(chosen)('%s', replayStep);
    if (others.length > 0) it.skip.each(others)('%s', replayStep);

    /**
     * The Plan's twice-delivered test: the same Messenger message delivered
     * twice at once stores one message, and only one delivery counts it.
     * The command order of a race differs run to run, so this asserts the
     * outcome and keeps no recording.
     */
    (runsInThisProcess(RACE_TEST) ? it : it.skip)(RACE_TEST, async () => {
      await prepare({
        name: 'race',
        world: () => ({}),
        call: {},
        run: async () => undefined,
      });
      for (let attempt = 0; attempt < RACE_ATTEMPTS; attempt += 1) {
        const event = inbound(80 + attempt, `made-up-mid-race-${attempt}`);
        const answers = (await Promise.all([
          postMessenger(service, [event]),
          postMessenger(service, [event]),
        ])) as Array<{ accepted: number }>;
        expect(answers.map((answer) => answer.accepted).sort()).toEqual([0, 1]);
        const stored = await side
          .collection(MESSAGES)
          .countDocuments({ provider_message_id: event.mid });
        expect(stored).toBe(1);
        const chats = await side
          .collection(THREADS)
          .countDocuments({ channel_user_id: event.psid });
        expect(chats).toBe(1);
      }
    });

    it('replays every recording in the folder', () => {
      expect(replay.unreplayed()).toEqual([]);
    });
  },
);
