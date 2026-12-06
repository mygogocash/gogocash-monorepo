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
  type RecordedRequest,
} from 'src/test-support/recorded-response';

import { NotificationModule } from './notification.module';

/**
 * #6400 Part 4: what a client sees from `GET /notifications/activity`,
 * recorded on the code before the read moved behind the data-access layer.
 * The real module on a real MongoDB (`npm run test:mongo`; skipped unless
 * QA_LOCAL_MONGO_URI is a loopback URI), a frozen clock and stubbed guards.
 * Rows are seeded by collection name, with fixed ids, so the page order,
 * including two rows with the same `createdAt`, is pinned.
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
class NotificationActivityRecordedModule {}

const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

const MEMBER = new Types.ObjectId('639900000000000000000001');
const OTHER = new Types.ObjectId('639900000000000000000002');
const NO_ROWS = new Types.ObjectId('639900000000000000000003');

const at = (iso: string) => new Date(iso);
const rowId = (n: number) =>
  new Types.ObjectId(`6399000000000000000001${String(n).padStart(2, '0')}`);

function delivery(
  n: number,
  createdAt: string,
  overrides: Record<string, unknown> = {},
) {
  return {
    _id: rowId(n),
    user_id: MEMBER,
    event_key: 'cashback.confirmed',
    channel: 'in_app',
    idempotency_key: `recorded-${n}`,
    status: 'sent',
    sent_at: at(createdAt),
    vars: { amount: `${n}.00`, currency: 'USDT', merchant: 'Lazada' },
    createdAt: at(createdAt),
    updatedAt: at(createdAt),
    ...overrides,
  };
}

const get = (query = ''): RecordedRequest => ({
  method: 'GET',
  path: `/notifications/activity${query}`,
});

const STEPS: Array<[string, RecordedRequest]> = [
  ['01-default-page', get()],
  ['02-limit-2-page-1', get('?limit=2')],
  ['03-limit-2-page-2', get('?limit=2&page=2')],
  ['04-limit-2-page-3-partial', get('?limit=2&page=3')],
  ['05-page-past-the-end', get('?limit=2&page=9')],
  ['06-locale-en-over-stored-th', get('?locale=en&limit=1')],
  ['07-limit-zero-refused', get('?limit=0')],
  ['08-limit-over-max-refused', get('?limit=51')],
  ['09-locale-unknown-refused', get('?locale=klingon')],
  ['10-page-zero-refused', get('?page=0')],
  ['11-unknown-query-refused', get('?member=x')],
];

describeLocalMongo('notification activity, recorded responses (#6400)', () => {
  const { replay, connection } = useRecordedApp(
    'notification-activity',
    baseMongoUri!,
    {
      modules: [MemberGuardAccountsModule, NotificationActivityRecordedModule],
      guards: [FirebaseAuthGuard, TermsAcceptanceGuard],
      user: { sub: MEMBER.toHexString() },
      env: {
        JWT_SECRET: 'recorded-secret',
        CRON_ENABLED: undefined,
        PUSH_ENABLED: undefined,
      },
    },
  );

  beforeAll(async () => {
    await connection()
      .collection('users')
      .insertMany([
        { _id: MEMBER, id_firebase: 'recorded-member', locale: 'th' },
        { _id: OTHER, id_firebase: 'recorded-other', locale: 'en' },
        { _id: NO_ROWS, id_firebase: 'recorded-empty' },
      ]);
    await connection()
      .collection('notificationdeliveries')
      .insertMany([
        delivery(1, '2026-11-01T10:00:00.000Z'),
        // Two rows at one instant: what breaks the tie is pinned by the page.
        delivery(2, '2026-11-02T10:00:00.000Z', {
          event_key: 'withdrawal.paid',
          vars: { amount: '2.00', currency: 'USDT', method: 'bank' },
        }),
        delivery(3, '2026-11-02T10:00:00.000Z', {
          event_key: 'quest.points_earned',
          vars: { points: '30', questName: 'First steps' },
        }),
        delivery(4, '2026-11-03T10:00:00.000Z', { vars: undefined }),
        delivery(5, '2026-11-04T10:00:00.000Z', {
          event_key: 'cashback.disputed',
        }),
        delivery(6, '2026-11-05T10:00:00.000Z', { status: 'failed' }),
        delivery(7, '2026-11-06T10:00:00.000Z', { channel: 'email' }),
        delivery(8, '2026-11-07T10:00:00.000Z', { user_id: OTHER }),
        delivery(9, '2026-11-08T10:00:00.000Z', { status: 'claimed' }),
        delivery(10, '2026-11-09T10:00:00.000Z', {
          createdAt: undefined,
          sent_at: at('2026-11-09T11:00:00.000Z'),
        }),
      ]);
  });

  it.each(STEPS)('%s', (name, req) => replay(name, req));
});
