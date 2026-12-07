import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import mongoose, { Types, type Connection } from 'mongoose';

import { ADMIN_AGENT_HEADER } from '@gogocash/contracts';

import { ADMIN_ACTIVITY_PORT_PROVIDER } from 'src/admin/activity/admin-activity.mongo.adapter';
import { AdminActivityService } from 'src/admin/activity/admin-activity.service';
import {
  AdminActivityEvent,
  AdminActivityEventSchema,
} from 'src/admin/activity/schemas/admin-activity-event.schema';
import { AuthAdminGuard } from 'src/admin/jwt-auth-admin.guard';
import { RolesGuard } from 'src/admin/roles.guard';
import { AdminScopeModule } from 'src/admin/scope/admin-scope.module';
import { RateLimitGuard } from 'src/auth/rate-limit.guard';
import { ReferralProgrammeService } from 'src/point/referral-programme.service';
import {
  ReferralPayout,
  ReferralPayoutSchema,
} from 'src/point/schemas/referral-payout.schema';
import { useAdminSlice } from 'src/test-support/admin-slice';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import {
  RECORDED_HQ_ADMIN,
  type EffectSource,
  type RecordedRequest,
} from 'src/test-support/recorded-response';
import { changedRowsIn } from 'src/test-support/recorded-rows';
import { User, UserSchema } from 'src/user/schemas/user.schema';
import {
  Conversion,
  ConversionSchema,
} from 'src/withdraw/schemas/conversion.schema';

import {
  failPromiseOn,
  failQueryOn,
  hexId,
  injectedFailures,
  loggedLines,
  plainRow,
  type Row,
  type Setup,
} from '../member-summary/testing/recorded-reads';
import { ReferralsController } from './referrals.controller';
import { ReferralsService } from './referrals.service';

/**
 * #6405 Part Q1d-1, PR A: what clients see from `GET /admin/referrals` (the
 * referral list), `GET /admin/referrals/user/:userId` (one member's Referrals
 * tab, the only route that takes the list's Conversions band and Joined
 * window) and `GET /admin/referrals/:friendId/receipt`, recorded on the code
 * BEFORE the nine `referrals.service.ts` calls of `findAll`,
 * `friendIdsInBand` and `getReceipt` move behind the data-access layer (PR B).
 * The tab's own four reads (`getUserSummary`, `friendTotals`) are recorded
 * with it and move in a later slice. The real controller
 * and service on a real MongoDB (`npm run test:mongo`; skipped unless
 * QA_LOCAL_MONGO_URI is a loopback URI), a frozen clock, a stubbed
 * `AuthAdminGuard`, the real `RolesGuard` and a stubbed rate limit (a
 * recording run sends more than its 60 calls a minute). The referral
 * programme's settings are a stand-in: they stay a service after the move, and
 * the stand-in lets a step change the paying limit (`inviter_max_conversions`,
 * 3 unless a step says otherwise) or fail the settings read.
 *
 * Every step records the answer, every command sent to `users`,
 * `referralpayouts` and `conversions` (whole texts with their BSON types, see
 * `typedCommandLog`; the conversions read is the bonus-row read all three
 * routes make), the rows each step changed in those three
 * collections (none: both routes only read; read through a second connection
 * that does not monitor commands), the new rows in `admin_activity_events`,
 * every `Logger` line of all six levels and the failures it injected.
 *
 * Every row is synthetic: members start `d1a1`, payouts `d1a2`, bonus rows
 * `d1a3`, every email ends `@example.test`. Each step starts from the
 * state it names: the caller is a head-office Super Admin unless the step
 * changes it, the seeds are never changed by a step (a step that needs more
 * rows adds them and takes them away again), so a step runs alone as well as in
 * the whole file.
 */

const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

const at = (iso: string) => new Date(iso);
const uid = (n: number) => new Types.ObjectId(hexId('d1a1', n));
const pid = (n: number) => new Types.ObjectId(hexId('d1a2', n));
const cid = (n: number) => new Types.ObjectId(hexId('d1a3', n));
/** The id of member `n` as it is typed in a path or a query. */
const typed = (n: number) => hexId('d1a1', n);

/** Fields the driver adds per session or per connection, not the code. */
const SESSION_FIELDS = new Set(['lsid', 'txnNumber', '$clusterTime', '$db']);

type CommandEvent = {
  commandName: string;
  command: Record<string, unknown>;
  requestId: number;
};

/**
 * Every command a step sends to `collections`, as canonical Extended JSON of
 * the command read back unpromoted (the house recipe), so Int32, Double, Long
 * and Decimal128 stay apart and the field order is kept. Session fields are
 * left out. The texts are sorted: the reads of one step can go out in either
 * order. `end` waits until no command is in flight and none has started for
 * two 15 ms ticks, as the kit's `commandLog` does, so reads a failed step
 * left running are recorded too.
 */
