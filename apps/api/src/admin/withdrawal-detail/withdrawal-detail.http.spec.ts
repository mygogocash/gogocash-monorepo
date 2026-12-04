import 'reflect-metadata';

import { ExecutionContext, Logger, ValidationPipe } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import type { Request } from 'express';
import request from 'supertest';

import {
  ADMIN_AGENT_HEADER,
  ADMIN_V2_WITHDRAWAL_DETAIL_ID_MESSAGE,
  ADMIN_V2_WITHDRAWAL_DETAIL_NOT_FOUND_MESSAGE,
  ADMIN_V2_WITHDRAWAL_DETAIL_PATH,
  ADMIN_V2_WITHDRAWAL_DETAIL_READ_ACTION,
} from '@gogocash/contracts';

import { RateLimitGuard } from 'src/auth/rate-limit.guard';
import { WebMcpBudgetGuard } from 'src/auth/webmcp-budget.guard';
import { SanitisedExceptionFilter } from 'src/common/sanitised-exception.filter';
import { GLOBAL_VALIDATION_PIPE_OPTIONS } from 'src/common/validation-pipe.options';
import { Withdraw } from 'src/withdraw/schemas/withdraw.schema';
import { ADMIN_ACTIVITY_PORT_PROVIDER } from '../activity/admin-activity.mongo.adapter';
import { AdminActivityService } from '../activity/admin-activity.service';
import { AdminActivityEvent } from '../activity/schemas/admin-activity-event.schema';
import { AuthAdminGuard } from '../jwt-auth-admin.guard';
import { RolesGuard } from '../roles.guard';
import {
  ADMIN_GEO_OUT_OF_SCOPE,
  HQ_ACCESS,
  type AdminGeoAccess,
} from '../scope/admin-geo-scope';
import { AdminScopeService } from '../scope/admin-scope.service';
import { WithdrawalDetailController } from './withdrawal-detail.controller';
import { WITHDRAWAL_DETAIL_PORT_PROVIDER } from './withdrawal-detail.mongo.adapter';
import { WithdrawalDetailService } from './withdrawal-detail.service';

/**
 * #5708 S18 slice 2: `GET /admin/withdrawals/:id`, the read behind
 * `get_withdrawal_detail`. The REAL controller, service, RolesGuard,
 * WebMcpBudgetGuard, RateLimitGuard and AdminActivityService. Only the
 * withdraw model, the country-scope service and the sign-in are stood in.
 */
const ID = '66f1c2a9e4b07d3a1c5e8f20';
const USER = '66f1c2a9e4b07d3a1c5e8f21';
const VN_ID = '66f1c2a9e4b07d3a1c5e8f22';
const COMPANION_ID = '66f1c2a9e4b07d3a1c5e8f23';
const NULL_MARKET_ID = '66f1c2a9e4b07d3a1c5e8f24';
const VN_LABEL_ID = '66f1c2a9e4b07d3a1c5e8f26';
const VN_COMPANION_ID = '66f1c2a9e4b07d3a1c5e8f27';
const MISSING_ID = '66f1c2a9e4b07d3a1c5e8f99';
const FORBIDDEN =
  "You don't have permission for this action. Ask an administrator if you need access.";

const SECRETS = [
  '1234567890',
  '9876543210',
  'Somchai Rakdee',
  'somchai@example.com',
  '+66812345678',
  '1103700123456',
  '99/1 Sukhumvit Road',
  'https://cdn.example/slip.png',
  '0xabc123def4567890',
  'secret-token-value',
  'bearer-secret-token',
];

function poison(row: Record<string, unknown>): Record<string, unknown> {
  return {
    account_no: '1234567890',
    account_number: '9876543210',
    account_name: 'Somchai Rakdee',
    bank_name: 'Bangkok Bank',
    phone: '+66812345678',
    email: 'somchai@example.com',
    national_id: '1103700123456',
    promptpay_id: '1103700123456',
    address: '99/1 Sukhumvit Road',
    slip_file: 'https://cdn.example/slip.png',
    slip_url: 'https://cdn.example/slip.png',
    return_evidence_file: 'https://cdn.example/slip.png',
    tx_hash: '0xabc123def4567890',
    idempotency_key: 'secret-token-value',
    token: 'bearer-secret-token',
    rejection_reason: 'name did not match Somchai',
    payout_correction_previous_account_number: '9876543210',
    user_id: {
      _id: USER,
      email: 'somchai@example.com',
      username: 'Somchai Rakdee',
      phone: '+66812345678',
    },
    ...row,
  };
}

