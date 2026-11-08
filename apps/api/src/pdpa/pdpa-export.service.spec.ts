import { Types } from 'mongoose';
import {
  ArgumentsHost,
  BadRequestException,
  HttpException,
  Logger,
} from '@nestjs/common';
import { fromBuffer } from 'yauzl';
import type { Entry } from 'yauzl';
import { PdpaExportService } from './pdpa-export.service';
import { DataExportRequestSchema } from './schemas/data-export-request.schema';
import { BrandedEmailRenderer } from 'src/email/branded-email.renderer';
import { EmailDeliveryError } from 'src/email/email-delivery-error';
import { mongoFilterMatches } from 'src/test-support/mongo-filter-match';
import { SanitisedExceptionFilter } from 'src/common/sanitised-exception.filter';
import type { PdpaDataBundle } from './pdpa-gather.service';

const USER_ID = '507f1f77bcf86cd799439011';

const minimalBundle = (): PdpaDataBundle => ({
  profile: {
    email: 'seeker@example.com',
    username: 'seeker',
    mobile: '+66812345678',
  },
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
});

async function readZipEntries(zip: Buffer): Promise<Map<string, Buffer>> {
  return new Promise((resolve, reject) => {
    fromBuffer(zip, { lazyEntries: true }, (openError, zipFile) => {
      if (openError || !zipFile) {
        reject(openError ?? new Error('ZIP archive could not be opened.'));
        return;
      }

      const entries = new Map<string, Buffer>();
      const fail = (error: Error) => {
        zipFile.close();
        reject(error);
      };

      zipFile.on('error', fail);
      zipFile.on('entry', (entry: Entry) => {
        zipFile.openReadStream(entry, (streamError, stream) => {
          if (streamError || !stream) {
            fail(
              streamError ?? new Error(`${entry.fileName} could not be read.`),
            );
            return;
          }

          const chunks: Buffer[] = [];
          stream.on('data', (chunk: Buffer) => chunks.push(chunk));
          stream.on('error', fail);
          stream.on('end', () => {
            entries.set(entry.fileName, Buffer.concat(chunks));
            zipFile.readEntry();
          });
        });
      });
      zipFile.on('end', () => resolve(entries));
      zipFile.readEntry();
    });
  });
}

/**
 * #5722 (#5765 review L2): the `data-export-request` collection held in
 * memory. `findOne` reads the service's own filter with `mongoFilterMatches`
 * and answers the newest match, so the 24-hour limit is tested against the
 * rows earlier requests wrote, not against a canned answer.
 */
function exportRequestStore(seed: Array<Record<string, unknown>> = []) {
  const rows: Array<Record<string, unknown>> = [...seed];
  return {
    rows,
    create: jest.fn(async (doc: Record<string, unknown>) => {
      const row = { ...doc, _id: new Types.ObjectId() };
      rows.push(row);
      return row;
    }),
    findOne: jest.fn((filter: Record<string, unknown>) => ({
      sort: () => ({
        lean: async () =>
          rows
            .filter((row) => mongoFilterMatches(row, filter))
            .sort(
              (a, b) =>
                (b.requestedAt as Date).getTime() -
                (a.requestedAt as Date).getTime(),
            )[0] ?? null,
      }),
    })),
  };
}

