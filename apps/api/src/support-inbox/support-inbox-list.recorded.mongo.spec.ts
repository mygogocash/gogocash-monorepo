import { Logger, Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { Types, type Connection } from 'mongoose';

import { ADMIN_ACTIVITY_PORT_PROVIDER } from '../admin/activity/admin-activity.mongo.adapter';
import { AdminActivityService } from '../admin/activity/admin-activity.service';
import {
  AdminActivityEvent,
  AdminActivityEventSchema,
} from '../admin/activity/schemas/admin-activity-event.schema';
import { AuthAdminGuard } from '../admin/jwt-auth-admin.guard';
import { RolesGuard } from '../admin/roles.guard';
import { AdminScopeModule } from '../admin/scope/admin-scope.module';
import { RateLimitGuard } from '../auth/rate-limit.guard';
import {
  MissionOrder,
  MissionOrderSchema,
} from '../offer/schemas/missing-order.schema';
import { optionalLocalMongoUri } from '../test-support/local-mongo-uri';
import {
  useRecordedApp,
  type EffectSource,
  type RecordedRequest,
} from '../test-support/recorded-response';
import { changedRowsIn } from '../test-support/recorded-rows';
import { User, UserSchema } from '../user/schemas/user.schema';
import {
  Conversion,
  ConversionSchema,
} from '../withdraw/schemas/conversion.schema';
import { Withdraw, WithdrawSchema } from '../withdraw/schemas/withdraw.schema';

import { AdminSupportInboxController } from './admin-support-inbox.controller';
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
import { SUPPORT_INBOX_LIST_PORT_PROVIDER } from './support-inbox-list.mongo.adapter';
import { SUPPORT_INBOX_MEMBER_RECORDS_PORT_PROVIDER } from './support-inbox-member-records.mongo.adapter';
import { SUPPORT_INBOX_MEMBER_PORT_PROVIDER } from './support-inbox-member.mongo.adapter';
import { SUPPORT_INBOX_SEND_PORT_PROVIDER } from './support-inbox-send.mongo.adapter';
import { SUPPORT_INBOX_STORE_PORT_PROVIDER } from './support-inbox-store.mongo.adapter';
import { SUPPORT_INBOX_THREAD_PORT_PROVIDER } from './support-inbox-thread.mongo.adapter';
import { SUPPORT_INBOX_NOTES_PORT_PROVIDER } from './support-inbox-notes.mongo.adapter';
import { SupportInboxNotesService } from './support-inbox-notes.service';
import { SupportInboxService } from './support-inbox.service';
import { SUPPORT_LINE_AUTO_ACK_PORT_PROVIDER } from './support-line-auto-ack.mongo.adapter';

/**
 * #6468 Part 7a. `GET /admin/customer-inbox`, the legacy array and `paged=1`,
 * recorded on the code before the list's reads move behind the data-access
 * layer: status, headers, body, every Nest log line, the admin access-log
 * rows, the rows changed in the support collections (none), and every driver
 * command against `support_threads`, `support_messages` and `users`, whole and
 * in the order its keys were sent. Recorded once, then left unchanged.
 *
 * The steps cover a head-office admin, a country admin (TH, which folds a
 * member with no market or a null one into the home market, and VN) and an
 * empty country assignment; the channel, status and `unanswered` filters;
 * every page of the list to the last; a search through each of its four
 * arms (username, User ID, LINE or Messenger ID, newest delivered message),
 * one with regular-expression characters, one in capitals and some that match
 * nothing; a member who no longer exists and a chat with no delivered
 * message; and store failures, the search's time limit (503) among them.
 *
 * A thin module: the admin inbox controller, the inbox service and the notes
 * service on the real models. Guards are stubbed, the rate limit among them.
 * Every value made up here (usernames, LINE and Messenger ids, message words,
 * search words, admin names) is plainly fake text, and the ids are synthetic.
 *
 * The world is stored once, before the first step, and nothing in a step
 * writes to the support collections. The controller coalesces the access log
 * per admin, view and members for 5 minutes, and every Date reads the same
 * instant here, so each step is made by an admin of its own: no step's row
 * depends on another step having run.
 *
 * #6468 Part 7b. Steps 51 on record `GET /admin/customer-inbox/summary`, the
 * side-menu counts, on the code before the counts move behind the layer, over
 * the same world: the five counts for a head-office admin, a country admin
 * and an empty country assignment; the channel, status and `unanswered`
 * filters (paging ignored, a blank search refused); the searched counts
 * through each arm of the search, one with regular-expression characters,
 * one in capitals and one that matches nothing, with the members each names
 * in its access-log row (each once, newest first, none for an unlinked chat,
 * a member who no longer exists included); and store failures, the search's
 * time limit (503) and a count's time limit (500) among them. The in-app
 * switch the counts report is pinned off.
 */
@Module({
  imports: [
    MongooseModule.forFeature([
      { name: SupportThread.name, schema: SupportThreadSchema },
      { name: SupportMessage.name, schema: SupportMessageSchema },
      { name: SupportMemberNote.name, schema: SupportMemberNoteSchema },
      { name: SupportSavedReply.name, schema: SupportSavedReplySchema },
      { name: User.name, schema: UserSchema },
      { name: Conversion.name, schema: ConversionSchema },
      { name: MissionOrder.name, schema: MissionOrderSchema },
      { name: Withdraw.name, schema: WithdrawSchema },
      { name: AdminActivityEvent.name, schema: AdminActivityEventSchema },
    ]),
    AdminScopeModule,
  ],
  controllers: [AdminSupportInboxController],
  providers: [
    SUPPORT_INBOX_NOTES_PORT_PROVIDER,
    SUPPORT_LINE_AUTO_ACK_PORT_PROVIDER,
    SUPPORT_INBOX_LIST_PORT_PROVIDER,
    SUPPORT_INBOX_THREAD_PORT_PROVIDER,
    SUPPORT_INBOX_SEND_PORT_PROVIDER,
    SUPPORT_INBOX_STORE_PORT_PROVIDER,
    // #6468 Part 10a: the services read members through it.
    SUPPORT_INBOX_MEMBER_PORT_PROVIDER,
    SUPPORT_INBOX_MEMBER_RECORDS_PORT_PROVIDER,
    SupportInboxNotesService,
    SupportInboxService,
    AdminActivityService,
    ADMIN_ACTIVITY_PORT_PROVIDER,
  ],
})
class SupportInboxListRecordedModule {}

const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

/** 12:00 on 15/11/2026 in Bangkok: the instant `useRecordedApp` freezes. */
const NOW = new Date('2026-11-15T05:00:00.000Z');
const MINUTE_MS = 60 * 1000;
const ago = (minutes: number) => new Date(NOW.getTime() - minutes * MINUTE_MS);

const hexId = (prefix: string, n: number) =>
  `${prefix}${n.toString(16).padStart(24 - prefix.length, '0')}`;
const memberId = (n: number) => hexId('64f0', n);
const threadId = (n: number) => hexId('64f1', n);
const messageId = (n: number) => hexId('64f2', n);
const oid = (hex: string) => new Types.ObjectId(hex);

const THREADS = 'support_threads';
const MESSAGES = 'support_messages';
const ACTIVITY = 'admin_activity_events';
const INBOX_PATH = '/admin/customer-inbox';

const DROPPED_COMMAND_FIELDS = new Set([
  'lsid',
  'txnNumber',
  '$clusterTime',
  '$db',
]);

/**
 * Extended JSON that keeps an ObjectId and a Date typed and a Map in order:
 * the driver sends a `find`'s sort as a Map, and without this branch it
 * would read as `{}`, so a changed sort key would not show.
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
  if (Array.isArray(value)) return value.map(exact);
  if (value !== null && typeof value === 'object') {
    const bson = value as { _bsontype?: string; toHexString?: () => string };
    if (
      bson._bsontype === 'ObjectId' &&
      typeof bson.toHexString === 'function'
    ) {
      return { $oid: bson.toHexString() };
    }
    if (typeof bson._bsontype === 'string') {
      return { $bson: bson._bsontype, value: String(value) };
    }
    return Object.fromEntries(
      Object.entries(value).map(([key, inner]) => [key, exact(inner)]),
    );
  }
  return value;
}

/**
 * Every driver command against `collections` during one recorded step, whole
 * and in the order its keys were sent, as a string, so a reordered key (a
 * sort's keys among them) or a dropped option is a different string. `stop`
 * ends the listening, so a read the other effect sources make after the
 * request is not recorded, and `take` hands over what was heard.
 */
function exactCommandLog(
  connection: () => Connection,
  collections: () => readonly string[],
) {
  const seen: string[] = [];
  let listener:
    | ((event: {
        commandName: string;
        command: Record<string, unknown>;
      }) => void)
    | undefined;
  const client = () => connection().getClient();
  const stop = () => {
    if (listener) client().off('commandStarted', listener);
    listener = undefined;
  };
  return {
    start() {
      seen.length = 0;
      stop();
      const names = new Set(collections());
      listener = (event) => {
        const target = event.command[event.commandName];
        if (typeof target !== 'string' || !names.has(target)) return;
        const kept: Record<string, unknown> = {};
        for (const [key, value] of Object.entries(event.command)) {
          if (!DROPPED_COMMAND_FIELDS.has(key)) kept[key] = value;
        }
        seen.push(JSON.stringify(exact(kept)));
      };
      client().on('commandStarted', listener);
    },
    stop,
    take: () => seen.splice(0),
  };
}

/** The first argument of every Nest log call during one step, with its level. */
function nestLogLines(): EffectSource {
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
          .mockImplementation((message: unknown) => {
            // A store error names the test database, which carries a pid and a
            // time. Only the first argument is kept: the second is a stack.
            lines.push([
              level,
              String(message).replace(/recorded_[A-Za-z0-9_]+/g, '<database>'),
            ]);
          }),
      );
    },
    end() {
      stop();
      return lines.splice(0);
    },
  };
}

