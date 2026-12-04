import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import mongoose, { type Connection } from 'mongoose';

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
import { everyLogEffect } from 'src/offer/testing/every-log-effect';
import { useAdminSlice } from 'src/test-support/admin-slice';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { type RecordedRequest } from 'src/test-support/recorded-response';
import { User } from 'src/user/schemas/user.schema';
import { UserDataModule } from 'src/user/user-data.module';

import {
  RECORDING_ADMIN,
  commandLog,
  rowChanges,
} from '../brand-grouping/testing/recorded-effects';
import { asCaller, rejectCalls } from '../brand-grouping/testing/recording-kit';
import {
  boundsLog,
  idOf,
  rejectAtExec,
  without,
  type Row,
} from '../gogopass/testing/recorded-reads';
import { MemberLookupController } from './member-lookup.controller';
import { MemberLookupService } from './member-lookup.service';

/**
 * #6402 Part 4a: what `GET /admin/members/lookup` answers, which driver
 * commands it sends and which access-log row it writes, recorded on today's
 * code before the folder moves behind the data-access layer (Part 6). The
 * service holds no model: it reads the `users` collection through the
 * `UserReadPort`, so the recorded commands are the port adapter's.
 *
 * The folder has no module of its own (`admin.module.ts` lists its controller
 * and service), so `MemberLookupRecordedModule` wires what production wires:
 * the controller, the service, the activity service the controller's access
 * log uses, the admin scope and the real `UserDataModule`. `AuthAdminGuard`
 * and the rate limiter are replaced (the limiter's 429 lives in `auth/`, and a
 * frozen clock could not trip it); the real `RolesGuard` runs.
 *
 * KEPT, per step: the request, the status, the headers and the body (byte for
 * byte); the driver commands on `users`, with their `maxTimeMS`; every row
 * change of `users` (none: a lookup writes nothing, read through a second
 * connection); the new rows of `admin_activity_events`; and every log line.
 * Everything is synthetic: names are "Synthetic ...", addresses end
 * `.invalid`, and a phone number is a plainly counted one (`0800000003`).
 */
@Module({
  imports: [
    AdminScopeModule,
    UserDataModule,
    MongooseModule.forFeature([
      { name: AdminActivityEvent.name, schema: AdminActivityEventSchema },
    ]),
  ],
  controllers: [MemberLookupController],
  providers: [
    MemberLookupService,
    AdminActivityService,
    ADMIN_ACTIVITY_PORT_PROVIDER,
    RolesGuard,
  ],
})
class MemberLookupRecordedModule {}

const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

const SEEDED_AT = new Date('2026-11-01T05:00:00.000Z');
const FROZEN_AT = new Date('2026-11-10T03:00:00.000Z');
const userId = (n: number) => idOf(1, n);
const hex = (n: number) => userId(n).toHexString();

/** One account; `extra` adds or replaces fields, `without` takes keys away. */
function user(n: number, username: string | null, extra: Row = {}): Row {
  const row: Row = {
    _id: userId(n),
    username,
    id_firebase: `synthetic-firebase-uid-${n}`,
    market: 'TH',
    createdAt: SEEDED_AT,
    updatedAt: SEEDED_AT,
    ...extra,
  };
  return username === null ? without(row, 'username') : row;
}

/**
 * Who a lookup can find. Each row below differs from the one a step wants in
 * one clause (the PR's decoy table): another market, no market, erased, the
 * other case of an email, the other form of a number.
 */
