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

import { MongoUserReadAdapter } from 'src/user/user-read.mongo.adapter';
import { isAdminReadAction } from '../activity/admin-activity-read';
import { AdminActivityService } from '../activity/admin-activity.service';
import { AdminScopeService } from '../scope/admin-scope.service';
import { HQ_ACCESS, type AdminGeoAccess } from '../scope/admin-geo-scope';
import { TransactionsController } from './transactions.controller';
import { MongoTransactionsAdapter } from './transactions.mongo.adapter';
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
 *
 * #5341 adds two reads (the second describe below): a search that finds rows
 * by a person's own data, and the export.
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
/**
 * #5341 review round 2: a page past the last one. It sends no row, and its
 * count says how many rows the search finds.
 */
const PAST_THE_END = {
  data: [],
  meta: { total: 3, page: 2, limit: 100, totalPages: 1 },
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

/**
 * The export's file: one row of the member's, as the CSV holds it, and the
 * id and kind of each row (#5341 review round 1).
 */
const FILE = {
  csv: [
    '_id,type,user_id,amount,currency,status,date,offer_name,flagged',
    `${ROW._id},conversion,${MEMBER},64.52,THB,approved,${ROW.date},Shopee TH,true`,
  ].join('\n'),
  rowCount: 1,
  rows: [{ _id: ROW._id, type: 'conversion' as const }],
};

/**
 * `personal`: what the service answers for a search that is not a User ID
 * (#5341), about the rows the read returned; null when none of them is found
 * by a person's own data. `counted` (review round 2): whether the count of a
 * list page past the last one finds a person by their own data.
 */
function controllerWith(
  page: unknown = MEMBER_PAGE,
  personal: { subjectIds: string[] } | null = null,
  file: typeof FILE = FILE,
  counted = false,
) {
  const service = {
    findAll: jest.fn(
      async (_query: unknown, _access: unknown, _now?: Date) => page,
    ),
    personalDataMatchesOf: jest.fn(
      async (_search: string | undefined, _rows: unknown) => personal,
    ),
    countsPersonalData: jest.fn(
      async (_query: unknown, _access: unknown, _now?: Date) => counted,
    ),
    exportCsv: jest.fn(async (_query: unknown, _access: unknown) => file),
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
  ])(
    // #5341: the service finds no row by a person's own data for these.
    'a search by %s that finds no one by their own data writes no entry',
    async (_label, search) => {
      const { controller, service, adminActivity } = controllerWith();
      await controller.findAll({ search } as never, ADMIN_REQ as never);
      expect(service.findAll).toHaveBeenCalledTimes(1);
      expect(adminActivity.appendRead).not.toHaveBeenCalled();
    },
  );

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
          select: () => chain,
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
      new MongoTransactionsAdapter(
        modelOver(conversions) as never,
        modelOver(withdrawals) as never,
        // A User ID search reads no MyCashback account and no linked member.
        modelOver([]) as never,
        {} as never,
      ),
      adminActivity as never,
      new MongoUserReadAdapter(modelOver([]) as never),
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

/**
 * #5341 (founder decision, 3 Nov 2026), the controller's side. A search that
 * is not a User ID but returns rows found by part of a MyCashback phone sub
 * or an account name writes one entry with the same action: the admin and
 * the people of those rows (`subject_ids`), no member as the entity, the
 * page, size and count the list answered, and the kind and length of the
 * search, never the search itself. The export writes one entry per file,
 * `transaction.member_exported`, for a User ID search (the member as the
 * entity) and for such a search (the people of the file's rows), with the
 * number of rows in the file, never a row. Any other export writes none.
 * Review round 1: the service is asked about the rows the read returned, so
 * it is asked after the read. Which of those rows are found that way, and
 * who they name, is the service's, proven over stored rows in
 * `transactions.range-flagged.spec.ts`. Review round 2: a list page past the
 * last one sends no row, so the service is asked about its count instead
 * (`countsPersonalData`), with the list's query, scope and clock; a yes
 * writes the entry with the count, naming no one.
 */
const OTHER = '665f0c0ffee0000000000005';
const MATCH = { subjectIds: [MEMBER, OTHER] };
const OWN_DATA_SUMMARY =
  'Searched transactions by a MyCashback phone or an account name';
const EXPORT_ACTION = 'transaction.member_exported';
const EXPORT_SUMMARY = 'Exported transactions searched by User ID';
const EXPORT_OWN_DATA_SUMMARY =
  'Exported transactions searched by a MyCashback phone or an account name';
const NAME_SEARCH = 'krit';

/** The entry for a search whose rows name these people by their own data. */
const ownDataEntryFor = (
  subjectIds: string[],
  meta: { total: number; page: number; limit: number },
  query: { query_kind: string; query_len: number } = {
    query_kind: 'text',
    query_len: NAME_SEARCH.length,
  },
) => ({
  actor_id: 'admin-1',
  actor_label: 'ops@gogocash.co',
  action: ACTION,
  entity_type: 'user',
  summary: OWN_DATA_SUMMARY,
  metadata: {
    result_count: meta.total,
    page: meta.page,
    limit: meta.limit,
    ...query,
    subject_ids: subjectIds,
  },
});

/** The entry for an export searched by this member's User ID. */
const memberExportEntryFor = (memberId: string, rowCount: number) => ({
  actor_id: 'admin-1',
  actor_label: 'ops@gogocash.co',
  action: EXPORT_ACTION,
  entity_type: 'user',
  entity_id: memberId,
  summary: EXPORT_SUMMARY,
  metadata: {
    result_count: rowCount,
    query_kind: 'objectid',
    query_len: 24,
    subject_ids: [],
  },
});

/** The entry for an export whose rows name these people by their own data. */
const ownDataExportEntryFor = (subjectIds: string[], rowCount: number) => ({
  actor_id: 'admin-1',
  actor_label: 'ops@gogocash.co',
  action: EXPORT_ACTION,
  entity_type: 'user',
  summary: EXPORT_OWN_DATA_SUMMARY,
  metadata: {
    result_count: rowCount,
    query_kind: 'text',
    query_len: NAME_SEARCH.length,
    subject_ids: subjectIds,
  },
});

const responseStub = () => ({ setHeader: jest.fn(), send: jest.fn() });

describe('A Transactions read that finds a person by their own data, and the export, are personal-data reads (#5341)', () => {
  it('registers transaction.member_exported as a read event', () => {
    expect(isAdminReadAction(EXPORT_ACTION)).toBe(true);
  });

  it('a search that returns rows found by a phone sub or an account name writes exactly one entry: the admin and those people, never the search or a row', async () => {
    const { controller, adminActivity } = controllerWith(MEMBER_PAGE, MATCH);
    const answer = await controller.findAll(
      { search: NAME_SEARCH } as never,
      ADMIN_REQ as never,
    );
    expect(answer).toBe(MEMBER_PAGE);
    expect(adminActivity.appendRead).toHaveBeenCalledTimes(1);
    const [entry] = adminActivity.appendRead.mock.calls[0] as unknown as [
      Record<string, unknown>,
    ];
    expect(entry).toEqual(ownDataEntryFor(MATCH.subjectIds, MEMBER_PAGE.meta));
    // No member is the entity: the members are the subjects.
    expect(entry.entity_id).toBeUndefined();
    const written = JSON.stringify(entry);
    for (const shown of [NAME_SEARCH, ROW._id, 'Shopee TH', '64.52']) {
      expect(written).not.toContain(shown);
    }
  });

  it('keeps the kind and length of a phone search, never the number', async () => {
    const { controller, adminActivity } = controllerWith(MEMBER_PAGE, {
      subjectIds: [],
    });
    await controller.findAll(
      { search: '0812345678' } as never,
      ADMIN_REQ as never,
    );
    // A phone sub that names no stored account: matched, and named by no id.
    expect(adminActivity.appendRead).toHaveBeenCalledWith(
      ownDataEntryFor([], MEMBER_PAGE.meta, {
        query_kind: 'phone',
        query_len: 10,
      }),
    );
    expect(JSON.stringify(adminActivity.appendRead.mock.calls)).not.toContain(
      '081',
    );
  });

  it("asks the service about the search and the rows the list returned, once the list has answered in the admin's scope", async () => {
    const { controller, service, adminScope } = controllerWith(
      MEMBER_PAGE,
      MATCH,
    );
    const query = { search: NAME_SEARCH, type: 'withdrawal', range: '7d' };
    await controller.findAll(query as never, ADMIN_REQ as never);
    expect(adminScope.resolveFromRequest).toHaveBeenCalledTimes(1);
    expect(service.findAll).toHaveBeenCalledWith(
      query,
      TH_ACCESS,
      expect.any(Date),
    );
    expect(service.personalDataMatchesOf).toHaveBeenCalledTimes(1);
    const [search, rows] = service.personalDataMatchesOf.mock.calls[0];
    expect(search).toBe(NAME_SEARCH);
    // The page's own rows: the entry names only the people they show.
    expect(rows).toBe(MEMBER_PAGE.data);
    expect(service.findAll.mock.invocationCallOrder[0]).toBeLessThan(
      service.personalDataMatchesOf.mock.invocationCallOrder[0],
    );
  });

  it('writes the entry with the page, size and count the list answered', async () => {
    const page = {
      data: [ROW],
      meta: { total: 41, page: 3, limit: 10, totalPages: 5 },
    };
    const { controller, adminActivity } = controllerWith(page, MATCH);
    await controller.findAll(
      { search: NAME_SEARCH, page: '3', limit: '10' } as never,
      ADMIN_REQ as never,
    );
    expect(adminActivity.appendRead).toHaveBeenCalledWith(
      ownDataEntryFor(MATCH.subjectIds, page.meta),
    );
  });

  it('a search whose rows name no one by their own data writes no entry', async () => {
    const { controller, service, adminActivity } = controllerWith(
      MEMBER_PAGE,
      null,
    );
    await controller.findAll(
      { search: NAME_SEARCH } as never,
      ADMIN_REQ as never,
    );
    expect(service.personalDataMatchesOf).toHaveBeenCalledTimes(1);
    expect(adminActivity.appendRead).not.toHaveBeenCalled();
  });

  it.each([
    ['a whole User ID', MEMBER],
    ['the stored form', `user_id:${MEMBER}`],
  ])(
    'a search by %s is not asked about: one entry, naming the member',
    async (_label, search) => {
      const { controller, service, adminActivity } = controllerWith(
        MEMBER_PAGE,
        MATCH,
      );
      await controller.findAll({ search } as never, ADMIN_REQ as never);
      expect(service.personalDataMatchesOf).not.toHaveBeenCalled();
      expect(adminActivity.appendRead).toHaveBeenCalledTimes(1);
      expect(adminActivity.appendRead).toHaveBeenCalledWith(
        entryFor(MEMBER, MEMBER_PAGE.meta),
      );
    },
  );

  it.each([
    ['a plain list read', {}],
    ['an empty search', { search: '' }],
    ['filters with no search', { type: 'withdrawal', flagged: 'true' }],
  ])('%s is not asked about and writes no entry', async (_label, query) => {
    const { controller, service, adminActivity } = controllerWith(
      MEMBER_PAGE,
      MATCH,
    );
    await controller.findAll(query as never, ADMIN_REQ as never);
    expect(service.personalDataMatchesOf).not.toHaveBeenCalled();
    expect(adminActivity.appendRead).not.toHaveBeenCalled();
  });

  it('writes the entry after the list and the check', async () => {
    const { controller, service, adminActivity } = controllerWith(
      MEMBER_PAGE,
      MATCH,
    );
    await controller.findAll(
      { search: NAME_SEARCH } as never,
      ADMIN_REQ as never,
    );
    const written = adminActivity.appendRead.mock.invocationCallOrder[0];
    expect(service.findAll.mock.invocationCallOrder[0]).toBeLessThan(written);
    expect(
      service.personalDataMatchesOf.mock.invocationCallOrder[0],
    ).toBeLessThan(written);
  });

  it('if the check cannot read, the search fails and writes nothing', async () => {
    const { controller, service, adminActivity } = controllerWith(
      MEMBER_PAGE,
      MATCH,
    );
    const down = new Error('conversions unavailable');
    service.personalDataMatchesOf.mockRejectedValueOnce(down);
    await expect(
      controller.findAll({ search: NAME_SEARCH } as never, ADMIN_REQ as never),
    ).rejects.toBe(down);
    expect(adminActivity.appendRead).not.toHaveBeenCalled();
  });

  it('a list read that fails checks nothing and writes no entry', async () => {
    const { controller, service, adminActivity } = controllerWith(
      MEMBER_PAGE,
      MATCH,
    );
    const refused = new Error('range filter must be one of 7d, 30d, 90d');
    service.findAll.mockRejectedValueOnce(refused);
    await expect(
      controller.findAll({ search: NAME_SEARCH } as never, ADMIN_REQ as never),
    ).rejects.toBe(refused);
    expect(service.personalDataMatchesOf).not.toHaveBeenCalled();
    expect(adminActivity.appendRead).not.toHaveBeenCalled();
  });

  it('if the entry cannot be written, the search fails', async () => {
    const { controller, adminActivity } = controllerWith(MEMBER_PAGE, MATCH);
    const down = new Error('activity log unavailable');
    adminActivity.appendRead.mockRejectedValueOnce(down);
    await expect(
      controller.findAll({ search: NAME_SEARCH } as never, ADMIN_REQ as never),
    ).rejects.toBe(down);
  });

  it('a session with no admin identity cannot run a search that finds a person by their own data', async () => {
    const { controller, adminActivity } = controllerWith(MEMBER_PAGE, MATCH);
    await expect(
      controller.findAll(
        { search: NAME_SEARCH } as never,
        { user: { email: 'ops@gogocash.co' } } as never,
      ),
    ).rejects.toBeInstanceOf(UnauthorizedException);
    expect(adminActivity.appendRead).not.toHaveBeenCalled();
  });

  describe('a list page past the last one (review round 2)', () => {
    const PHONE = { query_kind: 'phone', query_len: 10 };

    it('a search whose count finds a person by their own data writes exactly one entry: the count, naming no one, never the search', async () => {
      const { controller, adminActivity } = controllerWith(
        PAST_THE_END,
        null,
        FILE,
        true,
      );
      const answer = await controller.findAll(
        {
          search: '0898765432',
          type: 'conversion',
          page: '2',
          limit: '100',
        } as never,
        ADMIN_REQ as never,
      );
      expect(answer).toBe(PAST_THE_END);
      expect(adminActivity.appendRead).toHaveBeenCalledTimes(1);
      expect(adminActivity.appendRead).toHaveBeenCalledWith(
        ownDataEntryFor([], PAST_THE_END.meta, PHONE),
      );
      expect(JSON.stringify(adminActivity.appendRead.mock.calls)).not.toContain(
        '0898',
      );
    });

    it("asks about the count with the list's query, scope and clock, once the list has answered", async () => {
      const { controller, service } = controllerWith(
        PAST_THE_END,
        null,
        FILE,
        true,
      );
      const query = {
        search: '0898765432',
        status: 'approved',
        range: '7d',
        page: '2',
        limit: '100',
      };
      await controller.findAll(query as never, ADMIN_REQ as never);
      expect(service.countsPersonalData).toHaveBeenCalledTimes(1);
      const [asked, access, now] = service.countsPersonalData.mock.calls[0];
      expect(asked).toBe(query);
      expect(access).toBe(TH_ACCESS);
      // The list's own clock, so the count is checked over the list's window.
      expect(now).toBeInstanceOf(Date);
      expect(now).toBe(service.findAll.mock.calls[0][2]);
      expect(service.findAll.mock.invocationCallOrder[0]).toBeLessThan(
        service.countsPersonalData.mock.invocationCallOrder[0],
      );
    });

    it('a search whose count finds no one by their own data writes no entry', async () => {
      const { controller, service, adminActivity } = controllerWith(
        PAST_THE_END,
        null,
        FILE,
        false,
      );
      await controller.findAll(
        { search: 'Kasikorn', page: '2', limit: '100' } as never,
        ADMIN_REQ as never,
      );
      expect(service.countsPersonalData).toHaveBeenCalledTimes(1);
      expect(adminActivity.appendRead).not.toHaveBeenCalled();
    });

    it.each([
      ['a page that sends rows (its rows are checked)', MEMBER_PAGE],
      ['a search that finds nothing', EMPTY_PAGE],
    ])('the count is not checked on %s', async (_label, page) => {
      const { controller, service, adminActivity } = controllerWith(
        page,
        null,
        FILE,
        true,
      );
      await controller.findAll(
        { search: NAME_SEARCH } as never,
        ADMIN_REQ as never,
      );
      expect(service.countsPersonalData).not.toHaveBeenCalled();
      expect(adminActivity.appendRead).not.toHaveBeenCalled();
    });

    it('a whole User ID is not checked by its count, and writes its own entry, naming the member', async () => {
      const { controller, service, adminActivity } = controllerWith(
        PAST_THE_END,
        null,
        FILE,
        true,
      );
      await controller.findAll({ search: MEMBER } as never, ADMIN_REQ as never);
      expect(service.countsPersonalData).not.toHaveBeenCalled();
      expect(adminActivity.appendRead).toHaveBeenCalledTimes(1);
      expect(adminActivity.appendRead).toHaveBeenCalledWith(
        entryFor(MEMBER, PAST_THE_END.meta),
      );
    });

    it('a read with no search is not checked by its count, and writes no entry', async () => {
      const { controller, service, adminActivity } = controllerWith(
        PAST_THE_END,
        null,
        FILE,
        true,
      );
      await controller.findAll(
        { page: '2', limit: '100' } as never,
        ADMIN_REQ as never,
      );
      expect(service.countsPersonalData).not.toHaveBeenCalled();
      expect(adminActivity.appendRead).not.toHaveBeenCalled();
    });

    it('if the count check cannot read, the search fails and writes nothing', async () => {
      const { controller, service, adminActivity } = controllerWith(
        PAST_THE_END,
        null,
        FILE,
        true,
      );
      const down = new Error('conversions unavailable');
      service.countsPersonalData.mockRejectedValueOnce(down);
      await expect(
        controller.findAll(
          { search: NAME_SEARCH } as never,
          ADMIN_REQ as never,
        ),
      ).rejects.toBe(down);
      expect(adminActivity.appendRead).not.toHaveBeenCalled();
    });
  });

  describe('the export', () => {
    it.each([
      ['a whole User ID', MEMBER],
      [
        'the stored form, trimmed and in any case',
        ` USER_ID:${MEMBER.toUpperCase()} `,
      ],
    ])(
      'searched by %s writes exactly one entry, the member and the rows in the file, then sends the file',
      async (_label, search) => {
        const { controller, service, adminActivity } = controllerWith(
          MEMBER_PAGE,
          MATCH,
          { ...FILE, rowCount: 37 },
        );
        const res = responseStub();
        await controller.exportCsv(
          { search } as never,
          res as never,
          ADMIN_REQ as never,
        );
        expect(service.personalDataMatchesOf).not.toHaveBeenCalled();
        expect(adminActivity.appendRead).toHaveBeenCalledTimes(1);
        expect(adminActivity.appendRead).toHaveBeenCalledWith(
          memberExportEntryFor(MEMBER, 37),
        );
        expect(res.send).toHaveBeenCalledWith(FILE.csv);
        expect(
          adminActivity.appendRead.mock.invocationCallOrder[0],
        ).toBeLessThan(res.send.mock.invocationCallOrder[0]);
      },
    );

    it('never puts a row of the file in the entry', async () => {
      const { controller, adminActivity } = controllerWith();
      await controller.exportCsv(
        { search: MEMBER } as never,
        responseStub() as never,
        ADMIN_REQ as never,
      );
      const written = JSON.stringify(adminActivity.appendRead.mock.calls);
      for (const shown of [ROW._id, 'Shopee TH', '64.52', ROW.date]) {
        expect(written).not.toContain(shown);
      }
    });

    it('a member with no transactions still writes one entry, with 0 rows', async () => {
      const { controller, adminActivity } = controllerWith(MEMBER_PAGE, null, {
        csv: '_id,type,user_id,amount,currency,status,date,offer_name,flagged',
        rowCount: 0,
        rows: [],
      });
      await controller.exportCsv(
        { search: MEMBER } as never,
        responseStub() as never,
        ADMIN_REQ as never,
      );
      expect(adminActivity.appendRead).toHaveBeenCalledTimes(1);
      expect(adminActivity.appendRead).toHaveBeenCalledWith(
        memberExportEntryFor(MEMBER, 0),
      );
    });

    it('never checks a count (review round 2): the file is page 1, so a file with no row is a search that found none', async () => {
      const header =
        '_id,type,user_id,amount,currency,status,date,offer_name,flagged';
      const { controller, service, adminActivity } = controllerWith(
        MEMBER_PAGE,
        null,
        { csv: header, rowCount: 0, rows: [] },
        true,
      );
      const res = responseStub();
      await controller.exportCsv(
        { search: NAME_SEARCH } as never,
        res as never,
        ADMIN_REQ as never,
      );
      expect(service.countsPersonalData).not.toHaveBeenCalled();
      expect(adminActivity.appendRead).not.toHaveBeenCalled();
      expect(res.send).toHaveBeenCalledWith(header);
    });

    it("searched by part of a phone sub or an account name writes one entry naming the people of the file's rows", async () => {
      const { controller, service, adminActivity } = controllerWith(
        MEMBER_PAGE,
        MATCH,
      );
      const res = responseStub();
      const query = { search: NAME_SEARCH, range: '30d' };
      await controller.exportCsv(
        query as never,
        res as never,
        ADMIN_REQ as never,
      );
      expect(adminActivity.appendRead).toHaveBeenCalledTimes(1);
      expect(adminActivity.appendRead).toHaveBeenCalledWith(
        ownDataExportEntryFor(MATCH.subjectIds, FILE.rowCount),
      );
      expect(JSON.stringify(adminActivity.appendRead.mock.calls)).not.toContain(
        NAME_SEARCH,
      );
      // The file is read in the admin's scope, then its own rows are checked.
      expect(service.exportCsv).toHaveBeenCalledWith(query, TH_ACCESS);
      expect(service.personalDataMatchesOf).toHaveBeenCalledTimes(1);
      const [search, rows] = service.personalDataMatchesOf.mock.calls[0];
      expect(search).toBe(NAME_SEARCH);
      expect(rows).toBe(FILE.rows);
      expect(service.exportCsv.mock.invocationCallOrder[0]).toBeLessThan(
        service.personalDataMatchesOf.mock.invocationCallOrder[0],
      );
      expect(res.send).toHaveBeenCalledWith(FILE.csv);
    });

    it.each([
      ['no search', {}, false],
      ['filters with no search', { range: '7d', flagged: 'true' }, false],
      [
        'a search whose rows name no one by their own data',
        { search: 'shopee' },
        true,
      ],
    ])(
      'with %s writes no entry and sends the file',
      async (_label, query, asked) => {
        const { controller, service, adminActivity } = controllerWith(
          MEMBER_PAGE,
          null,
        );
        const res = responseStub();
        await controller.exportCsv(
          query as never,
          res as never,
          ADMIN_REQ as never,
        );
        expect(service.personalDataMatchesOf).toHaveBeenCalledTimes(
          asked ? 1 : 0,
        );
        expect(adminActivity.appendRead).not.toHaveBeenCalled();
        expect(res.send).toHaveBeenCalledWith(FILE.csv);
      },
    );

    it.each([
      ['a User ID search', MEMBER],
      ['a search by part of an account name', NAME_SEARCH],
    ])(
      'an export that fails, for %s, checks nothing, writes no entry and sends nothing',
      async (_label, search) => {
        const { controller, service, adminActivity } = controllerWith(
          MEMBER_PAGE,
          MATCH,
        );
        const down = new Error('conversions unavailable');
        service.exportCsv.mockRejectedValueOnce(down);
        const res = responseStub();
        await expect(
          controller.exportCsv(
            { search } as never,
            res as never,
            ADMIN_REQ as never,
          ),
        ).rejects.toBe(down);
        expect(service.personalDataMatchesOf).not.toHaveBeenCalled();
        expect(adminActivity.appendRead).not.toHaveBeenCalled();
        expect(res.send).not.toHaveBeenCalled();
      },
    );

    it('if the check cannot read, the export fails and sends nothing', async () => {
      const { controller, service, adminActivity } = controllerWith(
        MEMBER_PAGE,
        MATCH,
      );
      const down = new Error('withdrawals unavailable');
      service.personalDataMatchesOf.mockRejectedValueOnce(down);
      const res = responseStub();
      await expect(
        controller.exportCsv(
          { search: NAME_SEARCH } as never,
          res as never,
          ADMIN_REQ as never,
        ),
      ).rejects.toBe(down);
      expect(adminActivity.appendRead).not.toHaveBeenCalled();
      expect(res.send).not.toHaveBeenCalled();
      expect(res.setHeader).not.toHaveBeenCalled();
    });

    it.each([
      ['a User ID search', MEMBER, null],
      ['a search that finds a person by their own data', NAME_SEARCH, MATCH],
    ])(
      'if the entry cannot be written, %s sends nothing',
      async (_label, search, personal) => {
        const { controller, adminActivity } = controllerWith(
          MEMBER_PAGE,
          personal,
        );
        const down = new Error('activity log unavailable');
        adminActivity.appendRead.mockRejectedValueOnce(down);
        const res = responseStub();
        await expect(
          controller.exportCsv(
            { search } as never,
            res as never,
            ADMIN_REQ as never,
          ),
        ).rejects.toBe(down);
        expect(res.send).not.toHaveBeenCalled();
        expect(res.setHeader).not.toHaveBeenCalled();
      },
    );

    it('a session with no admin identity cannot export by User ID, and still exports with no search', async () => {
      const { controller, adminActivity } = controllerWith();
      const anonymous = { user: { email: 'ops@gogocash.co' } };
      const refused = responseStub();
      await expect(
        controller.exportCsv(
          { search: MEMBER } as never,
          refused as never,
          anonymous as never,
        ),
      ).rejects.toBeInstanceOf(UnauthorizedException);
      expect(refused.send).not.toHaveBeenCalled();
      expect(adminActivity.appendRead).not.toHaveBeenCalled();
      const plain = responseStub();
      await controller.exportCsv(
        {} as never,
        plain as never,
        anonymous as never,
      );
      expect(plain.send).toHaveBeenCalledWith(FILE.csv);
    });
  });
});

describe('GET /admin/transactions and /export write the read at the HTTP boundary (#5303, #5341)', () => {
  const LIST = '/admin/transactions';
  const EXPORT = '/admin/transactions/export';
  let app: INestApplication;
  const service = {
    findAll: jest.fn(
      async (_query: unknown, _access: unknown, _now?: Date) => MEMBER_PAGE,
    ),
    // #5341: these searches' rows name no one by their own data.
    personalDataMatchesOf: jest.fn(
      async (
        _search: string | undefined,
        _rows: unknown,
      ): Promise<{ subjectIds: string[] } | null> => null,
    ),
    // Review round 2: nor does a count past the last page.
    countsPersonalData: jest.fn(
      async (_query: unknown, _access: unknown, _now?: Date) => false,
    ),
    exportCsv: jest.fn(async (_query: unknown, _access: unknown) => FILE),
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

  it("#5341: a search that returns rows found by their owners' own data answers the page and writes exactly one entry", async () => {
    service.personalDataMatchesOf.mockResolvedValueOnce(MATCH);
    const res = await request(app.getHttpServer())
      .get(LIST)
      .query({ search: NAME_SEARCH })
      .expect(200);
    expect(res.body).toEqual(MEMBER_PAGE);
    // The page's own rows are checked, after the list read in the admin's scope.
    expect(service.findAll).toHaveBeenCalledWith(
      expect.objectContaining({ search: NAME_SEARCH }),
      TH_ACCESS,
      expect.any(Date),
    );
    expect(service.personalDataMatchesOf).toHaveBeenCalledWith(
      NAME_SEARCH,
      MEMBER_PAGE.data,
    );
    expect(adminActivity.appendRead).toHaveBeenCalledTimes(1);
    expect(adminActivity.appendRead).toHaveBeenCalledWith(
      ownDataEntryFor(MATCH.subjectIds, MEMBER_PAGE.meta),
    );
  });

  it('#5341 review round 2: a search past the last page whose count finds a person by their own data answers the empty page and writes exactly one entry, naming no one', async () => {
    service.findAll.mockResolvedValueOnce(PAST_THE_END);
    service.countsPersonalData.mockResolvedValueOnce(true);
    const res = await request(app.getHttpServer())
      .get(LIST)
      .query({ search: NAME_SEARCH, page: '2', limit: '100' })
      .expect(200);
    expect(res.body).toEqual(PAST_THE_END);
    expect(service.countsPersonalData).toHaveBeenCalledWith(
      expect.objectContaining({ search: NAME_SEARCH, page: '2', limit: '100' }),
      TH_ACCESS,
      expect.any(Date),
    );
    expect(adminActivity.appendRead).toHaveBeenCalledTimes(1);
    expect(adminActivity.appendRead).toHaveBeenCalledWith(
      ownDataEntryFor([], PAST_THE_END.meta),
    );
  });

  it.each([
    ['a User ID', MEMBER],
    ['the stored form, user_id:<id>', `user_id:${MEMBER}`],
  ])(
    '#5341: an export searched by %s sends the file and writes exactly one entry',
    async (_label, search) => {
      const res = await request(app.getHttpServer())
        .get(EXPORT)
        .query({ search })
        .expect(200);
      expect(res.headers['content-type']).toContain('text/csv');
      expect(res.text).toBe(FILE.csv);
      expect(adminActivity.appendRead).toHaveBeenCalledTimes(1);
      expect(adminActivity.appendRead).toHaveBeenCalledWith(
        memberExportEntryFor(MEMBER, FILE.rowCount),
      );
    },
  );

  it("#5341: an export whose rows are found by their owners' own data writes exactly one entry", async () => {
    service.personalDataMatchesOf.mockResolvedValueOnce(MATCH);
    const res = await request(app.getHttpServer())
      .get(EXPORT)
      .query({ search: NAME_SEARCH })
      .expect(200);
    expect(res.text).toBe(FILE.csv);
    // The file's own rows are checked.
    expect(service.personalDataMatchesOf).toHaveBeenCalledWith(
      NAME_SEARCH,
      FILE.rows,
    );
    expect(adminActivity.appendRead).toHaveBeenCalledTimes(1);
    expect(adminActivity.appendRead).toHaveBeenCalledWith(
      ownDataExportEntryFor(MATCH.subjectIds, FILE.rowCount),
    );
  });

  it.each([
    ['no search', {}],
    ['a shop-name search', { search: 'shopee' }],
  ])('#5341: an export with %s writes no entry', async (_label, query) => {
    const res = await request(app.getHttpServer())
      .get(EXPORT)
      .query(query)
      .expect(200);
    expect(res.text).toBe(FILE.csv);
    expect(adminActivity.appendRead).not.toHaveBeenCalled();
  });

  it('#5341: an export searched by User ID that the pipe refuses writes no entry', async () => {
    await request(app.getHttpServer())
      .get(EXPORT)
      .query({ search: MEMBER, flagged: 'false' })
      .expect(400);
    expect(service.exportCsv).not.toHaveBeenCalled();
    expect(adminActivity.appendRead).not.toHaveBeenCalled();
  });

  it('#5341: an export searched by User ID sends no file when its entry cannot be written', async () => {
    adminActivity.appendRead.mockRejectedValueOnce(
      new Error('activity log unavailable'),
    );
    const res = await request(app.getHttpServer())
      .get(EXPORT)
      .query({ search: MEMBER })
      .expect(500);
    expect(res.text).not.toContain(MEMBER);
    expect(res.headers['content-type']).not.toContain('text/csv');
  });
});
