import { Module } from '@nestjs/common';
import mongoose, { Types, type Connection } from 'mongoose';

import { AdminForwarderGuard } from 'src/auth/admin-forwarder.guard';
import { RateLimitGuard } from 'src/auth/rate-limit.guard';
import { WebMcpBudgetGuard } from 'src/auth/webmcp-budget.guard';
import { CountriesService } from 'src/countries/countries.service';
import { MediaModule } from 'src/media/media.module';
import { StoredMediaService } from 'src/media/stored-media.service';
import { everyLogEffect } from 'src/offer/testing/every-log-effect';
import { useAdminSlice } from 'src/test-support/admin-slice';
import { RECORDED_BOOT_HOOK_TIMEOUT_MS } from 'src/test-support/recorded-boot';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import {
  callLog,
  type EffectSource,
  type RecordedRequest,
} from 'src/test-support/recorded-response';
import { User } from 'src/user/schemas/user.schema';
import { UserMyCashback } from 'src/user/schemas/user-my-cashback.schema';
import { UserService } from 'src/user/user.service';
import { MongoUserAccountAdapter } from 'src/user/user-account.mongo.adapter';

import { AdminActivityService } from './activity/admin-activity.service';
import {
  RECORDING_ADMIN,
  commandLog,
  pinObjectIds,
  type Row,
} from './brand-grouping/testing/recorded-effects';
import {
  asCaller,
  rejectCalls,
  setStepClock,
  type Around,
} from './brand-grouping/testing/recording-kit';
import { AuthAdminGuard } from './jwt-auth-admin.guard';
import {
  activityRows,
  commandLog as wireTextLog,
  storeFailures,
} from './member-activity/testing/recorded-effects';
import {
  defined,
  without,
  rowChanges,
} from './search/testing/search-recording-kit';
import { AdminOfferRoutesRecordedModule } from './testing/offer-routes-recording';

/**
 * #6865 step 1 (the recordings #6402 Part 12 needs): what the five MyCashback
 * user routes of the root admin controller answer, recorded on today's code
 * before Part 12 moves `updateUser`, `getMyCashBackUser`,
 * `listMyCashbackUsers`, `myCashbackUsersSummary` and
 * `myCashbackUsersMatchedIds` of `admin.service.ts` behind the data-access
 * layer: `POST /admin/update-user/:id`, `GET /admin/get-mycashback-user/:id`,
 * `POST` and `GET /admin/list-mycashback-users` and
 * `GET /admin/list-mycashback-users/summary`. Nothing a step does writes a
 * row of `users` or `usermycashbacks`: every route here reads, and each read
 * but `update-user`'s adds one row to the admin audit log.
 *
 * THE APP. Part 36's `AdminOfferRoutesRecordedModule` (the real
 * `AdminController` and `AdminService`, with the admin scope, roles and audit
 * modules), imported as it is, on `useAdminSlice`. Only the admin guards are
 * replaced, so the real `RolesGuard` runs and every role refusal is recorded.
 * The module binds a stand-in for `UserService` that refuses every call. This
 * spec overrides it (a `providers` entry) with one method,
 * `getBalanceMyCashback`, that runs the REAL method of
 * `UserService.prototype` on the booted app's own `User` and `UserMyCashback`
 * models (the method reads no other field of the service), so the fallback of
 * `getMyCashBackUser` sends real driver commands. The steps named `stand-in`
 * put an answer of their own in its place: shapes the real method never gives
 * (one account that is no list, no account, nothing), so the route's reading
 * of each is recorded too.
 *
 * KEPT, per step: the request, the status, the headers and the body (byte for
 * byte); the driver commands on `users`, `usermycashbacks` and
 * `admin_activity_events`, twice:
 * - `wire`, each command as the whole text the driver puts on the wire, sorted
 *   (`member-activity/testing/recorded-effects.ts`). A text compares byte for
 *   byte, so the key order of every filter, projection and pipeline, and the
 *   fields the shared summary drops (`maxTimeMS`, `limit`, `singleBatch`,
 *   `skip`), are pinned. It is listed first: it waits until the commands in
 *   flight have finished, so a read a failed sibling left running is in
 *   `commands` as well;
 * - `commands`, each as the shared summary, in the order sent
 *   (`brand-grouping/testing/recorded-effects.ts`);
 * and every row change in `users` and `usermycashbacks` (a replay shows none),
 * the audit rows the step added (`activity`), the calls the `UserService`
 * stand-in received, every log line, and the store failures a step injected.
 * An audit row is shown without its `_id`, and its TTL stamp `expire_at`, the
 * clock plus 365 days, as the marker `occurred_at + 365 days` (`activityRows`,
 * #6809): the stamp must not depend on the real date. The TTL index is also
 * dropped from the test database before the first step, so the TTL monitor
 * cannot delete a row inserted at the recorded clock (15 Nov 2027 in its
 * `expire_at`) once the real date passes that.
 *
 * THE SEEDS are synthetic: ids that start `6865` (this ticket), names such as
 * `Synthetic` and `Buyer7`, addresses on `.invalid`, counted phone numbers
 * (`0800000001`, `+84900000003`), plainly fake Firebase uids, buyer ids and
 * buyer tokens, and one text for every withdrawal password. The exceptions are
 * two addresses at `gmail.com` and `googlemail.com` (steps 144 and 145): a
 * Gmail address ignores dots, and the dot rule of the own-contact check is
 * only visible on that domain. Their local part holds a hyphen, which no Gmail
 * mailbox can.
 *
 * THE CLOCK. Every Date reads the frozen clock: 12:00 on 15 Nov 2026 in
 * Bangkok plus the step's number in minutes. Seeds are stamped 1 Nov 2026 plus
 * hours. Every step reseeds `users` and `usermycashbacks`, pins the id counter
 * and sets its own clock, so a step never starts from what an earlier one left
 * and a run narrowed to one step replays it. Two steps may not share a number:
 * the number is the step's clock.
 *
 * THE STEPS are numbered by route: 1xx `update-user`, 2xx the profile read,
 * 3xx the `POST` list, 4xx the `GET` list, 5xx the counts, and 7xx and 8xx the
 * balance sort with a filter (`POST`, `GET`). A list case has the same offset
 * on every site (300 + k, 400 + k, 500 + k): the `GET` list and the counts read
 * the same query as the `POST` list reads from its body, and the counts read
 * only its search and ban filter (its page, size, sort and status are checked
 * and then ignored).
 *
 * THE DECOYS. Every list filter is a clause with a row that differs in it
 * alone: a banned row that is also linked, accounts that match the search
 * through no branch but one (with a near twin stored BEFORE each, one
 * character off), a 100-character name beside one that differs in the last
 * character, a member of another market stored first. A sort is pinned by rows
 * stored against its order (oldest first for a newest-first read, the
 * reverse of every key of the name sort, ties in the balance, in the
 * instant and in the id). An unknown id is tried below the stored ones. Each
 * bound is stepped on both sides: page 10000 and 10001, limit 100 and 101,
 * a search of 100 and 101 characters, the token preview at 4 and 5
 * characters, the matched ids at 100 of 101.
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

/** When a seeded row was stored: a fortnight before the recorded day. */
const SEEDED_AT = new Date('2026-11-01T05:00:00.000Z');
/** 12:00 on 15 Nov 2026 in Bangkok; a step's clock adds its number in minutes. */
const STEP_BASE = new Date('2026-11-15T05:00:00.000Z');
/** The admin audit log; each step keeps the rows it gained. */
const AUDIT_ROWS = 'admin_activity_events';

/**
 * A fixed, synthetic id: `6865` marks this ticket, then a group number and a
 * counter. Seeds use it so a recording names the same row on every run, and no
 * id is a production one.
 */
function fixedId(group: number, n: number): Types.ObjectId {
  return new Types.ObjectId(
    `6865${group.toString(16).padStart(2, '0')}${n.toString(16).padStart(18, '0')}`,
  );
}
const userId = (n: number) => fixedId(1, n);
const cashbackId = (n: number) => fixedId(2, n);
const publisherId = (n: number) => fixedId(3, n);
const hex = (id: Types.ObjectId) => id.toHexString();

const hoursLater = (hours: number): Date =>
  new Date(SEEDED_AT.getTime() + hours * 3_600_000);

/**
 * One `users` row, as stored (the seeds go in through the raw collection, so
 * no schema default fills a field). Every address ends in `.invalid`, every
 * phone number is a counted one and the Firebase uid is plainly synthetic.
 */
function userRow(n: number, row: Row = {}): Row {
  return {
    _id: userId(n),
    id_firebase: `synthetic-firebase-uid-${n}`,
    email: `member${n}@example.invalid`,
    mobile: `0800000${n.toString().padStart(3, '0')}`,
    market: 'TH',
    mycashback_linked_ids: [],
    createdAt: SEEDED_AT,
    updatedAt: SEEDED_AT,
    ...row,
  };
}

/**
 * One `usermycashbacks` row. The buyer token, the withdrawal password and the
 * buyer id are plainly synthetic text, never a real credential or hash. Each
 * row is stamped `n` hours after the seed day, so a newest-first read is
 * `n` descending.
 */
function cashbackRow(n: number, row: Row = {}): Row {
  return {
    _id: cashbackId(n),
    buyerId: `synthetic-buyer-${n}`,
    buyerToken: `synthetic-buyer-token-${n.toString().padStart(4, '0')}`,
    phoneNumber: `0800100${n.toString().padStart(3, '0')}`,
    email: `buyer${n}@example.invalid`,
    firstName: 'Synthetic',
    lastName: `Buyer${n}`,
    balance: [{ amount: 100 * n, currency: 'THB' }],
    banned: false,
    withdrawalPassword: 'synthetic-hash-never-returned',
    createdAt: hoursLater(n),
    updatedAt: SEEDED_AT,
    ...row,
  };
}

