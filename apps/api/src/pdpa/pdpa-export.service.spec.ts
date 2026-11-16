import { Types } from 'mongoose';
import {
  ArgumentsHost,
  BadRequestException,
  HttpException,
  Logger,
} from '@nestjs/common';
import { fromBuffer } from 'yauzl';
import type { Entry } from 'yauzl';
import { MongoPdpaExportAdapter } from './pdpa-export.mongo.adapter';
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

/**
 * P-M1 (#5862): the `data-export-claim` collection held in memory. Its
 * `updateOne` with `upsert` answers as MongoDB does for a filter on `_id`
 * plus a range: a document that matches is updated, a missing one is
 * inserted, and one that exists but does not match refuses the insert with
 * a duplicate key error (E11000), because `_id` is unique. Each call runs
 * with no await inside, so two requests can never both see it missing.
 * `pdpa-export-claim.mongo.spec.ts` checks the same answers on a real server.
 */
function exportClaimStore(seed: Array<Record<string, unknown>> = []) {
  const rows = new Map<string, Record<string, unknown>>(
    seed.map((row) => [String(row._id), { ...row }]),
  );
  return {
    rows,
    updateOne: jest.fn(
      async (
        filter: Record<string, unknown>,
        update: { $set: Record<string, unknown> },
        options?: { upsert?: boolean },
      ) => {
        const key = String(filter._id);
        const existing = rows.get(key);
        if (existing && mongoFilterMatches(existing, filter)) {
          Object.assign(existing, update.$set);
          return { matchedCount: 1, modifiedCount: 1, upsertedCount: 0 };
        }
        if (!options?.upsert) {
          return { matchedCount: 0, modifiedCount: 0, upsertedCount: 0 };
        }
        if (existing) {
          throw Object.assign(new Error('E11000 duplicate key error'), {
            code: 11000,
          });
        }
        rows.set(key, { _id: filter._id, ...update.$set });
        return { matchedCount: 0, modifiedCount: 0, upsertedCount: 1 };
      },
    ),
    deleteOne: jest.fn(async (filter: Record<string, unknown>) => {
      const key = String(filter._id);
      const existing = rows.get(key);
      if (existing && mongoFilterMatches(existing, filter)) {
        rows.delete(key);
        return { deletedCount: 1 };
      }
      return { deletedCount: 0 };
    }),
  };
}