type Row = Record<string, unknown>;

/** Who calls: a head-office admin unless a step says otherwise. */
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

const TH_ADMIN = { kind: 'country', countryCodes: ['TH'] };
const VN_ADMIN = { kind: 'country', countryCodes: ['VN'] };
const NO_COUNTRY_ADMIN = { kind: 'country', countryCodes: [] };

/** A list request; `query` is sent as written, in this order. */
const list = (query = ''): RecordedRequest => ({
  method: 'GET',
  path: query ? `${INBOX_PATH}?${query}` : INBOX_PATH,
});

/** A side-menu counts request; `query` is sent as written, in this order. */
const summary = (query = ''): RecordedRequest => ({
  method: 'GET',
  path: query ? `${INBOX_PATH}/summary?${query}` : `${INBOX_PATH}/summary`,
});

/** The search text, encoded as a browser sends it. */
const search = (words: string) => `search=${encodeURIComponent(words)}`;

/** A cursor as the service makes it: base64url of `<ms>:<thread id>`. */
const cursorAt = (at: Date, thread: number) =>
  Buffer.from(`${at.getTime()}:${threadId(thread)}`, 'utf8').toString(
    'base64url',
  );

type Failure = 'find' | 'aggregate' | 'users' | 'none';

type Step = {
  name: string;
  request: RecordedRequest;
  scope?: { kind: string; countryCodes?: string[] };
  /**
   * The store fault a step injects: the nth (from 1) call of that kind fails.
   * When the failing read runs together with others (the member names and
   * the three newest-message reads go out at once), it fails only after
   * `afterReads` other reads of the step have finished, so every command the
   * step sends is started before the request answers, on any machine.
   */
  fail?: {
    kind: Failure;
    nth?: number;
    afterReads?: number;
    error: () => Error;
  };
};

