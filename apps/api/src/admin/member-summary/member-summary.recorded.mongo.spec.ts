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
import { WebMcpBudgetGuard } from 'src/auth/webmcp-budget.guard';
import { useAdminSlice } from 'src/test-support/admin-slice';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import {
  RECORDED_HQ_ADMIN,
  type RecordedRequest,
} from 'src/test-support/recorded-response';
import { changedRowsIn } from 'src/test-support/recorded-rows';
import { User } from 'src/user/schemas/user.schema';
import { UserDataModule } from 'src/user/user-data.module';
import {
  Conversion,
  ConversionSchema,
} from 'src/withdraw/schemas/conversion.schema';
import { Withdraw, WithdrawSchema } from 'src/withdraw/schemas/withdraw.schema';

import { MemberSummaryController } from './member-summary.controller';
import { MEMBER_SUMMARY_PORT_PROVIDER } from './member-summary.mongo.adapter';
import { MemberSummaryService } from './member-summary.service';
import {
  afterCommands,
  commandLog,
  failPromiseOn,
  failQueryOn,
  hexId,
  injectedFailures,
  loggedLines,
  plainRow,
  type Row,
  type Setup,
} from './testing/recorded-reads';

/**
 * #6402 Part 4c: what clients see from `GET /admin/members/:id/summary`,
 * recorded on the code BEFORE `member-summary/` moves behind the data-access
 * layer (Part 6). The real controller and service, the real `UserDataModule`
 * (the member read goes through its port) and the real `AdminScopeModule`, on a
 * real MongoDB (`npm run test:mongo`; skipped unless QA_LOCAL_MONGO_URI is a
 * loopback URI), a frozen clock, a stubbed `AuthAdminGuard` and the real
 * `RolesGuard`. The rate limit and the agent budget are stubbed, as the
 * dashboard, missing orders and tracking links recordings do: a recording run
 * sends far more than 60 calls and the guards read the clock the harness has
 * frozen.
 *
 * Every step records the answer, the rows it changed in the three collections
 * it reads (through a second connection that does not monitor commands), the
 * new rows in `admin_activity_events`, every `Logger` line of all six levels,
 * the failures it injected, and every command sent to `users`, `conversions`
 * and `withdraws` (whole texts, see `testing/recorded-reads.ts`).
 *
 * Every row is synthetic: members start `4c0b`, conversions `4c0c`,
 * withdrawals `4c0e`. Each step starts from a state it names: the caller is a
 * head-office Super Admin unless the step changes it, and the seeds are never
 * changed by a step, so a step runs alone as well as in the whole file.
 */

const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

const at = (iso: string) => new Date(iso);
const uid = (n: number) => new Types.ObjectId(hexId('4c0b', n));
/** The id of member `n` as it is typed in a path, and as a text user id. */
const typed = (n: number) => hexId('4c0b', n);
const cid = (n: number) => new Types.ObjectId(hexId('4c0c', n));
const wid = (n: number) => new Types.ObjectId(hexId('4c0e', n));

const USERS = 'users';
const CONVERSIONS = 'conversions';
const WITHDRAWS = 'withdraws';

const SEED_TIME = at('2026-10-01T03:00:00.000Z');

const member = (n: number, over: Row = {}): Row =>
  plainRow({
    _id: uid(n),
    id_firebase: `synthetic-firebase-uid-${n}`,
    username: `Synthetic Member ${n}`,
    email: `member-${n}@example.invalid`,
    market: 'TH',
    createdAt: SEED_TIME,
    updatedAt: SEED_TIME,
    ...over,
  });

/** A conversion of `user` (an id or a text id), counted unless `over` says not. */
const conversion = (n: number, user: unknown, over: Row = {}): Row =>
  plainRow({
    _id: cid(n),
    conversion_id: 700000 + n,
    user_id: user,
    conversion_status: 'approved',
    currency: 'THB',
    locked_cashback: 0,
    datetime_conversion: at('2026-11-01T03:00:00.000Z'),
    createdAt: SEED_TIME,
    updatedAt: SEED_TIME,
    ...over,
  });