const ROWS: Record<string, Record<string, unknown>> = {
  [ID]: poison({
    _id: ID,
    status: 'pending',
    market: 'TH',
    method: 'bank_transfer',
    currency: 'THB',
    amount_total: 1500.759,
    amount_net: 1485.129,
    createdAt: new Date('2026-07-18T16:30:00.000Z'),
    updatedAt: new Date('2026-07-18T17:30:00.000Z'),
    flagged: true,
    rejection_code: 'payout_details_expired',
    withdraw_mode: 'manual',
    payout_correction_fields: ['account_number', '9876543210'],
    payout_correction_expires_at: new Date('2026-08-01T17:00:00.000Z'),
    parent_withdraw_id: null,
  }),
  [VN_ID]: poison({
    _id: VN_ID,
    status: 'pending',
    market: 'VN',
    method: 'bank_transfer',
    currency: 'VND',
    amount_total: 10,
    amount_net: 9,
    createdAt: new Date('2026-07-18T16:30:00.000Z'),
    updatedAt: new Date('2026-07-18T16:30:00.000Z'),
    parent_withdraw_id: null,
  }),
  [COMPANION_ID]: poison({
    _id: COMPANION_ID,
    status: 'pending',
    market: 'TH',
    method: 'bank_transfer',
    currency: 'THB',
    amount_total: 50,
    amount_net: 50,
    createdAt: new Date('2026-07-18T16:30:00.000Z'),
    updatedAt: new Date('2026-07-18T16:30:00.000Z'),
    parent_withdraw_id: ID,
  }),
  [VN_LABEL_ID]: poison({
    _id: VN_LABEL_ID,
    status: 'pending',
    market: 'Vietnam',
    method: 'bank_transfer',
    currency: 'VND',
    amount_total: 10,
    amount_net: 9,
    createdAt: new Date('2026-07-18T16:30:00.000Z'),
    updatedAt: new Date('2026-07-18T16:30:00.000Z'),
    parent_withdraw_id: null,
  }),
  [VN_COMPANION_ID]: poison({
    _id: VN_COMPANION_ID,
    status: 'pending',
    market: 'VN',
    method: 'bank_transfer',
    currency: 'VND',
    amount_total: 5,
    amount_net: 5,
    createdAt: new Date('2026-07-18T16:30:00.000Z'),
    updatedAt: new Date('2026-07-18T16:30:00.000Z'),
    parent_withdraw_id: VN_ID,
  }),
  [NULL_MARKET_ID]: poison({
    _id: NULL_MARKET_ID,
    status: 'approved',
    method: 'bank_transfer',
    currency: 'THB',
    amount_total: 10,
    amount_net: 10,
    createdAt: new Date('2026-07-18T16:30:00.000Z'),
    updatedAt: new Date('2026-07-18T16:30:00.000Z'),
    parent_withdraw_id: null,
  }),
};

const COMPANION = poison({
  _id: '66f1c2a9e4b07d3a1c5e8f25',
  parent_withdraw_id: ID,
  amount_total: 200.999,
  account_number: '9876543210',
});

function header(req: Request, name: string): string | undefined {
  const value = req.headers[name];
  return typeof value === 'string' && value ? value : undefined;
}

const signedIn = {
  canActivate(context: ExecutionContext) {
    const req = context.switchToHttp().getRequest<Request>();
    req.user = {
      sub: header(req, 'x-test-sub') ?? 'admin-1',
      email: 'ops@gogocash.co',
      username: 'Support One',
      role: header(req, 'x-test-role') ?? 'viewer',
    };
    return true;
  },
};