/** What a step seeds; a list a step gives replaces the spec's own. */
type MyCashbackWorld = { users?: Row[]; cashbacks?: Row[] };

type StepOptions = {
  world?: MyCashbackWorld;
  as?: Row;
  around?: Around;
};

/** Installs something for one step and answers how to take it away. */
type Install = () => () => void;

/** Runs a step with each install in place, and takes them away after. */
const withInstalled =
  (...installs: Install[]): Around =>
  async (go) => {
    const restores = installs.map((install) => install());
    try {
      await go();
    } finally {
      for (const restore of restores.reverse()) restore();
    }
  };

/** Calls the `UserService` stand-in received, one list per step. */
const userServiceCalls = callLog();

/**
 * A stand-in for `MediaModule`, which no MyCashback user route reaches: the
 * module refuses nothing here, it only keeps the real one (the image store)
 * from booting.
 */
@Module({
  providers: [{ provide: StoredMediaService, useValue: {} }],
  exports: [StoredMediaService],
})
class MediaStandInModule {}

/**
 * The wire texts with any character outside printable ASCII written as
 * `<U+XXXX>`, as the other effect sources write it, so a recording stays
 * ASCII whatever a command carries.
 */
function asciiTexts(source: EffectSource): EffectSource {
  return {
    begin: () => source.begin(),
    async end() {
      const texts = (await source.end()) as string[];
      return texts.map((text) =>
        text.replace(
          /[^\t\n\r -~]/g,
          (ch) =>
            `<U+${ch.codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0')}>`,
        ),
      );
    },
  };
}

async function replaceRows(
  side: Connection,
  collection: string,
  rows: readonly Row[],
): Promise<void> {
  await side.collection(collection).deleteMany({});
  if (rows.length > 0) {
    await side
      .collection(collection)
      .insertMany(rows.map((row) => ({ ...row })));
  }
}

// ---------------------------------------------------------------- callers

const caller: Row = structuredClone(RECORDING_ADMIN);
const VIEWER = { role: 'viewer' };
const SUPPORT = { role: 'support' };
const APPROVER = { role: 'approver' };
const ADMIN = { role: 'admin' };
const NO_ROLE = { role: undefined };
const UNKNOWN_ROLE = { role: 'synthetic-unknown-role' };
const CUSTOM = (permissions: string[]) => ({
  role: 'synthetic-custom-role',
  permissions,
});
const THAILAND = { scope: { kind: 'country', countryCodes: ['TH'] } };
const NO_COUNTRIES = { scope: { kind: 'country', countryCodes: [] } };
const REGION = { scope: { kind: 'region', regionIds: ['sea'] } };
const EMPTY_REGION = { scope: { kind: 'region', regionIds: ['nowhere'] } };
const NO_SUBJECT = { sub: '', username: '' };
const AGENT_HEADER = 'x-admin-agent';

// -------------------------------------------------------------- requests

const idIn = (id: string) => encodeURIComponent(id);
const updateUser = (id: string, body?: unknown): RecordedRequest => ({
  method: 'POST',
  path: `/admin/update-user/${idIn(id)}`,
  ...(body === undefined ? {} : { body }),
});
const detail = (
  id: string,
  headers?: Record<string, string>,
): RecordedRequest => ({
  method: 'GET',
  path: `/admin/get-mycashback-user/${idIn(id)}`,
  ...(headers ? { headers } : {}),
});
const query = (params: Row): string => {
  const pairs = Object.entries(defined(params)).map(
    ([key, value]) => [key, String(value)] as [string, string],
  );
  return pairs.length === 0 ? '' : `?${new URLSearchParams(pairs).toString()}`;
};
const listPost = (body?: Row): RecordedRequest => ({
  method: 'POST',
  path: '/admin/list-mycashback-users',
  ...(body === undefined ? {} : { body: defined(body) }),
});
const listGet = (
  params: Row = {},
  headers?: Record<string, string>,
): RecordedRequest => ({
  method: 'GET',
  path: `/admin/list-mycashback-users${query(params)}`,
  ...(headers ? { headers } : {}),
});
const summary = (
  params: Row = {},
  headers?: Record<string, string>,
): RecordedRequest => ({
  method: 'GET',
  path: `/admin/list-mycashback-users/summary${query(params)}`,
  ...(headers ? { headers } : {}),
});

// ----------------------------------------------------------------- worlds

/**
 * update-user: the members. The first row is a decoy that every step passes
 * (a Vietnamese member), so a read that took the first stored row would
 * answer it. Member 8 holds the address of the admin who edits (`own-admin`).
 */
const MEMBERS: Row[] = [
  userRow(9, {
    market: 'VN',
    email: 'india@example.invalid',
    mobile: '0800000009',
  }),
  userRow(1, { email: 'alpha@example.invalid', mobile: '0800000001' }),
  userRow(2, { email: 'bravo@example.invalid', mobile: '+66800000002' }),
  userRow(3, {
    market: 'VN',
    email: 'charlie@example.invalid',
    mobile: '+84900000003',
  }),
  without(
    userRow(4, { email: 'delta@example.invalid', mobile: '0800000004' }),
    'market',
  ),
  userRow(5, {
    market: '   ',
    email: 'echo@example.invalid',
    mobile: '0800000005',
  }),
  userRow(6, { email: 'foxtrot@example.invalid', mobile: ' 0800000006 ' }),
  without(userRow(7, { email: 'golf@example.invalid' }), 'mobile'),
  userRow(8, { email: 'own-admin@example.invalid', mobile: '0800000008' }),
  userRow(10, {
    market: 'JP',
    email: 'juliet@example.invalid',
    mobile: '0800000010',
  }),
  userRow(11, {
    email: 'synthetic-own.admin@gmail.com',
    mobile: '0800000011',
  }),
  userRow(12, {
    email: 'own.admin@example.invalid',
    mobile: '0800000012',
  }),
  without(userRow(13, { mobile: '0800000013' }), 'email'),
  userRow(14, {
    market: 'VN',
    email: 'own-vn@example.invalid',
    mobile: '0800000014',
  }),
  userRow(15, { email: ' own-padded@example.invalid ', mobile: '0800000015' }),
];
const members = { world: { users: MEMBERS } };

/**
 * get-mycashback-user. Accounts 1 to 15 are read by their own id; 21 to 26
 * are linked to members that are read by THEIR id (the fallback). The VN
 * member is stored FIRST and links the twin (1), so an owner read that lost its
 * link filter would find the wrong member. Accounts 3 to 11 are the credential
 * cases of `toPublicMyCashbackRow`. Account 27 is linked to no one and holds
 * member 12's mobile and email, stored before member 12's own account (26):
 * the fallback reads by link only, and a read by contact again (the heuristic
 * #810 removed) would answer it too.
 */
const DETAIL_WORLD: MyCashbackWorld = {
  users: [
    userRow(1, {
      market: 'VN',
      mycashback_linked_ids: [cashbackId(1), cashbackId(15)],
    }),
    userRow(2, {
      mycashback_linked_ids: [
        cashbackId(2),
        cashbackId(3),
        cashbackId(4),
        cashbackId(5),
        cashbackId(6),
        cashbackId(7),
        cashbackId(8),
        cashbackId(9),
        cashbackId(10),
        cashbackId(11),
      ],
    }),
    userRow(3, { market: '  ', mycashback_linked_ids: [cashbackId(13)] }),
    without(userRow(4, { mycashback_linked_ids: [cashbackId(14)] }), 'market'),
    // The members the fallback reads by their own id.
    userRow(5, { mycashback_linked_ids: [cashbackId(22), cashbackId(21)] }),
    userRow(6, { mycashback_linked_ids: [cashbackId(98)] }),
    userRow(7, { mycashback_linked_ids: [] }),
    without(userRow(8), 'mycashback_linked_ids'),
    userRow(9, {
      mycashback_linked_ids: [
        null,
        'not-a-valid-id',
        cashbackId(23),
        hex(cashbackId(23)).toUpperCase(),
      ],
    }),
    userRow(10, { market: 'VN', mycashback_linked_ids: [cashbackId(24)] }),
    without(userRow(11, { mycashback_linked_ids: [cashbackId(25)] }), 'market'),
    userRow(12, { mycashback_linked_ids: [cashbackId(26)] }),
  ],
  cashbacks: [
    cashbackRow(1),
    cashbackRow(2),
    cashbackRow(3, { buyerToken: 'tiny' }),
    cashbackRow(4, { buyerToken: 'abcde' }),
    cashbackRow(5, { buyerToken: '   ' }),
    cashbackRow(6, { buyerToken: '' }),
    cashbackRow(7, { buyerToken: '  abcdef  ' }),
    cashbackRow(8, {
      buyerTokenPreview: 'stored-preview',
      secretLegacyNote: 'synthetic-secret',
      legacyPassword: 'synthetic-legacy-password',
      apiTokenCopy: 'synthetic-token-copy',
    }),
    without(
      cashbackRow(9, { buyerTokenPreview: 'stored-preview' }),
      'buyerToken',
    ),
    cashbackRow(10, { buyerToken: 12345 }),
    cashbackRow(11, { buyerToken: 'x' }),
    cashbackRow(12),
    cashbackRow(13),
    cashbackRow(14),
    cashbackRow(15),
    cashbackRow(21),
    cashbackRow(22),
    cashbackRow(23),
    cashbackRow(24),
    cashbackRow(25),
    cashbackRow(27, {
      phoneNumber: userRow(12).mobile,
      email: userRow(12).email,
    }),
    cashbackRow(26),
  ],
};
const detailWorld = { world: DETAIL_WORLD };

