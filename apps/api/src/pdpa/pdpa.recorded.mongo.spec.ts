import {
  Logger,
  Module,
  ValidationPipe,
  type CanActivate,
  type ExecutionContext,
  type INestApplication,
} from '@nestjs/common';
import { MongooseModule, getConnectionToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import { Types, type Connection } from 'mongoose';
import path from 'node:path';

jest.mock('node:crypto', () => {
  const actual =
    jest.requireActual<typeof import('node:crypto')>('node:crypto');
  return {
    ...actual,
    randomUUID: () => '00000000-0000-4000-8000-000000000001',
  };
});

import { AnalyticsService } from 'src/analytics/analytics.service';
import { FirebaseAuthGuard } from 'src/auth/firebase-auth.guard';
import { OptionalFirebaseAuthGuard } from 'src/auth/optional-firebase-auth.guard';
import { RateLimitGuard } from 'src/auth/rate-limit.guard';
import { SanitisedExceptionFilter } from 'src/common/sanitised-exception.filter';
import { GLOBAL_VALIDATION_PIPE_OPTIONS } from 'src/common/validation-pipe.options';
import { BrandedEmailRenderer } from 'src/email/branded-email.renderer';
import { EmailService } from 'src/email/email.service';
import { TermsAcceptanceGuard } from 'src/legal-documents/terms-acceptance.guard';
import { R2ObjectStorageService } from 'src/media/r2-object-storage.service';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import {
  callLog,
  recordedResponses,
  type EffectSource,
  type RecordedRequest,
} from 'src/test-support/recorded-response';
import { changedRowsIn } from 'src/test-support/recorded-rows';
import {
  pdpaMongoCommands,
  pinObjectIds,
} from 'src/test-support/pdpa-recorded-commands';

import { ConsentDecisionCacheService } from './consent-decision-cache.service';
import { PdpaController } from './pdpa.controller';
import { PDPA_CONSENT_PORT_PROVIDER } from './pdpa-consent.mongo.adapter';
import { PdpaConsentService } from './pdpa-consent.service';
import { PDPA_EXPORT_PORT_PROVIDER } from './pdpa-export.mongo.adapter';
import { PdpaExportService } from './pdpa-export.service';
import { PdpaGatherService, type PdpaDataBundle } from './pdpa-gather.service';
import {
  DataExportClaim,
  DataExportClaimSchema,
} from './schemas/data-export-claim.schema';
import {
  DataExportRequest,
  DataExportRequestSchema,
} from './schemas/data-export-request.schema';
import { PdpaConsent, PdpaConsentSchema } from './schemas/pdpa-consent.schema';

/**
 * #6399 Part 3. The three PDPA routes, recorded on the code before the
 * consent and export services move behind the data-access layer. Status,
 * body, row changes and driver commands. A frozen clock (12:00 on 15 Nov
 * 2026 in Bangkok) and a pinned ObjectId counter keep the generated ids
 * stable. The guards are replaced by one that copies `x-recorded-sub` onto
 * the request, so an anonymous call and a signed-in call are both real
 * controller answers. Gather, mail and object storage are stand-ins: the
 * export still runs the real service, and the zip is a fixed buffer so its
 * bytes are not part of the recording.
 */
const RECORDED_AT = new Date('2026-11-15T05:00:00.000Z');
const MEMBER = '665f1c2e9b3a7d0012345678';
const OTHER = '665f1c2e9b3a7d0012345679';
const CONSENT = 'install-recorded';
const LINK_CONSENT = 'install-recorded-link';

const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

const emailCalls = callLog();
const analyticsCalls = callLog();
const storageCalls = callLog();

const bundle = (email: string): PdpaDataBundle =>
  ({
    profile: { email },
    myCashbacks: [],
    withdrawMethods: [],
    withdrawals: [],
    favoriteOffers: [],
    missionOrders: [],
    points: [],
    socialRewards: [],
    deeplinks: [],
    affiliateMintReservations: [],
    manualOfferActivations: [],
    gototrackSettings: null,
    goGoPassEnrollment: null,
    goGoPassMembership: null,
    termsAcceptances: [],
    termsDecisions: [],
    spendWallets: [],
    spendCategories: [],
    spendTxs: [],
    supportThreads: [],
    supportMessages: [],
    commerceOrders: [],
    playIntegrityChallenges: [],
    playIntegrityVerdicts: [],
    savedItems: [],
    dailyCheckins: [],
    campaignUpdates: [],
    campaignUpdatesReadState: null,
    trackingTaps: [],
    goGoPassBilling: [],
    signIns: [],
  }) as PdpaDataBundle;

@Module({
  imports: [
    MongooseModule.forFeature([
      { name: PdpaConsent.name, schema: PdpaConsentSchema },
      { name: DataExportRequest.name, schema: DataExportRequestSchema },
      { name: DataExportClaim.name, schema: DataExportClaimSchema },
    ]),
  ],
  controllers: [PdpaController],
  providers: [
    PDPA_CONSENT_PORT_PROVIDER,
    PdpaConsentService,
    PDPA_EXPORT_PORT_PROVIDER,
    PdpaExportService,
    ConsentDecisionCacheService,
    {
      provide: PdpaGatherService,
      useValue: {
        gatherForUser: async (userId: string) =>
          bundle(userId === OTHER ? '' : 'seeker@example.com'),
      },
    },
    {
      provide: EmailService,
      useValue: {
        sendEmail: async (payload: {
          to: string;
          subject: string;
          text: string;
          tags?: unknown;
          attachments?: Array<{
            filename: string;
            contentType: string;
            content: Buffer;
          }>;
        }) => {
          const attachment = payload.attachments?.[0];
          emailCalls.record({
            to: payload.to,
            subject: payload.subject,
            text: payload.text,
            tags: payload.tags ?? null,
            attachment: attachment
              ? {
                  filename: attachment.filename,
                  contentType: attachment.contentType,
                  bytes: attachment.content.length,
                }
              : null,
          });
          return { providerMessageId: 'msg-recorded-1' };
        },
      },
    },
    {
      provide: R2ObjectStorageService,
      useValue: {
        uploadBuffer: async (
          objectKey: string,
          body: Buffer,
          contentType: string,
        ) => {
          storageCalls.record({
            op: 'upload',
            objectKey,
            bytes: body.length,
            contentType,
          });
          return { objectKey };
        },
        getSignedDownloadUrl: async (objectKey: string, ttl: number) => {
          storageCalls.record({ op: 'sign', objectKey, ttl });
          return 'https://signed.example/export.zip?sig=recorded';
        },
      },
    },
    {
      provide: BrandedEmailRenderer,
      useValue: new BrandedEmailRenderer({
        get: () => 'https://media.gogocash.test/email/logo.png',
      } as never),
    },
    {
      provide: AnalyticsService,
      useValue: {
        capture: async (...args: unknown[]) => {
          analyticsCalls.record(...args);
        },
      },
    },
  ],
})
class PdpaRoutesRecordedModule {}

const headerGuard: CanActivate = {
  canActivate(context: ExecutionContext) {
    const req = context.switchToHttp().getRequest<{
      header(name: string): string | undefined;
      user?: { sub: string };
    }>();
    const sub = req.header('x-recorded-sub');
    if (sub) req.user = { sub };
    return true;
  },
};

function post(
  path: string,
  body?: unknown,
  headers?: Record<string, string>,
): RecordedRequest {
  const req: RecordedRequest = { method: 'POST', path };
  if (body !== undefined) req.body = body;
  if (headers !== undefined) req.headers = headers;
  return req;
}

const asMember = { 'x-recorded-sub': MEMBER };
const asOther = { 'x-recorded-sub': OTHER };
const consentBody = {
  consentId: CONSENT,
  method: 'banner accept (web)',
  purposes: [
    {
      purposeCode: 'product_analytics',
      granted: true,
      consentText: 'Allow analytics',
    },
    { purposeCode: 'essential', granted: true, consentText: 'Essential' },
  ],
  locale: 'en',
  policyVersion: 1,
};

describeLocalMongo('PDPA routes, recorded answers (#6399 Part 3)', () => {
  jest.setTimeout(120_000);
  let app: INestApplication;
  let connection: Connection;
  const conn = () => connection;

  const replay = recordedResponses(
    () => app.getHttpServer(),
    path.join(__dirname, '../test-support/recorded/pdpa'),
    {
      effects: {
        warnings: loggerWarnings(),
        consent: changedRowsIn(conn, 'pdpa-consent', { omitInsertedId: true }),
        requests: changedRowsIn(conn, 'data-export-request', {
          omitInsertedId: true,
        }),
        claims: changedRowsIn(conn, 'data-export-claim'),
        commands: pdpaMongoCommands(conn, [
          'pdpa-consent',
          'data-export-request',
          'data-export-claim',
        ]),
        email: emailCalls.source,
        storage: storageCalls.source,
        analytics: analyticsCalls.source,
      },
    },
  );

  beforeAll(async () => {
    freezeClock();
    const database = `recorded_pdpa_routes_${process.pid}_${Date.now()}`;
    const moduleRef = await Test.createTestingModule({
      imports: [
        MongooseModule.forRoot(localMongoDatabaseUri(baseMongoUri!, database), {
          autoIndex: false,
          autoCreate: false,
          monitorCommands: true,
        }),
        PdpaRoutesRecordedModule,
      ],
    })
      .overrideGuard(OptionalFirebaseAuthGuard)
      .useValue(headerGuard)
      .overrideGuard(FirebaseAuthGuard)
      .useValue(headerGuard)
      .overrideGuard(RateLimitGuard)
      .useValue(headerGuard)
      .overrideGuard(TermsAcceptanceGuard)
      .useValue(headerGuard)
      .compile();
    app = moduleRef.createNestApplication({ logger: false });
    app.useGlobalPipes(new ValidationPipe(GLOBAL_VALIDATION_PIPE_OPTIONS));
    app.useGlobalFilters(new SanitisedExceptionFilter());
    await app.init();
    connection = app.get<Connection>(getConnectionToken());
    await Promise.all(
      Object.values(connection.models).map((model) => model.init()),
    );
    jest
      .spyOn(PdpaExportService.prototype, 'buildZipArchive')
      .mockImplementation(async () => Buffer.alloc(64, 7));
    pinObjectIds(0);
  });

  afterAll(async () => {
    await connection?.dropDatabase().catch(() => undefined);
    await app?.close();
    jest.restoreAllMocks();
    jest.useRealTimers();
    const orphans = replay.unreplayed();
    if (orphans.length > 0) {
      throw new Error(`No step replayed ${orphans.join(', ')}`);
    }
  });

  it('01-consent-anonymous', () =>
    replay('01-consent-anonymous', post('/pdpa/consent', consentBody)));

  it('02-consent-invalid-body', () =>
    replay(
      '02-consent-invalid-body',
      post('/pdpa/consent', { consentId: 'only-an-id' }),
    ));

  it('03-consent-account-link-method-refused', () =>
    replay(
      '03-consent-account-link-method-refused',
      post(
        '/pdpa/consent',
        { ...consentBody, method: 'ACCOUNT_LINK' },
        asMember,
      ),
    ));

  it('04-consent-authenticated', () =>
    replay(
      '04-consent-authenticated',
      post(
        '/pdpa/consent',
        { ...consentBody, consentId: 'install-recorded-auth' },
        asMember,
      ),
    ));

  it('05-account-link-no-header', () =>
    replay(
      '05-account-link-no-header',
      post('/pdpa/consent/account-link', undefined, asMember),
    ));

  it('06-account-link-with-header', () =>
    replay(
      '06-account-link-with-header',
      post('/pdpa/consent/account-link', undefined, {
        ...asMember,
        'x-pdpa-consent-id': LINK_CONSENT,
      }),
    ));

  it('07-account-link-no-session', () =>
    replay('07-account-link-no-session', post('/pdpa/consent/account-link')));

  it('08-export-no-email', () =>
    replay(
      '08-export-no-email',
      post('/pdpa/data-export', { locale: 'en' }, asOther),
    ));

  it('09-export-sent', () =>
    replay(
      '09-export-sent',
      post('/pdpa/data-export', { locale: 'en' }, asMember),
    ));

  it('10-export-slot-held', async () => {
    await connection.collection('data-export-claim').insertOne({
      _id: new Types.ObjectId(MEMBER),
      claimedAt: RECORDED_AT,
      token: 'held-token',
    });
    await replay(
      '10-export-slot-held',
      post('/pdpa/data-export', { locale: 'en' }, asMember),
    );
  });

  it('11-export-already-requested', async () => {
    await connection.collection('data-export-claim').deleteMany({});
    await replay(
      '11-export-already-requested',
      post('/pdpa/data-export', { locale: 'en' }, asMember),
    );
  });

  it('12-export-no-session', () =>
    replay(
      '12-export-no-session',
      post('/pdpa/data-export', { locale: 'en' }),
    ));
});

function freezeClock(): void {
  jest.useFakeTimers({
    now: RECORDED_AT,
    doNotFake: [
      'hrtime',
      'nextTick',
      'performance',
      'queueMicrotask',
      'setImmediate',
      'clearImmediate',
      'setInterval',
      'clearInterval',
      'setTimeout',
      'clearTimeout',
    ],
  });
}

function loggerWarnings(): EffectSource {
  let spy: jest.SpyInstance | undefined;
  return {
    begin() {
      spy?.mockRestore();
      spy = jest
        .spyOn(Logger.prototype, 'warn')
        .mockImplementation(() => undefined);
    },
    end() {
      const lines = (spy?.mock.calls ?? []).map((call) =>
        call.map((part) => String(part)),
      );
      spy?.mockRestore();
      spy = undefined;
      return lines;
    },
  };
}