function typedCommandLog(
  connection: () => Connection,
  collections: readonly string[],
): EffectSource {
  const { BSON } = mongoose.mongo;
  let seen: string[] = [];
  const pending = new Set<number>();
  let started = 0;
  const client = () => connection().getClient();
  const onStarted = (event: CommandEvent) => {
    const target = event.command[event.commandName];
    if (typeof target !== 'string' || !collections.includes(target)) return;
    started += 1;
    pending.add(event.requestId);
    const body = Object.fromEntries(
      Object.entries(event.command).filter(([key]) => !SESSION_FIELDS.has(key)),
    );
    const typed = BSON.EJSON.serialize(
      BSON.deserialize(BSON.serialize(body, { ignoreUndefined: false }), {
        promoteValues: false,
      }),
      { relaxed: false },
    );
    seen.push(`${event.commandName} ${target} ${JSON.stringify(typed)}`);
  };
  const onDone = (event: { requestId: number }) => {
    pending.delete(event.requestId);
  };
  const detach = () => {
    client().off('commandStarted', onStarted);
    client().off('commandSucceeded', onDone);
    client().off('commandFailed', onDone);
  };
  return {
    begin() {
      detach();
      seen = [];
      pending.clear();
      started = 0;
      client().on('commandStarted', onStarted);
      client().on('commandSucceeded', onDone);
      client().on('commandFailed', onDone);
    },
    async end() {
      let quiet = 0;
      for (let tick = 0; tick < 200 && quiet < 2; tick += 1) {
        const before = started;
        await new Promise((resolve) => setTimeout(resolve, 15));
        quiet = pending.size === 0 && started === before ? quiet + 1 : 0;
      }
      detach();
      return seen.splice(0).sort();
    },
  };
}

const USERS = 'users';
const PAYOUTS = 'referralpayouts';
const CONVERSIONS = 'conversions';

/** The three inviters: A (1) and B (2) in Thailand, C (3) in Vietnam. */
const INVITER_A = 1;
const INVITER_B = 2;
const INVITER_C = 3;

/** A member on their own firebase id, so no unique index meets another row. */
const member = (n: number, over: Row = {}): Row =>
  plainRow({
    _id: uid(n),
    id_firebase: `synthetic-firebase-d1a1-${n}`,
    email: `member-${n}@example.test`,
    username: `member-${n}`,
    referral_code: `D1A1CODE${n}`,
    market: 'TH',
    createdAt: at('2026-10-01T03:00:00.000Z'),
    updatedAt: at('2026-10-01T03:00:00.000Z'),
    ...over,
  });

/** A friend of inviter `of`, who joined at `joined`. */
const friend = (n: number, of: number, joined: string, over: Row = {}) =>
  member(n, {
    referred_by: typed(of),
    createdAt: at(joined),
    updatedAt: at(joined),
    ...over,
  });

const MEMBERS: Row[] = [
  member(INVITER_A, { username: 'inviter-a' }),
  member(INVITER_B, { username: 'inviter-b' }),
  member(INVITER_C, { username: 'inviter-c', market: 'VN' }),
  // 10: no payouts at all (band none).
  friend(10, INVITER_A, '2026-11-01T03:00:00.000Z'),
  // 11: one payout minted before the partner-paid cut-over and no bonus row,
  // so it reads as paid (band under the limit of 3).
  friend(11, INVITER_A, '2026-11-02T03:00:00.000Z'),
  // 12: a payout in every state: paid, waiting, voided, taken back for good,
  // taken back and still open, and a bonus status spelled "Paid " (band at
  // the limit: four count, the voided and the final one do not).
  friend(12, INVITER_A, '2026-11-03T03:00:00.000Z'),
  // 13: three paid payouts, exactly the limit.
  friend(13, INVITER_A, '2026-11-04T03:00:00.000Z'),
  // 14: joined at 00:00 on 10 Nov in Bangkok; a voided payout only (band
  // none); a username with a regex character in it.
  friend(14, INVITER_A, '2026-11-09T17:00:00.000Z', {
    username: 'dot.member',
  }),
  // 15: joined one millisecond before 00:00 on 10 Nov in Bangkok; a payout
  // minted after the cut-over with no bonus row: waiting, and a warning.
  friend(15, INVITER_A, '2026-11-09T16:59:59.999Z'),
  // 16: payouts whose amounts are negative, text or missing.
  friend(16, INVITER_B, '2026-11-05T03:00:00.000Z'),
  // 17: a lower-case market, which the list's exact `TH` does not match.
  friend(17, INVITER_B, '2026-11-06T03:00:00.000Z', { market: 'th' }),
  // 20: Vietnam, outside the list's one market.
  friend(20, INVITER_B, '2026-11-07T03:00:00.000Z', { market: 'VN' }),
  // 21: no market at all.
  friend(21, INVITER_B, '2026-11-08T03:00:00.000Z', { market: undefined }),
  // 22, 23: an inviter that is blank text, or null: not a referral.
  friend(22, INVITER_B, '2026-11-08T04:00:00.000Z', { referred_by: '' }),
  friend(23, INVITER_B, '2026-11-08T05:00:00.000Z', { referred_by: null }),
  // 24: a Thai friend of the Vietnamese inviter.
  friend(24, INVITER_C, '2026-11-10T03:00:00.000Z'),
  // 25: an inviter id that names no member.
  friend(25, 99, '2026-11-11T03:00:00.000Z'),
  // 26: no email, username, invite code or join time.
  friend(26, INVITER_A, '2026-11-12T03:00:00.000Z', {
    email: undefined,
    username: undefined,
    referral_code: undefined,
    createdAt: undefined,
  }),
];