const ACCESS: Record<string, AdminGeoAccess> = {
  hq: HQ_ACCESS,
  th: { scope: { kind: 'country', countryCodes: ['TH'] }, countrySet: ['TH'] },
  vn: { scope: { kind: 'country', countryCodes: ['VN'] }, countrySet: ['VN'] },
  mekong: {
    scope: { kind: 'region', regionIds: ['mekong'] },
    countrySet: ['TH', 'LA'],
  },
  none: { scope: { kind: 'country', countryCodes: [] }, countrySet: [] },
};

function chain(value: unknown) {
  const query = {
    select: () => query,
    lean: () => query,
    exec: async () => value,
  };
  return query;
}

function makeModel() {
  const findOne = jest.fn((filter: Record<string, unknown>) => {
    if ('parent_withdraw_id' in filter) {
      return chain(String(filter.parent_withdraw_id) === ID ? COMPANION : null);
    }
    return chain(ROWS[String(filter._id)] ?? null);
  });
  return { findOne };
}

async function makeApp() {
  const withdrawModel = makeModel();
  const stored: Record<string, unknown>[] = [];
  const activityModel = {
    create: jest.fn(async (doc: Record<string, unknown>) => {
      stored.push(doc);
      return doc;
    }),
  };
  const scope = {
    resolveFromRequest: jest.fn(async (req: Request) => {
      const access = ACCESS[header(req, 'x-test-scope') ?? 'hq'];
      if (!access) throw new Error('unknown test scope');
      return access;
    }),
  };
  const moduleRef = await Test.createTestingModule({
    controllers: [WithdrawalDetailController],
    providers: [
      Reflector,
      RolesGuard,
      WebMcpBudgetGuard,
      RateLimitGuard,
      WithdrawalDetailService,
      // #6402 Part 6: the real adapter, over the stand-in model below.
      WITHDRAWAL_DETAIL_PORT_PROVIDER,
      AdminActivityService,
      ADMIN_ACTIVITY_PORT_PROVIDER,
      { provide: AdminScopeService, useValue: scope },
      {
        provide: getModelToken(AdminActivityEvent.name),
        useValue: activityModel,
      },
      { provide: getModelToken(Withdraw.name), useValue: withdrawModel },
    ],
  })
    .overrideGuard(AuthAdminGuard)
    .useValue(signedIn)
    .compile();
  const app = moduleRef.createNestApplication();
  app.useGlobalPipes(new ValidationPipe(GLOBAL_VALIDATION_PIPE_OPTIONS));
  app.useGlobalFilters(new SanitisedExceptionFilter());
  await app.init();
  return { app, withdrawModel, stored, activityModel, scope };
}

type Harness = Awaited<ReturnType<typeof makeApp>>;

function get(h: Harness, id: string, headers: Record<string, string> = {}) {
  let call = request(h.app.getHttpServer()).get(
    `${ADMIN_V2_WITHDRAWAL_DETAIL_PATH}/${id}`,
  );
  for (const [name, value] of Object.entries(headers)) {
    call = call.set(name, value);
  }
  return call;
}

function noSecrets(body: unknown) {
  const text = JSON.stringify(body);
  for (const secret of SECRETS) {
    expect(text).not.toContain(secret);
  }
}

const AGENT = { [ADMIN_AGENT_HEADER]: 'webmcp' };
const savedEnv = {
  E2E_DISABLE_RATE_LIMIT: process.env.E2E_DISABLE_RATE_LIMIT,
  CF_EDGE_SECRET: process.env.CF_EDGE_SECRET,
};
let logSpies: jest.SpyInstance[] = [];

beforeAll(() => {
  delete process.env.E2E_DISABLE_RATE_LIMIT;
  delete process.env.CF_EDGE_SECRET;
  logSpies = (['error', 'warn', 'log'] as const).map((level) =>
    jest.spyOn(Logger.prototype, level).mockImplementation(() => undefined),
  );
});