const USERS: Row[] = [
  user(1, 'Synthetic Alpha', { email: 'alpha@example.invalid' }),
  // Disabled; an email stored in mixed case.
  user(2, 'Synthetic Bravo', {
    email: 'Bravo.Mixed@example.invalid',
    disabled: true,
  }),
  // Frozen with the date it was frozen; the number is stored as typed in Thailand.
  user(3, 'Synthetic Charlie', {
    email: 'charlie@example.invalid',
    mobile: '0800000003',
    wallet_frozen: true,
    wallet_frozen_at: FROZEN_AT,
  }),
  // Frozen with no date stored; the number is in the verified column, in + form.
  user(4, 'Synthetic Delta', {
    verified_phone_e164: '+66800000004',
    wallet_frozen: true,
  }),
  // Not frozen now, with the date of an old freeze; the number is stored in + form.
  user(5, 'Synthetic Echo', {
    mobile: '+66800000005',
    wallet_frozen: false,
    wallet_frozen_at: FROZEN_AT,
  }),
  // Another market, and a number that is not Thai.
  user(6, 'Synthetic Foxtrot', { market: 'VN', mobile: '+84900000006' }),
  // No market at all: head office finds him, a country team does not.
  without(
    user(7, 'Synthetic Golf', { email: 'golf@example.invalid' }),
    'market',
  ),
  // Two emails that differ in case only.
  user(8, 'Synthetic Hotel', { email: 'twin@example.invalid' }),
  user(9, 'Synthetic India', { email: 'Twin@example.invalid' }),
  // Three accounts hold one number, in three forms and two columns.
  user(10, 'Synthetic Juliet', { mobile: '0800000010' }),
  user(11, 'Synthetic Kilo', { verified_phone_e164: '+66800000010' }),
  user(12, 'Synthetic Lima', { mobile: '+66800000010' }),
  // Erased: email, number and id exist and none of them finds it.
  user(13, 'Synthetic Erased', {
    email: 'erased@example.invalid',
    mobile: '0800000013',
    anonymized_at: new Date('2026-10-20T00:00:00.000Z'),
  }),
  // A number stored with punctuation is not found by the same text.
  user(14, 'Synthetic Mike', { mobile: '080-000-0014' }),
  // No username, and an email stored in lower case.
  user(15, null, { email: 'nameless@example.invalid' }),
  // An erasure date stored as null: found, as a missing field is.
  user(16, 'Synthetic Papa', {
    email: 'lower.case@example.invalid',
    anonymized_at: null,
  }),
];

const get = (path: string): RecordedRequest => ({ method: 'GET', path });
const lookup = (q: string) =>
  get(`/admin/members/lookup?q=${encodeURIComponent(q)}`);

const COUNTRY = (...codes: string[]): Row => ({
  scope: { kind: 'country', countryCodes: codes },
});
const REGION = (...ids: string[]): Row => ({
  scope: { kind: 'region', regionIds: ids },
});

type Fail = { method: string; how?: 'exec' | 'reject'; model: string };
type Opts = { as?: Row; fail?: Fail };
type Step = [name: string, req: RecordedRequest, opts?: Opts];

const ID_STEPS: Step[] = [
  ['01-member-id-finds-the-member', lookup(hex(1))],
  ['02-member-id-in-capitals-finds-the-member', lookup(hex(1).toUpperCase())],
  ['03-member-id-that-no-account-holds-finds-nobody', lookup(hex(99))],
  ['04-member-id-of-an-erased-account-finds-nobody', lookup(hex(13))],
];

const EMAIL_STEPS: Step[] = [
  ['10-email-as-stored-finds-the-member', lookup('alpha@example.invalid')],
  [
    '11-email-typed-in-capitals-finds-the-lower-case-one',
    lookup('LOWER.CASE@example.invalid'),
  ],
  [
    '12-email-stored-in-mixed-case-is-found-as-typed',
    lookup('Bravo.Mixed@example.invalid'),
  ],
  [
    '13-email-stored-in-mixed-case-is-not-found-in-lower-case',
    lookup('bravo.mixed@example.invalid'),
  ],
  [
    '14-email-stored-in-mixed-case-is-not-found-in-capitals',
    lookup('BRAVO.MIXED@EXAMPLE.INVALID'),
  ],
  [
    '15-email-of-an-erased-account-finds-nobody',
    lookup('erased@example.invalid'),
  ],
  [
    '16-two-emails-that-differ-in-case-only-are-ambiguous',
    lookup('Twin@example.invalid'),
  ],
  [
    '17-lower-case-email-finds-only-its-own-account',
    lookup('twin@example.invalid'),
  ],
  [
    '18-email-with-spaces-around-it-is-trimmed-before-the-read',
    lookup('  alpha@example.invalid  '),
  ],
];

