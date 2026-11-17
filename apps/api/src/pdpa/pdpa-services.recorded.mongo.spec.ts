import { HttpException, Logger } from '@nestjs/common';
import mongoose, { Types, type Connection, type Model } from 'mongoose';
import path from 'node:path';

jest.mock('node:crypto', () => {
  const actual =
    jest.requireActual<typeof import('node:crypto')>('node:crypto');
  return {
    ...actual,
    randomUUID: () => '00000000-0000-4000-8000-000000000001',
  };
});

import { BrandedEmailRenderer } from 'src/email/branded-email.renderer';
import { EmailDeliveryError } from 'src/email/email-delivery-error';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { createFailingView } from 'src/test-support/mongo-port-contract';
import { callLog, type EffectSource } from 'src/test-support/recorded-response';
import { changedRowsIn } from 'src/test-support/recorded-rows';
import {
  loggerWarningLog,
  recordedServiceCalls,
} from 'src/test-support/recorded-service-call';
import {
  pdpaMongoCommands,
  pinObjectIds,
} from 'src/test-support/pdpa-recorded-commands';

import { accountLinkObjectId } from './account-link-identity';
import { ConsentDecisionCacheService } from './consent-decision-cache.service';
import { MongoPdpaConsentAdapter } from './pdpa-consent.mongo.adapter';
import { PdpaConsentService } from './pdpa-consent.service';
import { MongoPdpaExportAdapter } from './pdpa-export.mongo.adapter';
import { PdpaExportService } from './pdpa-export.service';
import type { PdpaDataBundle } from './pdpa-gather.service';
import type { RecordConsentDto } from './dto/record-consent.dto';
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
 * #6399 Part 3. Every public call of the consent service and the export
 * service, recorded on the code before the move: the call, the return or
 * the rejection, warnings, row changes and driver commands. Found, missing,
 * invalid input and a store that refuses the call. 12:00 on 15 Nov 2026 in
 * Bangkok is the frozen clock. Generated ids are pinned per step.
 */
const RECORDED_AT = new Date('2026-11-15T05:00:00.000Z');
const USER = '665f0c0ffee0000000000001';
const USER_OID = new Types.ObjectId(USER);
const INSTALL = 'install-abc';
const ZIP = 64;
const BIG_ZIP = 25 * 1024 * 1024 + 1;
const COLLECTIONS = [
  'pdpa-consent',
  'data-export-request',
  'data-export-claim',
  'pdpa_consent_failing',
  'data_export_request_failing',
  'data_export_claim_failing',
] as const;

const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

const analyticsCalls = callLog();
const emailCalls = callLog();
const storageCalls = callLog();