const withdrawal = (n: number, user: unknown, over: Row = {}): Row =>
  plainRow({
    _id: wid(n),
    user_id: user,
    status: 'paid',
    method: 'bank_transfer',
    currency: 'THB',
    amount_total: 0,
    amount_net: 0,
    market: 'TH',
    createdAt: SEED_TIME,
    updatedAt: SEED_TIME,
    ...over,
  });

const MEMBERS: Row[] = [
  // 1: the baseline. Every flag on, a gogopass membership, a create time one
  // millisecond before Bangkok midnight, and contact detail the answer never
  // carries.
  member(1, {
    membership_tier: 'gogopass',
    wallet_frozen: true,
    email_verified: true,
    verified_phone_e164: '+66000000001',
    mycashback_linked_ids: [new Types.ObjectId(hexId('4c0f', 1))],
    deletion_scheduled_for: at('2026-12-01T00:00:00.000Z'),
    createdAt: at('2026-11-14T16:59:59.999Z'),
    mobile: '0800000001',
    address: 'synthetic-wallet-address-1',
    legal_address: 'Synthetic Street 1',
  }),
  // 2: merged, and also disabled; another market.
  member(2, {
    market: 'VN',
    membership_tier: 'gogopass-pro',
    merged_into_user_id: uid(1),
    disabled: true,
  }),
  // 3: disabled, with a lower-case market.
  member(3, { market: 'th', disabled: true }),
  // 4: erased, and also merged and disabled.
  member(4, {
    anonymized_at: at('2026-11-01T00:00:00.000Z'),
    merged_into_user_id: uid(1),
    disabled: true,
  }),
  // 5: a legacy member with no market.
  member(5, { market: undefined }),
  // 6: a market stored as a country name.
  member(6, { market: 'Vietnam' }),
  // 7: a market no country team has.
  member(7, { market: 'Narnia' }),
  // 8: no join time.
  member(8, { createdAt: undefined }),
  // 9: a membership tier the answer does not name.
  member(9, { membership_tier: 'silver' }),
  // 10: no conversion and no withdrawal.
  member(10),
  // 11: every flag stored false, and no phone.
  member(11, {
    wallet_frozen: false,
    disabled: false,
    email_verified: false,
  }),
  // 12: an empty link list, a null deletion date and a blank phone.
  member(12, {
    mycashback_linked_ids: [],
    deletion_scheduled_for: null,
    verified_phone_e164: '   ',
    email_verified: false,
  }),
  // 13: joined exactly at Bangkok midnight.
  member(13, { createdAt: at('2026-11-14T17:00:00.000Z') }),
  // 14: money rows keyed by an object id only. 15: by a text id only.
  member(14),
  member(15),
  // 16: flags stored as values that are not `true`.
  member(16, {
    disabled: 'true',
    wallet_frozen: 1,
    email_verified: 1,
  }),
  // 17: a market that is blank text, which reads as Thailand. 18: a join time
  // stored as text. 19: a join time that is text and not a date.
  member(17, { market: '   ' }),
  member(18, { createdAt: '2026-11-14T17:00:00.000Z' }),
  member(19, { createdAt: 'not a date' }),
  // 20: only a withdrawal with no currency. 21: only a conversion with no
  // currency.
  member(20),
  member(21),
];

const MONEY_CONVERSIONS: Row[] = [
  // Member 1, counted: an object id; a text id and no currency (read as THB);
  // two spellings of USD; two codes the answer does not name; no status and no
  // cashback.
  conversion(1, uid(1), { locked_cashback: 12.345 }),
  conversion(2, typed(1), {
    conversion_status: 'pending',
    locked_cashback: 7.1,
    currency: undefined,
  }),
  conversion(4, uid(1), { currency: 'USD', locked_cashback: 3.333 }),
  conversion(5, uid(1), { currency: 'usd', locked_cashback: 1.111 }),
  conversion(6, uid(1), { currency: 'XYZ', locked_cashback: 5 }),
  conversion(7, uid(1), { currency: '12345678', locked_cashback: 6 }),
  conversion(8, uid(1), {
    conversion_status: undefined,
    locked_cashback: undefined,
  }),
  // Decoys: member 1's rejected conversion (its status alone), and another
  // member's conversion (its member alone).
  conversion(3, uid(1), {
    conversion_status: 'rejected',
    locked_cashback: 100,
  }),
  conversion(9, uid(2), { locked_cashback: 999 }),
  // Members 14 and 15: one key kind each.
  conversion(10, uid(14), { locked_cashback: 2.5 }),
  conversion(11, typed(15), { locked_cashback: 4.5 }),
  // Member 21: a conversion with no currency, which reads as THB.
  conversion(12, uid(21), { currency: undefined, locked_cashback: 4.25 }),
];