const PHONE_STEPS: Step[] = [
  [
    '20-phone-with-a-zero-finds-the-number-stored-as-typed',
    lookup('0800000003'),
  ],
  [
    '21-phone-with-a-zero-finds-the-number-stored-in-plus-form-in-the-verified-column',
    lookup('0800000004'),
  ],
  [
    '22-phone-in-plus-form-finds-the-number-stored-with-a-zero',
    lookup('+66800000003'),
  ],
  [
    '23-phone-with-spaces-dashes-and-brackets-is-read-without-them',
    lookup('(080) 000-0003'),
  ],
  [
    '24-phone-with-a-zero-finds-the-number-stored-in-plus-form-in-the-mobile-column',
    lookup('0800000005'),
  ],
  ['25-phone-that-is-not-thai-is-found-as-typed', lookup('+84 900 000 006')],
  ['26-phone-that-no-account-holds-finds-nobody', lookup('0800000099')],
  [
    '27-phone-stored-with-dashes-is-not-found-by-the-same-text',
    lookup('080-000-0014'),
  ],
  [
    '28-phone-held-by-three-accounts-is-ambiguous-and-two-are-read',
    lookup('0800000010'),
  ],
  ['29-phone-of-an-erased-account-finds-nobody', lookup('0800000013')],
  [
    '30-phone-of-7-digits-is-not-a-phone-and-nothing-is-read',
    lookup('1234567'),
  ],
  [
    '31-phone-of-16-digits-is-not-a-phone-and-nothing-is-read',
    lookup('1234567890123456'),
  ],
  [
    '32-phone-with-a-plus-in-the-middle-is-not-a-phone-and-nothing-is-read',
    lookup('080+0000003'),
  ],
  [
    '33-phone-with-a-letter-is-not-a-phone-and-nothing-is-read',
    lookup('080000000O3'),
  ],
  [
    '34-phone-of-8-digits-with-no-thai-form-is-read-as-typed',
    lookup('08000000'),
  ],
  [
    '35-text-that-is-not-an-id-an-email-or-a-phone-reads-nothing',
    lookup('Synthetic Alpha'),
  ],
  [
    '36-text-of-254-characters-is-allowed-and-reads-nothing',
    lookup('a'.repeat(254)),
  ],
  [
    '37-phone-in-plus-form-that-is-not-valid-is-read-as-typed',
    lookup('+0123456789'),
  ],
  [
    '38-phone-in-plus-66-form-of-9-digits-has-no-national-form',
    lookup('+6612345678'),
  ],
];

const HIT_STEPS: Step[] = [
  ['40-disabled-account-is-shown-as-disabled', lookup(hex(2))],
  ['41-frozen-wallet-shows-the-date-it-was-frozen', lookup(hex(3))],
  ['42-frozen-wallet-with-no-date-shows-none', lookup(hex(4))],
  ['43-unfrozen-wallet-shows-no-date-although-one-is-stored', lookup(hex(5))],
  ['44-account-with-no-username-has-no-name', lookup(hex(15))],
];

const SCOPE_STEPS: Step[] = [
  ['50-head-office-finds-a-member-of-any-market', lookup(hex(6))],
  [
    '51-country-team-does-not-find-a-member-of-another-market',
    lookup(hex(6)),
    { as: COUNTRY('TH') },
  ],
  [
    '52-country-team-finds-a-member-of-its-market',
    lookup(hex(1)),
    { as: COUNTRY('TH') },
  ],
  [
    '53-country-team-of-vietnam-finds-its-member',
    lookup(hex(6)),
    { as: COUNTRY('VN') },
  ],
  ['54-head-office-finds-a-member-with-no-market', lookup(hex(7))],
  [
    '55-country-team-does-not-find-a-member-with-no-market',
    lookup(hex(7)),
    { as: COUNTRY('TH') },
  ],
  [
    '56-region-team-finds-a-member-of-a-market-of-the-region',
    lookup(hex(6)),
    { as: REGION('sea') },
  ],
  [
    '57-region-team-does-not-find-a-member-with-no-market',
    lookup(hex(7)),
    { as: REGION('sea') },
  ],
  [
    '58-country-team-with-no-country-finds-nobody-and-reads-nothing',
    lookup(hex(1)),
    { as: COUNTRY() },
  ],
];