/** A rejection a step injects where the store would fail. */
const storeError = (what: string) => () => new Error(`the ${what} is down`);

/** MongoDB's answer to a read that ran past its `maxTimeMS`. */
const timeLimitError = () =>
  Object.assign(new Error('operation exceeded time limit'), {
    code: 50,
    codeName: 'MaxTimeMSExpired',
  });

const STEPS: Step[] = [
  // ---- the legacy array -------------------------------------------------
  { name: '01-legacy-head-office-default-limit', request: list() },
  { name: '02-legacy-head-office-limit-two', request: list('limit=2') },
  { name: '03-legacy-limit-zero-reads-one', request: list('limit=0') },
  {
    name: '04-legacy-limit-five-hundred-reads-one-hundred',
    request: list('limit=500'),
  },
  {
    name: '05-legacy-limit-that-is-not-a-number-reads-fifty',
    request: list('limit=lots'),
  },
  {
    name: '06-legacy-thai-admin-sees-thai-and-home-market-members',
    request: list(),
    scope: TH_ADMIN,
  },
  {
    name: '07-legacy-vietnam-admin-sees-vietnam-members-only',
    request: list(),
    scope: VN_ADMIN,
  },
  {
    name: '08-legacy-empty-country-assignment-reads-nothing',
    request: list(),
    scope: NO_COUNTRY_ADMIN,
  },
  // ---- paged=1, every page ----------------------------------------------
  { name: '09-paged-first-page', request: list('paged=1&limit=2') },
  {
    name: '10-paged-second-page-starts-a-tie',
    request: list(`paged=1&limit=2&cursor=${cursorAt(ago(60), 1)}`),
  },
  {
    name: '11-paged-third-page-the-rest-of-the-tie-from-both-sources',
    request: list(`paged=1&limit=2&cursor=${cursorAt(ago(180), 8)}`),
  },
  {
    name: '12-paged-fourth-page-older-from-both-sources',
    request: list(`paged=1&limit=2&cursor=${cursorAt(ago(180), 3)}`),
  },
  {
    name: '13-paged-last-page-has-no-cursor',
    request: list(`paged=1&limit=2&cursor=${cursorAt(ago(300), 5)}`),
  },
  { name: '14-paged-default-limit', request: list('paged=1') },
  // ---- the filters ------------------------------------------------------
  {
    name: '15-paged-channel-line',
    request: list('paged=1&channel=line_oa'),
  },
  { name: '16-paged-status-closed', request: list('paged=1&status=closed') },
  { name: '17-paged-unanswered', request: list('paged=1&unanswered=1') },
  {
    name: '18-paged-status-open-and-unanswered',
    request: list('paged=1&status=open&unanswered=1'),
  },
  {
    name: '19-paged-status-closed-and-unanswered-is-nothing',
    request: list('paged=1&status=closed&unanswered=1'),
  },
  {
    name: '20-paged-in-app-and-unanswered',
    request: list('paged=1&channel=in_app&unanswered=1'),
  },
  // ---- the market scope -------------------------------------------------
  {
    name: '21-paged-thai-admin',
    request: list('paged=1'),
    scope: TH_ADMIN,
  },
  {
    name: '22-paged-vietnam-admin',
    request: list('paged=1'),
    scope: VN_ADMIN,
  },
  {
    name: '23-paged-thai-admin-second-page',
    request: list(`paged=1&limit=2&cursor=${cursorAt(ago(60), 1)}`),
    scope: TH_ADMIN,
  },
  {
    name: '24-paged-empty-country-assignment-answers-an-empty-page-even-with-a-bad-cursor',
    request: list('paged=1&cursor=not-a-cursor'),
    scope: NO_COUNTRY_ADMIN,
  },
  {
    name: '25-paged-bad-cursor-is-refused-before-any-read',
    request: list('paged=1&cursor=not-a-cursor'),
  },
  // ---- the search -------------------------------------------------------
  {
    name: '26-search-by-username',
    request: list(`paged=1&${search('member-c')}`),
  },
  {
    name: '27-search-by-user-id-of-a-member-who-no-longer-exists',
    request: list(`paged=1&${search('000004')}`),
  },
  {
    name: '28-search-by-line-id',
    request: list(`paged=1&${search('line-b')}`),
  },
  {
    name: '29-search-by-messenger-id',
    request: list(`paged=1&${search('psid-c')}`),
  },
  {
    name: '30-search-by-newest-delivered-message',
    request: list(`paged=1&${search('cashback')}`),
  },
  {
    name: '31-search-in-capitals-is-case-blind',
    request: list(`paged=1&${search('CASHBACK')}`),
  },
  {
    name: '32-search-with-regex-characters-matches-them-as-written',
    request: list(`paged=1&${search('(order #12)?')}`),
  },
  {
    name: '33-search-dot-star-matches-nothing',
    request: list(`paged=1&${search('.*')}`),
  },
  {
    name: '34-search-that-matches-nothing',
    request: list(`paged=1&${search('no-such-made-up-words')}`),
  },
  {
    name: '35-search-ignores-an-older-message',
    request: list(`paged=1&${search('parcel')}`),
  },
  {
    name: '36-search-ignores-an-undelivered-newest-message',
    request: list(`paged=1&${search('refund')}`),
  },
  {
    name: '37-search-ignores-a-chat-with-only-a-pending-reply',
    request: list(`paged=1&${search('pending reply')}`),
  },
  {
    name: '38-search-thai-admin',
    request: list(`paged=1&${search('made up')}`),
    scope: TH_ADMIN,
  },
  {
    name: '39-search-first-page',
    request: list(`paged=1&limit=2&${search('made up')}`),
  },
  {
    name: '40-search-from-a-cursor-inside-a-tie',
    request: list(
      `paged=1&limit=2&cursor=${cursorAt(ago(180), 9)}&${search('made up')}`,
    ),
  },
  {
    name: '41-search-with-channel-and-unanswered',
    request: list(`paged=1&channel=line_oa&unanswered=1&${search('made up')}`),
  },
  // ---- store failures ---------------------------------------------------
  {
    name: '42-legacy-head-office-read-fails',
    request: list(),
    fail: { kind: 'find', error: storeError('thread store') },
  },
  {
    name: '43-legacy-country-read-fails',
    request: list(),
    scope: TH_ADMIN,
    fail: { kind: 'aggregate', nth: 1, error: storeError('thread store') },
  },
  {
    name: '44-paged-read-fails',
    request: list('paged=1'),
    fail: { kind: 'aggregate', nth: 1, error: storeError('thread store') },
  },
  {
    name: '45-paged-read-without-a-search-past-a-time-limit-is-not-the-search-503',
    request: list('paged=1'),
    fail: { kind: 'aggregate', nth: 1, error: timeLimitError },
  },
  {
    name: '46-search-past-its-time-limit-answers-503',
    request: list(`paged=1&${search('cashback')}`),
    fail: { kind: 'aggregate', nth: 1, error: timeLimitError },
  },
  {
    name: '47-search-read-fails-for-another-reason',
    request: list(`paged=1&${search('cashback')}`),
    fail: { kind: 'aggregate', nth: 1, error: storeError('thread store') },
  },
  // The page read, then the member names and the three newest-message reads
  // (delivered, topic tap, member message) at once: the failing one waits for
  // the page and the other three.
  {
    name: '48-member-names-read-fails',
    request: list('paged=1'),
    fail: {
      kind: 'users',
      afterReads: 4,
      error: storeError('member store'),
    },
  },
  {
    name: '49-newest-delivered-message-read-fails',
    request: list('paged=1'),
    fail: {
      kind: 'aggregate',
      nth: 2,
      afterReads: 4,
      error: storeError('message join'),
    },
  },
  {
    name: '50-newest-member-message-read-fails',
    request: list('paged=1'),
    fail: {
      kind: 'aggregate',
      nth: 4,
      afterReads: 4,
      error: storeError('message join'),
    },
  },
  // ---- #6468 Part 7b: the side-menu counts ------------------------------
  // Five counts at once (All, Waiting, In-app, LINE, Messenger), each with
  // the list's filter except the one its item sets; no read row is written.
  { name: '51-summary-head-office', request: summary() },
  {
    name: '52-summary-channel-line-zeroes-no-other-item',
    request: summary('channel=line_oa'),
  },
  {
    name: '53-summary-status-closed',
    request: summary('status=closed'),
  },
  { name: '54-summary-unanswered', request: summary('unanswered=1') },
  {
    name: '55-summary-status-open-and-unanswered',
    request: summary('status=open&unanswered=1'),
  },
  {
    name: '56-summary-status-closed-and-unanswered-counts-only-all',
    request: summary('status=closed&unanswered=1'),
  },
  {
    name: '57-summary-in-app-and-unanswered',
    request: summary('channel=in_app&unanswered=1'),
  },
  {
    name: '58-summary-ignores-the-paging-and-a-bad-cursor',
    request: summary('paged=1&limit=2&cursor=not-a-cursor'),
  },
  {
    name: '59-summary-thai-admin',
    request: summary(),
    scope: TH_ADMIN,
  },
  {
    name: '60-summary-vietnam-admin',
    request: summary(),
    scope: VN_ADMIN,
  },
  {
    name: '61-summary-empty-country-assignment-reads-nothing',
    request: summary('channel=line_oa'),
    scope: NO_COUNTRY_ADMIN,
  },
  {
    name: '62-summary-blank-search-is-refused-before-any-read',
    request: summary(search('   ')),
  },
  // ---- the searched counts: one capped read, and one read row each --------
  {
    name: '63-summary-search-by-username',
    request: summary(search('member-c')),
  },
  {
    name: '64-summary-search-by-user-id-of-a-member-who-no-longer-exists',
    request: summary(search('000004')),
  },
  {
    name: '65-summary-search-by-line-id',
    request: summary(search('line-b')),
  },
  {
    name: '66-summary-search-by-messenger-id-of-an-unlinked-chat-names-nobody',
    request: summary(search('psid-c')),
  },
  {
    name: '67-summary-search-by-newest-delivered-message-names-a-member-once',
    request: summary(search('cashback')),
  },
  {
    name: '68-summary-search-in-capitals-is-case-blind',
    request: summary(search('CASHBACK')),
  },
  {
    name: '69-summary-search-with-regex-characters-matches-them-as-written',
    request: summary(search('(order #12)?')),
  },
  {
    name: '70-summary-search-that-matches-nothing',
    request: summary(search('no-such-made-up-words')),
  },
  {
    name: '71-summary-search-thai-admin-skips-a-chat-with-no-delivered-message',
    request: summary(search('made up')),
    scope: TH_ADMIN,
  },
  {
    name: '72-summary-search-with-channel-and-unanswered-names-every-matched-member',
    request: summary(`channel=line_oa&unanswered=1&${search('made up')}`),
  },
  {
    name: '73-summary-search-empty-country-assignment-reads-nothing',
    request: summary(search('cashback')),
    scope: NO_COUNTRY_ADMIN,
  },
  // ---- the counts' store failures ---------------------------------------
  // A count fails after the other four have finished, so every command of
  // the step is started before the request answers.
  {
    name: '74-summary-count-read-fails',
    request: summary(),
    fail: {
      kind: 'aggregate',
      nth: 3,
      afterReads: 4,
      error: storeError('thread store'),
    },
  },
  {
    name: '75-summary-count-past-a-time-limit-is-not-the-search-503',
    request: summary(),
    fail: { kind: 'aggregate', nth: 1, afterReads: 4, error: timeLimitError },
  },
  {
    name: '76-summary-search-past-its-time-limit-answers-503',
    request: summary(search('cashback')),
    fail: { kind: 'aggregate', nth: 1, error: timeLimitError },
  },
  {
    name: '77-summary-search-read-fails-for-another-reason',
    request: summary(search('cashback')),
    fail: { kind: 'aggregate', nth: 1, error: storeError('thread store') },
  },
];

