import 'reflect-metadata';
import {
  ExecutionContext,
  INestApplication,
  Logger,
  UnauthorizedException,
  ValidationPipe,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import { Types } from 'mongoose';
import request from 'supertest';

import {
  ADMIN_V2_PROBLEM_REPORT_MAX_CHARACTERS,
  ADMIN_V2_PROBLEM_REPORT_PER_ADMIN_PER_HOUR,
  ADMIN_V2_PROBLEM_REPORT_PER_DAY,
} from '@gogocash/contracts';

import { AdminActivityService } from '../admin/activity/admin-activity.service';
import { AuthAdminGuard } from '../admin/jwt-auth-admin.guard';
import { RolesGuard } from '../admin/roles.guard';
import { HQ_ACCESS, type AdminGeoAccess } from '../admin/scope/admin-geo-scope';
import { AdminScopeService } from '../admin/scope/admin-scope.service';
import { RateLimitGuard } from '../auth/rate-limit.guard';
import { SanitisedExceptionFilter } from '../common/sanitised-exception.filter';
import { GLOBAL_VALIDATION_PIPE_OPTIONS } from '../common/validation-pipe.options';
import { BrandedEmailRenderer } from '../email/branded-email.renderer';
import { EmailDeliveryError } from '../email/email-delivery-error';
import { EmailService } from '../email/email.service';

import { AdminProblemReportsController } from './admin-problem-reports.controller';
import { PROBLEM_REPORT_PORT_PROVIDER } from './problem-report.mongo.adapter';
import { ProblemReportService } from './problem-report.service';
import {
  PROBLEM_REPORT_SETTINGS_ID,
  ProblemReportSettings,
} from './schemas/problem-report-settings.schema';
import { ProblemReportRecord } from './schemas/problem-report-record.schema';

/*
 * #5710 E7: Send to Super Admin. The real route table, the real global
 * ValidationPipe, the real SanitisedExceptionFilter, the real RolesGuard, the
 * real controller and service, and the real branded renderer; only the
 * database, the mailer and the activity log are stand-ins. Who is signed in
 * comes from the `x-test-admin` and `x-test-role` headers.
 */

const SEA_REGION: AdminGeoAccess = {
  scope: { kind: 'region', regionIds: ['sea'] },
  countrySet: ['TH', 'VN'],
};
const TH_ONLY: AdminGeoAccess = {
  scope: { kind: 'country', countryCodes: ['TH'] },
  countrySet: ['TH'],
};
const ACCESS_BY_ADMIN: Record<string, AdminGeoAccess> = {
  'hq-admin': HQ_ACCESS,
  'sea-admin': SEA_REGION,
  'th-admin': TH_ONLY,
};

const ADDRESS = 'ops@gogocash.co';
const REQUEST_ID = '0b1f4d1e-6f0a-4a63-9a48-3f1d2c9a7b10';
const MARKER = 'PLANTED-MARKER-7f3a';

/** A report as the admin's `buildProblemReport` writes it, personal data removed. */
function reportText(
  words = `Someone changed it since you opened it. ${MARKER}`,
) {
  return [
    '## GoGoCash admin problem report',
    '',
    'Personal data is removed (names the admin pages mark, emails, phones, member and user ids, tokens, cookies, amounts and query values). It was sent by the admin who pressed Send to Super Admin.',
    '',
    '### The error',
    '- What failed: Brands list refresh',
    '- Action: write',
    '- Case: conflict',
    `- Words shown: ${words}`,
    '- Support code: HTTP 409 · OFFER_CHANGED',
    '- HTTP status: 409',
    '- API error code: OFFER_CHANGED',
    `- Request id: ${REQUEST_ID}`,
    '',
    '### Where and when',
    '- Page: /brands/:id',
    '- Time (Bangkok, UTC+7): 2026-11-10 14:03:22',
    '- Admin build: 4a3f9c1b2d7e',
    '- Admin role: superadmin',
    '- Scope kind: hq',
    '',
    '### Last 1 API calls (oldest first)',
    '1. 14:03:22 PATCH /admin/brands/:id → 409 in 182 ms',
    '',
  ].join('\n');
}

const BODY = {
  report: reportText(),
  route: '/brands/:id',
  error_code: 'OFFER_CHANGED',
  request_id: REQUEST_ID,
};

/** A query the way Mongoose hands one back: chained, then awaited. */
function query<T>(value: T) {
  const q = {
    lean: () => q,
    select: () => q,
    maxTimeMS: () => q,
    exec: async () => value,
    then: (resolve: (v: T) => unknown, reject?: (error: unknown) => unknown) =>
      Promise.resolve(value).then(resolve, reject),
  };
  return q;
}

type SettingsDoc = {
  _id: string;
  email: string | null;
  updated_by?: string;
  updatedAt?: Date;
};
type RecordDoc = Record<string, unknown> & { _id: Types.ObjectId };

function buildFakes() {
  const state: { settings: SettingsDoc | null; records: RecordDoc[] } = {
    settings: {
      _id: PROBLEM_REPORT_SETTINGS_ID,
      email: ADDRESS,
      updatedAt: new Date('2026-11-09T03:00:00.000Z'),
    },
    records: [],
  };
  const settingsModel = {
    findById: jest.fn(() => query(state.settings)),
    findByIdAndUpdate: jest.fn(
      (
        _id: string,
        update: { $set: Partial<SettingsDoc> },
        _options: unknown,
      ) => {
        state.settings = {
          ...(state.settings ?? {
            _id: PROBLEM_REPORT_SETTINGS_ID,
            email: null,
          }),
          ...update.$set,
          updatedAt: new Date('2026-11-10T04:00:00.000Z'),
        };
        return query(state.settings);
      },
    ),
  };
  const recordModel = {
    countDocuments: jest.fn((filter: { _id: { $gte: Types.ObjectId } }) => {
      const since = filter._id.$gte.getTimestamp().getTime();
      return query(
        state.records.filter((row) => row._id.getTimestamp().getTime() >= since)
          .length,
      );
    }),
    create: jest.fn(async (doc: RecordDoc) => {
      state.records.push(doc);
      return doc;
    }),
    deleteOne: jest.fn(async (filter: { _id: Types.ObjectId }) => {
      state.records = state.records.filter(
        (row) => !row._id.equals(filter._id),
      );
      return { deletedCount: 1 };
    }),
  };
  const mailer = {
    sendEmail: jest.fn(async (_options: Record<string, unknown>) => ({
      providerMessageId: 'msg_1',
    })),
  };
  const activity = { append: jest.fn(async (_input: unknown) => undefined) };
  const scope = {
    resolveFromRequest: jest.fn(
      async (req: { user?: { sub?: string } }) =>
        ACCESS_BY_ADMIN[req.user?.sub ?? ''] ?? HQ_ACCESS,
    ),
  };
  return { state, settingsModel, recordModel, mailer, activity, scope };
}

/** The stand-in for AuthAdminGuard: the admin and role named in the test headers. */
const signedIn = {
  canActivate: (context: ExecutionContext) => {
    const req = context.switchToHttp().getRequest<{
      headers: Record<string, string | undefined>;
      user?: unknown;
    }>();
    if (req.headers['x-test-deny']) throw new UnauthorizedException();
    req.user = {
      sub: req.headers['x-test-admin'],
      username: `${req.headers['x-test-admin']}@gogocash.co`,
      role: req.headers['x-test-role'] ?? 'superadmin',
    };
    return true;
  },
};

describe('Send to Super Admin (#5710 E7)', () => {
  let app: INestApplication;
  let fakes: ReturnType<typeof buildFakes>;
  let logged: string[];

  beforeAll(async () => {
    fakes = buildFakes();
    const moduleRef = await Test.createTestingModule({
      controllers: [AdminProblemReportsController],
      providers: [
        Reflector,
        RolesGuard,
        ProblemReportService,
        // The real adapter over the same model stand-ins: the specs' model
        // assertions now check what the adapter sends.
        PROBLEM_REPORT_PORT_PROVIDER,
        {
          provide: getModelToken(ProblemReportSettings.name),
          useValue: fakes.settingsModel,
        },
        {
          provide: getModelToken(ProblemReportRecord.name),
          useValue: fakes.recordModel,
        },
        { provide: EmailService, useValue: fakes.mailer },
        {
          provide: BrandedEmailRenderer,
          useValue: new BrandedEmailRenderer({
            get: () => 'https://example.test/logo.png',
          } as never),
        },
        { provide: AdminActivityService, useValue: fakes.activity },
        { provide: AdminScopeService, useValue: fakes.scope },
      ],
    })
      .overrideGuard(AuthAdminGuard)
      .useValue(signedIn)
      .overrideGuard(RateLimitGuard)
      .useValue({ canActivate: () => true })
      .compile();
    app = moduleRef.createNestApplication();
    app.useGlobalFilters(new SanitisedExceptionFilter());
    app.useGlobalPipes(new ValidationPipe(GLOBAL_VALIDATION_PIPE_OPTIONS));
    await app.init();
  });

  afterAll(async () => {
    await app?.close();
  });

  beforeEach(() => {
    jest.clearAllMocks();
    fakes.state.settings = {
      _id: PROBLEM_REPORT_SETTINGS_ID,
      email: ADDRESS,
      updatedAt: new Date('2026-11-09T03:00:00.000Z'),
    };
    fakes.state.records = [];
    logged = [];
    for (const level of ['log', 'warn', 'error', 'debug', 'verbose'] as const) {
      jest
        .spyOn(Logger.prototype, level)
        .mockImplementation((...args: unknown[]) => {
          logged.push(JSON.stringify(args));
        });
    }
  });

  afterEach(() => jest.restoreAllMocks());

  const as = (admin: string, role = 'superadmin') => ({
    'x-test-admin': admin,
    'x-test-role': role,
  });
  const send = (body: unknown, admin = 'hq-admin', role = 'viewer') =>
    request(app.getHttpServer())
      .post('/admin/problem-reports')
      .set(as(admin, role))
      .send(body as object);
  const putEmail = (body: unknown, admin = 'hq-admin', role = 'superadmin') =>
    request(app.getHttpServer())
      .put('/admin/problem-reports/email')
      .set(as(admin, role))
      .send(body as object);
  const getEmail = (admin = 'hq-admin', role = 'superadmin') =>
    request(app.getHttpServer())
      .get('/admin/problem-reports/email')
      .set(as(admin, role));
  const getAvailability = (admin = 'hq-admin', role = 'viewer') =>
    request(app.getHttpServer())
      .get('/admin/problem-reports/availability')
      .set(as(admin, role));

  describe('PUT /admin/problem-reports/email: head office sets it for every country', () => {
    it('given a head-office Super Admin > then the address is stored, trimmed, and read back', async () => {
      fakes.state.settings = null;

      const response = await putEmail({ email: `  ${ADDRESS}  ` });

      expect(response.status).toBe(200);
      expect(response.body).toEqual({
        email: ADDRESS,
        updated_at: '2026-11-10T04:00:00.000Z',
      });
      expect(fakes.state.settings).toMatchObject({
        email: ADDRESS,
        updated_by: 'hq-admin',
      });
      const read = await getEmail('hq-admin');
      expect(read.body).toEqual({
        email: ADDRESS,
        updated_at: '2026-11-10T04:00:00.000Z',
      });
    });

    it.each([null, '', '   '])(
      'given %p > then the address is cleared, so Send is hidden',
      async (email) => {
        const response = await putEmail({ email });

        expect(response.status).toBe(200);
        expect(response.body.email).toBeNull();
        expect(fakes.state.settings?.email).toBeNull();
        const availability = await getAvailability('hq-admin');
        expect(availability.body).toEqual({ available: false });
      },
    );

    it.each([
      'not an email',
      'ops@gogocash',
      'a@b.co, c@d.co',
      'Somchai <ops@gogocash.co>',
      'ops@gogocash.co\r\nBcc: x@y.co',
    ])('given %p > then 400 and nothing is stored', async (email) => {
      const response = await putEmail({ email });

      expect(response.status).toBe(400);
      expect(fakes.settingsModel.findByIdAndUpdate).not.toHaveBeenCalled();
      expect(fakes.activity.append).not.toHaveBeenCalled();
    });

    it.each([{}, { email: 5 }, { email: [ADDRESS] }, { email: ADDRESS, x: 1 }])(
      'given the body %j > then 400 and nothing is stored',
      async (body) => {
        const response = await putEmail(body);

        expect(response.status).toBe(400);
        expect(fakes.settingsModel.findByIdAndUpdate).not.toHaveBeenCalled();
      },
    );

    it.each(['sea-admin', 'th-admin'])(
      'given a Super Admin who is not head office (%s) > then 403 GLOBAL_SETTING_COUNTRY_SCOPED and nothing is stored',
      async (admin) => {
        const response = await putEmail({ email: 'other@gogocash.co' }, admin);

        expect(response.status).toBe(403);
        expect(response.body).toMatchObject({
          statusCode: 403,
          code: 'GLOBAL_SETTING_COUNTRY_SCOPED',
          message:
            'This setting applies to every country, so only head office can change it. Nothing was saved.',
        });
        expect(fakes.settingsModel.findByIdAndUpdate).not.toHaveBeenCalled();
        expect(fakes.activity.append).not.toHaveBeenCalled();
        expect(fakes.state.settings?.email).toBe(ADDRESS);
      },
    );

    it.each(['viewer', 'support', 'approver', 'accountant'])(
      'given the %s role > then 403 before the scope is read, and nothing is stored',
      async (role) => {
        const response = await putEmail(
          { email: 'other@gogocash.co' },
          'hq-admin',
          role,
        );

        expect(response.status).toBe(403);
        expect(fakes.scope.resolveFromRequest).not.toHaveBeenCalled();
        expect(fakes.settingsModel.findByIdAndUpdate).not.toHaveBeenCalled();
      },
    );

    it('given a session with no admin identity > then 401 before any scope read', async () => {
      const response = await putEmail({ email: ADDRESS }, '');

      expect(response.status).toBe(401);
      expect(fakes.scope.resolveFromRequest).not.toHaveBeenCalled();
      expect(fakes.settingsModel.findByIdAndUpdate).not.toHaveBeenCalled();
    });

    it('given a change > then one Platform activity row names it without the address', async () => {
      await putEmail({ email: 'reports@gogocash.co' });

      expect(fakes.activity.append).toHaveBeenCalledTimes(1);
      const [row] = fakes.activity.append.mock.calls[0] as [
        Record<string, unknown>,
      ];
      expect(row).toMatchObject({
        actor_type: 'admin',
        actor_id: 'hq-admin',
        action: 'problem_report.email_changed',
        entity_type: 'problem_report_settings',
        entity_id: 'singleton',
        metadata: { was_set: true, now_set: true },
      });
      const everything = JSON.stringify(fakes.activity.append.mock.calls);
      expect(everything).not.toContain('reports@gogocash.co');
      expect(everything).not.toContain(ADDRESS);
      expect(row.metadata).toMatchObject({ now: 'r***@gogocash.co' });
    });

    it('given the address is cleared > then the row says it is no longer set', async () => {
      await putEmail({ email: null });

      expect(fakes.activity.append.mock.calls[0][0]).toMatchObject({
        action: 'problem_report.email_changed',
        metadata: { was_set: true, now_set: false },
      });
    });
  });

  describe('GET /admin/problem-reports/email: a Super Admin of any scope reads it', () => {
    it.each(['hq-admin', 'sea-admin', 'th-admin'])(
      'given a Super Admin (%s) > then the address is returned',
      async (admin) => {
        const response = await getEmail(admin);

        expect(response.status).toBe(200);
        expect(response.body).toEqual({
          email: ADDRESS,
          updated_at: '2026-11-09T03:00:00.000Z',
        });
      },
    );

    it('given no address > then email and updated_at are null', async () => {
      fakes.state.settings = null;

      const response = await getEmail();

      expect(response.body).toEqual({ email: null, updated_at: null });
    });

    it.each(['viewer', 'support', 'approver', 'accountant'])(
      'given the %s role > then 403 and the address is not in the body',
      async (role) => {
        const response = await getEmail('hq-admin', role);

        expect(response.status).toBe(403);
        expect(JSON.stringify(response.body)).not.toContain(ADDRESS);
      },
    );
  });

  describe('GET /admin/problem-reports/availability: any signed-in admin, never the address', () => {
    it.each(['viewer', 'support', 'approver', 'accountant', 'superadmin'])(
      'given the %s role > then it says an address is set and never shows it',
      async (role) => {
        const response = await getAvailability('th-admin', role);

        expect(response.status).toBe(200);
        expect(response.body).toEqual({ available: true });
        expect(JSON.stringify(response.body)).not.toContain('@');
      },
    );

    it('given no address or a blank one > then available is false', async () => {
      fakes.state.settings = null;
      expect((await getAvailability()).body).toEqual({ available: false });
      fakes.state.settings = { _id: PROBLEM_REPORT_SETTINGS_ID, email: null };
      expect((await getAvailability()).body).toEqual({ available: false });
      fakes.state.settings = { _id: PROBLEM_REPORT_SETTINGS_ID, email: '  ' };
      expect((await getAvailability()).body).toEqual({ available: false });
    });

    it('given no admin identity > then 401', async () => {
      const response = await getAvailability('');

      expect(response.status).toBe(401);
    });
  });

  describe('POST /admin/problem-reports: any signed-in admin sends the redacted report', () => {
    it.each(['viewer', 'support', 'approver', 'accountant', 'superadmin'])(
      'given the %s role > then one email goes to the configured address and nothing else is stored',
      async (role) => {
        const response = await send(BODY, 'th-admin', role);

        expect(response.status).toBe(200);
        expect(response.body).toEqual({
          ok: true,
          report_id: expect.stringMatching(/^[0-9a-f]{24}$/),
        });
        expect(fakes.mailer.sendEmail).toHaveBeenCalledTimes(1);
        const mail = fakes.mailer.sendEmail.mock.calls[0][0] as {
          to: string;
          subject: string;
          html: string;
          text: string;
          tags: unknown;
          idempotencyKey: string;
          attachments?: unknown;
        };
        expect(mail.to).toBe(ADDRESS);
        expect(mail.subject).toBe(`Problem report · Ref ${REQUEST_ID}`);
        expect(mail.text).toContain(MARKER);
        expect(mail.html).toContain(MARKER);
        expect(mail.html).toContain('Problem report');
        expect(mail.tags).toEqual({
          event: 'admin.problem_report',
          category: 'admin_problem_report',
        });
        expect(mail.idempotencyKey).toBe(
          `problem-report:${response.body.report_id}`,
        );
        expect(mail.attachments).toBeUndefined();
      },
    );

    it('given a send > then the record holds the minimal facts and no report body', async () => {
      const response = await send(BODY, 'th-admin');

      expect(fakes.state.records).toHaveLength(1);
      const [record] = fakes.state.records;
      expect(record._id.toHexString()).toBe(response.body.report_id);
      expect(Object.keys(record).sort()).toEqual(
        ['_id', 'admin_id', 'error_code', 'request_id', 'route'].sort(),
      );
      expect(record).toMatchObject({
        admin_id: 'th-admin',
        route: '/brands/:id',
        error_code: 'OFFER_CHANGED',
        request_id: REQUEST_ID,
      });
      expect(JSON.stringify(record)).not.toContain(MARKER);
      expect(JSON.stringify(record)).not.toContain(ADDRESS);
    });

    it('given a send > then one Platform activity row names it without the body or the address', async () => {
      const response = await send(BODY, 'th-admin');

      expect(fakes.activity.append).toHaveBeenCalledTimes(1);
      expect(fakes.activity.append.mock.calls[0][0]).toMatchObject({
        actor_type: 'admin',
        actor_id: 'th-admin',
        action: 'problem_report.sent',
        entity_type: 'problem_report',
        entity_id: response.body.report_id,
        metadata: {
          route: '/brands/:id',
          error_code: 'OFFER_CHANGED',
          request_id: REQUEST_ID,
          report_length: BODY.report.length,
        },
      });
      const everything = JSON.stringify(fakes.activity.append.mock.calls);
      expect(everything).not.toContain(MARKER);
      expect(everything).not.toContain(ADDRESS);
      expect(everything).not.toContain('Someone changed it');
    });

    it('given a send > then the report is never echoed or logged', async () => {
      const response = await send(BODY, 'th-admin');

      expect(JSON.stringify(response.body)).not.toContain(MARKER);
      expect(logged.join('\n')).not.toContain(MARKER);
      expect(logged.join('\n')).not.toContain(ADDRESS);
    });

    it('given a report with no request id or error code > then the subject says there is no reference', async () => {
      const response = await send({
        report: reportText(),
        route: '/withdraw',
        error_code: null,
        request_id: null,
      });

      expect(response.status).toBe(200);
      expect(fakes.mailer.sendEmail.mock.calls[0][0]).toMatchObject({
        subject: 'Problem report · no reference',
      });
      const [record] = fakes.state.records;
      expect(record).toMatchObject({ error_code: null, request_id: null });
    });

    it('given the facts left out > then they are stored as null', async () => {
      const response = await send({ report: reportText(), route: '/withdraw' });

      expect(response.status).toBe(200);
      expect(fakes.state.records[0]).toMatchObject({
        error_code: null,
        request_id: null,
      });
    });

    it('given an upper-case request id > then the subject and the record carry it lower-cased', async () => {
      await send({ ...BODY, request_id: REQUEST_ID.toUpperCase() });

      expect(fakes.state.records[0]).toMatchObject({ request_id: REQUEST_ID });
      expect(fakes.mailer.sendEmail.mock.calls[0][0]).toMatchObject({
        subject: `Problem report · Ref ${REQUEST_ID}`,
      });
    });

    it('given markup in the report > then the email escapes it', async () => {
      await send({
        ...BODY,
        report: reportText('<script>alert(1)</script> <b>bold</b>'),
      });

      const mail = fakes.mailer.sendEmail.mock.calls[0][0] as { html: string };
      expect(mail.html).not.toContain('<script>');
      expect(mail.html).not.toContain('<b>bold</b>');
      expect(mail.html).toContain('&lt;script&gt;');
    });

    it('given a session with no admin identity > then 401 and nothing is read or sent', async () => {
      const response = await send(BODY, '');

      expect(response.status).toBe(401);
      expect(fakes.settingsModel.findById).not.toHaveBeenCalled();
      expect(fakes.mailer.sendEmail).not.toHaveBeenCalled();
    });

    it('given no address is set > then 503 PROBLEM_REPORT_NOT_CONFIGURED, nothing is sent or stored', async () => {
      fakes.state.settings = null;

      const response = await send(BODY);

      expect(response.status).toBe(503);
      expect(response.body).toMatchObject({
        code: 'PROBLEM_REPORT_NOT_CONFIGURED',
        message: expect.stringContaining('Nothing was sent'),
      });
      expect(fakes.mailer.sendEmail).not.toHaveBeenCalled();
      expect(fakes.state.records).toHaveLength(0);
      expect(fakes.activity.append).not.toHaveBeenCalled();
    });
  });

  describe('POST /admin/problem-reports: size cap', () => {
    it('given a report of exactly the cap > then it is sent', async () => {
      const filler = 'x'.repeat(
        ADMIN_V2_PROBLEM_REPORT_MAX_CHARACTERS - reportText('').length,
      );
      const report = reportText(filler);
      expect(report.length).toBe(ADMIN_V2_PROBLEM_REPORT_MAX_CHARACTERS);

      const response = await send({ ...BODY, report });

      expect(response.status).toBe(200);
    });

    it('given a report one character over the cap > then 413 PROBLEM_REPORT_TOO_LARGE, nothing is sent, and the report is not echoed', async () => {
      const filler = 'x'.repeat(
        ADMIN_V2_PROBLEM_REPORT_MAX_CHARACTERS - reportText('').length + 1,
      );

      const response = await send({ ...BODY, report: reportText(filler) });

      expect(response.status).toBe(413);
      expect(response.body).toMatchObject({
        code: 'PROBLEM_REPORT_TOO_LARGE',
        message: expect.stringContaining('Nothing was sent'),
      });
      expect(JSON.stringify(response.body)).not.toContain('xxxxxxxx');
      expect(fakes.settingsModel.findById).not.toHaveBeenCalled();
      expect(fakes.mailer.sendEmail).not.toHaveBeenCalled();
      expect(fakes.state.records).toHaveLength(0);
    });
  });

  describe('POST /admin/problem-reports: the API checks the redaction again', () => {
    const PLANTED: Array<[string, string]> = [
      ['an email', 'Ask somchai.jaidee@gogocash.co about it'],
      ['a phone number', 'Call 081-234-5678 to confirm'],
      ['a phone number with a country code', 'Call +66 81 234 5678 to confirm'],
      [
        'a token',
        'Token eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiI2NmYxIn0.c2lnbmF0dXJlLXZhbHVl',
      ],
      ['a password pair', 'Failed with password=hunter2'],
      ['a member id', 'Member 66f1c2a9e4b07d3a1c5e8f20 not found'],
      [
        'a uuid that is not the request id',
        `User ${REQUEST_ID.replace('0b1f', '7c9e')} not found`,
      ],
    ];

    it.each(PLANTED)(
      'given %s still in the report > then 422 PROBLEM_REPORT_NOT_REDACTED; nothing is sent, stored, logged or echoed',
      async (_name, words) => {
        const report = reportText(`${words} ${MARKER}`);

        const response = await send({ ...BODY, report });

        expect(response.status).toBe(422);
        expect(response.body).toMatchObject({
          statusCode: 422,
          code: 'PROBLEM_REPORT_NOT_REDACTED',
          message: expect.stringContaining('Nothing was sent'),
        });
        const planted = words.split(' ').find((word) => /[@\d]/.test(word))!;
        expect(JSON.stringify(response.body)).not.toContain(planted);
        expect(JSON.stringify(response.body)).not.toContain(MARKER);
        expect(logged.join('\n')).not.toContain(planted);
        expect(logged.join('\n')).not.toContain(MARKER);
        expect(fakes.settingsModel.findById).not.toHaveBeenCalled();
        expect(fakes.mailer.sendEmail).not.toHaveBeenCalled();
        expect(fakes.state.records).toHaveLength(0);
        expect(fakes.activity.append).not.toHaveBeenCalled();
      },
    );

    it('given a report that carries the placeholders the redaction leaves > then it is sent', async () => {
      const report = reportText(
        'Saved [email] [number] [id] [token] [amount] [personal] password=[redacted]',
      );

      const response = await send({ ...BODY, report });

      expect(response.status).toBe(200);
    });

    it.each([
      ['an email as the route', { route: '/admin/somchai@gogocash.co' }],
      ['a number as the route', { route: '/admin/0812345678' }],
      ['a raw id as the route', { route: '/members/66f1c2a9e4b07d3a1c5e8f20' }],
      ['a query value in the route', { route: '/a?phone=0812345678' }],
      ['a full URL as the route', { route: 'https://admin.gogocash.co/a' }],
      ['an email as the error code', { error_code: 'somchai@gogocash.co' }],
      ['a lower-case error code', { error_code: 'offer_changed' }],
      ['an email as the request id', { request_id: 'somchai@gogocash.co' }],
      ['a phone as the request id', { request_id: '0812345678' }],
    ])(
      'given %s > then 400, nothing is sent, stored or logged',
      async (_name, facts) => {
        const response = await send({ ...BODY, ...facts });

        expect(response.status).toBe(400);
        expect(fakes.mailer.sendEmail).not.toHaveBeenCalled();
        expect(fakes.state.records).toHaveLength(0);
        const planted = Object.values(facts)[0] as string;
        expect(JSON.stringify(response.body)).not.toContain(planted);
        expect(logged.join('\n')).not.toContain(planted);
      },
    );

    it.each([
      ['no report', { route: '/withdraw' }],
      ['an empty report', { report: '', route: '/withdraw' }],
      ['a blank report', { report: '   \n ', route: '/withdraw' }],
      ['a report that is not text', { report: ['a'], route: '/withdraw' }],
      ['no route', { report: reportText() }],
      ['a route that is not text', { report: reportText(), route: 7 }],
      ['a request id that is not text', { ...BODY, request_id: 7 }],
      [
        'an unknown field',
        { ...BODY, screenshot: 'data:image/png;base64,AAAA' },
      ],
    ])('given %s > then 400 and nothing is sent', async (_name, body) => {
      const response = await send(body);

      expect(response.status).toBe(400);
      expect(fakes.mailer.sendEmail).not.toHaveBeenCalled();
      expect(fakes.state.records).toHaveLength(0);
    });
  });

  describe('POST /admin/problem-reports: 50 a day for everyone', () => {
    const recent = () => ({ _id: new Types.ObjectId() }) as RecordDoc;
    const old = () =>
      ({
        _id: Types.ObjectId.createFromTime(
          Math.floor(Date.now() / 1000) - 25 * 3600,
        ),
      }) as RecordDoc;

    it('given 49 reports in the last 24 hours > then the 50th is sent', async () => {
      fakes.state.records = Array.from(
        { length: ADMIN_V2_PROBLEM_REPORT_PER_DAY - 1 },
        recent,
      );

      const response = await send(BODY);

      expect(response.status).toBe(200);
      expect(fakes.state.records).toHaveLength(ADMIN_V2_PROBLEM_REPORT_PER_DAY);
    });

    it('given 50 reports in the last 24 hours > then 429 PROBLEM_REPORT_DAILY_LIMIT, nothing is sent or stored', async () => {
      fakes.state.records = Array.from(
        { length: ADMIN_V2_PROBLEM_REPORT_PER_DAY },
        recent,
      );

      const response = await send(BODY);

      expect(response.status).toBe(429);
      expect(response.body).toMatchObject({
        code: 'PROBLEM_REPORT_DAILY_LIMIT',
        message: expect.stringContaining('Nothing was sent'),
      });
      expect(fakes.mailer.sendEmail).not.toHaveBeenCalled();
      expect(fakes.state.records).toHaveLength(ADMIN_V2_PROBLEM_REPORT_PER_DAY);
    });

    it('given 50 reports older than 24 hours > then they do not count', async () => {
      fakes.state.records = Array.from(
        { length: ADMIN_V2_PROBLEM_REPORT_PER_DAY },
        old,
      );

      const response = await send(BODY);

      expect(response.status).toBe(200);
    });
  });

  describe('POST /admin/problem-reports: when the email does not go out', () => {
    it('given the provider refused it > then 503 PROBLEM_REPORT_SEND_FAILED and the record is taken back', async () => {
      fakes.mailer.sendEmail.mockRejectedValueOnce(
        new EmailDeliveryError('rejected'),
      );

      const response = await send(BODY);

      expect(response.status).toBe(503);
      expect(response.body).toMatchObject({
        code: 'PROBLEM_REPORT_SEND_FAILED',
        message: expect.stringContaining('Nothing was sent'),
      });
      expect(JSON.stringify(response.body)).not.toContain(ADDRESS);
      expect(fakes.state.records).toHaveLength(0);
      expect(fakes.activity.append).not.toHaveBeenCalled();
    });

    it('given the provider did not answer > then 503 PROBLEM_REPORT_SEND_UNCONFIRMED and the record stays', async () => {
      fakes.mailer.sendEmail.mockRejectedValueOnce(
        new EmailDeliveryError('network'),
      );

      const response = await send(BODY);

      expect(response.status).toBe(503);
      expect(response.body).toMatchObject({
        code: 'PROBLEM_REPORT_SEND_UNCONFIRMED',
        message: expect.stringContaining('may have been sent'),
      });
      expect(response.body.message).not.toContain('Nothing was sent');
      expect(JSON.stringify(response.body)).not.toContain(ADDRESS);
      expect(fakes.state.records).toHaveLength(1);
    });

    it('given something else fails before the send > then 500 and the record is taken back', async () => {
      fakes.mailer.sendEmail.mockRejectedValueOnce(new Error('render broke'));

      const response = await send(BODY);

      expect(response.status).toBe(500);
      expect(fakes.state.records).toHaveLength(0);
      expect(JSON.stringify(response.body)).not.toContain('render broke');
    });

    it('given the activity row cannot be written after the email went out > then the admin is still told it was sent', async () => {
      fakes.activity.append.mockRejectedValueOnce(new Error('db down'));

      const response = await send(BODY);

      expect(response.status).toBe(200);
      expect(response.body.ok).toBe(true);
      expect(fakes.state.records).toHaveLength(1);
      expect(logged.join('\n')).not.toContain(MARKER);
    });
  });
});

describe('Send to Super Admin: 5 an hour per admin, behind the sign-in (#5710 E7)', () => {
  let app: INestApplication;
  const service = { send: jest.fn(async () => ({ reportId: 'r1' })) };

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      controllers: [AdminProblemReportsController],
      providers: [
        Reflector,
        RolesGuard,
        RateLimitGuard,
        { provide: ProblemReportService, useValue: service },
        { provide: AdminActivityService, useValue: { append: jest.fn() } },
        { provide: AdminScopeService, useValue: {} },
      ],
    })
      .overrideGuard(AuthAdminGuard)
      .useValue(signedIn)
      .compile();
    app = moduleRef.createNestApplication();
    app.useGlobalFilters(new SanitisedExceptionFilter());
    app.useGlobalPipes(new ValidationPipe(GLOBAL_VALIDATION_PIPE_OPTIONS));
    await app.init();
  });

  afterAll(async () => {
    await app?.close();
  });

  beforeEach(() => jest.clearAllMocks());

  const send = (admin: string, extra: Record<string, string> = {}) =>
    request(app.getHttpServer())
      .post('/admin/problem-reports')
      .set({ 'x-test-admin': admin, 'x-test-role': 'viewer', ...extra })
      .send(BODY);

  it('given one admin sends more than 5 in an hour > then the 6th is 429 RATE_LIMITED with Retry-After, and the service is not reached', async () => {
    for (let i = 0; i < ADMIN_V2_PROBLEM_REPORT_PER_ADMIN_PER_HOUR; i += 1) {
      expect((await send('limited-admin')).status).toBe(200);
    }
    expect(service.send).toHaveBeenCalledTimes(
      ADMIN_V2_PROBLEM_REPORT_PER_ADMIN_PER_HOUR,
    );

    const sixth = await send('limited-admin');

    expect(sixth.status).toBe(429);
    expect(sixth.body).toMatchObject({ code: 'RATE_LIMITED' });
    expect(Number(sixth.headers['retry-after'])).toBeGreaterThan(60);
    expect(service.send).toHaveBeenCalledTimes(
      ADMIN_V2_PROBLEM_REPORT_PER_ADMIN_PER_HOUR,
    );
  });

  it('given one admin is at the limit > then another admin still sends', async () => {
    for (let i = 0; i < ADMIN_V2_PROBLEM_REPORT_PER_ADMIN_PER_HOUR; i += 1) {
      await send('busy-admin');
    }
    expect((await send('busy-admin')).status).toBe(429);

    expect((await send('quiet-admin')).status).toBe(200);
  });

  it('given a request the sign-in refuses > then it spends none of the admin’s budget', async () => {
    for (
      let i = 0;
      i < ADMIN_V2_PROBLEM_REPORT_PER_ADMIN_PER_HOUR * 4;
      i += 1
    ) {
      expect((await send('guarded-admin', { 'x-test-deny': '1' })).status).toBe(
        401,
      );
    }

    for (let i = 0; i < ADMIN_V2_PROBLEM_REPORT_PER_ADMIN_PER_HOUR; i += 1) {
      expect((await send('guarded-admin')).status).toBe(200);
    }
    expect((await send('guarded-admin')).status).toBe(429);
  });
});