const MONEY_WITHDRAWALS: Row[] = [
  // Member 1, counted: a pending one, one with an explicit null parent, a text
  // id in USD, and one with no status and no amount.
  withdrawal(1, uid(1), { status: 'pending', amount_net: 100.019 }),
  withdrawal(2, uid(1), { amount_net: 200, parent_withdraw_id: null }),
  withdrawal(6, typed(1), { currency: 'USD', amount_net: 10.5 }),
  withdrawal(8, uid(1), { status: undefined, amount_net: undefined }),
  // Decoys: rejected, returned, a companion row (its parent alone), and
  // another member's withdrawal.
  withdrawal(3, uid(1), { status: 'rejected', amount_net: 300 }),
  withdrawal(4, uid(1), { status: 'returned', amount_net: 400 }),
  withdrawal(5, uid(1), {
    status: 'pending',
    amount_net: 50,
    parent_withdraw_id: wid(1),
  }),
  withdrawal(7, uid(2), { amount_net: 777 }),
  // Members 14 and 15: one key kind each.
  withdrawal(10, uid(14), { amount_net: 11.5 }),
  withdrawal(11, typed(15), { amount_net: 12.5 }),
  // Member 20: a withdrawal with no currency, which reads as THB.
  withdrawal(13, uid(20), { currency: undefined, amount_net: 8.75 }),
];

const get = (
  id: string,
  headers?: Record<string, string>,
): RecordedRequest => ({
  method: 'GET',
  path: `/admin/members/${id}/summary`,
  ...(headers ? { headers } : {}),
});

type Step = {
  n: string;
  slug: string;
  request: RecordedRequest;
  setup?: Setup;
};

@Module({
  imports: [
    AdminScopeModule,
    UserDataModule,
    MongooseModule.forFeature([
      { name: Conversion.name, schema: ConversionSchema },
      { name: Withdraw.name, schema: WithdrawSchema },
      { name: AdminActivityEvent.name, schema: AdminActivityEventSchema },
    ]),
  ],
  controllers: [MemberSummaryController],
  providers: [
    MemberSummaryService,
    // #6402 Part 6: the summary's money reads go through their port.
    MEMBER_SUMMARY_PORT_PROVIDER,
    AdminActivityService,
    ADMIN_ACTIVITY_PORT_PROVIDER,
    RolesGuard,
  ],
})
class MemberSummaryRecordedModule {}

