import 'reflect-metadata';
import {
  INestApplication,
  UnauthorizedException,
  ValidationPipe,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { Types } from 'mongoose';
import request from 'supertest';

import { AuthAdminGuard } from 'src/admin/jwt-auth-admin.guard';
import { RolesGuard } from 'src/admin/roles.guard';
import { GLOBAL_VALIDATION_PIPE_OPTIONS } from 'src/common/validation-pipe.options';

import { isAdminReadAction } from '../activity/admin-activity-read';
import { AdminActivityService } from '../activity/admin-activity.service';
import { AdminScopeService } from '../scope/admin-scope.service';
import { HQ_ACCESS, type AdminGeoAccess } from '../scope/admin-geo-scope';
import { TransactionsController } from './transactions.controller';
import { TransactionsService } from './transactions.service';

/**
 * #5303 (founder decision, 2 Nov 2026): a Transactions search by a member's
 * whole User ID (`GET /admin/transactions?search=<User ID>`, #4195 BE-31b)
 * is a personal-data read, like opening the member's page. It writes exactly
 * one access-log entry, `transaction.member_searched`: the signed-in admin,
 * the member id as the entity, and the counts and kind of search the member
 * page read keeps. No row, amount, shop or bank name is in it.
 *
 * The search is a User ID by the list's own rule: 24 hex characters once
 * trimmed, case ignored, bare or in the stored form `user_id:<id>`. Any other
 * search, and a list read with no search, writes none. The entry is written
 * after the read: a read that fails writes none, and if the entry cannot be
 * written the search fails.
 *
 * That no other search lists a member's rows, through `user_id` or the
 * `aff_sub1` tag, is proven over stored rows in
 * `transactions.range-flagged.spec.ts` (#5303 review round 1).
 */

const ACTION = 'transaction.member_searched';
const SUMMARY = 'Searched transactions by User ID';
const MEMBER = '665f0c0ffee0000000000003';
const ADMIN_REQ = {
  user: { sub: 'admin-1', email: 'ops@gogocash.co', role: 'viewer' },
};
const TH_ACCESS: AdminGeoAccess = {
  scope: { kind: 'country', countryCodes: ['TH'] },
  countrySet: ['TH'],
};

const ROW = {
  _id: '665f0c0ffee0000000000c07',
  type: 'conversion' as const,
  user_id: MEMBER,
  amount: 64.52,
  currency: 'THB',
  status: 'approved',
  date: '2026-10-29T02:00:00.000Z',
  offer_name: 'Shopee TH',
  flagged: true,
  admin_flag_reason: 'Partner says this order was cancelled',
};
const MEMBER_PAGE = {
  data: [ROW],
  meta: { total: 2, page: 1, limit: 20, totalPages: 1 },
};
const EMPTY_PAGE = {
  data: [],
  meta: { total: 0, page: 1, limit: 20, totalPages: 0 },
};

/** The entry the member page read would keep, for this member and this page. */
const entryFor = (
  memberId: string,
  meta: { total: number; page: number; limit: number },
) => ({
  actor_id: 'admin-1',
  actor_label: 'ops@gogocash.co',
  action: ACTION,
  entity_type: 'user',
  entity_id: memberId,
  summary: SUMMARY,
  metadata: {
    result_count: meta.total,
    page: meta.page,
    limit: meta.limit,
    query_kind: 'objectid',
    query_len: 24,
    subject_ids: [],
  },
});

function controllerWith(page: unknown = MEMBER_PAGE) {
  const service = {
    findAll: jest.fn(async (_query: unknown, _access: unknown) => page),
  };
  const adminActivity = { appendRead: jest.fn(async () => undefined) };
  const adminScope = {
    resolveFromRequest: jest.fn(async () => TH_ACCESS),
  };
  const controller = new TransactionsController(
    service as never,
    adminActivity as never,
    adminScope as never,
  );
  return { controller, service, adminActivity, adminScope };
}

describe('Transactions search by User ID is a personal-data read (#5303)', () => {
  it('registers transaction.member_searched as a read event', () => {
    expect(isAdminReadAction(ACTION)).toBe(true);
  });

  it('a whole User ID search writes exactly one entry: the admin, the member id, and no other personal data', async () => {
    const { controller, adminActivity } = controllerWith();
    const answer = await controller.findAll(
      { search: MEMBER } as never,
      ADMIN_REQ as never,
    );
    expect(answer).toBe(MEMBER_PAGE);
    expect(adminActivity.appendRead).toHaveBeenCalledTimes(1);
    const [entry] = adminActivity.appendRead.mock.calls[0] as unknown as [
      Record<string, unknown>,
    ];
    expect(entry).toEqual(entryFor(MEMBER, MEMBER_PAGE.meta));
    const written = JSON.stringify(entry);
    for (const shown of [
      ROW._id,
      'Shopee TH',
      '64.52',
      'Partner says',
      'approved',
    ]) {
      expect(written).not.toContain(shown);
    }
  });

  it.each([
    ['trimmed and in any case', `  ${MEMBER.toUpperCase()}  `],
    // #5303 review: the form conversions store it in, `user_id:<id>`.
    ['in its stored form', `user_id:${MEMBER}`],
    [
      'in its stored form, in any case and trimmed',
      ` USER_ID:${MEMBER.toUpperCase()}  `,
    ],
  ])(
    'reads the User ID as the list does, %s, and names the member in lower case',
    async (_label, search) => {
      const { controller, service, adminActivity } = controllerWith();
      const query = { search };
      await controller.findAll(query as never, ADMIN_REQ as never);
      // The list gets the query as sent; only the entry reads it.
      expect(service.findAll.mock.calls[0][0]).toBe(query);
      expect(adminActivity.appendRead).toHaveBeenCalledTimes(1);
      // The kind and length are the id's: no part of the text is kept.
      expect(adminActivity.appendRead).toHaveBeenCalledWith(
        entryFor(MEMBER, MEMBER_PAGE.meta),
      );
    },
  );

  it('writes the entry beside the other filters, with the page and size the list answered, not those asked', async () => {
    // #5303 review: the list reads page 0 as 1 and cuts 500 rows to 100.
    const page = {
      data: [],
      meta: { total: 7, page: 1, limit: 100, totalPages: 1 },
    };
    const { controller, adminActivity } = controllerWith(page);
    await controller.findAll(
      {
        search: MEMBER,
        type: 'withdrawal',
        status: 'paid',
        range: '30d',
        flagged: 'true',
        page: '0',
        limit: '500',
      } as never,
      ADMIN_REQ as never,
    );
    expect(adminActivity.appendRead).toHaveBeenCalledTimes(1);
    expect(adminActivity.appendRead).toHaveBeenCalledWith(
      entryFor(MEMBER, page.meta),
    );
  });

  it('a User ID with no transactions still writes one entry, with a count of 0', async () => {
    const { controller, adminActivity } = controllerWith(EMPTY_PAGE);
    await controller.findAll({ search: MEMBER } as never, ADMIN_REQ as never);
    expect(adminActivity.appendRead).toHaveBeenCalledTimes(1);
    expect(adminActivity.appendRead).toHaveBeenCalledWith(
      entryFor(MEMBER, EMPTY_PAGE.meta),
    );
  });

  it.each([
    ['a shop name', 'shopee'],
    ['part of a User ID', MEMBER.slice(0, 23)],
    ['the stored form with part of a User ID', `user_id:${MEMBER.slice(1)}`],
    ['a colon and a User ID', `:${MEMBER}`],
    [
      'the stored form with a User ID and one more character',
      `user_id:${MEMBER}0`,
    ],
    ['a User ID and one more character', `${MEMBER}0`],
    ['24 characters that are not all hex', `${MEMBER.slice(0, 23)}g`],
    ['an email', 'ann@example.com'],
    ['a phone number', '+66812345678'],
    ['an empty search', ''],
    ['a blank search', '   '],
  ])('a search by %s writes no entry', async (_label, search) => {
    const { controller, service, adminActivity } = controllerWith();
    await controller.findAll({ search } as never, ADMIN_REQ as never);
    expect(service.findAll).toHaveBeenCalledTimes(1);
    expect(adminActivity.appendRead).not.toHaveBeenCalled();
  });

  it.each([
    ['a plain list read', {}],
    [
      'a filtered read with no search',
      {
        type: 'conversion',
        status: 'pending',
        range: '7d',
        flagged: 'true',
        page: '3',
        limit: '50',
      },
    ],
  ])('%s writes no entry', async (_label, query) => {
    const { controller, service, adminActivity } = controllerWith();
    await controller.findAll(query as never, ADMIN_REQ as never);
    expect(service.findAll).toHaveBeenCalledTimes(1);
    expect(adminActivity.appendRead).not.toHaveBeenCalled();
  });

  it('writes the entry after the read, in the scope of the signed-in admin', async () => {
    const { controller, service, adminActivity, adminScope } = controllerWith();
    await controller.findAll({ search: MEMBER } as never, ADMIN_REQ as never);
    expect(adminScope.resolveFromRequest).toHaveBeenCalledWith(ADMIN_REQ);
    expect(service.findAll.mock.calls[0][1]).toBe(TH_ACCESS);
    expect(service.findAll.mock.invocationCallOrder[0]).toBeLessThan(
      adminActivity.appendRead.mock.invocationCallOrder[0],
    );
  });

  it('a read that fails writes no entry', async () => {
    const { controller, service, adminActivity } = controllerWith();
    const refused = new Error('range filter must be one of 7d, 30d, 90d');
    service.findAll.mockRejectedValueOnce(refused);
    await expect(
      controller.findAll({ search: MEMBER } as never, ADMIN_REQ as never),
    ).rejects.toBe(refused);
    expect(adminActivity.appendRead).not.toHaveBeenCalled();
  });

  it('if the entry cannot be written, the User ID search fails', async () => {
    const { controller, adminActivity } = controllerWith();
    const down = new Error('activity log unavailable');
    adminActivity.appendRead.mockRejectedValueOnce(down);
    await expect(
      controller.findAll({ search: MEMBER } as never, ADMIN_REQ as never),
    ).rejects.toBe(down);
  });

  it('a session with no admin identity cannot search by User ID, and still lists', async () => {
    const { controller, adminActivity } = controllerWith();
    const anonymous = { user: { email: 'ops@gogocash.co' } };
    await expect(
      controller.findAll({ search: MEMBER } as never, anonymous as never),
    ).rejects.toBeInstanceOf(UnauthorizedException);
    expect(adminActivity.appendRead).not.toHaveBeenCalled();
    await expect(
      controller.findAll({ search: 'shopee' } as never, anonymous as never),
    ).resolves.toBe(MEMBER_PAGE);
  });

  it("a real service behind the controller: the entry's count is the total the page reports", async () => {
    const memberOid = new Types.ObjectId(MEMBER);
    const conversions = [
      {
        _id: new Types.ObjectId('665f0c0ffee0000000000c07'),
        user_id: memberOid,
        offer_name: 'Shopee TH',
        payout: 64.52,
        currency: 'THB',
        conversion_status: 'approved',
        datetime_conversion: new Date('2026-10-29T02:00:00.000Z'),
        market: 'TH',
      },
    ];
    const withdrawals = [
      {
        _id: new Types.ObjectId('665f0c0ffee0000000000d01'),
        user_id: memberOid,
        account_name: 'Ann Member',
        bank_name: 'KBank',
        amount_total: 300,
        currency: 'THB',
        status: 'paid',
        createdAt: new Date('2026-10-28T02:00:00.000Z'),
        market: 'TH',
      },
    ];
    const modelOver = (docs: unknown[]) => ({
      find: jest.fn(() => {
        const chain = {
          sort: () => chain,
          limit: () => chain,
          lean: () => chain,
          exec: async () => docs,
        };
        return chain;
      }),
      countDocuments: jest.fn(() => ({ exec: async () => docs.length })),
    });
    const adminActivity = { appendRead: jest.fn(async () => undefined) };
    const service = new TransactionsService(
      modelOver(conversions) as never,
      modelOver(withdrawals) as never,
      adminActivity as never,
    );
    const controller = new TransactionsController(
      service,
      adminActivity as never,
      { resolveFromRequest: async () => HQ_ACCESS } as never,
    );
    const answer = await controller.findAll(
      { search: MEMBER } as never,
      ADMIN_REQ as never,
    );
    expect(answer.meta.total).toBe(2);
    expect(adminActivity.appendRead).toHaveBeenCalledTimes(1);
    expect(adminActivity.appendRead).toHaveBeenCalledWith(
      entryFor(MEMBER, { total: 2, page: 1, limit: 20 }),
    );
    const written = JSON.stringify(adminActivity.appendRead.mock.calls[0]);
    for (const shown of ['Ann Member', 'KBank', 'Shopee TH', '300']) {
      expect(written).not.toContain(shown);
    }

    // #5303 review: page 0 reads as 1 and 500 rows are cut to 100. The entry
    // keeps what the list answered, not what was asked.
    adminActivity.appendRead.mockClear();
    const clamped = await controller.findAll(
      { search: MEMBER, page: '0', limit: '500' } as never,
      ADMIN_REQ as never,
    );
    expect(clamped.meta).toEqual({
      total: 2,
      page: 1,
      limit: 100,
      totalPages: 1,
    });
    expect(adminActivity.appendRead).toHaveBeenCalledTimes(1);
    expect(adminActivity.appendRead).toHaveBeenCalledWith(
      entryFor(MEMBER, { total: 2, page: 1, limit: 100 }),
    );
  });
});

describe('GET /admin/transactions?search=<User ID> writes the read at the HTTP boundary (#5303)', () => {
  const LIST = '/admin/transactions';
  let app: INestApplication;
  const service = {
    findAll: jest.fn(async (_query: unknown, _access: unknown) => MEMBER_PAGE),
    exportCsv: jest.fn(async (_query: unknown, _access: unknown) => 'csv-body'),
  };
  const scope = { resolveFromRequest: jest.fn(async () => TH_ACCESS) };
  const adminActivity = { appendRead: jest.fn(async () => undefined) };

  beforeAll(async () => {
    const allow = {
      canActivate: (context: {
        switchToHttp(): { getRequest(): Record<string, unknown> };
      }) => {
        context.switchToHttp().getRequest().user = { ...ADMIN_REQ.user };
        return true;
      },
    };
    const moduleRef = await Test.createTestingModule({
      controllers: [TransactionsController],
      providers: [
        Reflector,
        { provide: TransactionsService, useValue: service },
        { provide: AdminScopeService, useValue: scope },
        { provide: AdminActivityService, useValue: adminActivity },
      ],
    })
      .overrideGuard(AuthAdminGuard)
      .useValue(allow)
      .overrideGuard(RolesGuard)
      .useValue(allow)
      .compile();
    app = moduleRef.createNestApplication();
    app.useGlobalPipes(new ValidationPipe(GLOBAL_VALIDATION_PIPE_OPTIONS));
    await app.init();
  });

  afterAll(async () => {
    if (app) await app.close();
  });

  beforeEach(() => jest.clearAllMocks());

  it.each([
    ['a User ID search', MEMBER],
    ['a search by the stored form, user_id:<id>', `user_id:${MEMBER}`],
  ])(
    '%s answers the page and writes exactly one entry',
    async (_label, search) => {
      const res = await request(app.getHttpServer())
        .get(LIST)
        .query({ search })
        .expect(200);
      expect(res.body).toEqual(MEMBER_PAGE);
      expect(adminActivity.appendRead).toHaveBeenCalledTimes(1);
      expect(adminActivity.appendRead).toHaveBeenCalledWith(
        entryFor(MEMBER, MEMBER_PAGE.meta),
      );
    },
  );

  it.each([
    ['a plain list read', {}],
    ['a shop-name search', { search: 'shopee' }],
    // It lists none of the member's rows: transactions.range-flagged.spec.ts.
    ['part of a User ID', { search: MEMBER.slice(0, 12) }],
  ])('%s writes no entry', async (_label, query) => {
    await request(app.getHttpServer()).get(LIST).query(query).expect(200);
    expect(service.findAll).toHaveBeenCalledTimes(1);
    expect(adminActivity.appendRead).not.toHaveBeenCalled();
  });

  it('a User ID search the pipe refuses writes no entry', async () => {
    await request(app.getHttpServer())
      .get(LIST)
      .query({ search: MEMBER, range: '1y' })
      .expect(400);
    expect(service.findAll).not.toHaveBeenCalled();
    expect(adminActivity.appendRead).not.toHaveBeenCalled();
  });

  it('a User ID search fails when its entry cannot be written', async () => {
    adminActivity.appendRead.mockRejectedValueOnce(
      new Error('activity log unavailable'),
    );
    await request(app.getHttpServer())
      .get(LIST)
      .query({ search: MEMBER })
      .expect(500);
  });
});