function makeExportService(
  opts: {
    recentRequest?: { _id: Types.ObjectId } | null;
    zipBytes?: number;
    bundleEmail?: string | null;
    /** An in-memory request collection, in place of the stubbed one. */
    requestModel?: ReturnType<typeof exportRequestStore>;
    sendEmail?: jest.Mock;
  } = {},
) {
  const zipBytes = opts.zipBytes ?? 1024;
  const create = jest.fn().mockImplementation(async (doc: unknown) => ({
    ...(doc as object),
    _id: new Types.ObjectId(),
  }));
  const findOne = jest.fn().mockReturnValue({
    sort: jest.fn().mockReturnValue({
      lean: jest.fn().mockResolvedValue(opts.recentRequest ?? null),
    }),
  });
  const requestModel = opts.requestModel ?? { create, findOne };
  const analytics = { capture: jest.fn().mockResolvedValue(undefined) };

  const gatherForUser = jest.fn().mockResolvedValue({
    ...minimalBundle(),
    profile: {
      ...minimalBundle().profile,
      email:
        opts.bundleEmail === undefined
          ? 'seeker@example.com'
          : opts.bundleEmail,
    },
  });

  const sendEmail = opts.sendEmail ?? jest.fn().mockResolvedValue(undefined);
  const uploadBuffer = jest.fn().mockResolvedValue({
    objectKey: `pdpa-exports/${USER_ID}/export.zip`,
    bucket: 'bucket',
    publicUrl: 'https://media.example/x.zip',
    access: 'private',
  });
  const getSignedDownloadUrl = jest
    .fn()
    .mockResolvedValue('https://signed.example/export.zip?sig=1');

  // Real branded renderer with a fake config so link emails render the actual
  // signed URL (asserted below); logo URL is arbitrary in tests.
  const branded = new BrandedEmailRenderer({
    get: () => 'https://logo.test/gogocash-logo.png',
  } as never);

  // Override the real ZIP builder when a delivery test needs a controlled size.
  const service = new PdpaExportService(
    requestModel as never,
    { gatherForUser } as never,
    { sendEmail } as never,
    { uploadBuffer, getSignedDownloadUrl } as never,
    branded,
    analytics as never,
  );

  if (zipBytes !== 1024) {
    jest
      .spyOn(
        service as never as { buildZipArchive: () => Promise<Buffer> },
        'buildZipArchive',
      )
      .mockResolvedValue(Buffer.alloc(zipBytes, 1));
  }

  return {
    service,
    create,
    findOne,
    gatherForUser,
    sendEmail,
    uploadBuffer,
    getSignedDownloadUrl,
    analytics,
  };
}