describeLocalMongo(
  'admin member summary route, recorded responses (#6402 Part 4c)',
  () => {
    const connRef = (): Connection => connection();
    const secondRef = (): Connection => second;
    let second: Connection;
    const caller: Record<string, unknown> = {};
    const injected = injectedFailures();

    const { replay, connection } = useAdminSlice(
      'admin-member-summary',
      baseMongoUri!,
      {
        module: MemberSummaryRecordedModule,
        guards: [AuthAdminGuard, WebMcpBudgetGuard, RateLimitGuard],
        user: caller,
        mongo: { monitorCommands: true },
        effects: {
          commands: commandLog(connRef, () => [USERS, CONVERSIONS, WITHDRAWS]),
          logs: loggedLines(),
          injected: injected.source,
          users: changedRowsIn(secondRef, USERS),
          conversions: changedRowsIn(secondRef, CONVERSIONS),
          withdraws: changedRowsIn(secondRef, WITHDRAWS),
        },
      },
    );

    const rowsOf = (name: string) => connection().collection(name);

    const resetCaller = () => {
      for (const field of Object.keys(caller)) delete caller[field];
      Object.assign(caller, structuredClone(RECORDED_HQ_ADMIN), {
        username: 'recorder@example.invalid',
      });
    };

    beforeAll(async () => {
      second = await mongoose
        .createConnection(
          localMongoDatabaseUri(baseMongoUri!, connection().name),
        )
        .asPromise();
      // Every collection and unique index exists before a seed is written.
      for (const model of [User, Conversion, Withdraw, AdminActivityEvent]) {
        await connection().model(model.name).createIndexes();
      }
      await rowsOf(USERS).insertMany(MEMBERS.map((row) => ({ ...row })));
      await rowsOf(CONVERSIONS).insertMany(
        MONEY_CONVERSIONS.map((row) => ({ ...row })),
      );
      await rowsOf(WITHDRAWS).insertMany(
        MONEY_WITHDRAWALS.map((row) => ({ ...row })),
      );
    });

    beforeEach(resetCaller);

    afterAll(async () => {
      await second?.close();
    });

    // ---- caller -------------------------------------------------------------
    const asRole =
      (role: string, extra: Row = {}): Setup =>
      () => {
        caller.role = role;
        Object.assign(caller, extra);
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

    // ---- store failures -----------------------------------------------------
    /** The member read fails when its answer is awaited. */
    const failMemberRead: Setup = () =>
      failQueryOn(connection().model(User.name), 'findOne', {
        note: () => injected.note({ model: 'User', method: 'findOne' }),
      });
    /**
     * One of the two aggregates fails when its answer is awaited, and only
     * after the other one has been sent and has finished, so the step shows
     * both commands on any machine.
     */
    const failAggregate =
      (failing: { name: string }, other: string): Setup =>
      () => {
        const barrier = afterCommands(connRef, [
          { commandName: 'aggregate', collection: other },
        ]);
        const restore = failQueryOn(
          connection().model(failing.name),
          'aggregate',
          {
            wait: () => barrier.done,
            note: () =>
              injected.note({ model: failing.name, method: 'aggregate' }),
          },
        );
        return () => {
          barrier.stop();
          restore();
        };
      };
    /** The access-log write fails with a rejected promise. */
    const failAccessLog: Setup = () =>
      failPromiseOn(connection().model(AdminActivityEvent.name), 'create', {
        note: () =>
          injected.note({ model: 'AdminActivityEvent', method: 'create' }),
      });

    const STEPS: Step[] = [
      // -- the answer ---------------------------------------------------------
      {
        n: '01',
        slug: 'head-office-reads-a-member-with-money-in-several-currencies-and-every-flag-on',
        request: get(typed(1)),
      },
      {
        n: '02',
        slug: 'member-with-no-conversion-and-no-withdrawal-answers-zero-counts-and-no-money-line',
        request: get(typed(10)),
      },
      {
        n: '03',
        slug: 'member-whose-money-rows-name-it-by-an-object-id-is-counted',
        request: get(typed(14)),
      },
      {
        n: '04',
        slug: 'member-whose-money-rows-name-it-by-a-text-id-is-counted',
        request: get(typed(15)),
      },
      {
        n: '05',
        slug: 'member-who-joined-at-bangkok-midnight-answers-the-next-day',
        request: get(typed(13)),
      },
      {
        n: '06',
        slug: 'member-with-no-market-answers-null-and-is-logged-as-th',
        request: get(typed(5)),
      },
      {
        n: '07',
        slug: 'member-whose-market-is-a-country-name-answers-null-and-is-logged-as-that-country',
        request: get(typed(6)),
      },
      {
        n: '08',
        slug: 'disabled-member-with-a-lower-case-market-is-answered-in-upper-case',
        request: get(typed(3)),
      },
      {
        n: '09',
        slug: 'merged-member-is-merged-even-when-disabled-and-has-the-pro-membership',
        request: get(typed(2)),
      },
      {
        n: '10',
        slug: 'erased-member-is-anonymized-even-when-merged-and-disabled',
        request: get(typed(4)),
      },
      {
        n: '11',
        slug: 'membership-tier-the-answer-does-not-name-answers-none',
        request: get(typed(9)),
      },
      {
        n: '12',
        slug: 'member-with-every-flag-stored-false-answers-every-flag-false',
        request: get(typed(11)),
      },
      {
        n: '13',
        slug: 'empty-link-list-null-deletion-date-and-blank-phone-answer-flags-false',
        request: get(typed(12)),
      },
      {
        n: '14',
        slug: 'flags-stored-as-other-than-true-read-false-except-email-which-reads-any-truthy-value',
        request: get(typed(16)),
      },
      {
        n: '15',
        slug: 'head-office-reads-a-member-whose-market-is-an-unknown-label',
        request: get(typed(7)),
      },
      // -- not found ----------------------------------------------------------
      {
        n: '16',
        slug: 'well-formed-id-of-no-member-is-not-found-after-one-read',
        request: get(typed(999)),
      },
      {
        n: '17',
        slug: 'member-with-no-join-time-is-not-found-after-one-read',
        request: get(typed(8)),
      },
      // -- the id -------------------------------------------------------------
      {
        n: '18',
        slug: 'id-of-23-characters-is-refused-and-nothing-is-read',
        request: get(typed(1).slice(0, 23)),
      },
      {
        n: '19',
        slug: 'id-of-25-characters-is-refused-and-nothing-is-read',
        request: get(`${typed(1)}0`),
      },
      {
        n: '20',
        slug: 'id-of-24-characters-with-a-non-hex-one-is-refused-and-nothing-is-read',
        request: get(`${typed(1).slice(0, 23)}g`),
      },
      // Main's behaviour as it is today, pinned and not endorsed: the id goes as
      // typed into the text arm of the `$in`, and a row keyed by a text id holds
      // it in lower case, so capitals find 6 conversions and 3 withdrawals where
      // step 01 finds 7 and 4. Part 6 keeps this answer unchanged.
      {
        n: '21',
        slug: 'id-in-upper-case-is-answered-in-lower-case-and-finds-fewer-conversions-and-withdrawals-than-the-same-id-in-lower-case',
        request: get(typed(1).toUpperCase()),
      },
      {
        n: '22',
        slug: 'id-of-24-hex-characters-with-a-space-at-each-end-is-refused-and-nothing-is-read',
        request: get(`%20${typed(1)}%20`),
      },
      // -- roles --------------------------------------------------------------
      {
        n: '23',
        slug: 'viewer-reads-a-member',
        request: get(typed(1)),
        setup: asRole('viewer'),
      },
      {
        n: '24',
        slug: 'caller-with-no-role-is-read-as-viewer-and-reads-a-member',
        request: get(typed(1)),
        setup: withNoRole,
      },
      {
        n: '25',
        slug: 'custom-role-is-refused-and-nothing-is-read',
        request: get(typed(1)),
        setup: asRole('custom-role-1'),
      },
      {
        n: '26',
        slug: 'custom-role-holding-the-users-view-permission-is-still-refused',
        request: get(typed(1)),
        setup: asRole('custom-role-1', { permissions: ['users:view'] }),
      },
      // -- country scope ------------------------------------------------------
      {
        n: '27',
        slug: 'country-team-reads-a-member-of-its-market',
        request: get(typed(1)),
        setup: asScope({ kind: 'country', countryCodes: ['TH'] }),
      },
      {
        n: '28',
        slug: 'country-team-is-refused-a-member-of-another-market-as-missing-after-one-read',
        request: get(typed(1)),
        setup: asScope({ kind: 'country', countryCodes: ['VN'] }),
      },
      {
        n: '29',
        slug: 'country-team-of-two-markets-reads-a-member-of-the-second',
        request: get(typed(2)),
        setup: asScope({ kind: 'country', countryCodes: ['TH', 'VN'] }),
      },
      {
        n: '30',
        slug: 'country-team-of-thailand-reads-a-member-with-no-market',
        request: get(typed(5)),
        setup: asScope({ kind: 'country', countryCodes: ['TH'] }),
      },
      {
        n: '31',
        slug: 'country-team-of-another-market-is-refused-a-member-with-no-market',
        request: get(typed(5)),
        setup: asScope({ kind: 'country', countryCodes: ['VN'] }),
      },
      {
        n: '32',
        slug: 'country-team-reads-a-member-whose-market-is-its-country-name',
        request: get(typed(6)),
        setup: asScope({ kind: 'country', countryCodes: ['VN'] }),
      },
      {
        n: '33',
        slug: 'country-team-is-refused-a-member-whose-market-label-is-unknown',
        request: get(typed(7)),
        setup: asScope({ kind: 'country', countryCodes: ['TH'] }),
      },
      {
        n: '34',
        slug: 'region-team-reads-a-member-of-a-market-in-its-region',
        request: get(typed(2)),
        setup: asScope({ kind: 'region', regionIds: ['sea'] }),
      },
      {
        n: '35',
        slug: 'region-team-of-an-unknown-region-is-refused-before-anything-is-read',
        request: get(typed(1)),
        setup: asScope({ kind: 'region', regionIds: ['nowhere'] }),
      },
      {
        n: '36',
        slug: 'country-team-with-no-country-is-refused-before-anything-is-read',
        request: get(typed(1)),
        setup: asScope({ kind: 'country', countryCodes: [] }),
      },
      {
        n: '37',
        slug: 'country-team-with-no-country-is-refused-as-out-of-scope-before-a-bad-id-is-refused',
        request: get(typed(1).slice(0, 23)),
        setup: asScope({ kind: 'country', countryCodes: [] }),
      },
      // -- who is calling, and the access log ---------------------------------
      {
        n: '38',
        slug: 'caller-with-no-subject-is-refused-before-anything-is-read',
        request: get(typed(1)),
        setup: withClaims({ sub: undefined }),
      },
      {
        n: '39',
        slug: 'access-row-label-falls-back-to-the-email-claim',
        request: get(typed(1)),
        setup: withClaims({
          username: undefined,
          email: 'recorder-claim@example.invalid',
        }),
      },
      {
        n: '40',
        slug: 'access-row-label-falls-back-to-the-subject',
        request: get(typed(1)),
        setup: withClaims({ username: undefined, email: undefined }),
      },
      {
        n: '41',
        slug: 'agent-header-webmcp-is-marked-on-the-access-row',
        request: get(typed(1), { [ADMIN_AGENT_HEADER]: 'webmcp' }),
      },
      {
        n: '42',
        slug: 'agent-header-with-another-value-is-not-marked-on-the-access-row',
        request: get(typed(1), { [ADMIN_AGENT_HEADER]: 'other-agent' }),
      },
      // -- store failures -----------------------------------------------------
      {
        n: '43',
        slug: 'member-read-fails-and-answers-500-with-no-aggregate-sent',
        request: get(typed(1)),
        setup: failMemberRead,
      },
      {
        n: '44',
        slug: 'conversion-aggregate-fails-and-answers-500-after-the-withdrawal-aggregate-was-sent',
        request: get(typed(1)),
        setup: failAggregate(Conversion, WITHDRAWS),
      },
      {
        n: '45',
        slug: 'withdrawal-aggregate-fails-and-answers-500-after-the-conversion-aggregate-was-sent',
        request: get(typed(1)),
        setup: failAggregate(Withdraw, CONVERSIONS),
      },
      {
        n: '46',
        slug: 'access-log-write-fails-and-answers-500-after-all-three-reads',
        request: get(typed(1)),
        setup: failAccessLog,
      },
      {
        n: '47',
        slug: 'country-team-of-thailand-reads-a-member-whose-market-is-blank-text',
        request: get(typed(17)),
        setup: asScope({ kind: 'country', countryCodes: ['TH'] }),
      },
      {
        n: '48',
        slug: 'country-team-of-another-market-is-refused-a-member-whose-market-is-blank-text',
        request: get(typed(17)),
        setup: asScope({ kind: 'country', countryCodes: ['VN'] }),
      },
      {
        n: '49',
        slug: 'member-whose-join-time-is-stored-as-text-answers-its-bangkok-day',
        request: get(typed(18)),
      },
      {
        n: '50',
        slug: 'member-whose-join-time-is-text-that-is-not-a-date-is-not-found-after-one-read',
        request: get(typed(19)),
      },
      {
        n: '51',
        slug: 'member-with-a-withdrawal-that-has-no-currency-reads-it-as-thb',
        request: get(typed(20)),
      },
      {
        n: '52',
        slug: 'member-with-a-conversion-that-has-no-currency-reads-it-as-thb',
        request: get(typed(21)),
      },
    ];

    it('uses each step number once and a unique name', () => {
      expect(new Set(STEPS.map((step) => step.n)).size).toBe(STEPS.length);
      expect(new Set(STEPS.map((step) => step.slug)).size).toBe(STEPS.length);
    });

    it('seeds the collections the commands are recorded for', () => {
      const names = [User, Conversion, Withdraw].map(
        (model) => connection().model(model.name).collection.collectionName,
      );
      expect(names).toEqual([USERS, CONVERSIONS, WITHDRAWS]);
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