/** A payout to inviter `of` for friend `to`, minted before the cut-over. */
const payout = (n: number, to: number, of: number, over: Row = {}): Row =>
  plainRow({
    _id: pid(n),
    referrer_id: uid(of),
    referee_id: uid(to),
    source_conversion_id: 7000 + n,
    source_payout_key: `d1a2-source-${n}`,
    source_amount: 200,
    source_net_cashback: 100.25,
    percent: 10,
    bonus_amount: 10.02,
    idempotency_key: `d1a2-payout-${n}`,
    createdAt: at('2026-10-20T03:00:00.000Z'),
    updatedAt: at('2026-10-20T03:00:00.000Z'),
    ...over,
  });

/** The bonus row of payout `n`, keyed by that payout's idempotency key. */
const bonusRow = (n: number, over: Row = {}): Row =>
  plainRow({
    _id: cid(n),
    referral_bonus_payout_key: `d1a2-payout-${n}`,
    conversion_status: 'approved',
    currency: 'THB',
    referral_bonus_settled_at: at('2026-11-03T05:00:00.000Z'),
    createdAt: at('2026-11-02T05:00:00.000Z'),
    updatedAt: at('2026-11-03T05:00:00.000Z'),
    ...over,
  });

const PAYOUT_ROWS: Row[] = [
  payout(1, 11, INVITER_A, { bonus_amount: 12.34 }),
  // 12's lines, minted after the cut-over, each with a bonus row.
  // The friend's cashback on 2 and 6 is stored past the satang, so the
  // receipt's total of what the friend received over the paid lines 2, 5, 6
  // and 7 differs when each line is cut before the sum (411.10) and when the
  // sum is cut (411.11).
  payout(2, 12, INVITER_A, {
    source_conversion_id: 7102,
    source_net_cashback: 100.255,
    createdAt: at('2026-11-02T03:00:00.000Z'),
  }),
  payout(3, 12, INVITER_A, {
    bonus_amount: 5.5,
    createdAt: at('2026-11-04T03:00:00.000Z'),
  }),
  payout(4, 12, INVITER_A, {
    bonus_amount: 3.33,
    createdAt: at('2026-11-05T03:00:00.000Z'),
  }),
  payout(5, 12, INVITER_A, {
    bonus_amount: 8.08,
    createdAt: at('2026-11-06T03:00:00.000Z'),
  }),
  payout(6, 12, INVITER_A, {
    bonus_amount: 6.06,
    source_net_cashback: 200.505,
    createdAt: at('2026-11-07T03:00:00.000Z'),
  }),
  payout(7, 12, INVITER_A, {
    bonus_amount: 1.01,
    source_net_cashback: 10.1,
    createdAt: at('2026-11-08T03:00:00.000Z'),
  }),
  payout(8, 14, INVITER_A, { voided_at: at('2026-10-25T03:00:00.000Z') }),
  payout(9, 13, INVITER_A),
  payout(10, 13, INVITER_A, { createdAt: at('2026-10-21T03:00:00.000Z') }),
  payout(11, 13, INVITER_A, { createdAt: at('2026-10-22T03:00:00.000Z') }),
  payout(12, 15, INVITER_A, {
    bonus_amount: 4.44,
    createdAt: at('2026-11-02T03:00:00.000Z'),
  }),
  // 16's lines: a negative bonus and cashback with no percent, amounts stored
  // as text, and a line with no mint time.
  payout(13, 16, INVITER_B, {
    bonus_amount: -5,
    source_net_cashback: -50,
    percent: undefined,
  }),
  payout(14, 16, INVITER_B, {
    bonus_amount: '7.5',
    source_net_cashback: '75',
  }),
  payout(15, 16, INVITER_B, {
    bonus_amount: undefined,
    source_net_cashback: undefined,
    createdAt: undefined,
  }),
  // A payout of a friend outside the list, which no step reads with it.
  payout(16, 20, INVITER_B),
];

const BONUS_ROWS: Row[] = [
  bonusRow(2),
  bonusRow(3, {
    conversion_status: 'pending',
    referral_bonus_settled_at: null,
  }),
  bonusRow(4, {
    conversion_status: 'rejected',
    referral_bonus_settled_at: null,
  }),
  bonusRow(5, {
    referral_bonus_reversal_final_at: at('2026-11-09T05:00:00.000Z'),
    currency: 'USD',
  }),
  bonusRow(6, {
    referral_bonus_settled_at: at('2026-11-07T05:00:00.000Z'),
    referral_bonus_reversal_open_at: at('2026-11-10T05:00:00.000Z'),
  }),
  bonusRow(7, {
    conversion_status: 'Paid ',
    referral_bonus_settled_at: undefined,
  }),
  // A bonus row whose key no payout carries.
  bonusRow(99, { referral_bonus_payout_key: 'd1a2-payout-orphan' }),
];

const list = (
  query = '',
  headers?: Record<string, string>,
): RecordedRequest => ({
  method: 'GET',
  path: `/admin/referrals${query ? `?${query}` : ''}`,
  ...(headers ? { headers } : {}),
});

/** One member's Referrals tab: who invited them, and their friends. */
const summary = (id: string, query = ''): RecordedRequest => ({
  method: 'GET',
  path: `/admin/referrals/user/${id}${query ? `?${query}` : ''}`,
});

