import 'reflect-metadata';

import { CanActivate, INestApplication, Logger } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';

import { AuthAdminGuard } from 'src/admin/jwt-auth-admin.guard';
import { RolesGuard } from 'src/admin/roles.guard';
import { AffiliateProviderRegistry } from 'src/affiliate/affiliate-provider.registry';
import { RateLimitGuard } from 'src/auth/rate-limit.guard';
import { SanitisedExceptionFilter } from 'src/common/sanitised-exception.filter';
import { OfferPendingReviewAlertService } from 'src/ops-alert/offer-pending-review-alert.service';
import { JobService } from 'src/withdraw/cronjob/job.service';
import { WithdrawService } from 'src/withdraw/withdraw.service';

import { TasksController } from './tasks.controller';
import { MongoTasksAdapter } from './tasks.mongo.adapter';
import { TasksService } from './tasks.service';

const WORDS =
  'Involve reconciliation is switched off on this server (INVOLVE_RECONCILIATION_ENABLED=false).';
const KEY = 'tasks-http-spec-break-glass-key';
const ROUTE = '/tasks/update-status-conversions-is-pending/';

/**
 * #5211 (founder, 4 Nov 2026: "Yes, gate it"), round 1 review Low 1: the
 * pending-status break-glass over HTTP. The real controller and the real
 * service method, run against fakes for the three things it reads and writes,
 * behind the global SanitisedExceptionFilter. The guards (admin sign-in, Super
 * Admin, rate limit) are passed through, so what is tested is what comes
 * after them: the break-glass key, then the switch.
 */
describe('GET /tasks/update-status-conversions-is-pending/:id over HTTP, with the partner re-read switch (#5211)', () => {
  let app: INestApplication;
  const pass: CanActivate = { canActivate: () => true };
  const before = {
    key: process.env.FIREBASE_API_KEY,
    switch: process.env.INVOLVE_RECONCILIATION_ENABLED,
  };
  const lean = jest.fn();
  const conversionModel = { find: jest.fn(() => ({ lean })) };
  const fakes = {
    conversionModel,
    // #6401 Part 10b: the method reads the pending rows through the tasks
    // port, here the MongoDB adapter over the same stand-in model.
    store: new MongoTasksAdapter(
      conversionModel as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
    ),
    involveService: { getConversionAll: jest.fn() },
    conversionIngestService: { upsertFromAuthoritativePull: jest.fn() },
  };
  // The real service method, bound to the fakes.
  const tasksService = {
    updateStatusConversionIsPending: () =>
      TasksService.prototype.updateStatusConversionIsPending.call(fakes),
  };
  let nestError: jest.SpyInstance;
  let consoleError: jest.SpyInstance;

  beforeAll(async () => {
    process.env.FIREBASE_API_KEY = KEY;
    const moduleRef = await Test.createTestingModule({
      controllers: [TasksController],
      providers: [
        { provide: TasksService, useValue: tasksService },
        { provide: AffiliateProviderRegistry, useValue: {} },
        { provide: JobService, useValue: {} },
        { provide: WithdrawService, useValue: {} },
        { provide: OfferPendingReviewAlertService, useValue: {} },
      ],
    })
      .overrideGuard(AuthAdminGuard)
      .useValue(pass)
      .overrideGuard(RolesGuard)
      .useValue(pass)
      .overrideGuard(RateLimitGuard)
      .useValue(pass)
      .compile();
    app = moduleRef.createNestApplication({ logger: false });
    app.useGlobalFilters(new SanitisedExceptionFilter());
    await app.init();
  });

  afterAll(async () => {
    await app?.close();
    if (before.key === undefined) delete process.env.FIREBASE_API_KEY;
    else process.env.FIREBASE_API_KEY = before.key;
    if (before.switch === undefined)
      delete process.env.INVOLVE_RECONCILIATION_ENABLED;
    else process.env.INVOLVE_RECONCILIATION_ENABLED = before.switch;
  });

  beforeEach(() => {
    jest.clearAllMocks();
    delete process.env.INVOLVE_RECONCILIATION_ENABLED;
    lean.mockResolvedValue([]);
    fakes.involveService.getConversionAll.mockResolvedValue({
      data: { data: [], nextPage: false },
    });
    nestError = jest
      .spyOn(Logger.prototype, 'error')
      .mockImplementation(() => undefined);
    consoleError = jest
      .spyOn(console, 'error')
      .mockImplementation(() => undefined);
  });

  afterEach(() => {
    nestError.mockRestore();
    consoleError.mockRestore();
  });

  const get = (key: string) => request(app.getHttpServer()).get(ROUTE + key);

  const nothingReadAskedOrWritten = () => {
    expect(fakes.conversionModel.find).not.toHaveBeenCalled();
    expect(fakes.involveService.getConversionAll).not.toHaveBeenCalled();
    expect(
      fakes.conversionIngestService.upsertFromAuthoritativePull,
    ).not.toHaveBeenCalled();
  };

  it('switched off, with the right key > then 403 in the month Apply words reaches the wire through the filter, and nothing is read, asked or written', async () => {
    process.env.INVOLVE_RECONCILIATION_ENABLED = 'false';

    const res = await get(KEY);

    expect(res.status).toBe(403);
    expect(res.body).toEqual({
      statusCode: 403,
      message: WORDS,
      timestamp: expect.any(String),
      path: ROUTE + KEY,
    });
    nothingReadAskedOrWritten();
  });

  it('switched off, with a wrong key > then still 200 { message: "error" }, so a wrong key learns nothing about the switch', async () => {
    process.env.INVOLVE_RECONCILIATION_ENABLED = 'false';

    const res = await get('wrong-key');

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ message: 'error' });
    nothingReadAskedOrWritten();
  });

  it('switched on, with a wrong key > then the same 200 { message: "error" }', async () => {
    const res = await get('wrong-key');

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ message: 'error' });
    nothingReadAskedOrWritten();
  });

  it('switched off > then the refusal is not logged as a failed update, by the console or the Nest logger', async () => {
    process.env.INVOLVE_RECONCILIATION_ENABLED = 'false';

    await get(KEY);

    expect(consoleError).not.toHaveBeenCalled();
    const lines = nestError.mock.calls.map((call) => String(call[0]));
    expect(
      lines.filter((line) => line.includes('Error updating conversion status')),
    ).toEqual([]);
  });

  it.each([undefined, 'true', 'False', ' false'])(
    'set to %p, with the right key > then the break-glass runs: it reads the stored Pending rows and asks Involve',
    async (value) => {
      if (value !== undefined)
        process.env.INVOLVE_RECONCILIATION_ENABLED = value;

      const res = await get(KEY);

      expect(res.status).toBe(200);
      expect(fakes.conversionModel.find).toHaveBeenCalledTimes(1);
      expect(fakes.involveService.getConversionAll).toHaveBeenCalledTimes(1);
    },
  );

  it('flipped between requests > then each request reads it afresh: off, on, off', async () => {
    process.env.INVOLVE_RECONCILIATION_ENABLED = 'false';
    expect((await get(KEY)).status).toBe(403);
    delete process.env.INVOLVE_RECONCILIATION_ENABLED;
    expect((await get(KEY)).status).toBe(200);
    process.env.INVOLVE_RECONCILIATION_ENABLED = 'false';
    expect((await get(KEY)).status).toBe(403);
    expect(fakes.involveService.getConversionAll).toHaveBeenCalledTimes(1);
  });
});