describe('PdpaExportService', () => {
  it('requestDataExport > given small zip > emails as attachment and audits sent', async () => {
    const {
      service,
      sendEmail,
      uploadBuffer,
      create,
      gatherForUser,
      analytics,
    } = makeExportService({ zipBytes: 2048 });

    const result = await service.requestDataExport(USER_ID, 'en');

    expect(gatherForUser).toHaveBeenCalledWith(USER_ID);
    expect(uploadBuffer).not.toHaveBeenCalled();
    expect(sendEmail).toHaveBeenCalledWith(
      expect.objectContaining({
        to: 'seeker@example.com',
        attachments: expect.arrayContaining([
          expect.objectContaining({
            filename: 'gogocash-data-export.zip',
          }),
        ]),
      }),
    );
    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: new Types.ObjectId(USER_ID),
        delivery: 'attachment',
        status: 'sent',
      }),
    );
    expect(result.status).toBe('sent');
    expect(result.delivery).toBe('attachment');
    expect(result.requestId).toBeTruthy();
    expect(analytics.capture).toHaveBeenCalledWith(
      'data_export_requested',
      expect.objectContaining({
        userId: USER_ID,
        distinctId: USER_ID,
        platform: 'api',
      }),
      { request_id: result.requestId },
    );
  });

  it('requestDataExport > given zip over 25MB > uploads to R2 and emails signed link', async () => {
    const overLimit = 25 * 1024 * 1024 + 1;
    const { service, sendEmail, uploadBuffer, getSignedDownloadUrl, create } =
      makeExportService({ zipBytes: overLimit });

    const result = await service.requestDataExport(USER_ID, 'th');

    expect(uploadBuffer).toHaveBeenCalled();
    expect(getSignedDownloadUrl).toHaveBeenCalledWith(
      expect.stringContaining('pdpa-exports/'),
      24 * 60 * 60,
    );
    expect(sendEmail).toHaveBeenCalledWith(
      expect.objectContaining({
        to: 'seeker@example.com',
        html: expect.stringContaining('https://signed.example/export.zip'),
      }),
    );
    expect(sendEmail.mock.calls[0][0].attachments).toBeUndefined();
    // #5724 slice 3.1: every send is tagged.
    expect(sendEmail.mock.calls[0][0].tags).toEqual({
      event: 'pdpa.data_export',
      category: 'privacy',
    });
    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({
        delivery: 'link',
        status: 'sent',
        sizeBytes: overLimit,
      }),
    );
    expect(result.delivery).toBe('link');
    expect(result.status).toBe('sent');
  });

  it('requestDataExport > given a request within 24h > rejects with a clear rate-limit message', async () => {
    const { service, sendEmail } = makeExportService({
      recentRequest: { _id: new Types.ObjectId() },
    });

    await expect(service.requestDataExport(USER_ID, 'en')).rejects.toThrow(
      /24|rate|already requested|once per day/i,
    );
    await expect(
      service.requestDataExport(USER_ID, 'en'),
    ).rejects.toBeInstanceOf(HttpException);
    expect(sendEmail).not.toHaveBeenCalled();
  });

  /**
   * #5722 (#5765 review L2): an export email that failed after Resend may have
   * taken it (no answer in time, a 5xx, a 200 without an id) is probably in
   * the member's inbox, a full copy of their data. It counts toward the
   * 24-hour limit like a sent one, so asking again cannot mail a second copy
   * within the day. An export that was certainly not sent does not count.
   */
  describe('requestDataExport > a failed send and the 24-hour limit', () => {
    const HOUR_MS = 60 * 60 * 1000;
    const refusalOf = (promise: Promise<unknown>) =>
      promise.then(
        () => undefined,
        (error: unknown) => error,
      );
    /**
     * #5722 (founder decision, 7 Nov 2026): the words a member reads when the
     * export email may have been delivered, on the failed request and on the
     * 429 of a request within 24 hours. The app words its toast from the code,
     * in English, Thai or Vietnamese (apps/app pdpaExportErrorMessage).
     */
    const UNCONFIRMED_WORDS =
      'We could not confirm your export email was sent. Check your inbox and spam folder; you can ask again in 24 hours.';
    const answerOf = (error: unknown) => ({
      status: (error as HttpException).getStatus(),
      body: (error as HttpException).getResponse(),
    });

    it.each([
      ['no answer in time', new EmailDeliveryError('network')],
      ['a 5xx', new EmailDeliveryError('provider_error')],
      ['a 200 without an id', new EmailDeliveryError('no_message_id')],
      // Review L3 (b): the kind is the LAST attempt's. A retried send whose
      // last attempt was refused may follow an earlier attempt that went
      // unanswered, so it counts too.
      [
        'a refused last attempt after an earlier attempt that may have delivered',
        new EmailDeliveryError('rate_limited', true),
      ],
    ] as const)(
      'given the export email may have been delivered (%s) > then the member reads that it could not be confirmed, the request is recorded as possibly delivered, and a second request within 24 hours is refused with the same words and no second export',
      async (_label, failure) => {
        const store = exportRequestStore();
        const sendEmail = jest
          .fn()
          .mockRejectedValueOnce(failure)
          .mockResolvedValue(undefined);
        const { service } = makeExportService({
          requestModel: store,
          sendEmail,
        });

        const firstError = await refusalOf(
          service.requestDataExport(USER_ID, 'en'),
        );
        expect(firstError).toBeInstanceOf(HttpException);
        expect(answerOf(firstError)).toEqual({
          status: 503,
          body: {
            code: 'PDPA_EXPORT_EMAIL_UNCONFIRMED',
            message: UNCONFIRMED_WORDS,
          },
        });
        expect(store.rows).toEqual([
          expect.objectContaining({
            status: 'failed',
            mayHaveBeenDelivered: true,
          }),
        ]);

        const secondError = await refusalOf(
          service.requestDataExport(USER_ID, 'en'),
        );
        expect(secondError).toBeInstanceOf(HttpException);
        expect(answerOf(secondError)).toEqual({
          status: 429,
          body: {
            code: 'PDPA_EXPORT_EMAIL_UNCONFIRMED',
            message: UNCONFIRMED_WORDS,
          },
        });
        expect(sendEmail).toHaveBeenCalledTimes(1);
        expect(store.rows).toHaveLength(1);
        // Declared, or Mongoose strips it from the row before it is written.
        expect(
          DataExportRequestSchema.path('mayHaveBeenDelivered'),
        ).toBeDefined();
      },
    );

    it.each([
      ['a 400 refusal', new EmailDeliveryError('rejected')],
      ['a used-up quota', new EmailDeliveryError('quota_exceeded')],
      ['an error that is not a delivery error', new Error('upload broke')],
    ])(
      'given the export email was certainly not sent (%s) > then the request is recorded as not delivered, and the member can ask again at once',
      async (_label, failure) => {
        const store = exportRequestStore();
        const sendEmail = jest
          .fn()
          .mockRejectedValueOnce(failure)
          .mockResolvedValue(undefined);
        const { service } = makeExportService({
          requestModel: store,
          sendEmail,
        });

        await expect(service.requestDataExport(USER_ID, 'en')).rejects.toBe(
          failure,
        );
        expect(store.rows).toEqual([
          expect.objectContaining({
            status: 'failed',
            mayHaveBeenDelivered: false,
          }),
        ]);

        await expect(
          service.requestDataExport(USER_ID, 'en'),
        ).resolves.toMatchObject({ status: 'sent' });
        expect(sendEmail).toHaveBeenCalledTimes(2);
      },
    );

    it('given an export that may have been delivered 23 hours ago > then a new request is still refused', async () => {
      const store = exportRequestStore([
        {
          userId: new Types.ObjectId(USER_ID),
          requestedAt: new Date(Date.now() - 23 * HOUR_MS),
          status: 'failed',
          mayHaveBeenDelivered: true,
        },
      ]);
      const { service, sendEmail } = makeExportService({ requestModel: store });

      const error = await refusalOf(service.requestDataExport(USER_ID, 'en'));

      expect(answerOf(error)).toEqual({
        status: 429,
        body: {
          code: 'PDPA_EXPORT_EMAIL_UNCONFIRMED',
          message: UNCONFIRMED_WORDS,
        },
      });
      expect(sendEmail).not.toHaveBeenCalled();
    });

    it('given an export sent 2 hours ago > then a new request is refused with the words it had before, and no code', async () => {
      const store = exportRequestStore([
        {
          userId: new Types.ObjectId(USER_ID),
          requestedAt: new Date(Date.now() - 2 * HOUR_MS),
          delivery: 'attachment',
          status: 'sent',
        },
      ]);
      const { service, sendEmail } = makeExportService({ requestModel: store });

      const error = await refusalOf(service.requestDataExport(USER_ID, 'en'));

      expect(answerOf(error)).toEqual({
        status: 429,
        body: 'You already requested a data export in the last 24 hours. Please try again tomorrow.',
      });
      expect(sendEmail).not.toHaveBeenCalled();
    });

    // Review L3 (a): a failed row written before #5722 has no
    // mayHaveBeenDelivered field. It reads as not delivered, so it does not
    // hold the member back.
    it('given a failed export from before this change (no mayHaveBeenDelivered field) an hour ago > then a new request goes ahead', async () => {
      const store = exportRequestStore([
        {
          userId: new Types.ObjectId(USER_ID),
          requestedAt: new Date(Date.now() - HOUR_MS),
          status: 'failed',
          sizeBytes: 1024,
        },
      ]);
      const { service, sendEmail } = makeExportService({ requestModel: store });

      await expect(
        service.requestDataExport(USER_ID, 'en'),
      ).resolves.toMatchObject({ status: 'sent' });
      expect(sendEmail).toHaveBeenCalledTimes(1);
    });

    it('given the may-have-been-delivered answers > then the global error filter hands the member the code and the words, on the 503 and on the 429', async () => {
      const errorLog = jest
        .spyOn(Logger.prototype, 'error')
        .mockImplementation(() => undefined);
      const store = exportRequestStore();
      const sendEmail = jest
        .fn()
        .mockRejectedValueOnce(new EmailDeliveryError('network'))
        .mockResolvedValue(undefined);
      const { service } = makeExportService({ requestModel: store, sendEmail });
      const clientAnswer = (exception: unknown) => {
        const json = jest.fn();
        const status = jest.fn().mockReturnValue({ json });
        new SanitisedExceptionFilter().catch(exception, {
          switchToHttp: () => ({
            getResponse: () => ({ status }),
            getRequest: () => ({ method: 'POST', url: '/pdpa/data-export' }),
          }),
        } as unknown as ArgumentsHost);
        return json.mock.calls[0][0] as Record<string, unknown>;
      };

      let first: Record<string, unknown>;
      let second: Record<string, unknown>;
      try {
        first = clientAnswer(
          await refusalOf(service.requestDataExport(USER_ID, 'en')),
        );
        second = clientAnswer(
          await refusalOf(service.requestDataExport(USER_ID, 'th')),
        );
      } finally {
        errorLog.mockRestore();
      }

      for (const [answer, statusCode] of [
        [first, 503],
        [second, 429],
      ] as const) {
        expect(answer).toMatchObject({
          statusCode,
          code: 'PDPA_EXPORT_EMAIL_UNCONFIRMED',
          message: UNCONFIRMED_WORDS,
        });
      }
    });

    it('given exports that may have been delivered or were sent more than 24 hours ago > then a new request goes ahead', async () => {
      const store = exportRequestStore([
        {
          userId: new Types.ObjectId(USER_ID),
          requestedAt: new Date(Date.now() - 25 * HOUR_MS),
          status: 'failed',
          mayHaveBeenDelivered: true,
        },
        {
          userId: new Types.ObjectId(USER_ID),
          requestedAt: new Date(Date.now() - 26 * HOUR_MS),
          status: 'sent',
        },
      ]);
      const { service, sendEmail } = makeExportService({ requestModel: store });

      await expect(
        service.requestDataExport(USER_ID, 'en'),
      ).resolves.toMatchObject({ status: 'sent' });
      expect(sendEmail).toHaveBeenCalledTimes(1);
    });

    it("given another member's export that may have been delivered > then this member's request goes ahead", async () => {
      const store = exportRequestStore([
        {
          userId: new Types.ObjectId(),
          requestedAt: new Date(Date.now() - HOUR_MS),
          status: 'failed',
          mayHaveBeenDelivered: true,
        },
      ]);
      const { service } = makeExportService({ requestModel: store });

      await expect(
        service.requestDataExport(USER_ID, 'en'),
      ).resolves.toMatchObject({ status: 'sent' });
    });
  });

  it('requestDataExport > given profile without email > fails clearly', async () => {
    const { service } = makeExportService({ bundleEmail: null });

    await expect(
      service.requestDataExport(USER_ID, 'en'),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('buildZipArchive > creates the exact export files with readable content', async () => {
    const { service } = makeExportService();
    const bundle = minimalBundle();
    const zip = await (
      service as never as {
        buildZipArchive: (
          bundle: PdpaDataBundle,
          locale: 'en' | 'th',
        ) => Promise<Buffer>;
      }
    ).buildZipArchive(bundle, 'en');
    const entries = await readZipEntries(zip);

    expect([...entries.keys()]).toEqual(['data.json', 'summary.html']);
    expect(entries.get('data.json')?.toString('utf8')).toBe(
      JSON.stringify(bundle, null, 2),
    );
    expect(entries.get('summary.html')?.toString('utf8')).toBe(
      '<!DOCTYPE html><html><head><meta charset="utf-8"><title>GoGoCash data export summary</title></head>' +
        '<body><h1>GoGoCash data export summary</h1><ul>' +
        [
          'myCashbacks',
          'withdrawMethods',
          'withdrawals',
          'favoriteOffers',
          'missionOrders',
          'points',
          'socialRewards',
          'deeplinks',
          'affiliateMintReservations',
          'manualOfferActivations',
          'goGoPassMembership',
          'goGoPassEnrollment',
          'termsAcceptances',
          'termsDecisions',
          'spendWallets',
          'spendCategories',
          'spendTxs',
          'supportThreads',
          'supportMessages',
          'commerceOrders',
          'playIntegrityChallenges',
          'playIntegrityVerdicts',
          'savedItems',
          'dailyCheckins',
          'campaignUpdates',
          'campaignUpdatesReadState',
          'trackingTaps',
          'goGoPassBilling',
          'signIns',
        ]
          .map((key) => `<li>${key}: 0</li>`)
          .join('') +
        '</ul><p>Full records are in data.json.</p></body></html>',
    );
  });
});