const receipt = (id: string): RecordedRequest => ({
  method: 'GET',
  path: `/admin/referrals/${id}/receipt`,
});

type Step = {
  n: string;
  slug: string;
  request: RecordedRequest;
  setup?: Setup;
};

/**
 * The settings stand-in: the paying limit, or a failed read (noted as an
 * injected failure when the route calls it, not when the step is set up).
 */
const programme = {
  maxConversions: 3,
  fail: false,
  noteFailure: (): void => undefined,
};
const programmeStandIn = {
  rewardSettings: async () => {
    if (programme.fail) {
      programme.noteFailure();
      throw new Error('synthetic settings store down');
    }
    return { inviter_max_conversions: programme.maxConversions };
  },
};

@Module({
  imports: [
    AdminScopeModule,
    MongooseModule.forFeature([
      { name: User.name, schema: UserSchema },
      { name: ReferralPayout.name, schema: ReferralPayoutSchema },
      { name: Conversion.name, schema: ConversionSchema },
      { name: AdminActivityEvent.name, schema: AdminActivityEventSchema },
    ]),
  ],
  controllers: [ReferralsController],
  providers: [
    ReferralsService,
    { provide: ReferralProgrammeService, useValue: programmeStandIn },
    AdminActivityService,
    ADMIN_ACTIVITY_PORT_PROVIDER,
    RolesGuard,
  ],
})
class ReferralsListReceiptRecordedModule {}

