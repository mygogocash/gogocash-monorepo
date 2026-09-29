import 'reflect-metadata';
import {
  ConflictException,
  INestApplication,
  ValidationPipe,
} from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { Types } from 'mongoose';
import request from 'supertest';

import { AuthAdminGuard } from 'src/admin/jwt-auth-admin.guard';
import { RolesGuard } from 'src/admin/roles.guard';
import { GLOBAL_VALIDATION_PIPE_OPTIONS } from 'src/common/validation-pipe.options';
import {
  FakeCollection,
  FakeSession,
  fakeModel,
} from 'src/daily-checkin/testing/fake-mongo';

import { SPONSOR_PROMPTPAY_REF_MAX_LENGTH } from './dto/sponsor-mark-slot-paid.dto';
import { SponsorAdminController } from './sponsor.admin.controller';
import { SponsorService } from './sponsor.service';

type Doc = Record<string, unknown>;

/**
 * POST /admin/sponsors/campaigns/:id/mark-slot-paid moves money state: the
 * campaign becomes `paid` and its slot invoice records the payment. These
 * specs pin the body validation (a non-string reference used to reach
 * `.trim()` and answer 500), and that the two writes are all-or-nothing and
 * cannot be doubled by concurrent or repeated presses.
 *
 * The service runs against the spec-only in-memory Mongo double, which
 * emulates sessions: writes roll back on abort, and a second session writing a
 * document another session holds gets a transient WriteConflict that
 * `withTransaction` retries, as the driver does.
 */
function buildStore(opts?: {
  campaignStatus?: string;
  invoiceStatus?: string | null;
}) {
  const campaigns = new FakeCollection('sponsor_campaigns');
  const invoices = new FakeCollection('sponsor_invoices');
  const campaign = campaigns.insert({
    status: opts?.campaignStatus ?? 'pending_payment',
    slot_exception_unpaid_live: false,
  });
  const invoiceStatus =
    opts?.invoiceStatus === undefined ? 'draft' : opts.invoiceStatus;
  if (invoiceStatus !== null) {
    invoices.insert({
      campaign_id: campaign._id,
      kind: 'slot',
      status: invoiceStatus,
    });
  }

  const sessions: FakeSession[] = [];
  const campaignBase = fakeModel(campaigns);
  const invoiceBase = fakeModel(invoices);
  const setOnly = (update: Doc): Doc => {
    const operators = Object.keys(update);
    if (operators.some((op) => op !== '$set')) {
      throw new Error(`unsupported update ${operators.join(',')}`);
    }
    return (update.$set as Doc) ?? {};
  };

  const campaignModel = {
    findById: campaignBase.findById,
    findOneAndUpdate: jest.fn(
      (filter: Doc, update: Doc, options?: { session?: FakeSession }) => ({
        exec: async () => {
          await Promise.resolve();
          const result = campaigns.update(
            filter,
            setOnly(update),
            options?.session,
          );
          if (!result.modifiedCount) return null;
          const [doc] = campaigns.visible(
            { _id: filter._id },
            options?.session,
          );
          return doc ? { ...doc } : null;
        },
      }),
    ),
  };
  const invoiceModel = {
    findOne: invoiceBase.findOne,
    updateOne: jest.fn(
      (filter: Doc, update: Doc, options?: { session?: FakeSession }) => ({
        exec: async () => {
          await Promise.resolve();
          return invoices.update(filter, setOnly(update), options?.session);
        },
      }),
    ),
  };
  const connection = {
    startSession: jest.fn(async () => {
      const session = new FakeSession();
      sessions.push(session);
      return session;
    }),
  };

  const service = new SponsorService(
    {} as never,
    campaignModel as never,
    {} as never,
    {} as never,
    {} as never,
    invoiceModel as never,
    connection as never,
  );

  return {
    campaignId: String(campaign._id),
    campaigns,
    connection,
    invoiceModel,
    invoices,
    service,
  };
}