function makeExportService(
  opts: {
    recentRequest?: { _id: Types.ObjectId } | null;
    zipBytes?: number;
    bundleEmail?: string | null;
    /** An in-memory request collection, in place of the stubbed one. */
    requestModel?: ReturnType<typeof exportRequestStore>;
    /** P-M1: the in-memory claim collection; a fresh empty one by default. */
    claimModel?: ReturnType<typeof exportClaimStore>;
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
  const claimModel = opts.claimModel ?? exportClaimStore();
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
    new MongoPdpaExportAdapter(requestModel as never, claimModel as never),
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
    claimModel,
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

  /**
   * P-M1 (#5862): the 24-hour check used to read the request rows, and the
   * row was written only after the gather, the zip (up to 25 MB in memory)
   * and the email. Requests sent together all passed the check. Now each
   * request first claims the member's one export slot (`data-export-claim`,
   * keyed by the member id), and gives it back when it ends, however it
   * ends. A slot left by a request that never finished frees itself after 15
   * minutes.
   */
  describe('requestDataExport > requests sent together (P-M1, #5862)', () => {
    const MINUTE_MS = 60 * 1000;
    const ALREADY_REQUESTED =
      'You already requested a data export in the last 24 hours. Please try again tomorrow.';
    /**
     * R1-L2 (#5862 review round 1): a request that finds another export of
     * the member's still running, or a slot left by a crash, is not told to
     * wait a day: that export may still fail on our side.
     */
    const STILL_PREPARING =
      'A data export is already being prepared. Check your email, or try again in a few minutes.';
    const refusalOf = (promise: Promise<unknown>) =>
      promise.then(
        () => undefined,
        (error: unknown) => error,
      );
    const answerOf = (error: unknown) => ({
      status: (error as HttpException).getStatus(),
      body: (error as HttpException).getResponse(),
    });
    /** Every request is let in up to its own await, then the next macrotask. */
    const nextMacrotask = () =>
      new Promise<void>((resolve) => setImmediate(resolve));

    it('given ten requests from one member at once > then exactly one gathers, zips and emails, the other nine are told it is being prepared, and a request later that day gets the 24-hour refusal', async () => {
      const store = exportRequestStore();
      const claims = exportClaimStore();
      const { service, gatherForUser, sendEmail } = makeExportService({
        requestModel: store,
        claimModel: claims,
      });
      const zip = jest.spyOn(service, 'buildZipArchive');
      // The gather waits until every request has started, so none of them
      // can finish (and write its row) before the others are checked.
      let openGather!: () => void;
      const gatherGate = new Promise<void>((resolve) => {
        openGather = resolve;
      });
      gatherForUser.mockImplementation(async () => {
        await gatherGate;
        return minimalBundle();
      });

      const all = Promise.allSettled(
        Array.from({ length: 10 }, () =>
          service.requestDataExport(USER_ID, 'en'),
        ),
      );
      await nextMacrotask();
      openGather();
      const results = await all;

      const sent = results.filter((r) => r.status === 'fulfilled');
      const refused = results.filter(
        (r): r is PromiseRejectedResult => r.status === 'rejected',
      );
      expect(sent).toHaveLength(1);
      expect(refused).toHaveLength(9);
      for (const { reason } of refused) {
        expect(answerOf(reason)).toEqual({
          status: 429,
          body: STILL_PREPARING,
        });
      }
      expect(gatherForUser).toHaveBeenCalledTimes(1);
      expect(zip).toHaveBeenCalledTimes(1);
      expect(sendEmail).toHaveBeenCalledTimes(1);
      expect(store.rows).toEqual([expect.objectContaining({ status: 'sent' })]);
      // The slot is given back once the export is recorded.
      expect(claims.rows.size).toBe(0);

      const later = await refusalOf(service.requestDataExport(USER_ID, 'en'));
      expect(answerOf(later)).toEqual({
        status: 429,
        body: ALREADY_REQUESTED,
      });
      expect(gatherForUser).toHaveBeenCalledTimes(1);
      expect(sendEmail).toHaveBeenCalledTimes(1);
    });

    it('given requests from two members at once > then both exports go ahead', async () => {
      const OTHER_ID = '507f1f77bcf86cd799439022';
      const claims = exportClaimStore();
      const { service, sendEmail } = makeExportService({
        requestModel: exportRequestStore(),
        claimModel: claims,
      });

      const results = await Promise.allSettled([
        service.requestDataExport(USER_ID, 'en'),
        service.requestDataExport(OTHER_ID, 'en'),
      ]);

      expect(results.map((r) => r.status)).toEqual(['fulfilled', 'fulfilled']);
      expect(sendEmail).toHaveBeenCalledTimes(2);
    });

    it.each([
      [
        'the gather fails',
        (m: ReturnType<typeof makeExportService>) =>
          m.gatherForUser.mockRejectedValueOnce(new Error('read broke')),
      ],
      [
        'the zip fails',
        (m: ReturnType<typeof makeExportService>) =>
          jest
            .spyOn(m.service, 'buildZipArchive')
            .mockRejectedValueOnce(new Error('zip broke')),
      ],
      [
        'the profile has no email',
        (m: ReturnType<typeof makeExportService>) =>
          m.gatherForUser.mockResolvedValueOnce({
            ...minimalBundle(),
            profile: { email: '' },
          }),
      ],
    ])(
      'given %s > then the slot is given back and the member can ask again at once',
      async (_label, breakIt) => {
        const store = exportRequestStore();
        const claims = exportClaimStore();
        const made = makeExportService({
          requestModel: store,
          claimModel: claims,
        });
        breakIt(made);

        await expect(
          made.service.requestDataExport(USER_ID, 'en'),
        ).rejects.toBeInstanceOf(Error);
        expect(claims.rows.size).toBe(0);
        expect(made.sendEmail).not.toHaveBeenCalled();

        await expect(
          made.service.requestDataExport(USER_ID, 'en'),
        ).resolves.toMatchObject({ status: 'sent' });
        expect(made.gatherForUser).toHaveBeenCalledTimes(2);
        expect(made.sendEmail).toHaveBeenCalledTimes(1);
      },
    );

    it('given an export sent earlier today > then the refusal gives the slot back too', async () => {
      const store = exportRequestStore([
        {
          userId: new Types.ObjectId(USER_ID),
          requestedAt: new Date(Date.now() - 60 * MINUTE_MS),
          delivery: 'attachment',
          status: 'sent',
        },
      ]);
      const claims = exportClaimStore();
      const { service, gatherForUser } = makeExportService({
        requestModel: store,
        claimModel: claims,
      });

      const error = await refusalOf(service.requestDataExport(USER_ID, 'en'));

      expect(answerOf(error)).toEqual({
        status: 429,
        body: ALREADY_REQUESTED,
      });
      expect(gatherForUser).not.toHaveBeenCalled();
      expect(claims.rows.size).toBe(0);
    });

    it("given another request's slot taken a minute ago > then this request is told the export is being prepared, gathers nothing and leaves that slot alone", async () => {
      const claims = exportClaimStore([
        {
          _id: new Types.ObjectId(USER_ID),
          claimedAt: new Date(Date.now() - MINUTE_MS),
          token: 'in-flight',
        },
      ]);
      const { service, gatherForUser, sendEmail } = makeExportService({
        requestModel: exportRequestStore(),
        claimModel: claims,
      });

      const error = await refusalOf(service.requestDataExport(USER_ID, 'en'));

      expect(answerOf(error)).toEqual({
        status: 429,
        body: STILL_PREPARING,
      });
      expect(gatherForUser).not.toHaveBeenCalled();
      expect(sendEmail).not.toHaveBeenCalled();
      expect(claims.rows.get(USER_ID)).toMatchObject({ token: 'in-flight' });
    });

    it('given a slot left 16 minutes ago by a request that never finished > then a new request takes it over and goes ahead', async () => {
      const claims = exportClaimStore([
        {
          _id: new Types.ObjectId(USER_ID),
          claimedAt: new Date(Date.now() - 16 * MINUTE_MS),
          token: 'crashed',
        },
      ]);
      const { service, sendEmail } = makeExportService({
        requestModel: exportRequestStore(),
        claimModel: claims,
      });

      await expect(
        service.requestDataExport(USER_ID, 'en'),
      ).resolves.toMatchObject({ status: 'sent' });
      expect(sendEmail).toHaveBeenCalledTimes(1);
      expect(claims.rows.size).toBe(0);
    });

    it('given a slot left 14 minutes ago > then it still holds, with the being-prepared words', async () => {
      const claims = exportClaimStore([
        {
          _id: new Types.ObjectId(USER_ID),
          claimedAt: new Date(Date.now() - 14 * MINUTE_MS),
          token: 'slow',
        },
      ]);
      const { service, gatherForUser } = makeExportService({
        requestModel: exportRequestStore(),
        claimModel: claims,
      });

      const error = await refusalOf(service.requestDataExport(USER_ID, 'en'));

      expect(answerOf(error)).toEqual({
        status: 429,
        body: STILL_PREPARING,
      });
      expect(gatherForUser).not.toHaveBeenCalled();
    });

    it('given the being-prepared refusal > then the global error filter hands the member the words on a 429, with no code (the app shows its own line)', async () => {
      const claims = exportClaimStore([
        {
          _id: new Types.ObjectId(USER_ID),
          claimedAt: new Date(Date.now() - MINUTE_MS),
          token: 'in-flight',
        },
      ]);
      const { service } = makeExportService({
        requestModel: exportRequestStore(),
        claimModel: claims,
      });
      const json = jest.fn();
      const status = jest.fn().mockReturnValue({ json });
      const errorLog = jest
        .spyOn(Logger.prototype, 'error')
        .mockImplementation(() => undefined);
      try {
        new SanitisedExceptionFilter().catch(
          await refusalOf(service.requestDataExport(USER_ID, 'en')),
          {
            switchToHttp: () => ({
              getResponse: () => ({ status }),
              getRequest: () => ({ method: 'POST', url: '/pdpa/data-export' }),
            }),
          } as unknown as ArgumentsHost,
        );
      } finally {
        errorLog.mockRestore();
      }

      expect(status).toHaveBeenCalledWith(429);
      const answer = json.mock.calls[0][0] as Record<string, unknown>;
      expect(answer).toMatchObject({
        statusCode: 429,
        message: STILL_PREPARING,
      });
      expect(answer).not.toHaveProperty('code');
    });

    it('given its slot was taken over while it ran > then finishing does not give back the newer request’s slot', async () => {
      const claims = exportClaimStore();
      const made = makeExportService({
        requestModel: exportRequestStore(),
        claimModel: claims,
      });
      made.gatherForUser.mockImplementationOnce(async () => {
        claims.rows.set(USER_ID, {
          _id: new Types.ObjectId(USER_ID),
          claimedAt: new Date(),
          token: 'newer',
        });
        return minimalBundle();
      });

      await expect(
        made.service.requestDataExport(USER_ID, 'en'),
      ).resolves.toMatchObject({ status: 'sent' });
      expect(claims.rows.get(USER_ID)).toMatchObject({ token: 'newer' });
    });

    it('given the slot cannot be given back > then the sent export is still answered as sent, and the log names no member', async () => {
      const claims = exportClaimStore();
      claims.deleteOne.mockRejectedValueOnce(
        Object.assign(new Error(`timed out for ${USER_ID}`), {
          name: 'MongoNetworkTimeoutError',
        }),
      );
      const warn = jest
        .spyOn(Logger.prototype, 'warn')
        .mockImplementation(() => undefined);
      try {
        const { service } = makeExportService({
          requestModel: exportRequestStore(),
          claimModel: claims,
        });

        await expect(
          service.requestDataExport(USER_ID, 'en'),
        ).resolves.toMatchObject({ status: 'sent' });
        expect(warn).toHaveBeenCalledTimes(1);
        expect(JSON.stringify(warn.mock.calls)).toContain(
          'MongoNetworkTimeoutError',
        );
        expect(JSON.stringify(warn.mock.calls)).not.toContain(USER_ID);
      } finally {
        warn.mockRestore();
      }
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
