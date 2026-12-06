import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { Types } from 'mongoose';

import { FirebaseAuthGuard } from 'src/auth/firebase-auth.guard';
import { MemberGuardAccountsModule } from 'src/auth/member-guard-accounts.module';
import envConfig from 'src/config/env.config';
import { TermsAcceptanceGuard } from 'src/legal-documents/terms-acceptance.guard';
import { optionalLocalMongoUri } from 'src/test-support/local-mongo-uri';
import {
  useRecordedApp,
  type EffectSource,
  type RecordedRequest,
} from 'src/test-support/recorded-response';

import { NotificationModule } from './notification.module';

/**
 * #6400 Part 5: what a client sees from the push device routes, recorded on
 * the code before the device service moved behind the data-access layer. The
 * real module on a real MongoDB (`npm run test:mongo`; skipped unless
 * QA_LOCAL_MONGO_URI is a loopback URI), a frozen clock and stubbed guards.
 * The collection has its unique token index, as production does, and every
 * step records the rows the collection holds afterwards. Ids the server would
 * draw at random are drawn from a counter, so the bytes repeat. Tokens are
 * synthetic.
 */
@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      ignoreEnvFile: true,
      load: [envConfig],
    }),
    NotificationModule,
  ],
})
class PushDeviceRecordedModule {}

const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

const MEMBER = new Types.ObjectId('639900000000000000000001');
const OTHER = new Types.ObjectId('639900000000000000000002');
const NO_LOCALE = new Types.ObjectId('639900000000000000000003');
const MERGED = new Types.ObjectId('639900000000000000000004');
const UNKNOWN = new Types.ObjectId('639900000000000000000005');

const TOKEN_A = 'ExponentPushToken[recorded-device-a]';
const TOKEN_B = 'ExponentPushToken[recorded-device-b]';
const TOKEN_STALE = 'ExponentPushToken[recorded-device-stale]';
const TOKEN_GONE = 'ExponentPushToken[recorded-device-gone]';
const WEB_1 = 'https://fcm.googleapis.com/fcm/send/recorded-web-1';
const WEB_2 = 'https://fcm.googleapis.com/fcm/send/recorded-web-2';

const SUBSCRIPTION = {
  endpoint: WEB_1,
  expirationTime: null,
  keys: { p256dh: 'recorded-p256dh', auth: 'recorded-auth' },
};

/** Who calls: a step names the member, the app reads it at each request. */
const caller: Record<string, unknown> = { sub: MEMBER.toHexString() };

type Step = [string, RecordedRequest, string?];

const register = (body: unknown): RecordedRequest => ({
  method: 'POST',
  path: '/notifications/devices',
  body,
});
const expo = (token: unknown, extra: Record<string, unknown> = {}) =>
  register({ transport: 'expo', platform: 'ios', token, ...extra });
const unregister = (
  method: 'DELETE' | 'POST',
  body: unknown,
): RecordedRequest => ({
  method,
  path:
    method === 'DELETE'
      ? '/notifications/devices'
      : '/notifications/devices/unregister',
  body,
});

const STEPS: Step[] = [
  ['01-register-expo-new-token', expo(TOKEN_A, { locale: 'vi-VN' })],
  ['02-register-same-token-same-member', expo(TOKEN_A, { locale: 'th' })],
  [
    '03-register-same-token-other-member',
    expo(TOKEN_A, { platform: 'android' }),
    OTHER.toHexString(),
  ],
  ['04-register-locale-from-member', expo(TOKEN_B)],
  [
    '05-register-locale-default',
    expo('ExponentPushToken[recorded-device-c]'),
    NO_LOCALE.toHexString(),
  ],
  [
    '06-register-expo-clears-stored-subscription',
    expo(TOKEN_STALE, { locale: 'en' }),
  ],
  [
    '07-register-web-new-endpoint',
    register({
      transport: 'web',
      platform: 'web',
      subscription: SUBSCRIPTION,
      locale: 'en',
    }),
  ],
  [
    '08-register-web-same-endpoint-other-member',
    register({
      transport: 'web',
      platform: 'web',
      subscription: { ...SUBSCRIPTION, keys: { p256dh: 'p2', auth: 'a2' } },
    }),
    OTHER.toHexString(),
  ],
  [
    '09-unregister-by-owner',
    unregister('DELETE', { transport: 'expo', token: TOKEN_B }),
  ],
  [
    '10-unregister-again-nothing-left',
    unregister('DELETE', { transport: 'expo', token: TOKEN_B }),
  ],
  [
    '11-unregister-token-of-another-member',
    unregister('DELETE', { transport: 'expo', token: TOKEN_STALE }),
    OTHER.toHexString(),
  ],
  [
    '12-unregister-web-by-post-alias',
    unregister('POST', { transport: 'web', endpoint: WEB_1 }),
    OTHER.toHexString(),
  ],
  [
    '13-unregister-token-never-stored',
    unregister('POST', { transport: 'expo', token: TOKEN_GONE }),
  ],
  [
    '14-register-expo-token-format-refused',
    expo('raw-fcm-token-not-expo-format'),
  ],
  [
    '15-register-web-missing-keys-refused',
    register({
      transport: 'web',
      platform: 'web',
      subscription: { endpoint: WEB_2, keys: { p256dh: 'x' } },
    }),
  ],
  [
    '16-register-web-host-off-list-refused',
    register({
      transport: 'web',
      platform: 'web',
      subscription: {
        endpoint: 'https://push.example.invalid/send/recorded',
        keys: { p256dh: 'x', auth: 'y' },
      },
    }),
  ],
  [
    '17-register-unknown-transport-refused',
    register({ transport: 'sms', platform: 'ios', token: TOKEN_A }),
  ],
  ['18-register-bad-locale-refused', expo(TOKEN_A, { locale: '../vi' })],
  ['19-register-unknown-field-refused', expo(TOKEN_A, { member: 'x' })],
  ['20-register-unknown-member-refused', expo(TOKEN_A), UNKNOWN.toHexString()],
  ['21-register-merged-account-refused', expo(TOKEN_A), MERGED.toHexString()],
  ['22-register-subject-not-an-id-refused', expo(TOKEN_A), 'not-an-object-id'],
  [
    '23-unregister-merged-account-refused',
    unregister('DELETE', { transport: 'expo', token: TOKEN_A }),
    MERGED.toHexString(),
  ],
  [
    '24-unregister-without-token-refused',
    unregister('DELETE', { transport: 'expo' }),
  ],
  [
    '25-unregister-web-without-endpoint-refused',
    unregister('DELETE', { transport: 'web', token: WEB_1 }),
  ],
];