describe('SponsorService.markSlotPaid (transactional)', () => {
  it('moves the campaign to paid and marks the slot invoice paid with the trimmed ref', async () => {
    const store = buildStore();

    const result = await store.service.markSlotPaid(store.campaignId, {
      promptpay_ref: '  PP-123  ',
    });

    expect(result.status).toBe('paid');
    expect(store.campaigns.committed()[0].status).toBe('paid');
    expect(store.invoices.committed()[0]).toMatchObject({
      status: 'paid',
      promptpay_ref: 'PP-123',
    });
  });

  it('does not write an empty or whitespace-only ref', async () => {
    const store = buildStore();

    await store.service.markSlotPaid(store.campaignId, {
      promptpay_ref: '   ',
    });

    const invoice = store.invoices.committed()[0];
    expect(invoice.status).toBe('paid');
    expect(invoice).not.toHaveProperty('promptpay_ref');
  });

  it('marks the campaign paid when there is no slot invoice yet', async () => {
    const store = buildStore({ invoiceStatus: null });

    const result = await store.service.markSlotPaid(store.campaignId);

    expect(result.status).toBe('paid');
    expect(store.invoiceModel.updateOne).not.toHaveBeenCalled();
  });

  it('leaves an already-paid or void slot invoice untouched', async () => {
    for (const invoiceStatus of ['paid', 'void', 'pending_signoff']) {
      const store = buildStore({ invoiceStatus });
      await store.service.markSlotPaid(store.campaignId, {
        promptpay_ref: 'PP-1',
      });
      expect(store.campaigns.committed()[0].status).toBe('paid');
      expect(store.invoices.committed()[0].status).toBe(invoiceStatus);
      expect(store.invoiceModel.updateOne).not.toHaveBeenCalled();
    }
  });

  it('refuses a campaign that is not pending_payment with 409 and writes nothing', async () => {
    const store = buildStore({ campaignStatus: 'draft' });

    await expect(
      store.service.markSlotPaid(store.campaignId),
    ).rejects.toMatchObject({
      response: expect.objectContaining({
        code: 'INVALID_CAMPAIGN_TRANSITION',
      }),
    });
    expect(store.connection.startSession).not.toHaveBeenCalled();
    expect(store.invoices.committed()[0].status).toBe('draft');
  });

  it('rolls the campaign back when the invoice write fails (all-or-nothing)', async () => {
    const store = buildStore();
    store.invoiceModel.updateOne.mockImplementationOnce(() => ({
      exec: () => Promise.reject(new Error('invoice write failed')),
    }));

    await expect(
      store.service.markSlotPaid(store.campaignId, { promptpay_ref: 'PP-1' }),
    ).rejects.toThrow('invoice write failed');

    expect(store.campaigns.committed()[0].status).toBe('pending_payment');
    expect(store.invoices.committed()[0].status).toBe('draft');
  });

  it('rolls the campaign back when the invoice changed under it (409)', async () => {
    const store = buildStore();
    store.invoiceModel.updateOne.mockImplementationOnce(() => ({
      exec: async () => ({ matchedCount: 0, modifiedCount: 0 }),
    }));

    await expect(
      store.service.markSlotPaid(store.campaignId),
    ).rejects.toMatchObject({
      response: expect.objectContaining({
        code: 'SLOT_INVOICE_STATUS_CHANGED',
      }),
    });
    expect(store.campaigns.committed()[0].status).toBe('pending_payment');
  });

  it('a repeated press after success answers 409 and does not write the invoice again', async () => {
    const store = buildStore();
    await store.service.markSlotPaid(store.campaignId, {
      promptpay_ref: 'PP-first',
    });

    await expect(
      store.service.markSlotPaid(store.campaignId, {
        promptpay_ref: 'PP-second',
      }),
    ).rejects.toBeInstanceOf(ConflictException);

    expect(store.invoiceModel.updateOne).toHaveBeenCalledTimes(1);
    expect(store.invoices.committed()[0].promptpay_ref).toBe('PP-first');
  });

  it('two concurrent presses: exactly one succeeds and the invoice is written once', async () => {
    const store = buildStore();

    const results = await Promise.allSettled([
      store.service.markSlotPaid(store.campaignId, { promptpay_ref: 'PP-A' }),
      store.service.markSlotPaid(store.campaignId, { promptpay_ref: 'PP-B' }),
    ]);

    const fulfilled = results.filter((r) => r.status === 'fulfilled');
    const rejected = results.filter(
      (r): r is PromiseRejectedResult => r.status === 'rejected',
    );
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect(rejected[0].reason).toBeInstanceOf(ConflictException);
    expect(
      (rejected[0].reason as ConflictException).getResponse(),
    ).toMatchObject({ code: 'CAMPAIGN_STATUS_CHANGED' });

    const invoice = store.invoices.committed()[0];
    expect(invoice.status).toBe('paid');
    expect(['PP-A', 'PP-B']).toContain(invoice.promptpay_ref);
    const invoiceWrites = store.invoiceModel.updateOne.mock.results.length;
    expect(invoiceWrites).toBe(1);
    expect(store.campaigns.committed()[0].status).toBe('paid');
  });

  it('ends every session it opens, success or failure', async () => {
    const ok = buildStore();
    await ok.service.markSlotPaid(ok.campaignId);
    const failing = buildStore();
    failing.invoiceModel.updateOne.mockImplementationOnce(() => ({
      exec: () => Promise.reject(new Error('boom')),
    }));
    await expect(
      failing.service.markSlotPaid(failing.campaignId),
    ).rejects.toThrow('boom');

    for (const store of [ok, failing]) {
      const session = (await store.connection.startSession.mock.results[0]
        .value) as FakeSession;
      expect(session.inTransaction()).toBe(false);
    }
  });
});