const DECISION: RecordConsentDto = {
  consentId: INSTALL,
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

function bundle(email: string): PdpaDataBundle {
  return {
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
  } as PdpaDataBundle;
}

function present(value: unknown): unknown {
  if (value instanceof Set) return [...value].sort();
  if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
  const out: Record<string, unknown> = {};
  for (const [key, inner] of Object.entries(value as Record<string, unknown>)) {
    out[key] = inner instanceof Set ? [...inner].sort() : inner;
  }
  return out;
}

function rejectionOf(error: unknown): Record<string, unknown> {
  if (error instanceof HttpException) {
    return {
      name: error.constructor.name,
      status: error.getStatus(),
      response: error.getResponse(),
    };
  }
  const err = error as { name?: string; code?: unknown };
  return {
    name: err.name ?? 'Error',
    code: typeof err.code === 'number' ? err.code : null,
  };
}

async function settle(run: () => Promise<unknown>): Promise<unknown> {
  try {
    return { resolved: present(await run()) };
  } catch (error) {
    return { rejected: rejectionOf(error) };
  }
}

function emailSummary(payload: {
  to: string;
  subject: string;
  text: string;
  tags?: unknown;
  attachments?: Array<{
    filename: string;
    contentType: string;
    content: Buffer;
  }>;
}) {
  const attachment = payload.attachments?.[0];
  return {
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
  };
}

describeLocalMongo(
  'PDPA consent and export services, recorded calls (#6399 Part 3)',
  () => {
    jest.setTimeout(120_000);
    let connection: Connection;
    let consent: Model<PdpaConsent>;
    let consentDown: Model<PdpaConsent>;
    let requests: Model<DataExportRequest>;
    let requestsDown: Model<DataExportRequest>;
    let claims: Model<DataExportClaim>;
    let claimsDown: Model<DataExportClaim>;

    const conn = () => connection;
    const replay = recordedServiceCalls(
      path.join(__dirname, '../test-support/recorded/pdpa-services'),
      {
        effects: {
          warnings: loggerWarningLog(),
          errors: loggerErrors(),
          consent: changedRowsIn(conn, 'pdpa-consent', {
            omitInsertedId: true,
          }),
          requests: changedRowsIn(conn, 'data-export-request', {
            omitInsertedId: true,
          }),
          claims: changedRowsIn(conn, 'data-export-claim'),
          commands: pdpaMongoCommands(conn, COLLECTIONS),
          analytics: analyticsCalls.source,
          email: emailCalls.source,
          storage: storageCalls.source,
        },
      },
    );

    const analytics = {
      capture: async (...args: unknown[]) => {
        analyticsCalls.record(...args);
      },
    };
    const branded = new BrandedEmailRenderer({
      get: () => 'https://media.gogocash.test/email/logo.png',
    } as never);

    function consentService(model: Model<PdpaConsent> = consent) {
      return new PdpaConsentService(
        new MongoPdpaConsentAdapter(model as never),
        new ConsentDecisionCacheService(),
        analytics as never,
      );
    }

    function exportService(
      opts: {
        requestModel?: Model<DataExportRequest>;
        claimModel?: Model<DataExportClaim>;
        email?: string;
        zipBytes?: number;
        sendError?: unknown;
      } = {},
    ) {
      const sendEmail = async (payload: {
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
        emailCalls.record(emailSummary(payload));
        if (opts.sendError) throw opts.sendError;
        return { providerMessageId: 'msg-recorded-1' };
      };
      const service = new PdpaExportService(
        new MongoPdpaExportAdapter(
          (opts.requestModel ?? requests) as never,
          (opts.claimModel ?? claims) as never,
        ),
        {
          gatherForUser: async () => bundle(opts.email ?? 'seeker@example.com'),
        } as never,
        { sendEmail } as never,
        {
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
        } as never,
        branded,
        analytics as never,
      );
      jest
        .spyOn(service, 'buildZipArchive')
        .mockResolvedValue(Buffer.alloc(opts.zipBytes ?? ZIP, 7));
      return service;
    }

    async function clear(): Promise<void> {
      await connection.collection('pdpa-consent').deleteMany({});
      await connection.collection('data-export-request').deleteMany({});
      await connection.collection('data-export-claim').deleteMany({});
    }

    async function insertConsent(doc: Record<string, unknown>): Promise<void> {
      await connection.collection('pdpa-consent').insertOne({
        createdAt: RECORDED_AT,
        updatedAt: RECORDED_AT,
        ...doc,
      });
    }

    async function insertRequest(doc: Record<string, unknown>): Promise<void> {
      await connection.collection('data-export-request').insertOne({
        _id: new Types.ObjectId('665f0c0ffee00000000000aa'),
        createdAt: RECORDED_AT,
        updatedAt: RECORDED_AT,
        requestedAt: RECORDED_AT,
        userId: USER_OID,
        ...doc,
      });
    }

    function step(
      name: string,
      call: unknown,
      run: () => Promise<unknown>,
      prepare?: () => Promise<void>,
    ): void {
      it(name, () =>
        replay(
          name,
          call,
          () => settle(run),
          async () => {
            pinObjectIds(0);
            await clear();
            if (prepare) await prepare();
          },
        ),
      );
    }

    beforeAll(async () => {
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
      const database = `recorded_pdpa_services_${process.pid}_${Date.now()}`;
      connection = await mongoose
        .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
          autoIndex: false,
          autoCreate: false,
          monitorCommands: true,
        })
        .asPromise();
      consent = connection.model(PdpaConsent.name, PdpaConsentSchema);
      requests = connection.model(
        DataExportRequest.name,
        DataExportRequestSchema,
      );
      claims = connection.model(DataExportClaim.name, DataExportClaimSchema);
      await consent.createCollection();
      await requests.createCollection();
      await claims.createCollection();
      await consent.createIndexes();
      await requests.createIndexes();
      await createFailingView(
        connection,
        consent.collection.name,
        'pdpa_consent_failing',
      );
      await createFailingView(
        connection,
        requests.collection.name,
        'data_export_request_failing',
      );
      await createFailingView(
        connection,
        claims.collection.name,
        'data_export_claim_failing',
      );
      consentDown = connection.model(
        'PdpaConsentDown',
        PdpaConsentSchema,
        'pdpa_consent_failing',
      );
      requestsDown = connection.model(
        'DataExportRequestDown',
        DataExportRequestSchema,
        'data_export_request_failing',
      );
      claimsDown = connection.model(
        'DataExportClaimDown',
        DataExportClaimSchema,
        'data_export_claim_failing',
      );
    });

    afterAll(async () => {
      await connection?.dropDatabase().catch(() => undefined);
      await connection?.close();
      jest.restoreAllMocks();
      jest.useRealTimers();
      const orphans = replay.unreplayed();
      if (orphans.length > 0) {
        throw new Error(`No step replayed ${orphans.join(', ')}`);
      }
    });

    step('01-record-anonymous', { method: 'recordConsent', user: null }, () =>
      consentService().recordConsent(DECISION),
    );

    step('02-record-with-user', { method: 'recordConsent', user: USER }, () =>
      consentService().recordConsent(DECISION, USER),
    );

    step(
      '03-record-invalid-user',
      { method: 'recordConsent', user: 'not-an-objectid' },
      () => consentService().recordConsent(DECISION, 'not-an-objectid'),
    );

    step(
      '04-record-reserved-method',
      { method: 'recordConsent', user: USER, reserved: true },
      () =>
        consentService().recordConsent(
          { ...DECISION, method: 'ACCOUNT_LINK' },
          USER,
        ),
    );

    step(
      '05-record-store-failure',
      { method: 'recordConsent', store: 'down' },
      () => consentService(consentDown).recordConsent(DECISION),
    );

    step('06-link-new', { method: 'linkConsentToUser' }, () =>
      consentService().linkConsentToUser(INSTALL, USER),
    );

    step(
      '07-link-blank',
      { method: 'linkConsentToUser', consentId: 'blank' },
      () => consentService().linkConsentToUser('   ', USER),
    );

    step(
      '08-link-oversized',
      { method: 'linkConsentToUser', consentId: 'oversized' },
      () => consentService().linkConsentToUser('c'.repeat(201), USER),
    );

    step(
      '09-link-bad-user',
      { method: 'linkConsentToUser', user: 'not-an-objectid' },
      () => consentService().linkConsentToUser(INSTALL, 'not-an-objectid'),
    );

    step(
      '10-link-duplicate-exact',
      { method: 'linkConsentToUser', duplicate: 'exact' },
      () => consentService().linkConsentToUser(INSTALL, USER),
      async () => {
        await insertConsent({
          _id: accountLinkObjectId(INSTALL, USER),
          consentId: INSTALL,
          userId: USER_OID,
          method: 'ACCOUNT_LINK',
          purposes: [{ purposeCode: 'ACCOUNT_LINK', granted: true }],
        });
      },
    );

    step(
      '11-link-duplicate-collision',
      { method: 'linkConsentToUser', duplicate: 'other-tuple' },
      () => consentService().linkConsentToUser(INSTALL, USER),
      async () => {
        await insertConsent({
          _id: accountLinkObjectId(INSTALL, USER),
          consentId: 'someone-else',
          userId: USER_OID,
          method: 'ACCOUNT_LINK',
          purposes: [{ purposeCode: 'ACCOUNT_LINK', granted: true }],
        });
      },
    );

    step(
      '12-link-store-failure',
      { method: 'linkConsentToUser', store: 'down' },
      () => consentService(consentDown).linkConsentToUser(INSTALL, USER),
    );

    step(
      '13-has-granted-found',
      { method: 'hasGrantedPurpose', purpose: 'product_analytics' },
      () =>
        consentService().hasGrantedPurpose({
          consentId: INSTALL,
          purposeCode: 'product_analytics',
        }),
      () =>
        insertConsent({
          _id: new Types.ObjectId('665f0c0ffee00000000000b1'),
          consentId: INSTALL,
          method: 'banner accept (web)',
          purposes: [{ purposeCode: 'ANALYTICS_TRACKING', granted: true }],
        }),
    );

    step(
      '14-has-granted-missing',
      {
        method: 'hasGrantedPurpose',
        purpose: 'product_analytics',
        row: 'missing',
      },
      () =>
        consentService().hasGrantedPurpose({
          consentId: INSTALL,
          purposeCode: 'product_analytics',
        }),
    );

    step(
      '15-has-granted-unknown-purpose',
      { method: 'hasGrantedPurpose', purpose: 'TRACKING_EVERYTHING' },
      () =>
        consentService().hasGrantedPurpose({
          consentId: INSTALL,
          purposeCode: 'TRACKING_EVERYTHING',
        }),
    );

    step(
      '16-has-granted-store-failure',
      { method: 'hasGrantedPurpose', store: 'down' },
      () =>
        consentService(consentDown).hasGrantedPurpose({
          consentId: INSTALL,
          purposeCode: 'product_analytics',
        }),
    );

    step('17-granted-set-missing-id', { method: 'getGrantedPurposes' }, () =>
      consentService().getGrantedPurposes({}),
    );

    step(
      '18-granted-set-missing-decision',
      { method: 'getGrantedPurposes', consentId: INSTALL },
      () => consentService().getGrantedPurposes({ consentId: INSTALL }),
    );

    step(
      '19-granted-set-found',
      { method: 'getGrantedPurposes', consentId: INSTALL, row: 'found' },
      () => consentService().getGrantedPurposes({ consentId: INSTALL }),
      () =>
        insertConsent({
          _id: new Types.ObjectId('665f0c0ffee00000000000b2'),
          consentId: INSTALL,
          method: 'banner accept (web)',
          purposes: [
            { purposeCode: 'ANALYTICS_TRACKING', granted: true },
            { purposeCode: 'essential', granted: true },
          ],
        }),
    );

    step(
      '20-granted-set-via-link',
      { method: 'getGrantedPurposes', user: USER },
      () => consentService().getGrantedPurposes({ userId: USER }),
      async () => {
        await insertConsent({
          _id: accountLinkObjectId(INSTALL, USER),
          consentId: INSTALL,
          userId: USER_OID,
          method: 'ACCOUNT_LINK',
          purposes: [{ purposeCode: 'ACCOUNT_LINK', granted: true }],
        });
        await insertConsent({
          _id: new Types.ObjectId('665f0c0ffee00000000000b3'),
          consentId: INSTALL,
          method: 'banner accept (web)',
          purposes: [{ purposeCode: 'product_analytics', granted: true }],
        });
      },
    );

    step(
      '21-granted-set-missing-link',
      { method: 'getGrantedPurposes', user: USER, link: 'missing' },
      () => consentService().getGrantedPurposes({ userId: USER }),
    );

    step(
      '22-granted-set-store-failure',
      { method: 'getGrantedPurposes', store: 'down' },
      () =>
        consentService(consentDown).getGrantedPurposes({ consentId: INSTALL }),
    );

    step(
      '23-detach',
      { method: 'detachUserOnAccountDeletion' },
      () => consentService().detachUserOnAccountDeletion(USER),
      () =>
        insertConsent({
          _id: accountLinkObjectId(INSTALL, USER),
          consentId: INSTALL,
          userId: USER_OID,
          method: 'ACCOUNT_LINK',
          purposes: [{ purposeCode: 'ACCOUNT_LINK', granted: true }],
        }),
    );

    step(
      '24-detach-invalid',
      { method: 'detachUserOnAccountDeletion', user: 'not-an-objectid' },
      () => consentService().detachUserOnAccountDeletion('not-an-objectid'),
    );

    step(
      '25-detach-store-failure',
      { method: 'detachUserOnAccountDeletion', store: 'down' },
      () => consentService(consentDown).detachUserOnAccountDeletion(USER),
    );

    step(
      '26-export-attachment',
      { method: 'requestDataExport', delivery: 'attachment' },
      () => exportService().requestDataExport(USER, 'en'),
    );

    step(
      '27-export-link',
      { method: 'requestDataExport', delivery: 'link' },
      () => exportService({ zipBytes: BIG_ZIP }).requestDataExport(USER, 'en'),
    );

    step(
      '28-export-no-email',
      { method: 'requestDataExport', email: 'missing' },
      () => exportService({ email: '' }).requestDataExport(USER, 'en'),
    );

    step(
      '29-export-already-requested',
      { method: 'requestDataExport', limit: 'sent' },
      () => exportService().requestDataExport(USER, 'en'),
      () =>
        insertRequest({
          status: 'sent',
          delivery: 'attachment',
          sizeBytes: ZIP,
        }),
    );

    step(
      '30-export-email-unconfirmed',
      { method: 'requestDataExport', email: 'network' },
      () =>
        exportService({
          sendError: new EmailDeliveryError('network'),
        }).requestDataExport(USER, 'en'),
    );

    step(
      '31-export-unconfirmed-refused',
      { method: 'requestDataExport', limit: 'unconfirmed' },
      () => exportService().requestDataExport(USER, 'en'),
      () =>
        insertRequest({
          status: 'failed',
          sizeBytes: ZIP,
          mayHaveBeenDelivered: true,
        }),
    );

    step(
      '32-export-email-rejected',
      { method: 'requestDataExport', email: 'rejected' },
      () =>
        exportService({
          sendError: new EmailDeliveryError('rejected'),
        }).requestDataExport(USER, 'en'),
    );

    step(
      '33-export-after-rejected-failure',
      { method: 'requestDataExport', limit: 'not-counted' },
      () => exportService().requestDataExport(USER, 'en'),
      () =>
        insertRequest({
          status: 'failed',
          sizeBytes: ZIP,
          mayHaveBeenDelivered: false,
        }),
    );

    step(
      '34-export-old-failed-row',
      { method: 'requestDataExport', limit: 'legacy-failed' },
      () => exportService().requestDataExport(USER, 'en'),
      () => insertRequest({ status: 'failed', sizeBytes: ZIP }),
    );

    step(
      '35-export-slot-held',
      { method: 'requestDataExport', slot: 'held' },
      () => exportService().requestDataExport(USER, 'en'),
      async () => {
        await connection.collection('data-export-claim').insertOne({
          _id: USER_OID,
          claimedAt: RECORDED_AT,
          token: 'held-token',
        });
      },
    );

    step(
      '36-export-stale-slot',
      { method: 'requestDataExport', slot: 'stale' },
      () => exportService().requestDataExport(USER, 'en'),
      async () => {
        await connection.collection('data-export-claim').insertOne({
          _id: USER_OID,
          claimedAt: new Date(RECORDED_AT.getTime() - 16 * 60 * 1000),
          token: 'crashed',
        });
      },
    );

    step(
      '37-export-claim-store-failure',
      { method: 'requestDataExport', store: 'claim-down' },
      () =>
        exportService({ claimModel: claimsDown }).requestDataExport(USER, 'en'),
    );

    step(
      '38-export-read-store-failure',
      { method: 'requestDataExport', store: 'request-down' },
      () =>
        exportService({ requestModel: requestsDown }).requestDataExport(
          USER,
          'en',
        ),
    );

    step(
      '39-export-release-failure',
      { method: 'requestDataExport', release: 'down' },
      async () => {
        const spy = jest.spyOn(claims, 'deleteOne').mockRejectedValueOnce(
          Object.assign(new Error('timed out'), {
            name: 'MongoNetworkTimeoutError',
          }),
        );
        try {
          return await exportService().requestDataExport(USER, 'en');
        } finally {
          spy.mockRestore();
        }
      },
    );
  },
);

function loggerErrors(): EffectSource {
  let spy: jest.SpyInstance | undefined;
  return {
    begin() {
      spy?.mockRestore();
      spy = jest
        .spyOn(Logger.prototype, 'error')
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
