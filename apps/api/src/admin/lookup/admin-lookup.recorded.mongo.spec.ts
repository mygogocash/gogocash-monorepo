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
import {
  MissionOrder,
  MissionOrderSchema,
} from 'src/offer/schemas/missing-order.schema';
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
  CONVERSION_ORDER_NUMBER_KEYS_INDEX,
  Conversion,
  ConversionSchema,
} from 'src/withdraw/schemas/conversion.schema';
import { Withdraw, WithdrawSchema } from 'src/withdraw/schemas/withdraw.schema';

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
} from '../member-summary/testing/recorded-reads';
import { AdminLookupController } from './admin-lookup.controller';
import { ADMIN_LOOKUP_PORT_PROVIDER } from './admin-lookup.mongo.adapter';
import { AdminLookupService } from './admin-lookup.service';

/**
 * #6402 Part 4c: what clients see from `POST /admin/lookup`, recorded on the
 * code BEFORE `lookup/` moves behind the data-access layer (Part 6). The real
 * controller and service, the real `UserDataModule` (the member reads go
 * through its port) and the real `AdminScopeModule`, on a real MongoDB
 * (`npm run test:mongo`; skipped unless QA_LOCAL_MONGO_URI is a loopback URI),
 * a frozen clock, a stubbed `AuthAdminGuard` and the real `RolesGuard`. The
 * rate limit is stubbed, as the dashboard, missing orders and tracking links
 * recordings do: a recording run sends far more than 60 calls and the guard
 * reads the clock the harness has frozen.
 *
 * Every step records the answer, the rows it changed in the four collections
 * it reads (through a second connection that does not monitor commands), the
 * new rows in `admin_activity_events`, every `Logger` line of all six levels,
 * the failures it injected, and every command sent to `users`, `conversions`,
 * `withdraws` and `missionorders` (whole texts, see
 * `member-summary/testing/recorded-reads.ts`).
 *
 * Every row is synthetic: members start `4c0b`, partner records `4c0c`,
 * payouts `4c0a`, claims `4c0d`, and the phone numbers and addresses are
 * counted forms. Each step starts from a state it names: the caller is a
 * head-office Super Admin unless the step changes it, the order-number index
 * exists, and the seeds are never changed by a step, so a step runs alone as
 * well as in the whole file.
 */

const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

const at = (iso: string) => new Date(iso);
const uid = (n: number) => new Types.ObjectId(hexId('4c0b', n));
const typed = (n: number) => hexId('4c0b', n);
const cid = (n: number) => new Types.ObjectId(hexId('4c0c', n));
const wid = (n: number) => new Types.ObjectId(hexId('4c0a', n));
const kid = (n: number) => new Types.ObjectId(hexId('4c0d', n));
/** One id that a member, a payout and a claim all carry. */
const SHARED = hexId('4c0d', 41);

const USERS = 'users';
const CONVERSIONS = 'conversions';
const WITHDRAWS = 'withdraws';
const CLAIMS = 'missionorders';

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

const ERASED = at('2026-11-01T00:00:00.000Z');

const MEMBERS: Row[] = [
  // Names. 1: the name and the email both hold it. 2: lower case, an email
  // with a capital. 3: another market, disabled. 4: only the email starts with
  // it. 5: neither. 6: the email holds it, but not at the start. 7: erased.
  // 8: no market. 9: the username is the email's own local part. 10: a phone
  // as the username, and another phone in the column. 11: an at sign in the
  // username. 12: no username. 13: an email with no at sign. 14: no email.
  // 15: the name holds it in the middle.
  member(1, {
    username: 'Quokka Alpha',
    email: 'quokka.alpha@example.invalid',
    mobile: '0800000101',
    verified_phone_e164: '+66800000101',
  }),
  member(2, { username: 'quokka beta', email: 'Beta.Quokka@example.invalid' }),
  member(3, {
    username: 'Zebra Quokka',
    email: 'zebra@example.invalid',
    market: 'VN',
    disabled: true,
  }),
  member(4, { username: 'Okapi', email: 'quokka.okapi@example.invalid' }),
  member(5, { username: 'Aardvark', email: 'aardvark@example.invalid' }),
  member(6, { username: 'Capybara', email: 'cap.quokka@example.invalid' }),
  member(7, {
    username: 'Quokka Erased',
    email: 'erased.quokka@example.invalid',
    anonymized_at: ERASED,
  }),
  member(8, {
    username: 'Quokka NoMarket',
    email: 'nomarket@example.invalid',
    market: undefined,
  }),
  member(9, {
    username: 'quokka.mask',
    email: 'quokka.mask@example.invalid',
  }),
  member(10, {
    username: '0800000111',
    email: 'phonename@example.invalid',
    mobile: '0800000999',
  }),
  member(11, { username: 'has@sign', email: 'hassign@example.invalid' }),
  member(12, { username: undefined, email: 'nameless@example.invalid' }),
  member(13, { username: 'Quokka NoAt', email: 'no-at-sign' }),
  member(14, { username: 'Quokka NoMail', email: undefined }),
  member(15, { username: 'The Quokka Club', email: 'club@example.invalid' }),
  // Phones. 21: both columns. 22: the plus form in the mobile column.
  // 23: only a verified number. 24: a mobile number. 25: another prefix.
  // 26: erased. 27: disabled. 28: another market. 29: a verified value with
  // no plus. 30: a blank mobile and a verified number. 31: no market.
  member(21, {
    username: 'Phone One',
    email: 'phone.one@example.invalid',
    mobile: '0800000201',
    verified_phone_e164: '+66800000201',
  }),
  member(22, { username: 'Phone Two', mobile: '+66800000202' }),
  member(23, { username: 'Phone Three', verified_phone_e164: '+66800000203' }),
  member(24, { username: 'Phone Four', mobile: '0800000204' }),
  member(25, { username: 'Phone Five', mobile: '0911111111' }),
  member(26, {
    username: 'Phone Six',
    mobile: '0800000206',
    anonymized_at: ERASED,
  }),
  member(27, { username: 'Phone Seven', mobile: '0800000207', disabled: true }),
  member(28, { username: 'Phone Eight', mobile: '0800000208', market: 'VN' }),
  member(29, { username: 'Phone Nine', verified_phone_e164: '0800000299' }),
  member(30, {
    username: 'Phone Ten',
    mobile: '   ',
    verified_phone_e164: '+66800000230',
  }),
  member(31, {
    username: 'Phone Eleven',
    mobile: '0800000211',
    market: undefined,
  }),
  // 32: a username that holds a plus and 2 digits, which is not a phone.
  member(32, { username: 'Code +08 Club' }),
  // Emails. 41, 45, 46 and 47 hold the same address and differ in one thing
  // each: 45 is erased, 46 is another market, 47 has no market. 42 has a
  // capital. 43 differs at the dot. 44 has a letter in front.
  member(41, { username: 'Email One', email: 'lemur.one@example.invalid' }),
  member(42, { username: 'Email Two', email: 'Lemur.Two@example.invalid' }),
  member(43, { username: 'Email Three', email: 'lemurXone@example.invalid' }),
  member(44, { username: 'Email Four', email: 'xlemur.one@example.invalid' }),
  member(45, {
    username: 'Email Five',
    email: 'lemur.one@example.invalid',
    anonymized_at: ERASED,
  }),
  member(46, {
    username: 'Email Six',
    email: 'lemur.one@example.invalid',
    market: 'VN',
  }),
  member(47, {
    username: 'Email Seven',
    email: 'lemur.one@example.invalid',
    market: undefined,
  }),
  // The member that shares its id with a payout and a claim.
  member(160, {
    _id: new Types.ObjectId(SHARED),
    username: 'Shared Id Member',
    email: 'shared@example.invalid',
  }),
  // Caps: 12, 11 and 10 members that hold one name.
  ...Array.from({ length: 12 }, (_, i) =>
    member(101 + i, {
      username: `Pangolin ${String(i + 1).padStart(2, '0')}`,
      email: `pangolin-${i + 1}@example.invalid`,
    }),
  ),
  ...Array.from({ length: 11 }, (_, i) =>
    member(121 + i, {
      username: `Ocelot ${String(i + 1).padStart(2, '0')}`,
      email: `ocelot-${i + 1}@example.invalid`,
    }),
  ),
  ...Array.from({ length: 10 }, (_, i) =>
    member(141 + i, {
      username: `Narwhal ${String(i + 1).padStart(2, '0')}`,
      email: `narwhal-${i + 1}@example.invalid`,
    }),
  ),
];