describe('POST /admin/sponsors/campaigns/:id/mark-slot-paid (body validation)', () => {
  let app: INestApplication;
  const markSlotPaid = jest.fn(async () => ({ status: 'paid' }));
  const id = new Types.ObjectId().toHexString();
  const url = `/admin/sponsors/campaigns/${id}/mark-slot-paid`;

  beforeAll(async () => {
    const pass = { canActivate: () => true };
    const moduleRef = await Test.createTestingModule({
      controllers: [SponsorAdminController],
      providers: [{ provide: SponsorService, useValue: { markSlotPaid } }],
    })
      .overrideGuard(AuthAdminGuard)
      .useValue(pass)
      .overrideGuard(RolesGuard)
      .useValue(pass)
      .compile();
    app = moduleRef.createNestApplication();
    app.useGlobalPipes(new ValidationPipe(GLOBAL_VALIDATION_PIPE_OPTIONS));
    await app.init();
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(() => markSlotPaid.mockClear());

  it.each([
    ['a number', { promptpay_ref: 12345 }],
    ['an object', { promptpay_ref: { $ne: null } }],
    ['an array', { promptpay_ref: ['a'] }],
    [
      'an over-long string',
      { promptpay_ref: 'x'.repeat(SPONSOR_PROMPTPAY_REF_MAX_LENGTH + 1) },
    ],
    ['an unknown field', { promptpay_ref: 'PP-1', amount: 100 }],
  ])('400s %s without calling the service', async (_label, body) => {
    const res = await request(app.getHttpServer()).post(url).send(body);
    expect(res.status).toBe(400);
    expect(markSlotPaid).not.toHaveBeenCalled();
  });

  it('accepts an empty body', async () => {
    const res = await request(app.getHttpServer()).post(url).send({});
    expect(res.status).toBe(201);
    expect(markSlotPaid).toHaveBeenCalledWith(id, {});
  });

  it('passes a trimmed ref to the service', async () => {
    const res = await request(app.getHttpServer())
      .post(url)
      .send({
        promptpay_ref: `  ${'9'.repeat(SPONSOR_PROMPTPAY_REF_MAX_LENGTH)}  `,
      });
    expect(res.status).toBe(201);
    expect(markSlotPaid).toHaveBeenCalledWith(
      id,
      expect.objectContaining({
        promptpay_ref: '9'.repeat(SPONSOR_PROMPTPAY_REF_MAX_LENGTH),
      }),
    );
  });
});