/**
 * The list's main world: 16 accounts, `n` hours after the seed day, inserted
 * oldest first (so the stored order is the reverse of the newest-first read).
 * Banned: 3, 8, 12 and 13 (true); 5 and 10 have no `banned` field; 15 holds
 * null. Linked: 2 and 4 (member 1), 7 (member 2) and 12 (member 3), so 12 is
 * the account that is both linked and banned.
 */
function pagesRow(n: number): Row {
  const row = cashbackRow(n, { banned: [3, 8, 12, 13].includes(n) });
  if ([5, 10].includes(n)) delete row.banned;
  if (n === 15) row.banned = null;
  return row;
}
const PAGES: MyCashbackWorld = {
  users: [
    userRow(1, { mycashback_linked_ids: [cashbackId(2), cashbackId(4)] }),
    userRow(2, { mycashback_linked_ids: [cashbackId(7)] }),
    userRow(3, { mycashback_linked_ids: [cashbackId(12)] }),
  ],
  cashbacks: Array.from({ length: 16 }, (_, i) => pagesRow(i + 1)),
};

/**
 * The name sort: stored in an order that is wrong for every key, in groups
 * that tie on the first key (Foxtrot), on the first two (Golf) and that lack
 * a key. Read ascending: 11 (no first name), 10 (empty first name), 8, 9
 * (Alpha, Bravo), then Foxtrot with no last name (7), Whiskey, Xray, Yankee
 * (6, 5, 4), then Golf by address (2, 1, 3).
 */
const NAMES: MyCashbackWorld = {
  cashbacks: [
    cashbackRow(3, {
      firstName: 'Golf',
      lastName: 'Same',
      email: 'c-g3@example.invalid',
    }),
    cashbackRow(1, {
      firstName: 'Golf',
      lastName: 'Same',
      email: 'b-g1@example.invalid',
    }),
    cashbackRow(2, {
      firstName: 'Golf',
      lastName: 'Same',
      email: 'a-g2@example.invalid',
    }),
    cashbackRow(4, {
      firstName: 'Foxtrot',
      lastName: 'Yankee',
      email: 'x-f3@example.invalid',
    }),
    cashbackRow(5, {
      firstName: 'Foxtrot',
      lastName: 'Xray',
      email: 'y-f2@example.invalid',
    }),
    cashbackRow(6, {
      firstName: 'Foxtrot',
      lastName: 'Whiskey',
      email: 'z-f1@example.invalid',
    }),
    without(
      cashbackRow(7, { firstName: 'Foxtrot', email: 'w-f0@example.invalid' }),
      'lastName',
    ),
    cashbackRow(9, {
      firstName: 'Bravo',
      lastName: 'Yankee',
      email: 'b1@example.invalid',
    }),
    cashbackRow(8, {
      firstName: 'Alpha',
      lastName: 'Zulu',
      email: 'a1@example.invalid',
    }),
    cashbackRow(10, { firstName: '', lastName: 'Mike' }),
    without(cashbackRow(11, { lastName: 'Lima' }), 'firstName'),
  ],
};

/**
 * The balance sort. Totals: 1 is 190 (two currencies), 2 is 150, then 3, 4 and
 * 5 tie at 80 (a one-row and a two-row balance), 6, 7 and 8 tie at 0 (an empty
 * balance, no balance and a row with no amount), 9 is -20. Each tie group is
 * stored oldest first, so the newest-first tie break reverses it.
 */
const BALANCES: MyCashbackWorld = {
  cashbacks: [
    cashbackRow(1, {
      balance: [
        { amount: 90, currency: 'THB' },
        { amount: 100, currency: 'USD' },
      ],
    }),
    cashbackRow(2, { balance: [{ amount: 150, currency: 'THB' }] }),
    cashbackRow(3, { balance: [{ amount: 80, currency: 'THB' }] }),
    cashbackRow(4, {
      balance: [
        { amount: 50, currency: 'THB' },
        { amount: 30, currency: 'USD' },
      ],
    }),
    cashbackRow(5, { balance: [{ amount: 80, currency: 'THB' }] }),
    cashbackRow(6, { balance: [] }),
    without(cashbackRow(7), 'balance'),
    cashbackRow(8, { balance: [{ currency: 'THB' }] }),
    cashbackRow(9, { balance: [{ amount: -20, currency: 'THB' }] }),
  ],
};

const LONG_NAME = `long-${'x'.repeat(95)}`;
const NEAR_LONG_NAME = `${LONG_NAME.slice(0, 99)}Z`;

/**
 * The search. Each branch of the `$or` has an account that only it finds, and
 * a decoy stored BEFORE it that is one character away from the same text:
 * 21 by address, 22 by phone, 23 by buyer id, 24 by first name, 25 by last
 * name, 26 by its own id, 27 by publisher id. 28 and 29 hold text that is a
 * pattern if it is not escaped, 40 a 100-character name and 41 the same name
 * with another last character, 42 holds a 12-character text and 43 a
 * 24-character one that is not hex. 45 holds none of the five fields a search
 * reads (the one account the buyer id index lets lack its buyer id). 50 to 52
 * share a last name, oldest first (52 is banned). Linked: 21 and 51 (member
 * 1), 26 (member 2).
 */
const SEARCH: MyCashbackWorld = {
  users: [
    userRow(1, { mycashback_linked_ids: [cashbackId(21), cashbackId(51)] }),
    userRow(2, { mycashback_linked_ids: [cashbackId(26)] }),
  ],
  cashbacks: [
    cashbackRow(31),
    cashbackRow(32, { email: 'alpha-mal@example.invalid' }),
    cashbackRow(21, { email: 'alpha-mail@example.invalid' }),
    cashbackRow(33, { phoneNumber: '0800200778EXT1' }),
    cashbackRow(22, { phoneNumber: '0800200777EXT1', banned: true }),
    cashbackRow(34, { buyerId: 'Synthetic-Buyer-Only-Ten' }),
    cashbackRow(23, { buyerId: 'Synthetic-Buyer-Only-Nine' }),
    cashbackRow(35, { firstName: 'Firstonl' }),
    cashbackRow(24, { firstName: 'Firstonly' }),
    cashbackRow(36, { lastName: 'Lastonl' }),
    cashbackRow(25, { lastName: 'Lastonly' }),
    cashbackRow(37, { publisherId: publisherId(8) }),
    cashbackRow(26),
    cashbackRow(27, { publisherId: publisherId(7) }),
    cashbackRow(28, { firstName: 'x a.* y' }),
    cashbackRow(29, { firstName: 'pre([post' }),
    cashbackRow(41, { firstName: NEAR_LONG_NAME }),
    cashbackRow(40, { firstName: LONG_NAME }),
    cashbackRow(42, { buyerId: 'xxabcdefghijklxx' }),
    cashbackRow(43, { firstName: 'g'.repeat(24) }),
    cashbackRow(44),
    without(
      cashbackRow(45),
      'buyerId',
      'email',
      'phoneNumber',
      'firstName',
      'lastName',
    ),
    cashbackRow(50, { lastName: 'Sharedname' }),
    cashbackRow(51, { lastName: 'Sharedname' }),
    cashbackRow(52, { lastName: 'Sharedname', banned: true }),
  ],
};

/**
 * The link entries a member can hold: a repeat, a null, a text that is no id,
 * a 12-character text (no id for this driver), the 24 hex characters as upper
 * case TEXT, an account that is not stored, and (member 5) the 24 hex
 * characters of an account that member 1 holds as an id: `distinct` returns
 * both and the code folds them into one. Nobody else may hold the same value
 * (the link index is unique across members).
 */
const LINK_ODD: MyCashbackWorld = {
  users: [
    userRow(1, {
      mycashback_linked_ids: [
        cashbackId(2),
        null,
        cashbackId(2),
        'not-a-valid-id',
        cashbackId(4),
      ],
    }),
    userRow(2, { mycashback_linked_ids: ['abcdefghijkl'] }),
    userRow(3, { mycashback_linked_ids: [hex(cashbackId(6)).toUpperCase()] }),
    userRow(4, { mycashback_linked_ids: [cashbackId(99)] }),
    userRow(5, { mycashback_linked_ids: [hex(cashbackId(2))] }),
  ],
  cashbacks: Array.from({ length: 8 }, (_, i) => pagesRow(i + 1)),
};

/** Nobody links anything: two members, one with an empty list, one with none. */
const NO_LINKS: MyCashbackWorld = {
  users: [
    userRow(1, { mycashback_linked_ids: [] }),
    without(userRow(2), 'mycashback_linked_ids'),
  ],
  cashbacks: Array.from({ length: 5 }, (_, i) => pagesRow(i + 1)),
};

/** 101 accounts, each its own instant: the largest page and one more. */
const HUNDRED_AND_ONE: MyCashbackWorld = {
  cashbacks: Array.from({ length: 101 }, (_, i) => cashbackRow(i + 1)),
};

/**
 * 101 accounts that all match the search `capmatch`, in three instants: the
 * newest (2, 5, ..., 101), the middle (1, 4, ..., 100) and the oldest (3, 6,
 * ..., 99). Stored in id order, so the read must reverse both keys. The
 * account that falls off the cap is 3: the oldest instant, the smallest id.
 */