const ROLE_STEPS: Step[] = [
  [
    '60-custom-role-is-refused',
    lookup(hex(1)),
    { as: { role: 'custom-role-recorded', permissions: ['users:view'] } },
  ],
  ['61-viewer-is-refused', lookup(hex(1)), { as: { role: 'viewer' } }],
  ['62-support-is-let-in', lookup(hex(1)), { as: { role: 'support' } }],
  ['63-accountant-is-let-in', lookup(hex(1)), { as: { role: 'accountant' } }],
];

const REFUSED_STEPS: Step[] = [
  ['70-missing-search-is-refused', get('/admin/members/lookup')],
  ['71-blank-search-is-refused', lookup('   ')],
  ['72-two-search-values-are-refused', get('/admin/members/lookup?q=a&q=b')],
  ['73-search-of-255-characters-is-refused', lookup('a'.repeat(255))],
  [
    '74-another-query-key-is-refused',
    get(`/admin/members/lookup?q=${hex(1)}&market=TH`),
  ],
];

const FAILURE_STEPS: Step[] = [
  [
    '80-account-read-fails-and-answers-500',
    lookup(hex(1)),
    { fail: { model: User.name, method: 'find' } },
  ],
  [
    '81-access-log-write-fails-and-nothing-is-answered-but-500',
    lookup(hex(1)),
    {
      fail: { model: AdminActivityEvent.name, method: 'create', how: 'reject' },
    },
  ],
];

const STEPS: Step[] = [
  ...ID_STEPS,
  ...EMAIL_STEPS,
  ...PHONE_STEPS,
  ...HIT_STEPS,
  ...SCOPE_STEPS,
  ...ROLE_STEPS,
  ...REFUSED_STEPS,
  ...FAILURE_STEPS,
];

describeLocalMongo(
  'admin member lookup, recorded responses (#6402 Part 4a)',
  () => {
    jest.setTimeout(120_000);
    let side: Connection;
    const caller: Row = structuredClone(RECORDING_ADMIN);
    const sideConnection = (): Connection => side;
    const collections = () => [
      connection().model(User.name).collection.collectionName,
    ];

    const { replay, connection } = useAdminSlice(
      'admin-member-lookup',
      baseMongoUri!,
      {
        module: MemberLookupRecordedModule,
        guards: [AuthAdminGuard, RateLimitGuard],
        user: caller,
        mongo: { monitorCommands: true },
        effects: {
          commands: commandLog(() => connection(), collections),
          bounds: boundsLog(() => connection(), collections),
          rows: rowChanges(sideConnection, collections),
          logs: everyLogEffect(),
        },
      },
    );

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
      await side
        .collection(connection().model(User.name).collection.collectionName)
        .insertMany(USERS.map((row) => ({ ...row })));
    });

    afterAll(async () => {
      await side?.close();
    });

    it('uses each step number once', () => {
      const numbers = STEPS.map(([name]) => /^\d+[a-z]?/.exec(name)?.[0]);
      expect(numbers.every(Boolean)).toBe(true);
      expect(new Set(numbers).size).toBe(numbers.length);
    });

    it.each(STEPS)('%s', async (name, req, opts = {}) => {
      const model = opts.fail ? connection().model(opts.fail.model) : undefined;
      const spy =
        opts.fail && model
          ? opts.fail.how === 'reject'
            ? rejectCalls(model, opts.fail.method, [1])
            : rejectAtExec(model, opts.fail.method, [1])
          : undefined;
      try {
        await asCaller(caller, opts.as ?? {}, () => replay(name, req));
      } finally {
        spy?.mockRestore();
      }
    });
  },
);