/** A partner record, a conversion of member 1 unless `over` says otherwise. */
const record = (n: number, over: Row = {}): Row =>
  plainRow({
    _id: cid(n),
    conversion_id: 700000 + n,
    user_id: uid(1),
    conversion_status: 'approved',
    currency: 'THB',
    market: 'TH',
    offer_name: 'Synthetic Shop',
    merchant_id: 8001,
    datetime_conversion: at('2026-11-05T03:00:00.000Z'),
    createdAt: SEED_TIME,
    updatedAt: SEED_TIME,
    ...over,
  });

/** Row `n` of a cap set: one order number, the time rising with `n`. */
const capRow = (n: number, key: string, base: number): Row =>
  record(base + n, {
    conversion_id: 800000 + base + n,
    adv_sub2: key,
    order_number_keys: [key],
    datetime_conversion: at(
      `2026-11-05T03:${String(10 + n).padStart(2, '0')}:00.000Z`,
    ),
  });

const RECORDS: Row[] = [
  // By id. 1: an id, and an order number. 2: another market, a padded status.
  // 3: no market, a text member id in capitals, `paid`. 4 and 5: one id twice,
  // the older inserted first. 6: the largest safe id. 7: the id after it (a
  // read for it would find this row, and none is sent). 8: nothing a record
  // can name. 10: found by its id and by its order number. 11: another row
  // that holds order number 700001. 12: an id stored as text, which the cast
  // of the read to a number never matches.
  record(1, {
    conversion_id: 700001,
    offer_name: 'Synthetic Shop One',
    adv_sub2: 'SYN-ORDER-0001',
    order_number_keys: ['SYN-ORDER-0001'],
    datetime_conversion: at('2026-11-10T03:00:00.000Z'),
  }),
  record(2, {
    conversion_id: 700002,
    user_id: uid(3),
    market: 'VN',
    conversion_status: 'Pending ',
    offer_name: 'Synthetic Shop Two',
  }),
  record(3, {
    conversion_id: 700003,
    user_id: typed(1).toUpperCase(),
    market: undefined,
    conversion_status: 'paid',
    offer_name: 'Synthetic Shop Three',
  }),
  record(4, {
    conversion_id: 700004,
    offer_name: 'Synthetic Shop Old',
    datetime_conversion: at('2026-11-01T03:00:00.000Z'),
  }),
  record(5, {
    conversion_id: 700004,
    offer_name: 'Synthetic Shop New',
    datetime_conversion: at('2026-11-12T03:00:00.000Z'),
  }),
  record(6, { conversion_id: 9007199254740991 }),
  record(7, { conversion_id: 9007199254740992 }),
  record(8, {
    conversion_id: 700008,
    user_id: undefined,
    merchant_id: undefined,
    offer_name: '   ',
    datetime_conversion: undefined,
    conversion_status: undefined,
    market: 'VN',
  }),
  record(12, { conversion_id: '700012', offer_name: 'Synthetic Shop Twelve' }),
  // 13: a member id that is not hex. 14: a time stored as text. 15: a time
  // that is text and not a date. 16: no record id, and an order number.
  record(13, { conversion_id: 700013, user_id: 'not-an-id' }),
  record(14, {
    conversion_id: 700014,
    datetime_conversion: '2026-11-03T03:00:00.000Z',
  }),
  record(15, { conversion_id: 700015, datetime_conversion: 'not a date' }),
  record(16, {
    conversion_id: undefined,
    adv_sub2: 'SYN-ORD-2016',
    order_number_keys: ['SYN-ORD-2016'],
  }),
  record(10, {
    conversion_id: 700010,
    adv_sub2: 'SYN-ORDER-0010',
    order_number_keys: ['700010'],
  }),
  record(11, {
    conversion_id: 799001,
    offer_name: 'Synthetic Shop Eleven',
    adv_sub2: 'SYN-ORDER-0011',
    order_number_keys: ['700001'],
    datetime_conversion: at('2026-11-11T03:00:00.000Z'),
  }),
  // By order number. 21, 22 and 23 hold SYN-ORD-2001 in their keys, in
  // Thailand, in Vietnam and with no market. 24 holds it only in `adv_sub2`
  // (its keys are stale). 25 holds two keys. 26 holds every character an
  // order number may have.
  record(21, {
    conversion_id: 702021,
    adv_sub2: 'SYN-ORD-2001',
    order_number_keys: ['SYN-ORD-2001'],
    datetime_conversion: at('2026-11-09T03:00:00.000Z'),
  }),
  record(22, {
    conversion_id: 702022,
    market: 'VN',
    adv_sub2: 'SYN-ORD-2001',
    order_number_keys: ['SYN-ORD-2001'],
    datetime_conversion: at('2026-11-11T03:00:00.000Z'),
  }),
  record(23, {
    conversion_id: 702023,
    market: undefined,
    adv_sub2: 'SYN-ORD-2001',
    order_number_keys: ['SYN-ORD-2001'],
    datetime_conversion: at('2026-11-10T03:00:00.000Z'),
  }),
  record(24, {
    conversion_id: 702024,
    adv_sub2: 'SYN-ORD-2001',
    order_number_keys: ['SYN-ORD-9999'],
    datetime_conversion: at('2026-11-12T03:00:00.000Z'),
  }),
  record(25, {
    conversion_id: 702025,
    adv_sub2: 'SYN-ORD-2001',
    order_number_keys: ['SYN-ORD-2001', 'OTHER-KEY-2002'],
    datetime_conversion: at('2026-11-08T03:00:00.000Z'),
  }),
  record(26, {
    conversion_id: 702026,
    adv_sub2: 'SYN.ORD_2003/A-1',
    order_number_keys: ['SYN.ORD_2003/A-1'],
  }),
  // Caps: 12, 11 and 10 records that hold one order number.
  ...Array.from({ length: 12 }, (_, i) => capRow(i + 1, 'SYN-CAP-3001', 30)),
  ...Array.from({ length: 11 }, (_, i) => capRow(i + 1, 'SYN-CAP-3002', 50)),
  ...Array.from({ length: 10 }, (_, i) => capRow(i + 1, 'SYN-CAP-3003', 70)),
  // One number that is a record id and an order number: 90 holds 700090 as its
  // id, 91 to 100 hold it in their keys. A search for it finds 11 records, one
  // more than a page, and the order-number read alone finds exactly a page.
  record(90, { conversion_id: 700090, offer_name: 'Synthetic Shop Ninety' }),
  ...Array.from({ length: 10 }, (_, i) => capRow(i + 1, '700090', 90)),
];