/** The rows the collection holds after a step, so a write nobody reads back is pinned. */
function deviceRows(
  connection: () => import('mongoose').Connection,
): EffectSource {
  return {
    begin: () => null,
    end: async () =>
      connection()
        .collection('pushdevices')
        .find({}, { sort: { _id: 1 } })
        .toArray(),
  };
}

describeLocalMongo('push device routes, recorded responses (#6400)', () => {
  jest.setTimeout(60_000);
  let connectionOf: () => import('mongoose').Connection = () => {
    throw new Error('the app is not started');
  };
  const { replay, connection } = useRecordedApp('push-device', baseMongoUri!, {
    modules: [MemberGuardAccountsModule, PushDeviceRecordedModule],
    guards: [FirebaseAuthGuard, TermsAcceptanceGuard],
    user: caller,
    env: {
      JWT_SECRET: 'recorded-secret',
      CRON_ENABLED: undefined,
      PUSH_ENABLED: undefined,
    },
    effects: { pushdevices: deviceRows(() => connectionOf()) },
  });
  connectionOf = connection;

  beforeAll(async () => {
    // The server would draw the new row's id at random: an upsert is given the
    // next id from a counter instead (a no-op for a row that exists), so the
    // response bytes repeat. Nothing else about the query changes.
    const model = connection().models.PushDevice;
    const findOneAndUpdate = model.findOneAndUpdate.bind(model) as (
      ...args: unknown[]
    ) => unknown;
    let next = 0;
    jest.spyOn(model, 'findOneAndUpdate').mockImplementation(((
      filter: unknown,
      update: object,
      options?: { upsert?: boolean },
    ) => {
      if (!options?.upsert) return findOneAndUpdate(filter, update, options);
      next += 1;
      const id = new Types.ObjectId(
        `6399000000000000000009${String(next).padStart(2, '0')}`,
      );
      return findOneAndUpdate(
        filter,
        { ...update, $setOnInsert: { _id: id } },
        options,
      );
    }) as never);
    // autoIndex is off on this schema; production has the unique token index.
    await connection().models.PushDevice.createIndexes();
    await connection()
      .collection('users')
      .insertMany([
        { _id: MEMBER, id_firebase: 'recorded-member', locale: 'th' },
        { _id: OTHER, id_firebase: 'recorded-other', locale: 'en' },
        { _id: NO_LOCALE, id_firebase: 'recorded-no-locale' },
        {
          _id: MERGED,
          id_firebase: 'recorded-merged',
          merged_into_user_id: MEMBER,
        },
      ]);
    await connection()
      .collection('pushdevices')
      .insertOne({
        _id: new Types.ObjectId('639900000000000000000101'),
        user_id: MEMBER,
        transport: 'expo',
        token: TOKEN_STALE,
        subscription: SUBSCRIPTION,
        platform: 'ios',
        locale: 'th',
        last_seen_at: new Date('2026-11-01T00:00:00.000Z'),
        createdAt: new Date('2026-11-01T00:00:00.000Z'),
        updatedAt: new Date('2026-11-01T00:00:00.000Z'),
      });
  });

  afterAll(() => {
    jest.restoreAllMocks();
  });

  // Three values per row: a two-value row would hand jest's `done` to the third.
  it.each(
    STEPS.map(
      ([name, req, sub]) => [name, req, sub ?? MEMBER.toHexString()] as const,
    ),
  )('%s', async (name, req, sub) => {
    caller.sub = sub;
    await replay(name, req);
  });
});