const CAP_TIES: MyCashbackWorld = {
  cashbacks: Array.from({ length: 101 }, (_, i) =>
    cashbackRow(i + 1, {
      email: `capmatch-${i + 1}@example.invalid`,
      createdAt: hoursLater(1 + ((i + 1) % 3)),
    }),
  ),
};

/** Six accounts in two instants, stored in id order. */
const TIES: MyCashbackWorld = {
  cashbacks: [1, 2, 3, 4, 5, 6].map((n) =>
    cashbackRow(n, {
      email: `tiematch-${n}@example.invalid`,
      createdAt: hoursLater(n <= 3 ? 20 : 10),
    }),
  ),
};

describeLocalMongo(
  'admin MyCashback user routes, recorded on real MongoDB',
  () => {
    let side: Connection;
    let booted: () => Connection = () => {
      throw new Error('The recorded app has not booted yet.');
    };
    const failures = storeFailures(() => booted());
    const collectionOf = (model: string) =>
      booted().model(model).collection.collectionName;
    const recorded = () => [
      collectionOf(User.name),
      collectionOf(UserMyCashback.name),
      AUDIT_ROWS,
    ];
    const dataRows = () => [
      collectionOf(User.name),
      collectionOf(UserMyCashback.name),
    ];

    /**
     * `UserService` stand-in. `AdminOfferRoutesRecordedModule` binds a stand-in
     * that refuses every call; the one method the fallback of
     * `getMyCashBackUser` calls is here the REAL `getBalanceMyCashback`, run on
     * the booted app's own `User` and `UserMyCashback` models (it reads no
     * other field of the service), so its reads are real driver commands. A
     * step may put an answer of its own in its place with `standInAnswers`.
     */
    let standIn:
      ((id: string, access: unknown) => Promise<unknown>) | undefined;
    const userService = {
      getBalanceMyCashback: (id: string, access: unknown) => {
        userServiceCalls.record('getBalanceMyCashback', id, access);
        if (standIn) return standIn(id, access);
        const onModels = {
          userAccountPort: new MongoUserAccountAdapter(
            booted().model<User>(User.name),
          ),
          userMyCashbacksModel: booted().model(UserMyCashback.name),
        };
        return UserService.prototype.getBalanceMyCashback.call(
          onModels as unknown as UserService,
          id,
          access as never,
        );
      },
    };

    const { replay, connection } = useAdminSlice(
      'admin-mycashback-users',
      baseMongoUri!,
      {
        module: AdminOfferRoutesRecordedModule,
        guards: [
          AuthAdminGuard,
          AdminForwarderGuard,
          RateLimitGuard,
          WebMcpBudgetGuard,
        ],
        user: caller,
        standIns: [[MediaModule, MediaStandInModule]],
        providers: [[UserService, userService]],
        bootstrapWork: [[CountriesService.prototype, 'seedCompiledCountries']],
        env: {
          JWT_ADMIN_SECRET: 'recorded-secret',
          RAILWAY_ENVIRONMENT_NAME: undefined,
          MAINTENANCE_WRITES_FROZEN_ENABLED: undefined,
        },
        mongo: { monitorCommands: true },
        // The audit rows are read by `activityRows`, through the second
        // connection, with the TTL stamp as a marker.
        newRowsIn: [],
        // `wire` is read first: it waits until the commands in flight have
        // finished, so a read a failed sibling left running is in `commands`
        // too, whose `end` reads at once.
        effects: {
          wire: asciiTexts(wireTextLog(() => connection(), recorded)),
          commands: commandLog(() => connection(), recorded),
          rows: rowChanges(() => side, dataRows),
          activity: activityRows(() => side),
          userService: userServiceCalls.source,
          logs: everyLogEffect(),
          failures: failures.source,
        },
      },
    );
    booted = connection;

    beforeAll(async () => {
      side = await mongoose
        .createConnection(
          localMongoDatabaseUri(baseMongoUri!, connection().db.databaseName),
          {
            autoIndex: false,
            autoCreate: false,
            serverSelectionTimeoutMS: 10_000,
          },
        )
        .asPromise();
      // Every unique index exists before the first step (the buyer id, the
      // member's contacts and the link index), whatever a schema's `autoIndex`
      // says.
      await Promise.all(
        Object.values(connection().models).map((model) =>
          model.createIndexes(),
        ),
      );
      // A row of the audit log inserted at the recorded clock has `expire_at` on
      // 15 Nov 2027: its TTL index would delete it within a minute of the real
      // date passing that, in the middle of a step. The index is dropped in this
      // test database, which nothing else reads, and the drop is checked.
      const auditLog = side.collection(AUDIT_ROWS);
      await auditLog.dropIndex('ttl_admin_activity_read_event');
      if (
        (await auditLog.indexes()).some(
          (index) => 'expireAfterSeconds' in index,
        )
      ) {
        throw new Error('The audit log still has a TTL index.');
      }
    }, RECORDED_BOOT_HOOK_TIMEOUT_MS);

    afterAll(async () => {
      await side?.close();
    });

    async function run(
      stepName: string,
      req: RecordedRequest,
      opts: StepOptions = {},
    ): Promise<void> {
      // A step's world replaces the main one whole: a list it leaves out is empty.
      const world = opts.world ?? PAGES;
      await replaceRows(side, collectionOf(User.name), world.users ?? []);
      await replaceRows(
        side,
        collectionOf(UserMyCashback.name),
        world.cashbacks ?? [],
      );
      standIn = undefined;
      pinObjectIds();
      setStepClock(stepName, STEP_BASE);
      await asCaller(caller, opts.as ?? {}, async () => {
        const go = () => replay(stepName, req);
        await (opts.around ? opts.around(go) : go());
      });
    }

    const numbers = new Set<number>();
    const step = (
      stepName: string,
      req: RecordedRequest,
      opts: StepOptions = {},
    ) => {
      const number = Number.parseInt(stepName, 10);
      if (Number.isNaN(number) || numbers.has(number)) {
        throw new Error(
          `Step "${stepName}" needs a number of its own: the number is its clock.`,
        );
      }
      numbers.add(number);
      it(stepName, () => run(stepName, req, opts));
    };

    /** The nth call of `model[method]` fails when it runs (see `storeFailures`). */
    const failOn =
      (
        model: { name: string },
        method: string,
        nth = 1,
        options?: Parameters<typeof failures.failOn>[3],
      ): Install =>
      () =>
        failures.failOn(model, method, nth, options);

    /** The nth call of a service method rejects, as a store that is down does. */
    const failService =
      (target: object, method: string, nth = 1): Install =>
      () => {
        const spy = rejectCalls(target, method, [nth]);
        return () => spy.mockRestore();
      };

    /** The `UserService` stand-in answers `value` instead of reading. */
    const standInAnswers =
      (value: unknown): Install =>
      () => {
        standIn = async () => value;
        return () => {
          standIn = undefined;
        };
      };

    /** The `UserService` stand-in fails with `error`. */
    const standInFails =
      (error: Error): Install =>
      () => {
        standIn = () => Promise.reject(error);
        return () => {
          standIn = undefined;
        };
      };

    const accountModel = { name: UserMyCashback.name };
    const memberModel = { name: User.name };
    const audit = AdminActivityService.prototype;

    // ======================================================================
    // POST /admin/update-user/:id
    // ======================================================================
    describe('POST /admin/update-user/:id', () => {
      const member = (n: number) => hex(userId(n));
      const BELOW = hex(userId(0));
      const ABOVE = hex(userId(60));
      const mobile = (value: unknown) => ({ mobile: value });
      const on = (change: Row): StepOptions => ({ ...members, as: change });
      const own = (email: unknown) => on({ email });

      // The member is found and the mobile is no change: the stored row is the
      // answer, and nothing is written.
      step(
        '100-same-mobile-returns-the-member',
        updateUser(member(1), mobile('0800000001')),
        members,
      );
      step(
        '101-padding-around-the-sent-mobile-is-no-change',
        updateUser(member(1), mobile(' 0800000001 ')),
        members,
      );
      step(
        '102-padding-around-the-stored-mobile-is-no-change',
        updateUser(member(6), mobile('0800000006')),
        members,
      );
      step(
        '103-plus-prefixed-mobile-returns-the-member',
        updateUser(member(2), mobile('+66800000002')),
        members,
      );
      step(
        '104-head-office-reads-a-vietnamese-member',
        updateUser(member(3), mobile('+84900000003')),
        members,
      );
      step(
        '105-member-with-no-mobile-and-a-blank-sent-mobile-is-no-change',
        updateUser(member(7), mobile('   ')),
        members,
      );
      // A different mobile is refused, whatever the member.
      step(
        '106-changed-mobile-is-refused',
        updateUser(member(1), mobile('0800000099')),
        members,
      );
      step(
        '107-same-number-in-another-format-is-a-change',
        updateUser(member(1), mobile('+66800000001')),
        members,
      );
      step(
        '108-inner-space-is-a-change',
        updateUser(member(1), mobile('080 0000001')),
        members,
      );
      step(
        '109-member-with-no-mobile-and-a-sent-mobile-is-a-change',
        updateUser(member(7), mobile('0800000007')),
        members,
      );
      // The body.
      step('110-no-body-is-refused', updateUser(member(1)), members);
      step('111-empty-body-is-refused', updateUser(member(1), {}), members);
      step(
        '112-empty-mobile-is-refused',
        updateUser(member(1), mobile('')),
        members,
      );
      step(
        '113-number-mobile-is-refused',
        updateUser(member(1), mobile(123)),
        members,
      );
      step(
        '114-null-mobile-is-refused',
        updateUser(member(1), mobile(null)),
        members,
      );
      step(
        '115-list-mobile-is-refused',
        updateUser(member(1), mobile(['0800000001'])),
        members,
      );
      step(
        '116-unknown-field-is-refused',
        updateUser(member(1), { mobile: '0800000001', role: 'superadmin' }),
        members,
      );
      // The id.
      step(
        '117-text-id-is-refused',
        updateUser('not-an-object-id', mobile('0800000001')),
        members,
      );
      step(
        '118-short-id-is-refused',
        updateUser(member(1).slice(0, 22), mobile('0800000001')),
        members,
      );
      step(
        '119-twelve-character-id-is-refused',
        updateUser('abcdefghijkl', mobile('0800000001')),
        members,
      );
      step(
        '120-padded-id-is-refused',
        updateUser(` ${member(1)} `, mobile('0800000001')),
        members,
      );
      step(
        '121-unknown-id-below-the-stored-members-is-not-found-whatever-the-mobile',
        updateUser(BELOW, mobile('0800000001')),
        members,
      );
      step(
        '122-unknown-id-above-the-stored-members-is-not-found',
        updateUser(ABOVE, mobile('+66800000002')),
        members,
      );
      step(
        '123-upper-case-id-finds-the-member',
        updateUser(member(10).toUpperCase(), mobile('0800000010')),
        members,
      );
      // The scope: the member's market must be one of the admin's.
      step(
        '130-country-admin-reads-a-member-of-its-market',
        updateUser(member(1), mobile('0800000001')),
        on(THAILAND),
      );
      step(
        '131-country-admin-is-refused-a-member-of-another-market',
        updateUser(member(3), mobile('+84900000003')),
        on(THAILAND),
      );
      step(
        '132-country-admin-is-refused-a-member-with-no-market',
        updateUser(member(4), mobile('0800000004')),
        on(THAILAND),
      );
      step(
        '133-country-admin-is-refused-a-member-with-a-blank-market',
        updateUser(member(5), mobile('0800000005')),
        on(THAILAND),
      );
      step(
        '134-region-admin-reads-a-member-of-the-region',
        updateUser(member(1), mobile('0800000001')),
        on(REGION),
      );
      step(
        '135-region-admin-reads-a-vietnamese-member',
        updateUser(member(3), mobile('+84900000003')),
        on(REGION),
      );
      step(
        '136-region-admin-is-refused-a-member-outside-the-region',
        updateUser(member(10), mobile('0800000010')),
        on(REGION),
      );
      step(
        '137-region-with-no-country-is-refused',
        updateUser(member(1), mobile('0800000001')),
        on(EMPTY_REGION),
      );
      step(
        '138-country-admin-with-no-country-is-refused',
        updateUser(member(1), mobile('0800000001')),
        on(NO_COUNTRIES),
      );
      step(
        '139-unknown-id-is-not-found-before-the-scope-is-read',
        updateUser(BELOW, mobile('0800000001')),
        on(THAILAND),
      );
      // The admin's own member account: the admin's address against the
      // member's, folded as `approvalEmailKey` folds it. The default caller has
      // no address claim at all.
      step(
        '140-own-address-is-refused',
        updateUser(member(8), mobile('0800000008')),
        own('own-admin@example.invalid'),
      );
      step(
        '141-own-address-with-a-plus-tag-is-refused',
        updateUser(member(8), mobile('0800000008')),
        own('own-admin+ops@example.invalid'),
      );
      step(
        '142-own-address-in-another-case-is-refused',
        updateUser(member(8), mobile('0800000008')),
        own('OWN-Admin@Example.Invalid'),
      );
      step(
        '143-own-address-with-padding-is-refused',
        updateUser(member(8), mobile('0800000008')),
        own('  own-admin@example.invalid  '),
      );
      // A Gmail address ignores dots, and googlemail.com is Gmail. The local
      // part holds a hyphen, which no Gmail mailbox can: the address is synthetic.
      step(
        '144-gmail-dots-fold-so-the-member-is-refused',
        updateUser(member(11), mobile('0800000011')),
        own('synthetic-ownadmin@gmail.com'),
      );
      step(
        '145-googlemail-folds-into-gmail-so-the-member-is-refused',
        updateUser(member(11), mobile('0800000011')),
        own('synthetic-own.admin@googlemail.com'),
      );
      step(
        '146-dots-count-outside-gmail-so-the-member-is-not-refused',
        updateUser(member(12), mobile('0800000012')),
        own('ownadmin@example.invalid'),
      );
      step(
        '147-another-address-is-not-refused',
        updateUser(member(8), mobile('0800000008')),
        own('other-admin@example.invalid'),
      );
      step(
        '148-admin-with-no-address-claim-is-not-refused',
        updateUser(member(8), mobile('0800000008')),
        members,
      );
      step(
        '149-blank-admin-address-is-not-refused',
        updateUser(member(8), mobile('0800000008')),
        own('   '),
      );
      step(
        '150-member-with-no-address-is-not-refused',
        updateUser(member(13), mobile('0800000013')),
        own('own-admin@example.invalid'),
      );
      step(
        '151-scope-is-checked-before-the-own-address',
        updateUser(member(14), mobile('0800000014')),
        on({ ...THAILAND, email: 'own-vn@example.invalid' }),
      );
      step(
        '152-padded-stored-address-is-the-own-address',
        updateUser(member(15), mobile('0800000015')),
        own('own-padded@example.invalid'),
      );
      // Two refusals true at once: the earlier check answers, so the order is
      // pinned. A changed mobile (member 3 stores +84900000003, member 8
      // 0800000008) still answers the scope and the own-address 403: with the
      // mobile read first, 400 against 403 would tell a country team whether a
      // guessed number is the stored mobile of a member outside its markets.
      step(
        '153-country-admin-is-refused-a-member-of-another-market-whatever-the-mobile',
        updateUser(member(3), mobile('0800000099')),
        on(THAILAND),
      );
      step(
        '154-own-address-is-refused-whatever-the-mobile',
        updateUser(member(8), mobile('0800000099')),
        own('own-admin@example.invalid'),
      );
      // The role: Super Admin only (`@Roles('superadmin')`, read by the
      // class-level RolesGuard; the method's own `@UseGuards(AuthAdminGuard)`
      // adds no refusal).
      for (const [n, name, change] of [
        [160, 'admin', ADMIN],
        [161, 'approver', APPROVER],
        [162, 'support', SUPPORT],
        [163, 'viewer', VIEWER],
        [164, 'custom-role-with-permissions', CUSTOM(['users:write'])],
        [165, 'unknown-role', UNKNOWN_ROLE],
        [166, 'missing-role-read-as-a-viewer', NO_ROLE],
      ] as const) {
        step(
          `${n}-${name}-is-refused-and-nothing-is-read`,
          updateUser(member(1), mobile('0800000001')),
          on(change),
        );
      }
      step(
        '168-missing-subject-is-refused-before-any-read',
        updateUser(member(1), mobile('0800000001')),
        on(NO_SUBJECT),
      );
      step(
        '169-failed-member-read-answers-500',
        updateUser(member(1), mobile('0800000001')),
        { ...members, around: withInstalled(failOn(memberModel, 'findById')) },
      );
    });

    // ======================================================================
    // GET /admin/get-mycashback-user/:id
    // ======================================================================
    describe('GET /admin/get-mycashback-user/:id', () => {
      const account = (n: number) => hex(cashbackId(n));
      const member = (n: number) => hex(userId(n));
      const BELOW = hex(cashbackId(0));
      const ABOVE = hex(cashbackId(90));
      const read = (opts: StepOptions = {}): StepOptions => ({
        ...detailWorld,
        ...opts,
      });

      // Head office reads an account by its own id: one read, no owner read.
      step(
        '200-viewer-reads-a-profile-and-the-read-is-logged',
        detail(account(2)),
        read({ as: VIEWER }),
      );
      step(
        '201-support-reads-a-profile',
        detail(account(2)),
        read({ as: SUPPORT }),
      );
      step(
        '202-approver-reads-a-profile',
        detail(account(2)),
        read({ as: APPROVER }),
      );
      // What the profile keeps of the buyer token and of every credential.
      step(
        '203-token-of-five-characters-keeps-its-last-four',
        detail(account(4)),
        read(),
      );
      step(
        '204-token-of-four-characters-previews-an-ellipsis-only',
        detail(account(3)),
        read(),
      );
      step(
        '205-token-of-one-character-previews-an-ellipsis-only',
        detail(account(11)),
        read(),
      );
      step('206-blank-token-has-no-preview', detail(account(5)), read());
      step('207-empty-token-has-no-preview', detail(account(6)), read());
      step(
        '208-padded-token-is-trimmed-before-the-preview',
        detail(account(7)),
        read(),
      );
      step('209-number-token-has-no-preview', detail(account(10)), read());
      step(
        '210-credential-keys-are-dropped-and-the-token-replaces-a-stored-preview',
        detail(account(8)),
        read(),
      );
      step('211-no-token-keeps-the-stored-preview', detail(account(9)), read());
      // The id: only 24 hex characters, trimmed, in any case, is read.
      step('212-padded-id-is-trimmed', detail(` ${account(2)} `), read());
      step(
        '213-upper-case-id-finds-the-profile',
        detail(account(11).toUpperCase()),
        read(),
      );
      step(
        '214-text-id-is-an-empty-list-and-reads-nothing',
        detail('abc'),
        read(),
      );
      step(
        '215-twelve-character-id-is-an-empty-list-and-reads-nothing',
        detail('abcdefghijkl'),
        read(),
      );
      step(
        '216-twenty-three-hex-characters-are-an-empty-list',
        detail(account(2).slice(0, 23)),
        read(),
      );
      step(
        '217-twenty-five-hex-characters-are-an-empty-list',
        detail(`${account(2)}0`),
        read(),
      );
      step(
        '218-twenty-four-characters-that-are-not-hex-are-an-empty-list',
        detail('z'.repeat(24)),
        read(),
      );
      // An id no account has is tried as a member id (the fallback); a member
      // no one holds is `Unauthorized` there and an empty list here.
      step(
        '219-unknown-id-below-the-stored-accounts-is-an-empty-list',
        detail(BELOW),
        read(),
      );
      step(
        '220-unknown-id-above-the-stored-accounts-is-an-empty-list',
        detail(ABOVE),
        read(),
      );
      step(
        '221-member-id-answers-the-members-linked-account',
        detail(member(12)),
        read(),
      );
      step(
        '222-member-with-two-links-answers-both-by-id-order',
        detail(member(5)),
        read(),
      );
      step(
        '223-member-with-a-dangling-link-answers-an-empty-list',
        detail(member(6)),
        read(),
      );
      step(
        '224-unlinked-member-answers-an-empty-list',
        detail(member(7)),
        read(),
      );
      step(
        '225-member-with-no-link-field-answers-an-empty-list',
        detail(member(8)),
        read(),
      );
      step(
        '226-member-with-odd-link-entries-reads-the-one-valid-id',
        detail(member(9)),
        read(),
      );
      step(
        '227-padded-member-id-is-trimmed-before-the-fallback',
        detail(` ${member(12)} `),
        read(),
      );
      // Answers the fallback never gives today, to record how the route reads
      // each shape. The member is read for real (the first command), the
      // service's answer is the stand-in's.
      const single = {
        _id: 'synthetic-stand-in-account',
        buyerId: 'synthetic-buyer-stand-in',
        buyerToken: 'synthetic-buyer-token-9999',
        withdrawalPassword: 'synthetic-hash-never-returned',
        secretLegacyNote: 'synthetic-secret',
        email: 'stand-in@example.invalid',
      };
      step(
        '228-stand-in-answering-one-account-is-wrapped-in-a-list',
        detail(member(12)),
        read({
          around: withInstalled(standInAnswers({ userMyCashback: single })),
        }),
      );
      step(
        '229-stand-in-answering-no-accounts-is-an-empty-list',
        detail(member(12)),
        read({
          around: withInstalled(standInAnswers({ userMyCashback: null })),
        }),
      );
      step(
        '230-stand-in-answering-an-empty-list-is-an-empty-list',
        detail(member(12)),
        read({ around: withInstalled(standInAnswers({ userMyCashback: [] })) }),
      );
      step(
        '231-stand-in-answering-nothing-is-an-empty-list',
        detail(member(12)),
        read({ around: withInstalled(standInAnswers(null)) }),
      );
      step(
        '232-stand-in-failing-is-not-swallowed',
        detail(member(12)),
        read({
          around: withInstalled(standInFails(new Error('stand-in down'))),
        }),
      );
      // A country team reads an account only through its owner's market, and
      // never an account no one holds.
      step(
        '240-country-admin-reads-a-profile-held-by-a-member-of-its-market',
        detail(account(2)),
        read({ as: THAILAND }),
      );
      step(
        '241-country-admin-is-refused-a-profile-held-by-a-member-of-another-market',
        detail(account(15)),
        read({ as: THAILAND }),
      );
      step(
        '242-country-admin-is-refused-a-profile-whose-member-has-no-market',
        detail(account(14)),
        read({ as: THAILAND }),
      );
      step(
        '243-country-admin-is-refused-a-profile-whose-member-has-a-blank-market',
        detail(account(13)),
        read({ as: THAILAND }),
      );
      step(
        '244-country-admin-is-refused-an-unlinked-profile',
        detail(account(12)),
        read({ as: THAILAND }),
      );
      step(
        '245-region-admin-reads-a-profile-held-by-a-member-of-the-region',
        detail(account(2)),
        read({ as: REGION }),
      );
      step(
        '246-region-admin-is-refused-an-unlinked-profile',
        detail(account(12)),
        read({ as: REGION }),
      );
      step(
        '247-region-admin-reads-a-profile-held-by-a-vietnamese-member',
        detail(account(15)),
        read({ as: REGION }),
      );
      step(
        '248-region-with-no-country-is-refused',
        detail(account(2)),
        read({ as: EMPTY_REGION }),
      );
      step(
        '249-country-admin-with-no-country-is-refused',
        detail(account(2)),
        read({ as: NO_COUNTRIES }),
      );
      // The same scope on the fallback, where the member is read first and the
      // refusal is never swallowed.
      step(
        '250-country-admin-reads-the-linked-accounts-of-a-member-of-its-market',
        detail(member(5)),
        read({ as: THAILAND }),
      );
      step(
        '251-country-admin-is-refused-a-member-of-another-market',
        detail(member(10)),
        read({ as: THAILAND }),
      );
      step(
        '252-member-with-no-stored-market-reads-as-the-default-market-on-the-fallback',
        detail(member(11)),
        read({ as: THAILAND }),
      );
      step(
        '255-country-admin-is-refused-a-member-with-a-blank-market',
        detail(member(3)),
        read({ as: THAILAND }),
      );
      step(
        '253-region-admin-reads-the-linked-accounts-of-a-member-in-the-region',
        detail(member(5)),
        read({ as: REGION }),
      );
      step(
        '254-head-office-reads-the-linked-account-of-a-vietnamese-member',
        detail(member(10)),
        read(),
      );
      // The role and the subject.
      step(
        '260-custom-role-is-refused-and-nothing-is-read',
        detail(account(2)),
        read({ as: CUSTOM(['users:read']) }),
      );
      step(
        '261-unknown-role-is-refused',
        detail(account(2)),
        read({ as: UNKNOWN_ROLE }),
      );
      step(
        '262-admin-with-no-role-reads-as-a-viewer',
        detail(account(2)),
        read({ as: NO_ROLE }),
      );
      step(
        '263-missing-subject-answers-401-after-the-read-and-writes-no-row',
        detail(account(2)),
        read({ as: NO_SUBJECT }),
      );
      step(
        '264-agent-header-marks-the-read-row',
        detail(account(2), { [AGENT_HEADER]: 'webmcp' }),
        read(),
      );
      step(
        '265-other-agent-header-value-is-ignored',
        detail(account(2), { [AGENT_HEADER]: 'other' }),
        read(),
      );
      // Failures: each read fails alone, and nothing is swallowed.
      step('270-failed-profile-read-answers-500', detail(account(2)), {
        ...detailWorld,
        around: withInstalled(failOn(accountModel, 'findById')),
      });
      step('271-failed-owner-read-answers-500', detail(account(2)), {
        ...detailWorld,
        as: THAILAND,
        around: withInstalled(failOn(memberModel, 'findOne')),
      });
      step(
        '272-failed-audit-write-answers-500-after-the-read',
        detail(account(2)),
        {
          ...detailWorld,
          around: withInstalled(failService(audit, 'appendRead')),
        },
      );
      step('273-failed-fallback-member-read-answers-500', detail(member(12)), {
        ...detailWorld,
        around: withInstalled(failOn(memberModel, 'findOne')),
      });
      step('274-failed-fallback-account-read-answers-500', detail(member(12)), {
        ...detailWorld,
        around: withInstalled(failOn(accountModel, 'find')),
      });
    });

    // ======================================================================
    // GET and POST /admin/list-mycashback-users, GET .../summary
    // ======================================================================
    describe('the list and its counts', () => {
      type Site = 'post' | 'get' | 'summary';
      const EVERY_SITE: readonly Site[] = ['post', 'get', 'summary'];
      const LIST_ONLY: readonly Site[] = ['post', 'get'];
      const FIRST: Record<Site, number> = { post: 300, get: 400, summary: 500 };
      const requestAt = (site: Site, params: Row): RecordedRequest =>
        site === 'post'
          ? listPost(params)
          : site === 'get'
            ? listGet(params)
            : summary(params);

      /**
       * One case, at each site that reads it. The step number is the site's
       * hundred plus `k`, so a case is the same offset on every site; the
       * summary reads the case's search and ban filter only (its page, size,
       * sort and status are validated and then ignored).
       */
      function cases(
        list: Array<{
          k: number;
          slug: string;
          params?: Row;
          sites?: readonly Site[];
          opts?: StepOptions;
        }>,
      ): void {
        for (const { k, slug, params = {}, sites = EVERY_SITE, opts } of list) {
          for (const site of sites) {
            step(
              `${FIRST[site] + k}-${site}-${slug}`,
              requestAt(site, params),
              opts,
            );
          }
        }
      }

      const world = (w: MyCashbackWorld): StepOptions => ({ world: w });
      const searchWorld = world(SEARCH);

      // -- the page: defaults, bounds and what the page holds
      cases([
        { k: 0, slug: 'defaults' },
        {
          k: 1,
          slug: 'page-2-is-the-partial-last-page',
          params: { page: 2 },
          sites: LIST_ONLY,
        },
        {
          k: 2,
          slug: 'page-3-is-past-the-last-page',
          params: { page: 3 },
          sites: LIST_ONLY,
        },
        {
          k: 3,
          slug: 'limit-1',
          params: { page: 1, limit: 1 },
          sites: LIST_ONLY,
        },
        {
          k: 4,
          slug: 'limit-2-page-2',
          params: { limit: 2, page: 2 },
          sites: LIST_ONLY,
        },
        {
          k: 5,
          slug: 'limit-100-is-the-largest-page',
          params: { limit: 100 },
          sites: LIST_ONLY,
        },
        {
          k: 6,
          slug: 'page-10000-is-the-last-page-number',
          params: { page: 10000, limit: 100 },
          sites: LIST_ONLY,
        },
        {
          k: 7,
          slug: 'numbers-sent-as-text-are-numbers',
          params: { page: '2', limit: '5' },
        },
        {
          k: 8,
          slug: 'no-account-is-an-empty-page-with-no-link-read',
          sites: LIST_ONLY,
          opts: world({ users: [], cashbacks: [] }),
        },
        {
          k: 9,
          slug: 'null-values-are-left-out',
          params: {
            page: null,
            limit: null,
            search: null,
            sort: null,
            status: null,
            banned: null,
          },
          sites: ['post'],
        },
        { k: 10, slug: 'page-0-is-refused', params: { page: 0 } },
        { k: 11, slug: 'page-10001-is-refused', params: { page: 10001 } },
        { k: 12, slug: 'page-1.5-is-refused', params: { page: 1.5 } },
        { k: 13, slug: 'page-text-is-refused', params: { page: 'abc' } },
        { k: 14, slug: 'limit-0-is-refused', params: { limit: 0 } },
        { k: 15, slug: 'limit-101-is-refused', params: { limit: 101 } },
        { k: 16, slug: 'limit-text-is-refused', params: { limit: 'abc' } },
        { k: 17, slug: 'limit-1.5-is-refused', params: { limit: 1.5 } },
        { k: 18, slug: 'negative-page-is-refused', params: { page: -1 } },
        { k: 19, slug: 'negative-limit-is-refused', params: { limit: -1 } },
      ]);

      // -- the sort
      cases([
        {
          k: 20,
          slug: 'sort-empty-string-is-newest-first',
          params: { sort: '' },
          sites: LIST_ONLY,
        },
        {
          k: 21,
          slug: 'sort-newest',
          params: { sort: 'newest' },
          sites: LIST_ONLY,
        },
        {
          k: 22,
          slug: 'sort-name-by-three-keys',
          params: { sort: 'name', limit: 100 },
          sites: LIST_ONLY,
          opts: world(NAMES),
        },
        {
          k: 23,
          slug: 'sort-name-page-2-limit-4',
          params: { sort: 'name', page: 2, limit: 4 },
          sites: LIST_ONLY,
          opts: world(NAMES),
        },
        {
          k: 24,
          slug: 'sort-balance-sums-every-currency',
          params: { sort: 'balance', limit: 100 },
          sites: LIST_ONLY,
          opts: world(BALANCES),
        },
        {
          k: 25,
          slug: 'sort-balance-page-2-limit-4',
          params: { sort: 'balance', page: 2, limit: 4 },
          sites: LIST_ONLY,
          opts: world(BALANCES),
        },
        { k: 26, slug: 'unknown-sort-is-refused', params: { sort: 'oldest' } },
        {
          k: 27,
          slug: 'link-flags-cover-the-page-only',
          params: { limit: 3, page: 5 },
          sites: LIST_ONLY,
        },
      ]);

      // -- the status
      cases([
        {
          k: 28,
          slug: 'status-empty-string-reads-all',
          params: { status: '' },
          sites: LIST_ONLY,
        },
        {
          k: 29,
          slug: 'status-active-reads-false-null-and-missing',
          params: { status: 'active', limit: 100 },
          sites: LIST_ONLY,
        },
        {
          k: 30,
          slug: 'status-banned-reads-true-only',
          params: { status: 'banned', limit: 100 },
          sites: LIST_ONLY,
        },
        {
          k: 31,
          slug: 'status-linked-reads-the-linked-ids',
          params: { status: 'linked', limit: 100 },
        },
        {
          k: 32,
          slug: 'status-unlinked-reads-all-but-the-linked-ids',
          params: { status: 'unlinked', limit: 100 },
          sites: LIST_ONLY,
        },
        {
          k: 33,
          slug: 'status-linked-with-nobody-linked-reads-nothing',
          params: { status: 'linked' },
          sites: LIST_ONLY,
          opts: world(NO_LINKS),
        },
        {
          k: 34,
          slug: 'status-unlinked-with-nobody-linked-reads-all',
          params: { status: 'unlinked' },
          sites: LIST_ONLY,
          opts: world(NO_LINKS),
        },
        {
          k: 35,
          slug: 'status-linked-with-odd-link-entries',
          params: { status: 'linked', limit: 100 },
          opts: world(LINK_ODD),
        },
        {
          k: 36,
          slug: 'status-unlinked-with-odd-link-entries',
          params: { status: 'unlinked', limit: 100 },
          sites: LIST_ONLY,
          opts: world(LINK_ODD),
        },
        {
          k: 37,
          slug: 'status-in-capitals-is-refused',
          params: { status: 'LINKED' },
        },
        {
          k: 38,
          slug: 'unknown-status-is-refused',
          params: { status: 'pending' },
        },
        {
          k: 39,
          slug: 'status-with-padding-is-refused',
          params: { status: ' linked ' },
        },
      ]);

      // -- the ban filter, alone and with the status and the search
      cases([
        {
          k: 40,
          slug: 'banned-empty-string-reads-all',
          params: { banned: '' },
        },
        {
          k: 41,
          slug: 'banned-active',
          params: { banned: 'active', limit: 100 },
        },
        {
          k: 42,
          slug: 'banned-banned',
          params: { banned: 'banned', limit: 100 },
        },
        {
          k: 43,
          slug: 'unknown-banned-value-is-refused',
          params: { banned: 'yes' },
        },
        {
          k: 44,
          slug: 'unlinked-and-banned-compose',
          params: { status: 'unlinked', banned: 'banned', limit: 100 },
        },
        {
          k: 45,
          slug: 'banned-wins-over-status-active',
          params: { status: 'active', banned: 'banned', limit: 100 },
        },
        {
          k: 46,
          slug: 'banned-wins-over-status-banned',
          params: { status: 'banned', banned: 'active', limit: 100 },
        },
        {
          k: 47,
          slug: 'linked-and-active-compose',
          params: { status: 'linked', banned: 'active', limit: 100 },
        },
        {
          k: 48,
          slug: 'search-and-banned-active-compose',
          params: { search: 'sharedname', banned: 'active' },
          opts: searchWorld,
        },
        {
          k: 49,
          slug: 'search-and-banned-banned-compose',
          params: { search: 'sharedname', banned: 'banned' },
          opts: searchWorld,
        },
      ]);

      // -- the search: each branch of the `$or` has an account only it finds
      cases([
        {
          k: 50,
          slug: 'search-empty-string-reads-all',
          params: { search: '' },
          opts: searchWorld,
        },
        {
          k: 51,
          slug: 'search-blank-reads-all',
          params: { search: '   ' },
          opts: searchWorld,
        },
        {
          k: 52,
          slug: 'search-is-trimmed',
          params: { search: '  alpha-mail  ' },
          opts: searchWorld,
        },
        {
          k: 53,
          slug: 'email-branch-alone-in-capitals',
          params: { search: 'ALPHA-MAIL' },
          opts: searchWorld,
        },
        {
          k: 54,
          slug: 'phone-branch-alone',
          params: { search: '0800200777ext1' },
          opts: searchWorld,
        },
        {
          k: 55,
          slug: 'buyer-id-branch-alone',
          params: { search: 'buyer-only-nine' },
          opts: searchWorld,
        },
        {
          k: 56,
          slug: 'first-name-branch-alone',
          params: { search: 'firstonly' },
          opts: searchWorld,
        },
        {
          k: 57,
          slug: 'last-name-branch-alone',
          params: { search: 'lastonly' },
          opts: searchWorld,
        },
        {
          k: 58,
          slug: 'id-branch-alone',
          params: { search: hex(cashbackId(26)) },
          opts: searchWorld,
        },
        {
          k: 59,
          slug: 'id-branch-alone-in-capitals',
          params: { search: hex(cashbackId(26)).toUpperCase() },
          opts: searchWorld,
        },
        {
          k: 60,
          slug: 'publisher-branch-alone',
          params: { search: hex(publisherId(7)) },
          opts: searchWorld,
        },
        {
          k: 61,
          slug: 'unknown-id-below-the-stored-accounts-reads-nothing',
          params: { search: hex(cashbackId(0)) },
          opts: searchWorld,
        },
        {
          k: 62,
          slug: 'twelve-characters-are-text-not-an-id',
          params: { search: 'abcdefghijkl' },
          opts: searchWorld,
        },
        {
          k: 63,
          slug: 'twenty-four-characters-that-are-not-hex-are-text',
          params: { search: 'g'.repeat(24) },
          opts: searchWorld,
        },
        {
          k: 64,
          slug: 'dot-star-is-literal-text',
          params: { search: 'a.*' },
          opts: searchWorld,
        },
        {
          k: 65,
          slug: 'brackets-are-literal-text',
          params: { search: '([' },
          opts: searchWorld,
        },
        {
          k: 66,
          slug: '100-characters-find-the-name-and-not-its-twin',
          params: { search: LONG_NAME },
          opts: searchWorld,
        },
        {
          k: 67,
          slug: '100-characters-with-padding-are-trimmed',
          params: { search: `  ${LONG_NAME.slice(0, 98)}` },
          opts: searchWorld,
        },
        {
          k: 68,
          slug: '101-characters-are-refused',
          params: { search: 'y'.repeat(101) },
          opts: searchWorld,
        },
        {
          k: 69,
          slug: 'several-matches-read-newest-first',
          params: { search: 'sharedname' },
          opts: searchWorld,
        },
        {
          k: 70,
          slug: 'search-and-linked-compose',
          params: { search: 'sharedname', status: 'linked' },
          opts: searchWorld,
        },
        {
          k: 71,
          slug: 'search-with-an-at-sign-is-an-email-kind',
          params: { search: 'alpha-mail@example' },
          opts: searchWorld,
        },
        {
          k: 72,
          slug: 'number-search-is-refused',
          params: { search: 123 },
          sites: ['post'],
          opts: searchWorld,
        },
        {
          k: 73,
          slug: 'search-of-eight-digits-is-a-phone-kind',
          params: { search: '12345678' },
          sites: ['post'],
          opts: searchWorld,
        },
        {
          k: 74,
          slug: 'search-of-seven-digits-is-a-text-kind',
          params: { search: '1234567' },
          sites: ['post'],
          opts: searchWorld,
        },
        {
          k: 75,
          slug: 'search-matching-nothing-is-an-empty-page',
          params: { search: 'no-such-account-text' },
          opts: searchWorld,
        },
      ]);

      // -- more than a page, and ties
      cases([
        {
          k: 76,
          slug: 'limit-100-with-101-accounts-reads-100',
          params: { limit: 100 },
          sites: LIST_ONLY,
          opts: world(HUNDRED_AND_ONE),
        },
        {
          k: 77,
          slug: 'page-2-of-101-accounts-reads-one',
          params: { limit: 100, page: 2 },
          sites: LIST_ONLY,
          opts: world(HUNDRED_AND_ONE),
        },
        {
          k: 78,
          slug: 'matched-ids-stop-at-100-newest-then-by-id',
          params: { search: 'capmatch' },
          sites: ['summary'],
          opts: world(CAP_TIES),
        },
        {
          k: 79,
          slug: 'matched-ids-in-two-instants-by-id-descending',
          params: { search: 'tiematch' },
          sites: ['summary'],
          opts: world(TIES),
        },
        { k: 99, slug: 'unknown-field-is-refused', params: { market: 'TH' } },
      ]);

      // -- the balance sort sends the filter into its pipeline
      for (const [site, first] of [
        ['post', 700],
        ['get', 800],
      ] as const) {
        step(
          `${first}-${site}-balance-sort-with-status-linked`,
          requestAt(site, { sort: 'balance', status: 'linked', limit: 100 }),
        );
        step(
          `${first + 1}-${site}-balance-sort-with-unlinked-and-banned`,
          requestAt(site, {
            sort: 'balance',
            status: 'unlinked',
            banned: 'banned',
            limit: 100,
          }),
        );
        step(
          `${first + 2}-${site}-balance-sort-with-search-and-banned-active`,
          requestAt(site, {
            sort: 'balance',
            search: 'sharedname',
            banned: 'active',
          }),
          searchWorld,
        );
      }

      // -- who may read, and what happens when a read fails
      const failing = (...installs: Install[]): StepOptions => ({
        around: withInstalled(...installs),
      });
      const call = (as: Row): StepOptions => ({ as });

      // POST
      step('380-post-viewer-reads-the-list', listPost({}), call(VIEWER));
      step('381-post-support-reads-the-list', listPost({}), call(SUPPORT));
      step('382-post-approver-reads-the-list', listPost({}), call(APPROVER));
      step(
        '383-post-admin-with-no-role-reads-as-a-viewer',
        listPost({}),
        call(NO_ROLE),
      );
      step(
        '384-post-custom-role-is-refused-and-nothing-is-read',
        listPost({}),
        call(CUSTOM(['users:read'])),
      );
      step(
        '385-post-unknown-role-is-refused',
        listPost({}),
        call(UNKNOWN_ROLE),
      );
      step(
        '386-post-country-admin-gets-an-empty-page-and-no-read',
        listPost({}),
        call(THAILAND),
      );
      step(
        '387-post-region-admin-gets-an-empty-page-and-no-read',
        listPost({}),
        call(REGION),
      );
      step(
        '388-post-region-with-no-country-gets-an-empty-page',
        listPost({}),
        call(EMPTY_REGION),
      );
      step(
        '389-post-country-admin-with-no-country-gets-an-empty-page',
        listPost({}),
        call(NO_COUNTRIES),
      );
      step(
        '390-post-missing-subject-answers-401-after-the-reads',
        listPost({}),
        call(NO_SUBJECT),
      );
      step(
        '391-post-failed-account-read-answers-500',
        listPost({}),
        failing(failOn(accountModel, 'find')),
      );
      step(
        '392-post-failed-count-answers-500',
        listPost({}),
        failing(failOn(accountModel, 'countDocuments')),
      );
      step(
        '393-post-failed-balance-pipeline-answers-500',
        listPost({ sort: 'balance' }),
        { ...world(BALANCES), ...failing(failOn(accountModel, 'aggregate')) },
      );
      step(
        '394-post-failed-balance-count-answers-500',
        listPost({ sort: 'balance' }),
        {
          ...world(BALANCES),
          ...failing(failOn(accountModel, 'countDocuments')),
        },
      );
      step(
        '395-post-failed-link-read-answers-500',
        listPost({ status: 'linked' }),
        failing(failOn(memberModel, 'distinct')),
      );
      step(
        '396-post-failed-page-link-lookup-answers-500',
        listPost({}),
        failing(failOn(memberModel, 'find')),
      );
      step(
        '397-post-failed-audit-write-answers-500-after-the-reads',
        listPost({}),
        failing(failService(audit, 'appendRead')),
      );
      step(
        '398-post-country-admin-with-a-search-gets-an-empty-page',
        listPost({ search: 'alpha-mail' }),
        { ...searchWorld, ...call(THAILAND) },
      );

      // GET
      step('480-get-viewer-reads-the-list', listGet({}), call(VIEWER));
      step(
        '481-get-custom-role-is-refused-and-nothing-is-read',
        listGet({}),
        call(CUSTOM(['users:read'])),
      );
      step(
        '482-get-country-admin-gets-an-empty-page-and-no-read',
        listGet({}),
        call(THAILAND),
      );
      step(
        '483-get-region-admin-gets-an-empty-page-and-no-read',
        listGet({}),
        call(REGION),
      );
      step(
        '484-get-missing-subject-answers-401-after-the-reads',
        listGet({}),
        call(NO_SUBJECT),
      );
      step(
        '485-get-agent-header-marks-the-read-row',
        listGet({}, { [AGENT_HEADER]: 'webmcp' }),
      );
      step(
        '486-get-failed-account-read-answers-500',
        listGet({}),
        failing(failOn(accountModel, 'find')),
      );
      step(
        '487-get-failed-count-answers-500',
        listGet({}),
        failing(failOn(accountModel, 'countDocuments')),
      );
      step(
        '488-get-failed-audit-write-answers-500-after-the-reads',
        listGet({}),
        failing(failService(audit, 'appendRead')),
      );
      step(
        '489-get-region-with-no-country-gets-an-empty-page',
        listGet({}),
        call(EMPTY_REGION),
      );

      // SUMMARY
      step('580-summary-viewer-reads-the-counts', summary({}), call(VIEWER));
      step(
        '581-summary-custom-role-is-refused-and-nothing-is-read',
        summary({}),
        call(CUSTOM(['users:read'])),
      );
      step(
        '582-summary-missing-subject-answers-401-and-reads-nothing',
        summary({}),
        call(NO_SUBJECT),
      );
      step(
        '583-summary-country-admin-gets-zero-counts-and-no-read',
        summary({ search: 'alpha-mail' }),
        { ...searchWorld, ...call(THAILAND) },
      );
      step(
        '584-summary-region-admin-gets-zero-counts-and-no-read',
        summary({}),
        call(REGION),
      );
      step(
        '585-summary-region-with-no-country-gets-zero-counts',
        summary({}),
        call(EMPTY_REGION),
      );
      step(
        '586-summary-country-admin-with-no-country-gets-zero-counts',
        summary({}),
        call(NO_COUNTRIES),
      );
      step(
        '587-summary-failed-link-read-answers-500-and-writes-no-row',
        summary({}),
        failing(failOn(memberModel, 'distinct')),
      );
      step(
        '588-summary-failed-linked-count-answers-500-and-writes-no-row',
        summary({}),
        failing(failOn(accountModel, 'countDocuments', 1)),
      );
      step(
        '589-summary-failed-unlinked-count-answers-500-and-writes-no-row',
        summary({}),
        failing(failOn(accountModel, 'countDocuments', 2)),
      );
      step(
        '590-summary-failed-banned-count-answers-500-and-writes-no-row',
        summary({}),
        failing(failOn(accountModel, 'countDocuments', 3)),
      );
      step(
        '591-summary-failed-matched-ids-read-answers-500-and-writes-no-row',
        summary({ search: 'sharedname' }),
        { ...searchWorld, ...failing(failOn(accountModel, 'find')) },
      );
      step(
        '592-summary-failed-audit-write-answers-500-after-the-reads',
        summary({}),
        failing(failService(audit, 'appendRead')),
      );
      step(
        '593-summary-other-agent-header-value-is-ignored',
        summary({}, { [AGENT_HEADER]: 'other' }),
      );
      step(
        '594-summary-ignores-status-page-limit-and-sort',
        summary({ status: 'linked', page: 2, limit: 1, sort: 'name' }),
      );
      step(
        '595-summary-agent-header-marks-the-read-row',
        summary({}, { [AGENT_HEADER]: 'webmcp' }),
      );
    });
  },
);