afterAll(() => {
  for (const spy of logSpies) spy.mockRestore();
  for (const [key, value] of Object.entries(savedEnv)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

describe('GET /admin/withdrawals/:id (#5708 S18 slice 2)', () => {
  let h: Harness;
  beforeEach(async () => {
    h = await makeApp();
  });
  afterEach(async () => {
    await h?.app.close();
  });

  it('returns one redacted withdrawal: 2-decimal money and Bangkok days, and nothing sensitive', async () => {
    const response = await get(h, ID);

    expect(response.status).toBe(200);
    expect(response.body).toEqual({
      id: ID,
      status: 'pending',
      market: 'TH',
      method: 'bank_transfer',
      currency: 'THB',
      amount_total: 1500.75,
      amount_net: 1485.12,
      fee: 15.63,
      mycashback_amount: 200.99,
      user_id: USER,
      created_at: '2026-07-18T16:30:00.000Z',
      updated_at: '2026-07-18T17:30:00.000Z',
      created_day: '2026-07-18',
      updated_day: '2026-07-19',
      flagged: true,
      rejection_code: 'payout_details_expired',
      withdraw_mode: 'manual',
      payout_correction: {
        fields: ['account_number'],
        expires_day: '2026-08-02',
      },
    });
    noSecrets(response.body);
  });

  it('answers 404 for an unknown id, and does not log it', async () => {
    const response = await get(h, MISSING_ID);

    expect(response.status).toBe(404);
    expect(response.body.message).toBe(
      ADMIN_V2_WITHDRAWAL_DETAIL_NOT_FOUND_MESSAGE,
    );
    expect(h.stored).toHaveLength(0);
    noSecrets(response.body);
  });

  it('answers 400 for an id that is not 24 hex, before anything is read', async () => {
    const response = await get(h, 'not-an-id');

    expect(response.status).toBe(400);
    expect(response.body.message).toBe(ADMIN_V2_WITHDRAWAL_DETAIL_ID_MESSAGE);
    expect(h.withdrawModel.findOne).not.toHaveBeenCalled();
    expect(h.stored).toHaveLength(0);
  });

  it('answers 404 for a companion row, so the half is not a second request', async () => {
    const response = await get(h, COMPANION_ID);

    expect(response.status).toBe(404);
    expect(h.stored).toHaveLength(0);
    noSecrets(response.body);
  });

  describe('country scope', () => {
    it('answers a country admin the missing-id 404 for a withdrawal in another market', async () => {
      const response = await get(h, VN_ID, { 'x-test-scope': 'th' });

      expect(response.status).toBe(404);
      expect(response.body.message).toBe(
        ADMIN_V2_WITHDRAWAL_DETAIL_NOT_FOUND_MESSAGE,
      );
      expect(h.stored).toHaveLength(0);
      noSecrets(response.body);
    });

    it('answers the same 404 for a companion in another market', async () => {
      const response = await get(h, VN_COMPANION_ID, { 'x-test-scope': 'th' });

      expect(response.status).toBe(404);
      expect(response.body.message).toBe(
        ADMIN_V2_WITHDRAWAL_DETAIL_NOT_FOUND_MESSAGE,
      );
      expect(h.stored).toHaveLength(0);
    });

    it('scopes a stored country label by its code, not as Thailand', async () => {
      const th = await get(h, VN_LABEL_ID, { 'x-test-scope': 'th' });
      expect(th.status).toBe(404);
      expect(th.body.message).toBe(
        ADMIN_V2_WITHDRAWAL_DETAIL_NOT_FOUND_MESSAGE,
      );
      expect(h.stored).toHaveLength(0);

      const vn = await get(h, VN_LABEL_ID, { 'x-test-scope': 'vn' });
      expect(vn.status).toBe(200);
    });

    it('lets a region lead read a market in the region, and refuses one outside it', async () => {
      const inside = await get(h, ID, { 'x-test-scope': 'mekong' });
      expect(inside.status).toBe(200);
      expect(inside.body.market).toBe('TH');

      const outside = await get(h, VN_ID, { 'x-test-scope': 'mekong' });
      expect(outside.status).toBe(404);
      expect(outside.body.message).toBe(
        ADMIN_V2_WITHDRAWAL_DETAIL_NOT_FOUND_MESSAGE,
      );
      noSecrets(outside.body);
    });

    it('treats a withdrawal with no market as Thailand', async () => {
      const th = await get(h, NULL_MARKET_ID, { 'x-test-scope': 'th' });
      expect(th.status).toBe(200);
      expect(th.body.market).toBeNull();

      const vn = await get(h, NULL_MARKET_ID, { 'x-test-scope': 'vn' });
      expect(vn.status).toBe(404);
      expect(vn.body.message).toBe(
        ADMIN_V2_WITHDRAWAL_DETAIL_NOT_FOUND_MESSAGE,
      );
      noSecrets(vn.body);
    });

    it('refuses an admin whose countries resolve to none, before anything is read', async () => {
      const response = await get(h, ID, { 'x-test-scope': 'none' });

      expect(response.status).toBe(403);
      expect(response.body.message).toBe(ADMIN_GEO_OUT_OF_SCOPE);
      expect(h.withdrawModel.findOne).not.toHaveBeenCalled();
      expect(h.stored).toHaveLength(0);
    });
  });

  describe('roles', () => {
    it.each([
      'viewer',
      'accountant',
      'support',
      'editor',
      'approver',
      'admin',
      'superadmin',
      'super_admin',
    ])('admits %s', async (role) => {
      expect((await get(h, ID, { 'x-test-role': role })).status).toBe(200);
    });

    it.each(['marketing_ops', 'custom-role-1'])(
      'refuses the custom role %s before the scope, the read or the log',
      async (role) => {
        const response = await get(h, ID, { 'x-test-role': role });

        expect(response.status).toBe(403);
        expect(response.body.message).toBe(FORBIDDEN);
        expect(h.scope.resolveFromRequest).not.toHaveBeenCalled();
        expect(h.withdrawModel.findOne).not.toHaveBeenCalled();
        expect(h.stored).toHaveLength(0);
      },
    );
  });

  describe('the access log', () => {
    it('writes one read entry before the detail, with the market and no secret', async () => {
      const response = await get(h, ID);

      expect(response.status).toBe(200);
      expect(h.stored).toHaveLength(1);
      expect(h.stored[0]).toMatchObject({
        actor_type: 'admin',
        actor_id: 'admin-1',
        action: ADMIN_V2_WITHDRAWAL_DETAIL_READ_ACTION,
        entity_type: 'withdraw',
        entity_id: ID,
        summary: 'Viewed a withdrawal',
        access_kind: 'read',
        metadata: { market: 'TH', subject_ids: [USER] },
      });
      expect(h.stored[0]).not.toHaveProperty('via');
      noSecrets(h.stored[0]);
    });

    it("marks the in-page agent's read via webmcp", async () => {
      const response = await get(h, ID, AGENT);

      expect(response.status).toBe(200);
      expect(h.stored[0]).toMatchObject({ via: 'webmcp' });
    });

    it('sends nothing when the entry cannot be written', async () => {
      h.activityModel.create.mockRejectedValueOnce(new Error('write failed'));

      const response = await get(h, ID);

      expect(response.status).toBe(500);
      noSecrets(response.body);
      expect(response.body).not.toHaveProperty('amount_total');
    });
  });

  describe('limits', () => {
    it("spends the admin's agent budget: the 23rd call in a minute is 429", async () => {
      for (let i = 0; i < 22; i += 1) {
        expect((await get(h, ID, AGENT)).status).toBe(200);
      }
      const refused = await get(h, ID, AGENT);
      expect(refused.status).toBe(429);
      expect(refused.body).toMatchObject({
        code: 'RATE_LIMITED',
        bucket: 'webmcp-admin',
      });
      expect(
        (await get(h, ID, { ...AGENT, 'x-test-sub': 'admin-2' })).status,
      ).toBe(200);
    });

    it('limits every client to 60 reads a minute', async () => {
      for (let i = 0; i < 60; i += 1) {
        expect((await get(h, ID)).status).toBe(200);
      }
      const refused = await get(h, ID);
      expect(refused.status).toBe(429);
      expect(refused.body).toMatchObject({ code: 'RATE_LIMITED' });
    });
  });
});
