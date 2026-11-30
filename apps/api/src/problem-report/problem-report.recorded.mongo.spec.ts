import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { Types, type Connection } from 'mongoose';

import { AuthAdminGuard } from 'src/admin/jwt-auth-admin.guard';
import { RolesGuard } from 'src/admin/roles.guard';
import { RateLimitGuard } from 'src/auth/rate-limit.guard';
import envConfig from 'src/config/env.config';
import { EmailService } from 'src/email/email.service';
import { optionalLocalMongoUri } from 'src/test-support/local-mongo-uri';
import {
  RECORDED_HQ_ADMIN,
  callLog,
  useRecordedApp,
  type RecordedRequest,
} from 'src/test-support/recorded-response';
import { changedRowsIn } from 'src/test-support/recorded-rows';

import { ProblemReportModule } from './problem-report.module';
import { AdminGuardAccountsModule } from 'src/admin/user-admin/admin-guard-accounts.module';

/**
 * #6400 Part 1: what clients see from the four problem report admin routes,
 * recorded on the code before its move behind the data-access layer. The real
 * module on a real MongoDB (`npm run test:mongo`; skipped unless
 * QA_LOCAL_MONGO_URI is a loopback URI), a frozen clock, stubbed admin and
 * rate-limit guards and a mailer stand-in whose calls are recorded. The
 * ObjectId generator is reset so the send's answer can be pinned.
 */
@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      ignoreEnvFile: true,
      load: [envConfig],
    }),
    ProblemReportModule,
  ],
})
class ProblemReportRecordedModule {}

const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

const emailCalls = callLog();

/**
 * The email's preheader pads with invisible characters. A recording shows
 * each as `[U+XXXX]`, so no file holds a run of hidden code points.
 */
const INVISIBLE_RANGES: Array<[number, number]> = [
  [0x00ad, 0x00ad],
  [0x180e, 0x180e],
  [0x200b, 0x200f],
  [0x202a, 0x202e],
  [0x2060, 0x2069],
  [0xfeff, 0xfeff],
  [0xfe00, 0xfe0f],
];
const isInvisible = (code: number) =>
  INVISIBLE_RANGES.some(([from, to]) => code >= from && code <= to);
function escapeInvisible(value: unknown): unknown {
  if (typeof value === 'string') {
    return Array.from(value, (ch) => {
      const code = ch.codePointAt(0)!;
      return isInvisible(code)
        ? `[U+${code.toString(16).toUpperCase().padStart(4, '0')}]`
        : ch;
    }).join('');
  }
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value).map(([k, v]) => [k, escapeInvisible(v)]),
    );
  }
  return value;
}
const REPORT = [
  '## GoGoCash admin problem report',
  '- What failed: Brands list refresh',
  '- Words shown: Someone changed it since you opened it.',
].join('\n');
const SEND_BODY = {
  report: REPORT,
  route: '/brands/:id',
  error_code: 'OFFER_CHANGED',
  request_id: '0b1f4d1e-6f0a-4a63-9a48-3f1d2c9a7b10',
};

const get = (path: string): RecordedRequest => ({ method: 'GET', path });
const put = (body: unknown): RecordedRequest => ({
  method: 'PUT',
  path: '/admin/problem-reports/email',
  body,
});
const send = (body: unknown): RecordedRequest => ({
  method: 'POST',
  path: '/admin/problem-reports',
  body,
});

const STEPS: Array<[string, RecordedRequest]> = [
  ['01-availability-unset', get('/admin/problem-reports/availability')],
  ['02-email-read-unset', get('/admin/problem-reports/email')],
  ['03-send-not-configured', send(SEND_BODY)],
  ['04-email-put-refused', put({ email: 'not an address' })],
  ['05-email-put-creates', put({ email: ' ops@gogocash.test ' })],
  ['06-availability-set', get('/admin/problem-reports/availability')],
  ['07-email-read-set', get('/admin/problem-reports/email')],
  ['08-email-put-updates', put({ email: 'lead@gogocash.test' })],
  ['09-send-bad-route', send({ ...SEND_BODY, route: 'not a route' })],
  ['10-send-not-redacted', send({ ...SEND_BODY, report: 'a@b.example' })],
  ['11-send-ok', send(SEND_BODY)],
  ['12-send-ok-no-facts', send({ report: REPORT, route: '/brands/:id' })],
  ['13-email-put-clears', put({ email: null })],
  ['14-availability-cleared', get('/admin/problem-reports/availability')],
];

describeLocalMongo('problem reports, recorded responses (#6400)', () => {
  const connRef = (): Connection => connection();
  const { replay, connection } = useRecordedApp(
    'problem-report',
    baseMongoUri!,
    {
      modules: [AdminGuardAccountsModule, ProblemReportRecordedModule],
      guards: [AuthAdminGuard, RolesGuard, RateLimitGuard],
      user: RECORDED_HQ_ADMIN,
      providers: [
        [
          EmailService,
          {
            sendEmail: async (payload: unknown) => {
              emailCalls.record(escapeInvisible(payload));
              return { providerMessageId: 'msg-recorded-1' };
            },
          },
        ],
      ],
      env: {
        EMAIL_LOGO_URL: 'https://media.gogocash.test/email/logo.png',
        JWT_ADMIN_SECRET: 'recorded-secret',
      },
      newRowsIn: ['admin_activity_events', 'problem_report_records'],
      effects: {
        'EmailService.sendEmail': emailCalls.source,
        problem_report_settings: changedRowsIn(
          connRef,
          'problem_report_settings',
        ),
      },
    },
  );

  beforeAll(() => {
    // Every id this process mints is the frozen time, a fixed process part
    // and a counter that starts at zero here.
    const objectId = Types.ObjectId as unknown as {
      PROCESS_UNIQUE: Uint8Array;
      index: number;
    };
    objectId.PROCESS_UNIQUE = new Uint8Array([1, 2, 3, 4, 5]);
    objectId.index = 0;
  });

  it.each(STEPS)('%s', (name, req) => replay(name, req));
});