const PAYOUTS: Row[] = [
  // 1: Thailand. 2: Vietnam. 3: no market. 4: no member and no status.
  // 41: the payout that shares its id with a member and a claim.
  plainRow({
    _id: wid(1),
    user_id: uid(1),
    status: 'pending',
    market: 'TH',
    createdAt: at('2026-11-10T04:00:00.000Z'),
    updatedAt: SEED_TIME,
  }),
  plainRow({
    _id: wid(2),
    user_id: uid(3),
    status: 'paid',
    market: 'VN',
    createdAt: at('2026-11-10T05:00:00.000Z'),
    updatedAt: SEED_TIME,
  }),
  plainRow({
    _id: wid(3),
    user_id: uid(1),
    status: 'approved',
    createdAt: at('2026-11-10T06:00:00.000Z'),
    updatedAt: SEED_TIME,
  }),
  plainRow({
    _id: wid(4),
    market: 'TH',
    createdAt: at('2026-11-10T07:00:00.000Z'),
    updatedAt: SEED_TIME,
  }),
  plainRow({
    _id: new Types.ObjectId(SHARED),
    user_id: uid(1),
    status: 'pending',
    market: 'TH',
    createdAt: at('2026-11-10T08:00:00.000Z'),
    updatedAt: SEED_TIME,
  }),
];

const claim = (n: number, over: Row = {}): Row =>
  plainRow({
    _id: kid(n),
    offer_id: new Types.ObjectId(hexId('4c0f', n)),
    user_id: uid(1),
    order_id: `SYN-CLAIM-${String(n).padStart(4, '0')}`,
    status: 'pending',
    offer_snapshot: { name: 'Synthetic Claim Shop' },
    createdAt: at('2026-11-10T09:00:00.000Z'),
    updatedAt: SEED_TIME,
    ...over,
  });

const CLAIM_ROWS: Row[] = [
  // 1: a Thai member. 2: a Vietnamese member. 3: no member. 4: a member who is
  // gone. 5: the order number in the other field. 6: a member with no market.
  // 41: the claim that shares its id with a member and a payout.
  claim(1),
  claim(2, { user_id: uid(3) }),
  claim(3, { user_id: undefined }),
  claim(4, { user_id: uid(9999) }),
  claim(5, { order_id: undefined, orderId: 'SYN-CLAIM-ALT-0005' }),
  claim(6, { user_id: uid(8) }),
  claim(41, { _id: new Types.ObjectId(SHARED) }),
];

const lookup = (
  q: unknown,
  headers?: Record<string, string>,
): RecordedRequest => ({
  method: 'POST',
  path: '/admin/lookup',
  body: { q },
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
      { name: MissionOrder.name, schema: MissionOrderSchema },
      { name: AdminActivityEvent.name, schema: AdminActivityEventSchema },
    ]),
  ],
  controllers: [AdminLookupController],
  providers: [
    AdminLookupService,
    // #6402 Part 6: the record reads go through their port.
    ADMIN_LOOKUP_PORT_PROVIDER,
    AdminActivityService,
    ADMIN_ACTIVITY_PORT_PROVIDER,
    RolesGuard,
  ],
})
class AdminLookupRecordedModule {}