describeLocalMongo('support inbox list route, recorded (#6468)', () => {
  jest.setTimeout(120_000);
  const conn = (): Connection => connection();
  const usersCollection = () => conn().model(User.name).collection.name;
  const commandLog = exactCommandLog(conn, () => [
    THREADS,
    MESSAGES,
    usersCollection(),
  ]);
  const { replay, connection } = useRecordedApp(
    'support-inbox-list',
    baseMongoUri!,
    {
      modules: [SupportInboxListRecordedModule],
      guards: [AuthAdminGuard, RolesGuard, RateLimitGuard],
      user: actor,
      // The counts report the in-app switch: pinned off, as it ships (#6468
      // Part 7b). The list's reads never read it.
      env: {
        JWT_ADMIN_SECRET: 'recorded-secret',
        SUPPORT_CHAT_ENABLED: undefined,
      },
      mongo: { monitorCommands: true },
      // The order matters. `begin` runs in this order, so the command log
      // starts last, after the other sources have read their "before" rows.
      // `end` runs in this order too, so `stopCommands` ends the listening
      // before any other source reads its "after" rows.
      effects: {
        stopCommands: {
          begin: () => undefined,
          end: () => commandLog.stop(),
        },
        logs: nestLogLines(),
        activity: changedRowsIn(conn, ACTIVITY, { omitInsertedId: true }),
        threads: changedRowsIn(conn, THREADS),
        messages: changedRowsIn(conn, MESSAGES),
        commands: {
          begin: () => commandLog.start(),
          end: () => commandLog.take(),
        },
      },
    },
  );

  // ---- the world -----------------------------------------------------------

  /** A member as the app stores one; `username` and `market` only when given. */
  const member = (n: number, over: Row = {}): Row => ({
    _id: oid(memberId(n)),
    id_firebase: `made-up-firebase-uid-${n}`,
    createdAt: ago(60 * 24 * 90),
    updatedAt: ago(60 * 24 * 90),
    __v: 0,
    ...over,
  });

  /** A thread as the service leaves one after S4, every optional field set. */
  const thread = (n: number, over: Row): Row => ({
    _id: oid(threadId(n)),
    gogocash_user_id: null,
    linked_how: null,
    messaging_window_ends_at: null,
    member_last_read_at: null,
    member_last_read_id: null,
    staff_last_read_at: null,
    last_member_push_at: null,
    last_auto_ack_at: null,
    closed_at: null,
    closed_by_admin_id: null,
    resolved_via: null,
    csat: null,
    support_blocked_until: null,
    support_block: null,
    staff_marked_unread: null,
    staff_following: null,
    staff_alerts_muted: null,
    retain_until: ago(-60 * 24 * 730),
    assigned_admin_id: null,
    createdAt: ago(60 * 24 * 7),
    updatedAt: ago(10),
    __v: 0,
    ...over,
  });

  /** A delivered member message unless `over` says otherwise. */
  const message = (
    n: number,
    threadN: number,
    channel: string,
    over: Row,
  ): Row => ({
    _id: oid(messageId(n)),
    thread_id: oid(threadId(threadN)),
    channel,
    provider_message_id: `made-up-provider-message-${n}`,
    direction: 'inbound',
    sent_by_admin_id: null,
    kind: 'text',
    topic: null,
    context: null,
    createdAt: ago(0),
    updatedAt: ago(0),
    __v: 0,
    ...over,
  });

  beforeAll(async () => {
    const objectId = Types.ObjectId as unknown as {
      PROCESS_UNIQUE: Uint8Array;
      index: number;
    };
    objectId.PROCESS_UNIQUE = new Uint8Array([1, 2, 3, 4, 5]);
    objectId.index = 0;
    // The support indexes, as production has them, so the server plans each
    // read as it does there. Built outside any step.
    await conn().model(SupportThread.name).createIndexes();
    await conn().model(SupportMessage.name).createIndexes();

    await conn()
      .collection(usersCollection())
      .insertMany([
        member(1, { market: 'TH', username: 'made-up-member-a' }),
        member(2, { market: 'VN', username: 'made-up-member-b' }),
        // A member from before markets were stored: the home market (TH).
        member(3, { username: 'made-up-member-c' }),
        // Member 4 no longer exists: its chat keeps the link.
        member(5, { market: 'TH' }),
        // A member whose market is stored as null: the home market too.
        member(6, { market: null, username: 'made-up-member-f' }),
      ]);

    await conn()
      .collection(THREADS)
      .insertMany([
        thread(1, {
          channel: 'in_app',
          channel_user_id: memberId(1),
          gogocash_user_id: oid(memberId(1)),
          linked_how: 'app_session',
          status: 'open',
          last_inbound_at: ago(70),
          last_message_at: ago(60),
          // Read before the member's newest message: unread.
          staff_last_read_at: ago(65),
          member_last_read_at: ago(61),
        }),
        thread(2, {
          channel: 'line_oa',
          channel_user_id: 'U-made-up-line-b',
          gogocash_user_id: oid(memberId(2)),
          linked_how: 'id_line',
          status: 'waiting_customer',
          last_inbound_at: ago(130),
          messaging_window_ends_at: null,
          last_message_at: ago(30),
          // Read after the member's newest message, and followed.
          staff_last_read_at: ago(20),
          staff_following: true,
        }),
        thread(3, {
          channel: 'messenger',
          channel_user_id: 'made-up-psid-c',
          status: 'open',
          last_inbound_at: ago(180),
          messaging_window_ends_at: ago(-60 * 24),
          // Not reached by the backfill yet: sorted by its last inbound.
          last_message_at: null,
        }),
        thread(4, {
          channel: 'in_app',
          channel_user_id: memberId(3),
          gogocash_user_id: oid(memberId(3)),
          linked_how: 'app_session',
          status: 'closed',
          last_inbound_at: ago(240),
          last_message_at: ago(240),
          closed_at: ago(200),
          closed_by_admin_id: 'made-up-admin-id',
          resolved_via: 'staff',
          csat: { score: 'not_helpful', reason: 'too_slow', at: ago(199) },
          staff_last_read_at: ago(239),
        }),
        // A row from before S4: none of the fields S4 added are stored.
        {
          _id: oid(threadId(5)),
          channel: 'line_oa',
          channel_user_id: 'U-made-up-line-e',
          gogocash_user_id: oid(memberId(4)),
          linked_how: 'id_line',
          status: 'awaiting_draft',
          last_inbound_at: ago(300),
          createdAt: ago(60 * 24 * 30),
          updatedAt: ago(300),
          __v: 0,
        },
        thread(6, {
          channel: 'in_app',
          channel_user_id: memberId(5),
          gogocash_user_id: oid(memberId(5)),
          linked_how: 'app_session',
          status: 'draft_ready',
          last_inbound_at: ago(360),
          last_message_at: ago(360),
          staff_last_read_at: ago(5),
          staff_marked_unread: true,
          staff_following: true,
          staff_alerts_muted: true,
          support_blocked_until: ago(-60 * 24),
          support_block: {
            reason: 'made up block reason',
            at: ago(8),
            by_admin_id: 'made-up-admin-id',
            by_label: 'made-up admin',
          },
        }),
        // Three chats share a sort time with chat 3; their last inbound
        // times differ, so the legacy list, which has no tie-break, is fixed.
        thread(7, {
          channel: 'messenger',
          channel_user_id: 'made-up-psid-g',
          gogocash_user_id: oid(memberId(6)),
          linked_how: 'admin',
          status: 'open',
          last_inbound_at: ago(183),
          last_message_at: ago(180),
        }),
        thread(8, {
          channel: 'line_oa',
          channel_user_id: 'U-made-up-line-h',
          gogocash_user_id: oid(memberId(1)),
          linked_how: 'id_line',
          status: 'waiting_customer',
          last_inbound_at: ago(182),
          last_message_at: ago(180),
        }),
        thread(9, {
          channel: 'in_app',
          channel_user_id: memberId(2),
          gogocash_user_id: oid(memberId(2)),
          linked_how: 'app_session',
          status: 'self_serve',
          last_inbound_at: ago(181),
          last_message_at: ago(180),
          staff_last_read_at: ago(170),
        }),
      ]);

    await conn()
      .collection(MESSAGES)
      .insertMany([
        // Chat 1: a photo message is the newest, then a topic tap, then an
        // older note.
        message(101, 1, 'in_app', {
          provider_message_id: `in_app:${memberId(1)}:made-up-1`,
          body: 'made up words about a late cashback',
          attachment_ids: ['made-up-photo-key-1'],
          delivery_kind: 'in_app',
          delivery_state: 'sent',
          createdAt: ago(60),
          updatedAt: ago(60),
        }),
        message(102, 1, 'in_app', {
          provider_message_id: `in_app:${memberId(1)}:made-up-2`,
          body: 'made up topic tap',
          kind: 'topic',
          topic: 'missing_cashback',
          delivery_kind: 'in_app',
          delivery_state: 'sent',
          createdAt: ago(65),
          updatedAt: ago(65),
        }),
        message(103, 1, 'in_app', {
          provider_message_id: `in_app:${memberId(1)}:made-up-3`,
          body: 'an older made up note about a parcel',
          delivery_kind: 'in_app',
          delivery_state: 'sent',
          createdAt: ago(70),
          updatedAt: ago(70),
        }),
        // Chat 2: the member asked, staff answered.
        message(201, 2, 'line_oa', {
          body: 'made up question about points',
          createdAt: ago(130),
          updatedAt: ago(130),
        }),
        message(202, 2, 'line_oa', {
          direction: 'outbound',
          body: 'made up staff answer',
          sent_by_admin_id: 'made-up-admin-id',
          delivery_kind: 'line_push',
          delivery_state: 'sent',
          createdAt: ago(30),
          updatedAt: ago(30),
        }),
        message(301, 3, 'messenger', {
          body: 'made up hello from messenger',
          createdAt: ago(180),
          updatedAt: ago(180),
        }),
        // Chat 4: the regex words are in an older message only.
        message(401, 4, 'in_app', {
          provider_message_id: `in_app:${memberId(3)}:made-up-1`,
          body: 'made up words: (order #12)? refund',
          delivery_kind: 'in_app',
          delivery_state: 'sent',
          createdAt: ago(245),
          updatedAt: ago(245),
        }),
        message(402, 4, 'in_app', {
          direction: 'outbound',
          kind: 'system',
          body: 'made up closing words',
          sent_by_admin_id: 'made-up-admin-id',
          delivery_kind: 'in_app',
          delivery_state: 'sent',
          createdAt: ago(240),
          updatedAt: ago(240),
        }),
        message(501, 5, 'line_oa', {
          body: 'made up message from a gone member',
          createdAt: ago(300),
          updatedAt: ago(300),
        }),
        // Chat 6: only a reply that was never delivered.
        message(601, 6, 'in_app', {
          provider_message_id: `in_app:${memberId(5)}:made-up-1`,
          direction: 'outbound',
          body: 'made up pending reply about cashback',
          sent_by_admin_id: 'made-up-admin-id',
          delivery_kind: 'in_app',
          delivery_state: 'pending',
          createdAt: ago(355),
          updatedAt: ago(355),
        }),
        message(701, 7, 'messenger', {
          body: 'made up words: (order #12)? where is it',
          createdAt: ago(180),
          updatedAt: ago(180),
        }),
        // Chat 8: the newest row is a reply that failed; the newest
        // delivered one is the member's.
        message(801, 8, 'line_oa', {
          body: 'Made Up CASHBACK question',
          createdAt: ago(180),
          updatedAt: ago(180),
        }),
        message(802, 8, 'line_oa', {
          direction: 'outbound',
          body: 'made up failed reply mentioning a refund',
          sent_by_admin_id: 'made-up-admin-id',
          delivery_kind: 'line_push',
          delivery_state: 'failed',
          createdAt: ago(179),
          updatedAt: ago(179),
        }),
        // Chat 9: the cashback words are in an older message only.
        message(901, 9, 'in_app', {
          provider_message_id: `in_app:${memberId(2)}:made-up-1`,
          body: 'an old made up line about cashback',
          delivery_kind: 'in_app',
          delivery_state: 'sent',
          createdAt: ago(400),
          updatedAt: ago(400),
        }),
        message(902, 9, 'in_app', {
          provider_message_id: `in_app:${memberId(2)}:made-up-2`,
          body: 'made up newest words',
          delivery_kind: 'in_app',
          delivery_state: 'sent',
          createdAt: ago(180),
          updatedAt: ago(180),
        }),
      ]);
  });

  // ---- store failures a step injects ---------------------------------------

  const spies: jest.SpyInstance[] = [];
  const releases: Array<() => void> = [];

  /**
   * Resolves once `count` reads against the recorded collections have
   * finished (answered or failed), counted from now. The driver's own
   * command events say when, so no timer decides it.
   */
  function readsFinished(count: number): Promise<void> {
    const client = conn().getClient();
    const names = new Set([THREADS, MESSAGES, usersCollection()]);
    const mine = new Set<number>();
    let finished = 0;
    type Started = {
      commandName: string;
      command: Record<string, unknown>;
      requestId: number;
    };
    type Finished = { requestId: number };
    return new Promise((resolve) => {
      const started = (event: Started) => {
        const target = event.command[event.commandName];
        if (typeof target === 'string' && names.has(target)) {
          mine.add(event.requestId);
        }
      };
      const release = () => {
        client.off('commandStarted', started);
        client.off('commandSucceeded', done);
        client.off('commandFailed', done);
      };
      const done = (event: Finished) => {
        if (!mine.delete(event.requestId)) return;
        finished += 1;
        if (finished >= count) {
          release();
          resolve();
        }
      };
      releases.push(release);
      client.on('commandStarted', started);
      client.on('commandSucceeded', done);
      client.on('commandFailed', done);
    });
  }

  function inject(fail: NonNullable<Step['fail']>): void {
    const error = fail.error();
    const others =
      fail.afterReads === undefined
        ? Promise.resolve()
        : readsFinished(fail.afterReads);
    const rejection = () =>
      others.then(() => {
        throw error;
      });
    if (fail.kind === 'find') {
      // `find().sort().limit().lean()`: the `lean` rejects.
      spies.push(
        jest
          .spyOn(conn().model(SupportThread.name), 'find')
          .mockImplementationOnce((() => ({
            sort: () => ({ limit: () => ({ lean: rejection }) }),
          })) as never),
      );
      return;
    }
    if (fail.kind === 'users') {
      // `find().select().lean()`: the `lean` rejects.
      spies.push(
        jest
          .spyOn(conn().model(User.name), 'find')
          .mockImplementationOnce((() => ({
            select: () => ({ lean: rejection }),
          })) as never),
      );
      return;
    }
    // The nth thread aggregate of the step rejects; the others run.
    const model = conn().model(SupportThread.name) as unknown as {
      aggregate: (...args: unknown[]) => unknown;
    };
    const original = model.aggregate.bind(model);
    let calls = 0;
    spies.push(
      jest.spyOn(model, 'aggregate').mockImplementation(((
        ...args: unknown[]
      ) => {
        calls += 1;
        return calls === fail.nth ? rejection() : original(...args);
      }) as never),
    );
  }

  it.each(STEPS.map((step) => [step.name, step] as const))(
    '%s',
    async (name, step) => {
      // An admin of the step's own, so the access log's 5-minute coalescing
      // never joins two steps.
      actor.sub = `recorder-admin-${name.slice(0, 2)}`;
      actor.scope = step.scope ?? { kind: 'hq' };
      if (step.fail) inject(step.fail);
      try {
        await replay(name, step.request);
      } finally {
        for (const spy of spies) spy.mockRestore();
        spies.length = 0;
        for (const release of releases) release();
        releases.length = 0;
        actor.sub = 'recorder-admin';
        actor.scope = { kind: 'hq' };
      }
    },
  );
});