describeLocalMongo(
  'admin referral list, Referrals tab and receipt routes, recorded responses (#6405 Part Q1d-1)',
  () => {
    const connRef = (): Connection => connection();
    const secondRef = (): Connection => second;
    let second: Connection;
    const caller: Record<string, unknown> = {};
    const injected = injectedFailures();

    const { replay, connection } = useAdminSlice(
      'admin-referrals-list-receipt',
      baseMongoUri!,
      {
        module: ReferralsListReceiptRecordedModule,
        guards: [AuthAdminGuard, RateLimitGuard],
        user: caller,
        mongo: { monitorCommands: true },
        effects: {
          commands: typedCommandLog(connRef, [USERS, PAYOUTS, CONVERSIONS]),
          logs: loggedLines(),
          injected: injected.source,
          users: changedRowsIn(secondRef, USERS),
          referralpayouts: changedRowsIn(secondRef, PAYOUTS),
          conversions: changedRowsIn(secondRef, CONVERSIONS),
        },
      },
    );

    const rowsOf = (name: string) => connection().collection(name);

    const resetCaller = () => {
      for (const field of Object.keys(caller)) delete caller[field];
      Object.assign(caller, structuredClone(RECORDED_HQ_ADMIN), {
        username: 'recorder@example.test',
      });
      programme.maxConversions = 3;
      programme.fail = false;
      programme.noteFailure = () => undefined;
    };

    beforeAll(async () => {
      second = await mongoose
        .createConnection(
          localMongoDatabaseUri(baseMongoUri!, connection().name),
        )
        .asPromise();
      // Every collection and unique index exists before a seed is written.
      for (const model of [
        User,
        ReferralPayout,
        Conversion,
        AdminActivityEvent,
      ]) {
        await connection().model(model.name).createIndexes();
      }
      await rowsOf(USERS).insertMany(MEMBERS.map((row) => ({ ...row })));
      await rowsOf(PAYOUTS).insertMany(PAYOUT_ROWS.map((row) => ({ ...row })));
      await rowsOf(CONVERSIONS).insertMany(
        BONUS_ROWS.map((row) => ({ ...row })),
      );
    });

    beforeEach(resetCaller);

    afterAll(async () => {
      await second?.close();
    });

    // ---- caller -------------------------------------------------------------
    const asRole =
      (role: string): Setup =>
      () => {
        caller.role = role;
      };
    const withNoRole: Setup = () => {
      delete caller.role;
    };
    const asScope =
      (scope: Record<string, unknown>): Setup =>
      () => {
        caller.scope = scope;
      };
    const withClaims =
      (claims: Row): Setup =>
      () => {
        for (const [key, value] of Object.entries(claims)) {
          if (value === undefined) delete caller[key];
          else caller[key] = value;
        }
      };

    // ---- settings -------------------------------------------------------------
    const withLimit =
      (maxConversions: number): Setup =>
      () => {
        programme.maxConversions = maxConversions;
      };
    const failSettings: Setup = () => {
      programme.fail = true;
      programme.noteFailure = () =>
        injected.note({
          service: 'ReferralProgrammeService',
          method: 'rewardSettings',
        });
    };

    // ---- extra rows -----------------------------------------------------------
    /** Member `n` is added for the step, and taken away after it. */
    const withMember =
      (row: Row): Setup =>
      async () => {
        await rowsOf(USERS).insertOne({ ...row });
        return async () => {
          await rowsOf(USERS).deleteOne({ _id: row._id });
        };
      };

    // ---- store failures -------------------------------------------------------
    /** Picks the call to fail: the `nth` of its method, or the one `when` accepts. */
    type Pick = number | { label: string; when: (args: unknown[]) => boolean };
    /** The picked call of `method` on `model` fails when its answer is awaited. */
    const failRead =
      (model: string, method: string, pick: Pick = 1): Setup =>
      () => {
        let seen = 0;
        return failQueryOn(connection().model(model), method, {
          when: (args) => {
            if (typeof pick !== 'number') return pick.when(args);
            seen += 1;
            return seen === pick;
          },
          note: () =>
            injected.note({
              model,
              method,
              call: typeof pick === 'number' ? pick : pick.label,
            }),
        });
      };
    /** A users read whose filter carries the search's `$or` and no `_id`. */
    const searchedCandidates: Pick = {
      label: 'the searched band candidates',
      when: (args) => {
        const filter = args[0] as Row;
        return '$or' in filter && !('_id' in filter);
      },
    };
    /** A payouts read for exactly one friend. */
    const oneFriendsPayouts: Pick = {
      label: 'the payouts of one friend',
      when: (args) => {
        const filter = args[0] as { referee_id?: { $in?: unknown[] } };
        return filter.referee_id?.$in?.length === 1;
      },
    };
    /** The access-log write fails with a rejected promise. */
    const failAccessLog: Setup = () =>
      failPromiseOn(connection().model(AdminActivityEvent.name), 'create', {
        note: () =>
          injected.note({ model: 'AdminActivityEvent', method: 'create' }),
      });
    /** Friend 30, whose inviter id is not an id, for the step only. */
    const withLegacyInviter = withMember(
      friend(30, INVITER_A, '2026-11-13T03:00:00.000Z', {
        referred_by: 'legacy-code',
      }),
    );

    const A = typed(INVITER_A);

    const STEPS: Step[] = [
      // -- the list -------------------------------------------------------------
      {
        n: '01',
        slug: 'head-office-lists-thai-friends-newest-first-with-inviters-and-earnings',
        request: list(),
      },
      {
        n: '02',
        slug: 'page-two-of-two-a-page',
        request: list('page=2&limit=2'),
      },
      {
        n: '03',
        slug: 'limit-above-one-hundred-reads-one-hundred',
        request: list('limit=500'),
      },
      { n: '04', slug: 'limit-of-zero-reads-twenty', request: list('limit=0') },
      {
        n: '05',
        slug: 'page-past-the-end-answers-no-rows-and-reads-no-inviters-or-payouts',
        request: list('page=50&limit=20'),
      },
      {
        n: '06',
        slug: 'page-that-is-not-a-number-is-refused-before-anything-is-read',
        request: list('page=abc'),
      },
      {
        n: '07',
        slug: 'query-key-the-list-does-not-take-is-refused-before-anything-is-read',
        request: list('market=VN'),
      },
      {
        n: '08',
        slug: 'list-does-not-take-the-conversions-band',
        request: list(`inviter_id=${A}&conversions=none`),
      },
      {
        n: '09',
        slug: 'list-does-not-take-the-joined-days',
        request: list('joined_from=2026-11-10'),
      },
      // -- search -----------------------------------------------------------------
      {
        n: '10',
        slug: 'search-matches-an-email-in-any-case',
        request: list('search=MEMBER-11%40EXAMPLE'),
      },
      {
        n: '11',
        slug: 'search-matches-a-username-part',
        request: list('search=member-1'),
      },
      {
        n: '12',
        slug: 'search-of-a-whole-member-id-matches-that-friend',
        request: list(`search=${typed(12)}`),
      },
      {
        n: '13',
        slug: 'search-with-a-regex-character-is-read-literally',
        request: list('search=dot.member'),
      },
      {
        n: '14',
        slug: 'search-of-a-member-id-with-a-space-at-each-end-is-trimmed',
        request: list(`search=%20${typed(13)}%20`),
      },
      {
        n: '15',
        slug: 'search-that-matches-nobody-answers-no-rows',
        request: list('search=nobody-here'),
      },
      // -- one inviter's friends ---------------------------------------------------
      {
        n: '16',
        slug: 'inviter-id-lists-only-that-inviters-friends',
        request: list(`inviter_id=${A}`),
      },
      {
        n: '17',
        slug: 'inviter-id-in-upper-case-lists-the-same-friends',
        request: list(`inviter_id=${A.toUpperCase()}`),
      },
      {
        n: '18',
        slug: 'inviter-id-that-is-not-an-id-is-refused-before-anything-is-read',
        request: list('inviter_id=not-an-id'),
      },
      {
        n: '19',
        slug: 'inviter-id-of-twelve-characters-is-refused-before-anything-is-read',
        request: list('inviter_id=abcdefghijkl'),
      },
      {
        n: '20',
        slug: 'inviter-with-no-friends-answers-no-rows',
        request: list(`inviter_id=${typed(10)}`),
      },
      {
        n: '21',
        slug: 'inviter-id-with-a-search-keeps-both',
        request: list(`inviter_id=${A}&search=member-1`),
      },
      {
        n: '22',
        slug: 'friends-of-another-inviter-name-that-inviter',
        request: list(`inviter_id=${typed(INVITER_B)}`),
      },
      // -- roles ----------------------------------------------------------------------
      {
        n: '23',
        slug: 'viewer-lists-the-friends',
        request: list(),
        setup: asRole('viewer'),
      },
      {
        n: '24',
        slug: 'caller-with-no-role-is-read-as-viewer-and-lists-the-friends',
        request: list(),
        setup: withNoRole,
      },
      {
        n: '25',
        slug: 'custom-role-is-refused-before-anything-is-read',
        request: list(),
        setup: asRole('custom-role-1'),
      },
      // -- country scope ------------------------------------------------------------
      {
        n: '26',
        slug: 'country-team-of-thailand-lists-and-names-only-inviters-it-can-see',
        request: list(),
        setup: asScope({ kind: 'country', countryCodes: ['TH'] }),
      },
      {
        n: '27',
        slug: 'country-team-of-vietnam-lists-no-thai-friend',
        request: list(),
        setup: asScope({ kind: 'country', countryCodes: ['VN'] }),
      },
      {
        n: '28',
        slug: 'country-team-with-no-country-answers-no-rows-after-the-settings-only',
        request: list(),
        setup: asScope({ kind: 'country', countryCodes: [] }),
      },
      {
        n: '29',
        slug: 'region-team-of-south-east-asia-lists-the-friends',
        request: list(),
        setup: asScope({ kind: 'region', regionIds: ['sea'] }),
      },
      {
        n: '30',
        slug: 'region-team-of-an-unknown-region-answers-no-rows-after-the-settings-only',
        request: list(),
        setup: asScope({ kind: 'region', regionIds: ['nowhere'] }),
      },
      // -- who is calling, and the access log -------------------------------------
      {
        n: '31',
        slug: 'caller-with-no-subject-is-refused-after-the-reads-with-no-access-row',
        request: list(),
        setup: withClaims({ sub: undefined }),
      },
      {
        n: '32',
        slug: 'access-row-label-falls-back-to-the-email-claim',
        request: list('limit=2'),
        setup: withClaims({
          username: undefined,
          email: 'recorder-claim@example.test',
        }),
      },
      {
        n: '33',
        slug: 'agent-header-webmcp-is-marked-on-the-access-row',
        request: list('limit=2', { [ADMIN_AGENT_HEADER]: 'webmcp' }),
      },
      {
        n: '34',
        slug: 'access-row-keeps-no-search-text',
        request: list('search=member-13'),
      },
      // -- store failures -----------------------------------------------------------
      {
        n: '35',
        slug: 'settings-read-fails-and-answers-500-before-anything-is-read',
        request: list(),
        setup: failSettings,
      },
      {
        n: '36',
        slug: 'page-read-fails-and-answers-500-with-no-access-row',
        request: list(),
        setup: failRead(User.name, 'find', 1),
      },
      {
        n: '37',
        slug: 'count-fails-and-answers-500-with-no-access-row',
        request: list(),
        setup: failRead(User.name, 'countDocuments', 1),
      },
      {
        n: '38',
        slug: 'inviter-names-read-fails-and-answers-500-with-no-access-row',
        request: list(),
        setup: failRead(User.name, 'find', 2),
      },
      {
        n: '39',
        slug: 'payout-read-fails-and-answers-500-with-no-access-row',
        request: list(),
        setup: failRead(ReferralPayout.name, 'find', 1),
      },
      {
        n: '40',
        slug: 'bonus-row-read-fails-and-answers-500-with-no-access-row',
        request: list(),
        setup: failRead(Conversion.name, 'find', 1),
      },
      {
        n: '41',
        slug: 'access-log-write-fails-and-answers-500-after-every-read',
        request: list('limit=2'),
        setup: failAccessLog,
      },
      {
        n: '42',
        slug: 'friend-whose-inviter-id-is-not-an-id-fails-the-inviter-names-read',
        request: list(),
        setup: withLegacyInviter,
      },
      // -- one member's Referrals tab: the Conversions band -------------------------
      {
        n: '43',
        slug: 'summary-of-an-inviter-lists-every-friend-with-the-totals',
        request: summary(A),
      },
      {
        n: '44',
        slug: 'band-none-keeps-friends-with-no-counted-payout',
        request: summary(A, 'conversions=none'),
      },
      {
        n: '45',
        slug: 'band-under-limit-keeps-friends-below-the-limit',
        request: summary(A, 'conversions=under_limit'),
      },
      {
        n: '46',
        slug: 'band-at-limit-keeps-friends-at-or-past-the-limit',
        request: summary(A, 'conversions=at_limit'),
      },
      {
        n: '47',
        slug: 'band-at-limit-with-a-limit-of-zero-keeps-nobody',
        request: summary(A, 'conversions=at_limit'),
        setup: withLimit(0),
      },
      {
        n: '48',
        slug: 'band-under-limit-with-a-limit-of-zero-keeps-every-friend-with-a-counted-payout',
        request: summary(A, 'conversions=under_limit'),
        setup: withLimit(0),
      },
      {
        n: '49',
        slug: 'band-the-tab-does-not-name-is-refused-before-anything-is-read',
        request: summary(A, 'conversions=all'),
      },
      {
        n: '50',
        slug: 'band-of-a-member-with-no-friends-reads-no-payouts',
        request: summary(typed(10), 'conversions=none'),
      },
      {
        n: '51',
        slug: 'band-with-a-search-reads-only-the-searched-candidates',
        request: summary(A, 'conversions=at_limit&search=member-12'),
      },
      {
        n: '52',
        slug: 'band-with-a-page-of-one-counts-every-candidate',
        request: summary(A, 'conversions=none&limit=1&page=2'),
      },
      {
        n: '53',
        slug: 'inviter-id-in-the-query-is-replaced-by-the-member',
        request: summary(A, `inviter_id=${typed(INVITER_B)}`),
      },
      // -- one member's Referrals tab: the Joined window ----------------------------
      {
        n: '54',
        slug: 'joined-from-a-bangkok-day-starts-at-its-midnight',
        request: summary(A, 'joined_from=2026-11-10'),
      },
      {
        n: '55',
        slug: 'joined-to-a-bangkok-day-ends-before-the-next-midnight',
        request: summary(A, 'joined_to=2026-11-09'),
      },
      {
        n: '56',
        slug: 'joined-from-and-to-the-same-day',
        request: summary(A, 'joined_from=2026-11-10&joined_to=2026-11-10'),
      },
      {
        n: '57',
        slug: 'joined-from-after-joined-to-is-refused-after-the-member-and-totals-reads',
        request: summary(A, 'joined_from=2026-11-10&joined_to=2026-11-09'),
      },
      {
        n: '58',
        slug: 'joined-day-that-is-not-a-calendar-day-is-refused-after-the-member-and-totals-reads',
        request: summary(A, 'joined_from=2026-02-30'),
      },
      {
        n: '59',
        slug: 'joined-day-in-another-shape-is-refused-before-anything-is-read',
        request: summary(A, 'joined_from=2026-11-1'),
      },
      {
        n: '60',
        slug: 'joined-window-and-band-read-the-candidates-of-the-window',
        request: summary(A, 'conversions=under_limit&joined_to=2026-11-09'),
      },
      // -- one member's Referrals tab: the member -----------------------------------
      {
        n: '61',
        slug: 'summary-of-a-friend-names-who-invited-them',
        request: summary(typed(12)),
      },
      {
        n: '62',
        slug: 'country-team-of-thailand-gets-no-inviter-it-cannot-see',
        request: summary(typed(24)),
        setup: asScope({ kind: 'country', countryCodes: ['TH'] }),
      },
      {
        n: '63',
        slug: 'summary-whose-inviter-names-no-member-has-no-inviter',
        request: summary(typed(25)),
      },
      {
        n: '64',
        slug: 'summary-whose-inviter-id-is-not-an-id-has-no-inviter',
        request: summary(typed(30)),
        setup: withLegacyInviter,
      },
      {
        n: '65',
        slug: 'summary-of-no-member-is-not-found-after-one-read',
        request: summary(typed(999)),
      },
      {
        n: '66',
        slug: 'summary-id-that-is-not-an-id-is-refused-before-anything-is-read',
        request: summary('not-an-id'),
      },
      {
        n: '67',
        slug: 'country-team-of-vietnam-is-refused-a-thai-members-summary-after-one-read',
        request: summary(A),
        setup: asScope({ kind: 'country', countryCodes: ['VN'] }),
      },
      {
        n: '68',
        slug: 'country-team-of-thailand-reads-the-summary-with-a-band',
        request: summary(A, 'conversions=at_limit'),
        setup: asScope({ kind: 'country', countryCodes: ['TH'] }),
      },
      // -- one member's Referrals tab: store failures -------------------------------
      {
        n: '69',
        slug: 'band-candidate-read-fails-and-answers-500',
        request: summary(A, 'conversions=none&search=member-1'),
        setup: failRead(User.name, 'find', searchedCandidates),
      },
      {
        n: '70',
        slug: 'band-payout-read-fails-and-answers-500',
        request: summary(A, 'conversions=at_limit&search=member-12'),
        setup: failRead(ReferralPayout.name, 'find', oneFriendsPayouts),
      },
      {
        n: '71',
        slug: 'summary-settings-read-fails-and-answers-500',
        request: summary(A, 'conversions=none'),
        setup: failSettings,
      },
      {
        n: '72',
        slug: 'summary-member-read-fails-and-answers-500-before-anything-else-is-read',
        request: summary(A),
        setup: failRead(User.name, 'findById', 1),
      },
      // -- the receipt ----------------------------------------------------------------
      {
        n: '73',
        slug: 'receipt-lists-paid-waiting-voided-and-taken-back-lines-newest-first',
        request: receipt(typed(12)),
      },
      {
        n: '74',
        slug: 'receipt-of-a-friend-with-no-payouts-reads-no-bonus-rows',
        request: receipt(typed(10)),
      },
      {
        n: '75',
        slug: 'receipt-of-a-payout-minted-before-the-cut-over-is-paid-on-its-mint-time',
        request: receipt(typed(11)),
      },
      {
        n: '76',
        slug: 'receipt-of-a-payout-minted-after-the-cut-over-with-no-bonus-row-is-waiting',
        request: receipt(typed(15)),
      },
      {
        n: '77',
        slug: 'receipt-lines-with-negative-text-or-missing-amounts',
        request: receipt(typed(16)),
      },
      {
        n: '78',
        slug: 'receipt-of-a-voided-payout-counts-no-slot',
        request: receipt(typed(14)),
      },
      {
        n: '79',
        slug: 'receipt-of-a-member-with-no-inviter-reads-no-inviter',
        request: receipt(A),
      },
      {
        n: '80',
        slug: 'receipt-whose-inviter-names-no-member-answers-a-blank-name',
        request: receipt(typed(25)),
      },
      {
        n: '81',
        slug: 'receipt-whose-inviter-id-is-not-an-id-answers-a-blank-name',
        request: receipt(typed(30)),
        setup: withLegacyInviter,
      },
      {
        n: '82',
        slug: 'receipt-limit-is-the-settings-limit',
        request: receipt(typed(13)),
        setup: withLimit(7),
      },
      {
        n: '83',
        slug: 'receipt-of-no-member-is-not-found-after-one-read',
        request: receipt(typed(999)),
      },
      {
        n: '84',
        slug: 'receipt-id-that-is-not-an-id-is-refused-before-anything-is-read',
        request: receipt('not-an-id'),
      },
      {
        n: '85',
        slug: 'receipt-id-in-upper-case-is-read',
        request: receipt(typed(11).toUpperCase()),
      },
      {
        n: '86',
        slug: 'receipt-id-of-twelve-characters-is-refused-before-anything-is-read',
        request: receipt('abcdefghijkl'),
      },
      {
        n: '87',
        slug: 'receipt-of-a-friend-outside-the-list-market-is-read-by-head-office',
        request: receipt(typed(20)),
      },
      // -- the receipt: roles and scope ---------------------------------------------
      {
        n: '88',
        slug: 'viewer-reads-a-receipt',
        request: receipt(typed(12)),
        setup: asRole('viewer'),
      },
      {
        n: '89',
        slug: 'custom-role-is-refused-a-receipt-before-anything-is-read',
        request: receipt(typed(12)),
        setup: asRole('custom-role-1'),
      },
      {
        n: '90',
        slug: 'country-team-of-thailand-reads-a-thai-friends-receipt',
        request: receipt(typed(12)),
        setup: asScope({ kind: 'country', countryCodes: ['TH'] }),
      },
      {
        n: '91',
        slug: 'country-team-of-vietnam-is-refused-a-thai-friends-receipt-after-one-read',
        request: receipt(typed(12)),
        setup: asScope({ kind: 'country', countryCodes: ['VN'] }),
      },
      {
        n: '92',
        slug: 'country-team-of-thailand-reads-a-lower-case-market-friends-receipt',
        request: receipt(typed(17)),
        setup: asScope({ kind: 'country', countryCodes: ['TH'] }),
      },
      {
        n: '93',
        slug: 'country-team-of-thailand-is-refused-a-friend-with-no-market-after-one-read',
        request: receipt(typed(21)),
        setup: asScope({ kind: 'country', countryCodes: ['TH'] }),
      },
      {
        n: '94',
        slug: 'country-team-with-no-country-is-refused-a-receipt-after-one-read',
        request: receipt(typed(12)),
        setup: asScope({ kind: 'country', countryCodes: [] }),
      },
      {
        n: '95',
        slug: 'region-team-of-south-east-asia-reads-a-vietnamese-friends-receipt',
        request: receipt(typed(20)),
        setup: asScope({ kind: 'region', regionIds: ['sea'] }),
      },
      {
        n: '96',
        slug: 'region-team-of-an-unknown-region-is-refused-a-receipt-after-one-read',
        request: receipt(typed(12)),
        setup: asScope({ kind: 'region', regionIds: ['nowhere'] }),
      },
      // -- the receipt: store failures ------------------------------------------------
      {
        n: '97',
        slug: 'receipt-friend-read-fails-and-answers-500',
        request: receipt(typed(12)),
        setup: failRead(User.name, 'findById', 1),
      },
      {
        n: '98',
        slug: 'receipt-inviter-read-fails-and-answers-a-blank-name',
        request: receipt(typed(12)),
        setup: failRead(User.name, 'findById', 2),
      },
      {
        n: '99',
        slug: 'receipt-payout-read-fails-and-answers-500',
        request: receipt(typed(12)),
        setup: failRead(ReferralPayout.name, 'find', 1),
      },
      {
        n: '100',
        slug: 'receipt-bonus-row-read-fails-and-answers-500',
        request: receipt(typed(12)),
        setup: failRead(Conversion.name, 'find', 1),
      },
      {
        n: '101',
        slug: 'receipt-settings-read-fails-and-answers-500',
        request: receipt(typed(12)),
        setup: failSettings,
      },
    ];

    it('uses each step number once and a unique name', () => {
      expect(new Set(STEPS.map((step) => step.n)).size).toBe(STEPS.length);
      expect(new Set(STEPS.map((step) => step.slug)).size).toBe(STEPS.length);
    });

    it('seeds the collections the commands are recorded for', () => {
      expect(connection().model(User.name).collection.collectionName).toBe(
        USERS,
      );
      expect(
        connection().model(ReferralPayout.name).collection.collectionName,
      ).toBe(PAYOUTS);
      expect(
        connection().model(Conversion.name).collection.collectionName,
      ).toBe(CONVERSIONS);
    });

    for (const step of STEPS) {
      const name = `${step.n}-${step.slug}`;
      it(name, async () => {
        const undo = step.setup ? await step.setup() : undefined;
        try {
          await replay(name, step.request);
        } finally {
          if (typeof undo === 'function') await undo();
        }
      });
    }
  },
);