const TH = { kind: 'country', countryCodes: ['TH'] };
const VN = { kind: 'country', countryCodes: ['VN'] };
const FOUR_PERMISSIONS = [
  'conversion:view',
  'users:view',
  'withdraw:view',
  'brands:view',
];

describeLocalMongo(
  'admin lookup route, recorded responses (#6402 Part 4c)',
  () => {
    const connRef = (): Connection => connection();
    const secondRef = (): Connection => second;
    let second: Connection;
    const caller: Record<string, unknown> = {};
    const injected = injectedFailures();

    const { replay, connection } = useAdminSlice(
      'admin-lookup',
      baseMongoUri!,
      {
        module: AdminLookupRecordedModule,
        guards: [AuthAdminGuard, RateLimitGuard],
        user: caller,
        mongo: { monitorCommands: true },
        effects: {
          commands: commandLog(connRef, () => [
            USERS,
            CONVERSIONS,
            WITHDRAWS,
            CLAIMS,
          ]),
          logs: loggedLines(),
          injected: injected.source,
          users: changedRowsIn(secondRef, USERS),
          conversions: changedRowsIn(secondRef, CONVERSIONS),
          withdraws: changedRowsIn(secondRef, WITHDRAWS),
          claims: changedRowsIn(secondRef, CLAIMS),
        },
      },
    );

    const rowsOf = (name: string) => connection().collection(name);
    const modelOf = (model: { name: string }) => connection().model(model.name);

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
      // Every collection and unique index exists before a seed is written. The
      // conversions' own indexes include the one the order-number read is
      // pinned to by hint.
      for (const model of [
        User,
        Conversion,
        Withdraw,
        MissionOrder,
        AdminActivityEvent,
      ]) {
        await modelOf(model).createIndexes();
      }
      await rowsOf(USERS).insertMany(MEMBERS.map((row) => ({ ...row })));
      await rowsOf(CONVERSIONS).insertMany(RECORDS.map((row) => ({ ...row })));
      await rowsOf(WITHDRAWS).insertMany(PAYOUTS.map((row) => ({ ...row })));
      await rowsOf(CLAIMS).insertMany(CLAIM_ROWS.map((row) => ({ ...row })));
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

    // ---- the order-number index ----------------------------------------------
    /** The index the order-number read is pinned to is gone for the step. */
    const withoutOrderIndex: Setup = async () => {
      await rowsOf(CONVERSIONS).dropIndex(CONVERSION_ORDER_NUMBER_KEYS_INDEX);
      return async () => {
        await rowsOf(CONVERSIONS).createIndex(
          { order_number_keys: 1 },
          { name: CONVERSION_ORDER_NUMBER_KEYS_INDEX },
        );
      };
    };

    // ---- store failures -----------------------------------------------------
    type Sibling = { commandName: string; collection: string };
    /**
     * One `find` on `model` fails when its answer is awaited, after the
     * `siblings` commands of the same step have been sent and have finished, so
     * the step shows every command on any machine. `which` picks the call
     * whose filter holds that text.
     */
    const failFind =
      (
        model: { name: string },
        which: string | null,
        siblings: Sibling[],
        reason?: unknown,
      ): Setup =>
      () => {
        const barrier = afterCommands(connRef, siblings);
        const restore = failQueryOn(modelOf(model), 'find', {
          when: (args) => !which || JSON.stringify(args[0]).includes(which),
          reason,
          wait: () => barrier.done,
          note: () =>
            injected.note({
              model: model.name,
              method: 'find',
              call: which ?? 'first',
            }),
        });
        return () => {
          barrier.stop();
          restore();
        };
      };
    const find = (collection: string): Sibling => ({
      commandName: 'find',
      collection,
    });
    /** The access-log write fails with a rejected promise. */
    const failAccessLog: Setup = () =>
      failPromiseOn(modelOf(AdminActivityEvent), 'create', {
        note: () =>
          injected.note({ model: 'AdminActivityEvent', method: 'create' }),
      });

    const STEPS: Step[] = [
      // -- the body: what q may be ---------------------------------------------
      {
        n: '101',
        slug: 'q-missing-is-refused-with-the-lookup-words-and-nothing-is-read',
        request: { method: 'POST', path: '/admin/lookup', body: {} },
      },
      {
        n: '102',
        slug: 'q-of-spaces-only-is-refused-and-nothing-is-read',
        request: lookup('   '),
      },
      {
        n: '103',
        slug: 'q-of-2-characters-is-refused-and-nothing-is-read',
        request: lookup('ab'),
      },
      {
        n: '104',
        slug: 'q-of-3-characters-is-read-and-finds-nobody',
        request: lookup('zzz'),
      },
      {
        n: '105',
        slug: 'q-of-120-characters-is-read',
        request: lookup('x'.repeat(120)),
      },
      {
        n: '106',
        slug: 'q-of-121-characters-is-refused-and-nothing-is-read',
        request: lookup('x'.repeat(121)),
      },
      {
        n: '107',
        slug: 'q-with-spaces-around-it-is-trimmed-before-it-is-read-and-logged',
        request: lookup('  quokka  '),
      },
      {
        n: '108',
        slug: 'q-that-is-a-number-is-refused-and-nothing-is-read',
        request: lookup(123456),
      },
      {
        n: '109',
        slug: 'q-that-is-a-list-is-refused-and-nothing-is-read',
        request: lookup(['quokka']),
      },
      {
        n: '110',
        slug: 'another-key-in-the-body-is-refused-and-nothing-is-read',
        request: {
          method: 'POST',
          path: '/admin/lookup',
          body: { q: 'quokka', extra: 1 },
        },
      },
      {
        n: '111',
        slug: 'q-with-the-last-control-character-below-the-space-is-refused',
        request: lookup('quo\u001fkka'),
      },
      {
        n: '112',
        slug: 'q-with-a-space-inside-is-read',
        request: lookup('quo kka'),
      },
      {
        n: '113',
        slug: 'q-with-a-tilde-inside-is-read',
        request: lookup('quo~kka'),
      },
      {
        n: '114',
        slug: 'q-with-the-delete-character-is-refused',
        request: lookup('quo\u007fkka'),
      },
      {
        n: '115',
        slug: 'q-with-the-first-c1-control-character-is-refused',
        request: lookup('quo\u0080kka'),
      },
      {
        n: '116',
        slug: 'q-with-the-last-c1-control-character-is-refused',
        request: lookup('quo\u009fkka'),
      },
      {
        n: '117',
        slug: 'q-with-a-no-break-space-inside-is-read',
        request: lookup('quo\u00a0kka'),
      },
      {
        n: '118',
        slug: 'q-with-a-tab-inside-is-refused',
        request: lookup('quo\tkka'),
      },
      {
        n: '119',
        slug: 'q-with-a-line-feed-inside-is-refused',
        request: lookup('quo\nkka'),
      },
      {
        n: '120',
        slug: 'q-of-2-characters-with-spaces-around-it-is-refused-after-the-trim',
        request: lookup(' ab '),
      },

      // -- members by id --------------------------------------------------------
      {
        n: '201',
        slug: 'member-id-finds-that-member-and-logs-an-objectid-search',
        request: lookup(typed(1)),
      },
      {
        n: '202',
        slug: 'member-id-in-upper-case-finds-the-member',
        request: lookup(typed(1).toUpperCase()),
      },
      {
        n: '203',
        slug: 'id-of-an-erased-member-finds-nobody',
        request: lookup(typed(7)),
      },
      {
        n: '204',
        slug: 'id-of-no-member-finds-nobody',
        request: lookup(typed(999)),
      },
      {
        n: '205',
        slug: 'id-that-a-member-a-payout-and-a-claim-share-finds-all-three',
        request: lookup(SHARED),
      },
      {
        n: '206',
        slug: 'country-team-of-vietnam-does-not-find-a-thai-member-by-id',
        request: lookup(typed(1)),
        setup: asScope(VN),
      },
      {
        n: '207',
        slug: 'country-team-of-thailand-does-not-find-a-member-with-no-market-by-id',
        request: lookup(typed(8)),
        setup: asScope(TH),
      },
      {
        n: '208',
        slug: 'head-office-finds-a-member-with-no-market-by-id',
        request: lookup(typed(8)),
      },

      // -- members by email ---------------------------------------------------------
      {
        n: '221',
        slug: 'email-finds-every-live-member-who-holds-it-and-not-the-erased-one',
        request: lookup('lemur.one@example.invalid'),
      },
      {
        n: '222',
        slug: 'country-team-of-thailand-finds-only-the-member-of-its-market-by-email',
        request: lookup('lemur.one@example.invalid'),
        setup: asScope(TH),
      },
      {
        n: '223',
        slug: 'email-in-capitals-finds-the-lower-case-email-by-its-lower-case-form',
        request: lookup('LEMUR.ONE@EXAMPLE.INVALID'),
      },
      {
        n: '224',
        slug: 'email-typed-with-the-stored-capital-finds-the-capital-email',
        request: lookup('Lemur.Two@'),
      },
      {
        n: '225',
        slug: 'email-typed-in-lower-case-does-not-find-the-capital-email',
        request: lookup('lemur.two@'),
      },
      {
        n: '226',
        slug: 'email-prefix-with-a-dot-does-not-find-the-address-that-differs-at-the-dot',
        request: lookup('lemur.one@'),
      },
      {
        n: '227',
        slug: 'email-without-the-at-sign-is-read-as-a-name-and-finds-the-emails-that-start-with-it',
        request: lookup('lemur.'),
      },
      {
        n: '228',
        slug: 'email-start-typed-in-capitals-without-an-at-sign-finds-the-lower-case-emails',
        request: lookup('LEMUR.'),
      },
      {
        n: '229',
        slug: 'email-start-typed-with-the-stored-capital-without-an-at-sign-finds-the-capital-email',
        request: lookup('Lemur.T'),
      },

      // -- members by phone -------------------------------------------------------------
      {
        n: '301',
        slug: 'phone-with-a-zero-finds-the-mobile-numbers-and-the-plus-66-forms',
        request: lookup('08000002'),
      },
      {
        n: '302',
        slug: 'phone-in-the-plus-66-form-finds-the-plus-forms-and-the-zero-forms',
        request: lookup('+6680000020'),
      },
      {
        n: '303',
        slug: 'phone-with-spaces-dashes-and-brackets-is-read-without-them',
        request: lookup('(080) 000-02'),
      },
      {
        n: '304',
        slug: 'phone-with-no-zero-and-no-plus-reads-the-mobile-column-only',
        request: lookup('800000203'),
      },
      {
        n: '305',
        slug: 'phone-of-3-digits-is-a-phone',
        request: lookup('091'),
      },
      {
        n: '306',
        slug: 'plus-and-2-digits-is-read-as-a-name-and-finds-the-username-that-holds-it',
        request: lookup('+08'),
      },
      {
        n: '307',
        slug: 'phone-with-a-zero-finds-a-member-who-has-only-a-verified-number',
        request: lookup('0800000203'),
      },
      {
        n: '308',
        slug: 'verified-column-is-not-read-for-a-number-that-starts-with-a-zero',
        request: lookup('0800000299'),
      },
      {
        n: '309',
        slug: 'blank-mobile-shows-the-verified-number-in-the-mask',
        request: lookup('+66800000230'),
      },
      {
        n: '310',
        slug: 'phone-of-7-digits-is-logged-as-text',
        request: lookup('0800000'),
      },
      {
        n: '311',
        slug: 'country-team-of-thailand-finds-only-the-phones-of-its-market',
        request: lookup('08000002'),
        setup: asScope(TH),
      },
      {
        n: '312',
        slug: 'country-team-of-vietnam-finds-only-the-phones-of-its-market',
        request: lookup('08000002'),
        setup: asScope(VN),
      },
      {
        n: '313',
        slug: 'phone-that-is-the-username-of-a-member-is-not-read-from-the-username',
        request: lookup('0800000111'),
      },

      // -- members by name --------------------------------------------------------------
      {
        n: '401',
        slug: 'name-finds-usernames-that-hold-it-and-emails-that-start-with-it-newest-first',
        request: lookup('quokka'),
      },
      {
        n: '402',
        slug: 'name-in-capitals-finds-the-same-members',
        request: lookup('QUOKKA'),
      },
      {
        n: '403',
        slug: 'name-with-a-dot-reads-the-dot-as-a-dot',
        request: lookup('quokka.'),
      },
      {
        n: '404',
        slug: 'country-team-of-thailand-finds-only-the-members-of-its-market-by-name',
        request: lookup('quokka'),
        setup: asScope(TH),
      },
      {
        n: '405',
        slug: 'country-team-of-vietnam-finds-only-the-members-of-its-market-by-name',
        request: lookup('quokka'),
        setup: asScope(VN),
      },
      {
        n: '406',
        slug: 'country-team-of-two-markets-does-not-find-a-member-with-no-market',
        request: lookup('quokka'),
        setup: asScope({ kind: 'country', countryCodes: ['TH', 'VN'] }),
      },
      {
        n: '407',
        slug: 'region-team-finds-the-members-of-the-markets-in-its-region',
        request: lookup('quokka'),
        setup: asScope({ kind: 'region', regionIds: ['sea'] }),
      },
      {
        n: '408',
        slug: 'member-with-no-username-is-found-by-its-email-and-has-no-name',
        request: lookup('nameless'),
      },
      {
        n: '409',
        slug: 'username-that-is-a-phone-number-is-masked',
        request: lookup('phonename'),
      },
      {
        n: '410',
        slug: 'username-with-an-at-sign-is-masked',
        request: lookup('has'),
      },
      {
        n: '411',
        slug: 'username-that-is-the-local-part-of-the-email-is-masked',
        request: lookup('mask'),
      },
      {
        n: '412',
        slug: 'name-held-by-12-members-lists-the-newest-10-and-says-there-are-more',
        request: lookup('pangolin'),
      },
      {
        n: '413',
        slug: 'name-held-by-11-members-lists-the-newest-10-and-says-there-are-more',
        request: lookup('ocelot'),
      },
      {
        n: '414',
        slug: 'name-held-by-10-members-lists-all-10-and-says-no-more',
        request: lookup('narwhal'),
      },

      // -- partner records by id ----------------------------------------------------------
      {
        n: '501',
        slug: 'record-id-finds-the-record-stored-with-a-number-id-and-then-the-record-that-holds-it-as-an-order-number',
        request: lookup('700001'),
      },
      {
        n: '502',
        slug: 'record-id-finds-a-record-of-another-market-and-trims-and-lower-cases-its-status',
        request: lookup('700002'),
      },
      {
        n: '503',
        slug: 'record-id-held-by-two-rows-lists-the-newer-row-once',
        request: lookup('700004'),
      },
      {
        n: '504',
        slug: 'record-id-of-16-digits-that-is-a-safe-integer-is-read',
        request: lookup('9007199254740991'),
      },
      {
        n: '505',
        slug: 'record-id-of-16-digits-that-is-not-a-safe-integer-is-not-read',
        request: lookup('9007199254740992'),
      },
      {
        n: '506',
        slug: 'record-id-with-a-leading-zero-is-not-a-record-id',
        request: lookup('0700001'),
      },
      {
        n: '507',
        slug: 'record-id-of-17-digits-is-not-a-record-id',
        request: lookup('12345678901234567'),
      },
      {
        n: '508',
        slug: 'record-with-no-member-no-merchant-no-name-no-time-and-no-status-answers-nulls',
        request: lookup('700008'),
      },
      {
        n: '509',
        slug: 'record-with-a-member-id-in-capitals-answers-it-in-lower-case-and-folds-paid',
        request: lookup('700003'),
      },
      {
        n: '510',
        slug: 'record-found-by-its-id-and-by-its-order-number-is-listed-once',
        request: lookup('700010'),
      },
      {
        n: '511',
        slug: 'country-team-of-thailand-finds-a-record-with-no-market',
        request: lookup('700003'),
        setup: asScope(TH),
      },
      {
        n: '512',
        slug: 'country-team-of-thailand-does-not-find-a-record-of-vietnam',
        request: lookup('700002'),
        setup: asScope(TH),
      },
      {
        n: '513',
        slug: 'country-team-of-vietnam-does-not-find-a-record-with-no-market',
        request: lookup('700003'),
        setup: asScope(VN),
      },
      {
        n: '514',
        slug: 'country-team-of-vietnam-finds-a-record-of-vietnam',
        request: lookup('700002'),
        setup: asScope(VN),
      },
      {
        n: '515',
        slug: 'record-stored-with-a-text-id-is-not-found-by-its-id',
        request: lookup('700012'),
      },
      {
        n: '516',
        slug: 'record-with-a-member-id-that-is-not-hex-answers-no-member',
        request: lookup('700013'),
      },
      {
        n: '517',
        slug: 'record-time-stored-as-text-is-answered-as-an-iso-time',
        request: lookup('700014'),
      },
      {
        n: '518',
        slug: 'record-time-stored-as-text-that-is-not-a-date-answers-null',
        request: lookup('700015'),
      },

      // -- payouts and claims by id --------------------------------------------------------
      {
        n: '601',
        slug: 'payout-id-finds-the-payout',
        request: lookup(hexId('4c0a', 1)),
      },
      {
        n: '602',
        slug: 'payout-with-no-member-and-no-status-answers-nulls',
        request: lookup(hexId('4c0a', 4)),
      },
      {
        n: '603',
        slug: 'head-office-finds-a-payout-with-no-market',
        request: lookup(hexId('4c0a', 3)),
      },
      {
        n: '604',
        slug: 'country-team-of-thailand-finds-a-payout-with-no-market',
        request: lookup(hexId('4c0a', 3)),
        setup: asScope(TH),
      },
      {
        n: '605',
        slug: 'country-team-of-vietnam-does-not-find-a-payout-with-no-market',
        request: lookup(hexId('4c0a', 3)),
        setup: asScope(VN),
      },
      {
        n: '606',
        slug: 'country-team-of-thailand-does-not-find-a-payout-of-vietnam',
        request: lookup(hexId('4c0a', 2)),
        setup: asScope(TH),
      },
      {
        n: '607',
        slug: 'claim-id-finds-the-claim-and-reads-the-market-of-its-owner',
        request: lookup(hexId('4c0d', 1)),
      },
      {
        n: '608',
        slug: 'claim-with-its-order-number-in-the-other-field-answers-it',
        request: lookup(hexId('4c0d', 5)),
      },
      {
        n: '609',
        slug: 'head-office-finds-a-claim-whose-owner-is-gone-with-no-market',
        request: lookup(hexId('4c0d', 4)),
      },
      {
        n: '610',
        slug: 'head-office-finds-a-claim-with-no-owner-and-reads-no-owner',
        request: lookup(hexId('4c0d', 3)),
      },
      {
        n: '611',
        slug: 'head-office-finds-a-claim-whose-owner-has-no-market',
        request: lookup(hexId('4c0d', 6)),
      },
      {
        n: '612',
        slug: 'country-team-of-thailand-finds-the-claim-of-a-thai-member',
        request: lookup(hexId('4c0d', 1)),
        setup: asScope(TH),
      },
      {
        n: '613',
        slug: 'country-team-of-thailand-does-not-find-the-claim-of-a-vietnamese-member',
        request: lookup(hexId('4c0d', 2)),
        setup: asScope(TH),
      },
      {
        n: '614',
        slug: 'country-team-of-thailand-does-not-find-a-claim-whose-owner-is-gone',
        request: lookup(hexId('4c0d', 4)),
        setup: asScope(TH),
      },
      {
        n: '615',
        slug: 'country-team-of-thailand-does-not-find-a-claim-whose-owner-has-no-market',
        request: lookup(hexId('4c0d', 6)),
        setup: asScope(TH),
      },
      {
        n: '616',
        slug: 'country-team-of-thailand-finds-the-member-the-payout-and-the-claim-that-share-an-id',
        request: lookup(SHARED),
        setup: asScope(TH),
      },
      {
        n: '617',
        slug: 'country-team-of-thailand-does-not-find-a-claim-with-no-owner',
        request: lookup(hexId('4c0d', 3)),
        setup: asScope(TH),
      },

      // -- partner records by order number -----------------------------------------------
      {
        n: '701',
        slug: 'order-number-finds-the-records-that-hold-it-in-their-keys-newest-first-and-not-the-stale-one',
        request: lookup('SYN-ORD-2001'),
      },
      {
        n: '702',
        slug: 'order-number-in-lower-case-is-read-in-upper-case',
        request: lookup('syn-ord-2001'),
      },
      {
        n: '703',
        slug: 'order-number-in-full-width-letters-is-folded-before-it-is-read',
        request: lookup(
          '\uFF33\uFF39\uFF2E-\uFF2F\uFF32\uFF24-\uFF12\uFF10\uFF10\uFF11',
        ),
      },
      {
        n: '704',
        slug: 'order-number-with-dot-underscore-slash-and-dash-is-read',
        request: lookup('SYN.ORD_2003/A-1'),
      },
      {
        n: '705',
        slug: 'order-number-found-through-its-second-key',
        request: lookup('OTHER-KEY-2002'),
      },
      {
        n: '706',
        slug: 'text-of-3-characters-is-not-read-as-an-order-number',
        request: lookup('a-1'),
      },
      {
        n: '707',
        slug: 'text-of-4-characters-with-a-digit-is-read-as-an-order-number',
        request: lookup('a-12'),
      },
      {
        n: '708',
        slug: 'order-number-of-64-characters-is-read',
        request: lookup(`${'Z'.repeat(63)}1`),
      },
      {
        n: '709',
        slug: 'text-of-65-characters-is-not-read-as-an-order-number',
        request: lookup(`${'Z'.repeat(64)}1`),
      },
      {
        n: '710',
        slug: 'text-with-a-space-is-not-read-as-an-order-number',
        request: lookup('syn ord 2001'),
      },
      {
        n: '711',
        slug: 'text-with-no-digit-is-not-read-as-an-order-number',
        request: lookup('abcdef'),
      },
      {
        n: '712',
        slug: 'date-is-not-read-as-an-order-number',
        request: lookup('2026-11-15'),
      },
      {
        n: '713',
        slug: 'order-number-held-by-12-records-lists-the-newest-10-and-says-there-are-more',
        request: lookup('SYN-CAP-3001'),
      },
      {
        n: '714',
        slug: 'order-number-held-by-11-records-lists-the-newest-10-and-says-there-are-more',
        request: lookup('SYN-CAP-3002'),
      },
      {
        n: '715',
        slug: 'order-number-held-by-10-records-lists-all-10-and-says-no-more',
        request: lookup('SYN-CAP-3003'),
      },
      {
        n: '716',
        slug: 'country-team-of-thailand-finds-the-order-records-of-its-market-and-with-no-market',
        request: lookup('SYN-ORD-2001'),
        setup: asScope(TH),
      },
      {
        n: '717',
        slug: 'country-team-of-vietnam-finds-the-order-records-of-its-market-only',
        request: lookup('SYN-ORD-2001'),
        setup: asScope(VN),
      },
      {
        n: '718',
        slug: 'order-record-with-no-record-id-answers-an-empty-id',
        request: lookup('SYN-ORD-2016'),
      },
      {
        n: '719',
        slug: 'record-id-that-is-also-the-order-number-of-10-other-records-lists-the-id-record-and-the-newest-9-and-says-there-are-more',
        request: lookup('700090'),
      },

      // -- the order-number read that is allowed to fail ------------------------------------------
      {
        n: '801',
        slug: 'order-number-read-fails-for-a-missing-index-and-the-answer-says-order-numbers-are-unavailable',
        request: lookup('700001'),
        setup: withoutOrderIndex,
      },
      {
        n: '802',
        slug: 'order-number-read-fails-with-an-error-and-the-answer-says-order-numbers-are-unavailable',
        request: lookup('700001'),
        setup: failFind(Conversion, 'order_number_keys', [
          find(USERS),
          find(CONVERSIONS),
        ]),
      },
      {
        n: '803',
        slug: 'order-number-read-fails-with-a-value-that-is-not-an-error-and-the-warning-says-unknown',
        request: lookup('700001'),
        setup: failFind(
          Conversion,
          'order_number_keys',
          [find(USERS), find(CONVERSIONS)],
          'plain text',
        ),
      },

      // -- roles --------------------------------------------------------------------------------------
      {
        n: '901',
        slug: 'viewer-looks-up-a-member',
        request: lookup('quokka'),
        setup: asRole('viewer'),
      },
      {
        n: '902',
        slug: 'caller-with-no-role-is-read-as-viewer-and-looks-up-a-member',
        request: lookup('quokka'),
        setup: withNoRole,
      },
      {
        n: '903',
        slug: 'custom-role-with-no-permission-is-refused-and-nothing-is-read',
        request: lookup('quokka'),
        setup: asRole('custom-role-1'),
      },
      {
        n: '904',
        slug: 'custom-role-with-the-four-view-permissions-is-let-in',
        request: lookup('quokka'),
        setup: asRole('custom-role-1', { permissions: FOUR_PERMISSIONS }),
      },
      ...FOUR_PERMISSIONS.map((missing, i) => ({
        n: `${905 + i}`,
        slug: `custom-role-without-${missing.replace(':', '-')}-is-refused`,
        request: lookup('quokka'),
        setup: asRole('custom-role-1', {
          permissions: FOUR_PERMISSIONS.filter((one) => one !== missing),
        }),
      })),

      // -- scope that finds nothing --------------------------------------------------------------------
      {
        n: '910',
        slug: 'country-team-with-no-country-finds-nothing-and-reads-nothing',
        request: lookup('quokka'),
        setup: asScope({ kind: 'country', countryCodes: [] }),
      },
      {
        n: '911',
        slug: 'region-team-of-an-unknown-region-finds-nothing-and-reads-nothing',
        request: lookup('quokka'),
        setup: asScope({ kind: 'region', regionIds: ['nowhere'] }),
      },

      // -- who is calling, and the access log ------------------------------------------------------------
      {
        n: '920',
        slug: 'caller-with-no-subject-is-refused-only-after-the-reads',
        request: lookup('quokka'),
        setup: withClaims({ sub: undefined }),
      },
      {
        n: '921',
        slug: 'access-row-label-falls-back-to-the-email-claim',
        request: lookup('quokka'),
        setup: withClaims({
          username: undefined,
          email: 'recorder-claim@example.invalid',
        }),
      },
      {
        n: '922',
        slug: 'access-row-label-falls-back-to-the-subject',
        request: lookup('quokka'),
        setup: withClaims({ username: undefined, email: undefined }),
      },
      {
        n: '923',
        slug: 'agent-header-webmcp-is-marked-on-the-access-row',
        request: lookup('quokka', { [ADMIN_AGENT_HEADER]: 'webmcp' }),
      },
      {
        n: '924',
        slug: 'agent-header-with-another-value-is-not-marked-on-the-access-row',
        request: lookup('quokka', { [ADMIN_AGENT_HEADER]: 'other-agent' }),
      },

      // -- store failures ------------------------------------------------------------------------------------
      {
        n: '930',
        slug: 'member-read-fails-and-answers-500-after-the-record-reads-were-sent',
        request: lookup('700001'),
        setup: failFind(User, null, [find(CONVERSIONS), find(CONVERSIONS)]),
      },
      {
        n: '931',
        slug: 'record-id-read-fails-and-answers-500-after-the-other-reads-were-sent',
        request: lookup('700001'),
        setup: failFind(Conversion, 'conversion_id', [
          find(USERS),
          find(CONVERSIONS),
        ]),
      },
      {
        n: '932',
        slug: 'payout-read-fails-and-answers-500-after-the-other-reads-were-sent',
        request: lookup(hexId('4c0a', 1)),
        setup: failFind(Withdraw, null, [
          find(USERS),
          find(CLAIMS),
          find(CONVERSIONS),
        ]),
      },
      {
        n: '933',
        slug: 'claim-read-fails-and-answers-500-after-the-other-reads-were-sent',
        request: lookup(hexId('4c0d', 1)),
        setup: failFind(MissionOrder, null, [
          find(USERS),
          find(WITHDRAWS),
          find(CONVERSIONS),
        ]),
      },
      {
        n: '934',
        slug: 'claim-owner-read-fails-and-answers-500-after-the-claim-was-read',
        request: lookup(hexId('4c0d', 1)),
        setup: failFind(User, '$in', []),
      },
      {
        n: '935',
        slug: 'access-log-write-fails-and-answers-500-after-the-reads',
        request: lookup('quokka'),
        setup: failAccessLog,
      },
    ];

    it('uses each step number once and a unique name', () => {
      expect(new Set(STEPS.map((step) => step.n)).size).toBe(STEPS.length);
      expect(new Set(STEPS.map((step) => step.slug)).size).toBe(STEPS.length);
    });

    it('seeds the collections the commands are recorded for', () => {
      const names = [User, Conversion, Withdraw, MissionOrder].map(
        (model) => modelOf(model).collection.collectionName,
      );
      expect(names).toEqual([USERS, CONVERSIONS, WITHDRAWS, CLAIMS]);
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
