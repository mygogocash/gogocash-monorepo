import 'reflect-metadata';
import {
  BadRequestException,
  INestApplication,
  ValidationPipe,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { Types } from 'mongoose';
import request from 'supertest';

import {
  ADMIN_V2_TRANSACTION_FLAGGED_MESSAGE,
  ADMIN_V2_TRANSACTION_RANGE_MESSAGE,
  ADMIN_V2_TRANSACTION_RANGES,
  ADMIN_V2_TRANSACTION_TYPE_MESSAGE,
} from '@gogocash/contracts';
import { AuthAdminGuard } from 'src/admin/jwt-auth-admin.guard';
import { RolesGuard } from 'src/admin/roles.guard';
import { escapeRegexLiteral } from 'src/common/escape-regex';
import { MongoUserReadAdapter } from 'src/user/user-read.mongo.adapter';
import { GLOBAL_VALIDATION_PIPE_OPTIONS } from 'src/common/validation-pipe.options';

import { dashboardRange } from '../dashboard/dashboard-range';
import { AdminActivityService } from '../activity/admin-activity.service';
import { AdminScopeService } from '../scope/admin-scope.service';
import { HQ_ACCESS, type AdminGeoAccess } from '../scope/admin-geo-scope';
import { TransactionsController } from './transactions.controller';
import { MongoTransactionsAdapter } from './transactions.mongo.adapter';
import { TransactionsService } from './transactions.service';

/**
 * #4195 BE-31: the date range and flagged-only filters on Transactions
 * (`GET /admin/transactions` and `GET /admin/transactions/export`), as agreed
 * in `packages/contracts/src/admin-v2-money-home.ts`. `range` keeps the rows
 * whose `date` is inside the window of the dashboard preset with the same
 * name: from 00:00 Bangkok on the first of its 7, 30 or 90 Bangkok days,
 * today included, up to now, both included (#5540).
 * `flagged=true` keeps the rows stored as flagged. Both narrow each list
 * before the count and the page, and only narrow: a kept row is the
 * unfiltered row, its amount as stored. The export reads both through the
 * same `findAll`.
 *
 * The rows are the admin mock's seed
 * (`apps/admin/src/lib/mockAdminV2MoneyHome.ts`), stored as Mongo holds them,
 * so the API answers the probes the mock answers. They also carry dates the
 * page never shows: when a conversion was taken in (`createdAt`) and when a
 * withdrawal last changed (`updatedAt`). Some differ from the row's date on
 * purpose.
 */

type Doc = Record<string, unknown>;
type Filter = Record<string, unknown>;
type ListQuery = Parameters<TransactionsService['findAll']>[0];

/** 09:00 on 30/10/2026 in Bangkok: Bangkok days and days of 24 hours differ. */
const NOW = new Date('2026-10-30T02:00:00.000Z');
const MINUTE = 60_000;
const DAY = 86_400_000;
const at = (offsetMs: number) => new Date(NOW.getTime() + offsetMs);
const daysAgo = (days: number) => at(-days * DAY);
/** Each preset's first instant at NOW: 00:00 Bangkok on its first day (#5540). */
const WINDOW_START = {
  '7d': new Date('2026-10-23T17:00:00.000Z'), // 00:00 on 24/10
  '30d': new Date('2026-09-30T17:00:00.000Z'), // 00:00 on 01/10
  '90d': new Date('2026-08-01T17:00:00.000Z'), // 00:00 on 02/08
} as const;
const iso = (date: Date) => date.toISOString();
const id = (tail: string) => `665f0c0ffee0000000000${tail}`;
const oid = (tail: string) => new Types.ObjectId(id(tail));
const member = (n: number) => id(String(n).padStart(3, '0'));

const TH_ACCESS: AdminGeoAccess = {
  scope: { kind: 'country', countryCodes: ['TH'] },
  countrySet: ['TH'],
};
const EMPTY_PAGE = {
  data: [],
  meta: { total: 0, page: 1, limit: 20, totalPages: 0 },
};
const HEADER =
  '_id,type,user_id,amount,currency,status,date,offer_name,flagged';

/** The mock's five conversions, as stored. */
const CONVERSIONS: Doc[] = [
  {
    _id: oid('c01'),
    user_id: oid('001'),
    aff_sub1: member(1),
    offer_name: 'Shopee TH',
    payout: 64.52,
    currency: 'THB',
    conversion_status: 'approved',
    datetime_conversion: daysAgo(1),
    createdAt: daysAgo(1),
    flagged: false,
    market: 'TH',
  },
  {
    _id: oid('c02'),
    user_id: oid('002'),
    aff_sub1: member(2),
    offer_name: 'Lazada TH',
    payout: 12.345,
    currency: 'THB',
    conversion_status: 'pending',
    datetime_conversion: daysAgo(3),
    createdAt: daysAgo(3),
    flagged: true,
    flag_reason: 'missing_merchant_id',
    market: 'TH',
  },
  // Bought 12 days ago and taken in 2 days ago (a late partner report): it
  // is dated by the purchase, so 7D leaves it out.
  {
    _id: oid('c03'),
    user_id: oid('004'),
    aff_sub1: member(4),
    offer_name: 'Agoda',
    payout: 3.2,
    currency: 'USD',
    conversion_status: 'rejected',
    datetime_conversion: daysAgo(12),
    createdAt: daysAgo(2),
    flagged: false,
    market: 'TH',
  },
  {
    _id: oid('c04'),
    user_id: oid('001'),
    aff_sub1: member(1),
    offer_name: 'Shopee TH',
    payout: 40,
    currency: 'THB',
    conversion_status: 'approved',
    datetime_conversion: daysAgo(45),
    createdAt: daysAgo(44),
    flagged: false,
    market: 'TH',
  },
  // Stored as the legacy "paid" and before markets were written: it lists as
  // approved, and a Thai admin sees it. #5305: held by the system (the mock's
  // c05), so it keeps the system's reason.
  {
    _id: oid('c05'),
    user_id: oid('007'),
    aff_sub1: member(7),
    offer_name: 'Grab',
    payout: 8.8,
    currency: 'THB',
    conversion_status: 'paid',
    datetime_conversion: daysAgo(100),
    createdAt: daysAgo(99),
    flagged: true,
    flag_reason: 'missing_merchant_id',
  },
];

/** The mock's four withdrawals, as stored. */
const WITHDRAWS: Doc[] = [
  {
    _id: oid('d01'),
    user_id: oid('003'),
    account_name: 'Krit Sombat',
    bank_name: 'Kasikorn Bank',
    amount_total: 500,
    currency: 'THB',
    status: 'pending',
    createdAt: daysAgo(5),
    updatedAt: daysAgo(5),
    flagged: false,
    market: 'TH',
  },
  // Requested 20 days ago and ended by the system 6 days ago.
  {
    _id: oid('d02'),
    user_id: oid('005'),
    account_name: 'Ploy Chai',
    bank_name: 'SCB',
    amount_total: 250.75,
    currency: 'THB',
    status: 'rejected',
    rejection_code: 'payout_details_expired',
    createdAt: daysAgo(20),
    updatedAt: daysAgo(6),
    flagged: true,
    market: 'TH',
  },
  // Requested 60 days ago and paid yesterday: dated by the request, so 7D
  // and 30D leave it out.
  {
    _id: oid('d03'),
    user_id: oid('006'),
    account_name: 'Beam Jaidee',
    bank_name: 'Kasikorn Bank',
    amount_total: 1000,
    currency: 'THB',
    status: 'paid',
    createdAt: daysAgo(60),
    updatedAt: daysAgo(1),
    flagged: false,
    market: 'TH',
  },
  {
    _id: oid('d04'),
    user_id: oid('008'),
    account_name: 'Tor Nakorn',
    bank_name: 'Wise',
    amount_total: 30,
    currency: 'USD',
    status: 'approved',
    createdAt: daysAgo(200),
    updatedAt: daysAgo(199),
    flagged: false,
    market: 'TH',
  },
];

/** Flagged rows in another market, for the scope tests. */
const VN_CONVERSION: Doc = {
  _id: oid('c06'),
  user_id: oid('009'),
  aff_sub1: member(9),
  offer_name: 'Shopee VN',
  payout: 0.42,
  currency: 'USD',
  conversion_status: 'pending',
  datetime_conversion: daysAgo(2),
  createdAt: daysAgo(2),
  flagged: true,
  market: 'VN',
};
const VN_WITHDRAWAL: Doc = {
  _id: oid('d05'),
  user_id: oid('010'),
  account_name: 'Nguyen Van An',
  bank_name: 'Vietcombank',
  amount_total: 12,
  currency: 'USD',
  status: 'pending',
  createdAt: daysAgo(4),
  updatedAt: daysAgo(4),
  flagged: true,
  market: 'VN',
};

function storedConversion(tail: string, purchasedAt: Date): Doc {
  return {
    _id: oid(tail),
    user_id: oid('001'),
    payout: 1,
    currency: 'THB',
    conversion_status: 'pending',
    datetime_conversion: purchasedAt,
    createdAt: purchasedAt,
    flagged: false,
    market: 'TH',
  };
}

function storedWithdrawal(tail: string, requestedAt: Date): Doc {
  return {
    _id: oid(tail),
    user_id: oid('003'),
    amount_total: 1,
    currency: 'THB',
    status: 'pending',
    createdAt: requestedAt,
    updatedAt: requestedAt,
    flagged: false,
    market: 'TH',
  };
}

/** On the 7D window's edges: its start and 1 ms before it; now and 1 ms after. */
const EDGE_CONVERSIONS: Doc[] = [
  storedConversion('e01', WINDOW_START['7d']),
  storedConversion('e02', new Date(WINDOW_START['7d'].getTime() - 1)),
];
const EDGE_WITHDRAWS: Doc[] = [
  storedWithdrawal('e03', NOW),
  storedWithdrawal('e04', at(1)),
];

/** 150 purchases from the last few hours: more than one export holds. */
const MANY: Doc[] = Array.from({ length: 150 }, (_, i) => ({
  ...storedConversion('c01', at(-(i + 1) * MINUTE)),
  _id: new Types.ObjectId((i + 1).toString(16).padStart(24, '0')),
}));

const ROW_C01 = {
  _id: id('c01'),
  type: 'conversion',
  user_id: member(1),
  amount: 64.52,
  currency: 'THB',
  status: 'approved',
  date: iso(daysAgo(1)),
  offer_name: 'Shopee TH',
  flagged: false,
};
const ROW_C02 = {
  _id: id('c02'),
  type: 'conversion',
  user_id: member(2),
  amount: 12.345,
  currency: 'THB',
  status: 'pending',
  date: iso(daysAgo(3)),
  offer_name: 'Lazada TH',
  flagged: true,
  // #5305: stored with the system's reason (missing_merchant_id).
  flag_source: 'system',
};
const ROW_D01 = {
  _id: id('d01'),
  type: 'withdrawal',
  user_id: member(3),
  amount: 500,
  currency: 'THB',
  status: 'pending',
  date: iso(daysAgo(5)),
  flagged: false,
};
const ROW_C03 = {
  _id: id('c03'),
  type: 'conversion',
  user_id: member(4),
  amount: 3.2,
  currency: 'USD',
  status: 'rejected',
  date: iso(daysAgo(12)),
  offer_name: 'Agoda',
  flagged: false,
};
const ROW_D02 = {
  _id: id('d02'),
  type: 'withdrawal',
  user_id: member(5),
  amount: 250.75,
  currency: 'THB',
  status: 'rejected',
  date: iso(daysAgo(20)),
  flagged: true,
  // #5305: no system reason, so an admin's flag.
  flag_source: 'admin',
  rejection_code: 'payout_details_expired',
};
const ROW_C04 = {
  _id: id('c04'),
  type: 'conversion',
  user_id: member(1),
  amount: 40,
  currency: 'THB',
  status: 'approved',
  date: iso(daysAgo(45)),
  offer_name: 'Shopee TH',
  flagged: false,
};
const ROW_D03 = {
  _id: id('d03'),
  type: 'withdrawal',
  user_id: member(6),
  amount: 1000,
  currency: 'THB',
  status: 'paid',
  date: iso(daysAgo(60)),
  flagged: false,
};
const ROW_C05 = {
  _id: id('c05'),
  type: 'conversion',
  user_id: member(7),
  amount: 8.8,
  currency: 'THB',
  status: 'approved',
  date: iso(daysAgo(100)),
  offer_name: 'Grab',
  flagged: true,
  // #5305: stored with the system's reason.
  flag_source: 'system',
};
const ROW_D04 = {
  _id: id('d04'),
  type: 'withdrawal',
  user_id: member(8),
  amount: 30,
  currency: 'USD',
  status: 'approved',
  date: iso(daysAgo(200)),
  flagged: false,
};

/** One field condition, as Mongo reads the filters `findAll` builds. */
function fieldMatches(value: unknown, condition: unknown): boolean {
  if (condition instanceof RegExp) {
    return typeof value === 'string' && condition.test(value);
  }
  // #4195 BE-31b: an id matches an id of the same value, never a string.
  if (condition instanceof Types.ObjectId) {
    return value instanceof Types.ObjectId && value.equals(condition);
  }
  if (condition === null || typeof condition !== 'object') {
    return value === condition;
  }
  const operators = condition as Record<string, unknown>;
  return Object.entries(operators).every(([operator, operand]) => {
    switch (operator) {
      case '$in': {
        // An array field matches when one of its elements does.
        const values = Array.isArray(value) ? value : [value];
        // `null` in `$in` also finds a document with no such field.
        return (operand as unknown[]).some((option) =>
          option === null
            ? value === null || value === undefined
            : values.some((each) => fieldMatches(each, option)),
        );
      }
      case '$exists':
        return (value !== undefined) === Boolean(operand);
      case '$regex':
        return (
          typeof value === 'string' &&
          new RegExp(String(operand), String(operators.$options ?? '')).test(
            value,
          )
        );
      case '$options':
        return true;
      case '$not':
        // Mongo: a value the condition does not match, or no value at all.
        return !fieldMatches(value, operand);
      case '$gte':
      case '$gt':
      case '$lte':
      case '$lt': {
        // Mongo compares a date only with a date.
        if (!(value instanceof Date) || !(operand instanceof Date)) {
          return false;
        }
        const diff = value.getTime() - operand.getTime();
        if (operator === '$gte') return diff >= 0;
        if (operator === '$gt') return diff > 0;
        if (operator === '$lte') return diff <= 0;
        return diff < 0;
      }
      default:
        throw new Error(`The fake model does not read ${operator}`);
    }
  });
}

/** A field by its Mongo path: `a.b`, or `a.0` for an array's first element. */
function valueAtPath(doc: Doc, path: string): unknown {
  return path
    .split('.')
    .reduce<unknown>(
      (value, key) =>
        value !== null && typeof value === 'object'
          ? (value as Record<string, unknown>)[key]
          : undefined,
      doc,
    );
}

function matches(doc: Doc, filter: Filter): boolean {
  return Object.entries(filter).every(([key, condition]) =>
    key === '$or'
      ? (condition as Filter[]).some((branch) => matches(doc, branch))
      : key === '$and'
        ? (condition as Filter[]).every((branch) => matches(doc, branch))
        : fieldMatches(valueAtPath(doc, key), condition),
  );
}

/** What `find`'s projection keeps: `_id` and each field set to 1. */
function projected(doc: Doc, projection: Filter | undefined): Doc {
  if (!projection) return doc;
  const kept: Doc = { _id: doc._id };
  for (const [key, on] of Object.entries(projection)) {
    if (on && key in doc) kept[key] = doc[key];
  }
  return kept;
}

const dateMs = (value: unknown) =>
  value instanceof Date ? value.getTime() : Number.NEGATIVE_INFINITY;

/**
 * A model whose `find(filter, projection).sort(spec).limit(n).lean().exec()`
 * and `countDocuments(filter).exec()` answer as Mongoose does over these
 * documents, and that records every filter, projection and limit it was
 * given. A document is answered with only the fields its projection keeps.
 */
function modelOver(docs: readonly Doc[]) {
  const finds: Filter[] = [];
  const projections: Filter[] = [];
  const counts: Filter[] = [];
  const limits: number[] = [];
  const find = jest.fn((filter: Filter, projection?: Filter) => {
    finds.push(filter);
    if (projection !== undefined) projections.push(projection);
    let chosen = projection;
    let order: [string, number] | null = null;
    let cap = Number.POSITIVE_INFINITY;
    const query: Record<string, unknown> = {};
    query.select = (fields: Filter) => {
      projections.push(fields);
      chosen = fields;
      return query;
    };
    query.sort = (spec: Record<string, number>) => {
      order = Object.entries(spec)[0];
      return query;
    };
    query.limit = (n: number) => {
      cap = n;
      limits.push(n);
      return query;
    };
    query.lean = () => query;
    query.exec = async () => {
      const kept = docs.filter((doc) => matches(doc, filter));
      if (order) {
        const [key, direction] = order;
        kept.sort((a, b) => direction * (dateMs(a[key]) - dateMs(b[key])));
      }
      return kept.slice(0, cap).map((doc) => projected(doc, chosen));
    };
    return query;
  });
  const countDocuments = jest.fn((filter: Filter) => {
    counts.push(filter);
    return {
      exec: async () => docs.filter((doc) => matches(doc, filter)).length,
    };
  });
  return { find, countDocuments, finds, projections, counts, limits };
}

function harness(
  conversionDocs: readonly Doc[] = CONVERSIONS,
  withdrawDocs: readonly Doc[] = WITHDRAWS,
  accountDocs: readonly Doc[] = [],
  memberDocs: readonly Doc[] = [],
) {
  const conversions = modelOver(conversionDocs);
  const withdraws = modelOver(withdrawDocs);
  // #5341 review round 1: the MyCashback accounts (`usermycashbacks`) and
  // the members who linked them (`users`), for the people a phone sub names.
  const accounts = modelOver(accountDocs);
  const members = modelOver(memberDocs);
  const service = new TransactionsService(
    new MongoTransactionsAdapter(
      conversions as never,
      withdraws as never,
      accounts as never,
      {} as never,
    ),
    {} as never,
    new MongoUserReadAdapter(members as never),
  );
  return { service, conversions, withdraws, accounts, members };
}

const list = (
  query: ListQuery,
  conversionDocs?: readonly Doc[],
  withdrawDocs?: readonly Doc[],
) =>
  harness(conversionDocs, withdrawDocs).service.findAll(query, HQ_ACCESS, NOW);

const ids = (answer: { data: { _id: string }[] }) =>
  answer.data.map((row) => row._id);

const csvIds = (csv: string) =>
  csv
    .split('\n')
    .slice(1)
    .map((line) => line.split(',')[0]);

describe('Transactions range and flagged filters (#4195 BE-31)', () => {
  it('with neither filter lists both kinds, newest first, as before', async () => {
    await expect(list({})).resolves.toEqual({
      data: [
        ROW_C01,
        ROW_C02,
        ROW_D01,
        ROW_C03,
        ROW_D02,
        ROW_C04,
        ROW_D03,
        ROW_C05,
        ROW_D04,
      ],
      meta: { total: 9, page: 1, limit: 20, totalPages: 1 },
    });
  });

  it.each([
    ['7d', [ROW_C01, ROW_C02, ROW_D01]],
    ['30d', [ROW_C01, ROW_C02, ROW_D01, ROW_C03, ROW_D02]],
    ['90d', [ROW_C01, ROW_C02, ROW_D01, ROW_C03, ROW_D02, ROW_C04, ROW_D03]],
  ])(
    'with range %s keeps the rows dated in that window, and counts only them',
    async (range, rows) => {
      await expect(list({ range })).resolves.toEqual({
        data: rows,
        meta: { total: rows.length, page: 1, limit: 20, totalPages: 1 },
      });
    },
  );

  it('with flagged=true keeps the flagged rows of all time, and counts only them', async () => {
    await expect(list({ flagged: 'true' })).resolves.toEqual({
      data: [ROW_C02, ROW_D02, ROW_C05],
      meta: { total: 3, page: 1, limit: 20, totalPages: 1 },
    });
  });

  it('combines range, flagged and type: the flagged withdrawals of the last 30 days', async () => {
    await expect(
      list({ range: '30d', flagged: 'true', type: 'withdrawal' }),
    ).resolves.toEqual({
      data: [ROW_D02],
      meta: { total: 1, page: 1, limit: 20, totalPages: 1 },
    });
  });

  it('keeps a row at the window start and at now, and drops one 1 ms outside either end; all time keeps all four', async () => {
    const edges = (query: ListQuery) =>
      list(query, EDGE_CONVERSIONS, EDGE_WITHDRAWS).then(ids);
    await expect(edges({ range: '7d' })).resolves.toEqual([
      id('e03'),
      id('e01'),
    ]);
    await expect(edges({})).resolves.toEqual([
      id('e04'),
      id('e03'),
      id('e01'),
      id('e02'),
    ]);
  });

  it('only narrows: each kept row is the unfiltered row, unchanged, and total counts the kept rows', async () => {
    const windows: [string | undefined, Date | null][] = [
      [undefined, null],
      ['7d', WINDOW_START['7d']],
      ['30d', WINDOW_START['30d']],
      ['90d', WINDOW_START['90d']],
    ];
    const inWindow = (date: string, from: Date | null) =>
      from === null ||
      (Date.parse(date) >= from.getTime() && Date.parse(date) <= NOW.getTime());
    for (const type of [undefined, 'conversion', 'withdrawal']) {
      const all = (await list({ type })).data;
      for (const [range, from] of windows) {
        for (const flagged of [undefined, 'true']) {
          const { data, meta } = await list({ type, range, flagged });
          const kept = all.filter(
            (row) =>
              inWindow(row.date, from) &&
              (flagged === undefined || row.flagged === true),
          );
          // The combination is part of the value, so a failure names it.
          expect({ type, range, flagged, data }).toEqual({
            type,
            range,
            flagged,
            data: kept,
          });
          expect(meta.total).toBe(kept.length);
        }
      }
    }
  });

  it('pages the narrowed list: page 2 of the flagged rows, two a page', async () => {
    await expect(
      list({ flagged: 'true', page: '2', limit: '2' }),
    ).resolves.toEqual({
      data: [ROW_C05],
      meta: { total: 3, page: 2, limit: 2, totalPages: 2 },
    });
  });

  it.each(['7d', '30d', '90d'] as const)(
    'sends Mongo the %s window of the dashboard preset, on the date each list shows, for the page and the count alike',
    async (range) => {
      const { service, conversions, withdraws } = harness();
      await service.findAll({ range, flagged: 'true' }, HQ_ACCESS, NOW);
      const window = { $gte: WINDOW_START[range], $lte: NOW };
      expect(dashboardRange(range, NOW).current).toEqual({
        from: window.$gte,
        to: window.$lte,
      });
      expect(conversions.finds).toEqual([
        { datetime_conversion: window, flagged: true },
      ]);
      expect(conversions.counts).toEqual([
        { datetime_conversion: window, flagged: true },
      ]);
      expect(withdraws.finds).toEqual([{ createdAt: window, flagged: true }]);
      expect(withdraws.counts).toEqual([{ createdAt: window, flagged: true }]);
    },
  );

  it('with neither filter sends Mongo no date and no flag clause', async () => {
    const { service, conversions, withdraws } = harness();
    await service.findAll({}, HQ_ACCESS, NOW);
    expect(conversions.finds).toEqual([{}]);
    expect(conversions.counts).toEqual([{}]);
    expect(withdraws.finds).toEqual([{}]);
    expect(withdraws.counts).toEqual([{}]);
  });

  it('joins the search, the status and the admin market clauses, never replacing them', async () => {
    const { service, conversions, withdraws } = harness();
    const answer = await service.findAll(
      { search: 'Lazada', status: 'pending', range: '7d', flagged: 'true' },
      TH_ACCESS,
      NOW,
    );
    const window = { $gte: WINDOW_START['7d'], $lte: NOW };
    const market = { $in: ['TH', null] };
    const conversionFilter = {
      conversion_status: 'pending',
      $or: [
        { offer_name: { $regex: 'Lazada', $options: 'i' } },
        {
          $and: [
            { aff_sub1: { $regex: 'Lazada', $options: 'i' } },
            { aff_sub1: { $not: /[0-9a-f]{24}/i } },
          ],
        },
      ],
      datetime_conversion: window,
      flagged: true,
      market,
    };
    const withdrawFilter = {
      status: 'pending',
      $or: [
        { account_name: { $regex: 'Lazada', $options: 'i' } },
        { bank_name: { $regex: 'Lazada', $options: 'i' } },
      ],
      createdAt: window,
      flagged: true,
      market,
    };
    expect(conversions.finds).toEqual([conversionFilter]);
    expect(conversions.counts).toEqual([conversionFilter]);
    expect(withdraws.finds).toEqual([withdrawFilter]);
    expect(withdraws.counts).toEqual([withdrawFilter]);
    expect(ids(answer)).toEqual([id('c02')]);
    expect(answer.meta.total).toBe(1);
  });

  it("a Thai admin's flagged rows: Thailand and rows stored with no market, never another market", async () => {
    const conversionDocs = [...CONVERSIONS, VN_CONVERSION];
    const withdrawDocs = [...WITHDRAWS, VN_WITHDRAWAL];
    const asHq = await harness(conversionDocs, withdrawDocs).service.findAll(
      { flagged: 'true' },
      HQ_ACCESS,
      NOW,
    );
    expect(ids(asHq)).toEqual([
      id('c06'),
      id('c02'),
      id('d05'),
      id('d02'),
      id('c05'),
    ]);
    const asTh = await harness(conversionDocs, withdrawDocs).service.findAll(
      { flagged: 'true' },
      TH_ACCESS,
      NOW,
    );
    expect(ids(asTh)).toEqual([id('c02'), id('d02'), id('c05')]);
  });

  it.each([
    [{ range: 'all' }, 'The range filter you provided is not valid.'],
    [{ range: '7D' }, 'The range filter you provided is not valid.'],
    [{ flagged: 'false' }, 'The flagged filter you provided is not valid.'],
    [{ flagged: '' }, 'The flagged filter you provided is not valid.'],
  ])(
    'refuses %p from an internal caller, before any read',
    async (query, message) => {
      const { service, conversions, withdraws } = harness();
      await expect(service.findAll(query, HQ_ACCESS, NOW)).rejects.toThrow(
        new BadRequestException(message),
      );
      expect(conversions.find).not.toHaveBeenCalled();
      expect(withdraws.find).not.toHaveBeenCalled();
    },
  );
});

describe('Transactions export with range and flagged (#4195 BE-31)', () => {
  // #5341: the export also answers how many rows the file holds, and (review
  // round 1) the id and kind of each, for the personal-data check.
  it('takes range and flagged: the CSV holds the rows the list keeps, amounts as stored', async () => {
    await expect(
      harness().service.exportCsv(
        { range: '30d', flagged: 'true' },
        HQ_ACCESS,
        NOW,
      ),
    ).resolves.toEqual({
      csv: [
        HEADER,
        `${id('c02')},conversion,${member(2)},12.345,THB,pending,${iso(daysAgo(3))},Lazada TH,true`,
        `${id('d02')},withdrawal,${member(5)},250.75,THB,Expired,${iso(daysAgo(20))},,true`,
      ].join('\n'),
      rowCount: 2,
      rows: [
        { _id: id('c02'), type: 'conversion' },
        { _id: id('d02'), type: 'withdrawal' },
      ],
    });
  });

  it('takes flagged alone: every flagged row of all time, the 100-day-old one included', async () => {
    await expect(
      harness().service.exportCsv({ flagged: 'true' }, HQ_ACCESS, NOW),
    ).resolves.toEqual({
      csv: [
        HEADER,
        `${id('c02')},conversion,${member(2)},12.345,THB,pending,${iso(daysAgo(3))},Lazada TH,true`,
        `${id('d02')},withdrawal,${member(5)},250.75,THB,Expired,${iso(daysAgo(20))},,true`,
        `${id('c05')},conversion,${member(7)},8.8,THB,approved,${iso(daysAgo(100))},Grab,true`,
      ].join('\n'),
      rowCount: 3,
      rows: [
        { _id: id('c02'), type: 'conversion' },
        { _id: id('d02'), type: 'withdrawal' },
        { _id: id('c05'), type: 'conversion' },
      ],
    });
  });

  it('reads the window at the same now as the list: the edge rows of 7D', async () => {
    const { csv } = await harness(
      EDGE_CONVERSIONS,
      EDGE_WITHDRAWS,
    ).service.exportCsv({ range: '7d' }, HQ_ACCESS, NOW);
    expect(csvIds(csv)).toEqual([id('e03'), id('e01')]);
  });

  it('still holds at most 100 rows: it asks for 10000 and findAll cuts to 100 (unchanged)', async () => {
    const { service, conversions } = harness(MANY, []);
    const { csv, rowCount, rows } = await service.exportCsv({}, HQ_ACCESS, NOW);
    expect(csv.split('\n')).toHaveLength(101);
    // #5341: the rows in the file, not the 150 the search matched.
    expect(rowCount).toBe(100);
    expect(rows.map((row) => row._id)).toEqual(csvIds(csv));
    expect(conversions.limits).toEqual([100]);
  });

  it('counts a row whose shop name holds a line break once (#5341)', async () => {
    const conversionDocs = [
      { ...storedConversion('c31', daysAgo(1)), offer_name: 'Shop\nTH' },
    ];
    const { csv, rowCount } = await harness(
      conversionDocs,
      [],
    ).service.exportCsv({}, HQ_ACCESS, NOW);
    expect(csv.split('\n')).toHaveLength(3);
    expect(rowCount).toBe(1);
  });
});

describe('TransactionsController scope for the list and the export (#4195 BE-31)', () => {
  const req = { user: { sub: 'ab'.repeat(12) } };

  /**
   * Answers for the request it is asked about, as the real service does: a
   * request with no signed-in admin reads as head office.
   */
  const scopeAnswering = () => ({
    resolveFromRequest: jest.fn(async (asked: unknown) =>
      asked === req ? TH_ACCESS : HQ_ACCESS,
    ),
  });
  /** No query here searches by a User ID, so none writes a read (#5303). */
  const noReads = () => ({
    appendRead: jest.fn(async () => {
      throw new Error('no read entry expected');
    }),
  });

  it('the list reads the scope from this request and gives the service that scope and the query as sent', async () => {
    const service = {
      findAll: jest.fn(async (_query: unknown, _access: unknown) => EMPTY_PAGE),
    };
    const adminScope = scopeAnswering();
    const controller = new TransactionsController(
      service as never,
      noReads() as never,
      adminScope as never,
    );
    const query = { range: '7d', flagged: 'true' };
    await controller.findAll(query as never, req as never);
    expect(adminScope.resolveFromRequest).toHaveBeenCalledTimes(1);
    expect(adminScope.resolveFromRequest.mock.calls[0][0]).toBe(req);
    expect(service.findAll).toHaveBeenCalledTimes(1);
    expect(service.findAll.mock.calls[0][0]).toBe(query);
    expect(service.findAll.mock.calls[0][1]).toBe(TH_ACCESS);
  });

  it('the export reads the scope from this request, gives the service that scope and the query as sent, and sends its CSV', async () => {
    const service = {
      exportCsv: jest.fn(async (_query: unknown, _access: unknown) => ({
        csv: 'csv-body',
        rowCount: 0,
        rows: [],
      })),
    };
    const adminScope = scopeAnswering();
    const controller = new TransactionsController(
      service as never,
      noReads() as never,
      adminScope as never,
    );
    const res = { setHeader: jest.fn(), send: jest.fn() };
    const query = { range: '30d', flagged: 'true' };
    await controller.exportCsv(query as never, res as never, req as never);
    expect(adminScope.resolveFromRequest).toHaveBeenCalledTimes(1);
    expect(adminScope.resolveFromRequest.mock.calls[0][0]).toBe(req);
    expect(service.exportCsv).toHaveBeenCalledTimes(1);
    expect(service.exportCsv.mock.calls[0][0]).toBe(query);
    expect(service.exportCsv.mock.calls[0][1]).toBe(TH_ACCESS);
    expect(res.setHeader).toHaveBeenCalledWith('Content-Type', 'text/csv');
    expect(res.send).toHaveBeenCalledWith('csv-body');
  });

  it("a real service behind the controller: a Thai admin's flagged list and export keep Thai rows and rows with no market", async () => {
    const { service } = harness(
      [...CONVERSIONS, VN_CONVERSION],
      [...WITHDRAWS, VN_WITHDRAWAL],
    );
    const controller = new TransactionsController(
      service,
      noReads() as never,
      scopeAnswering() as never,
    );
    const page = await controller.findAll(
      { flagged: 'true' } as never,
      req as never,
    );
    expect(ids(page)).toEqual([id('c02'), id('d02'), id('c05')]);
    const res = { setHeader: jest.fn(), send: jest.fn() };
    await controller.exportCsv(
      { flagged: 'true' } as never,
      res as never,
      req as never,
    );
    expect(csvIds(String(res.send.mock.calls[0][0]))).toEqual([
      id('c02'),
      id('d02'),
      id('c05'),
    ]);
  });
});

describe('GET /admin/transactions and /export HTTP boundary (#4195 BE-31)', () => {
  const LIST = '/admin/transactions';
  const EXPORT = '/admin/transactions/export';
  let app: INestApplication;
  const service = {
    findAll: jest.fn(async (_query: unknown, _access: unknown) => EMPTY_PAGE),
    // #5341: a search here finds no one by their own data.
    personalDataMatchesOf: jest.fn(
      async (_search: string | undefined, _rows: unknown) => null,
    ),
    exportCsv: jest.fn(async (_query: unknown, _access: unknown) => ({
      csv: 'csv-body',
      rowCount: 0,
      rows: [],
    })),
  };
  // Answers by the signed-in admin on the request, as the real service does.
  const scope = {
    resolveFromRequest: jest.fn(async (asked: { user?: { sub?: string } }) =>
      asked.user?.sub === 'admin-1' ? TH_ACCESS : HQ_ACCESS,
    ),
  };

  beforeAll(async () => {
    const allow = {
      canActivate: (context: {
        switchToHttp(): { getRequest(): Record<string, unknown> };
      }) => {
        context.switchToHttp().getRequest().user = {
          sub: 'admin-1',
          email: 'ops@gogocash.co',
        };
        return true;
      },
    };
    const moduleRef = await Test.createTestingModule({
      controllers: [TransactionsController],
      providers: [
        Reflector,
        { provide: TransactionsService, useValue: service },
        { provide: AdminScopeService, useValue: scope },
        // #5303: these probes never search by a User ID, so none writes a read.
        { provide: AdminActivityService, useValue: { appendRead: jest.fn() } },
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

  it("lists with neither filter, in the signed-in admin's scope", async () => {
    await request(app.getHttpServer()).get(LIST).expect(200);
    expect(scope.resolveFromRequest).toHaveBeenCalledTimes(1);
    expect(service.findAll).toHaveBeenCalledTimes(1);
    const [query, access] = service.findAll.mock.calls[0];
    expect(query).toEqual({});
    expect(access).toEqual(TH_ACCESS);
  });

  it.each(ADMIN_V2_TRANSACTION_RANGES)(
    "takes range=%s with flagged=true on the list, in the signed-in admin's scope",
    async (range) => {
      await request(app.getHttpServer())
        .get(LIST)
        .query({ range, flagged: 'true' })
        .expect(200);
      // #5341 review round 2: with the clock the list reads its window at.
      expect(service.findAll).toHaveBeenCalledWith(
        expect.objectContaining({ range, flagged: 'true' }),
        TH_ACCESS,
        expect.any(Date),
      );
    },
  );

  it("the export takes range and flagged too, in the signed-in admin's scope, and sends the CSV", async () => {
    const res = await request(app.getHttpServer())
      .get(EXPORT)
      .query({ range: '30d', flagged: 'true' })
      .expect(200);
    expect(res.headers['content-type']).toContain('text/csv');
    expect(res.text).toBe('csv-body');
    expect(scope.resolveFromRequest).toHaveBeenCalledTimes(1);
    expect(service.exportCsv).toHaveBeenCalledWith(
      expect.objectContaining({ range: '30d', flagged: 'true' }),
      TH_ACCESS,
    );
    expect(service.findAll).not.toHaveBeenCalled();
  });

  it('takes page, limit, search, type and status beside range and flagged', async () => {
    const sent = {
      page: '2',
      limit: '5',
      search: 'shopee',
      type: 'conversion',
      status: 'pending',
      range: '90d',
      flagged: 'true',
    };
    await request(app.getHttpServer()).get(LIST).query(sent).expect(200);
    expect(service.findAll).toHaveBeenCalledWith(
      expect.objectContaining(sent),
      expect.anything(),
      expect.any(Date),
    );
  });

  it.each(['all', '7D', ' 7d', '1y', ''])(
    'refuses range=%p in the contract words, before the service',
    async (range) => {
      const res = await request(app.getHttpServer())
        .get(LIST)
        .query({ range })
        .expect(400);
      expect(res.body.message).toEqual([ADMIN_V2_TRANSACTION_RANGE_MESSAGE]);
      expect(service.findAll).not.toHaveBeenCalled();
    },
  );

  it.each(['false', 'TRUE', '1', ''])(
    'refuses flagged=%p in the contract words, before the service',
    async (flagged) => {
      const res = await request(app.getHttpServer())
        .get(LIST)
        .query({ flagged })
        .expect(400);
      expect(res.body.message).toEqual([ADMIN_V2_TRANSACTION_FLAGGED_MESSAGE]);
      expect(service.findAll).not.toHaveBeenCalled();
    },
  );

  it.each([
    ['range', 'range=7d&range=30d', ADMIN_V2_TRANSACTION_RANGE_MESSAGE],
    [
      'flagged',
      'flagged=true&flagged=true',
      ADMIN_V2_TRANSACTION_FLAGGED_MESSAGE,
    ],
  ])(
    'refuses a repeated %s in the contract words',
    async (_key, query, message) => {
      const res = await request(app.getHttpServer())
        .get(`${LIST}?${query}`)
        .expect(400);
      expect(res.body.message).toEqual([message]);
      expect(service.findAll).not.toHaveBeenCalled();
    },
  );

  it('the export refuses a bad range and flagged in the same words, before the service', async () => {
    const res = await request(app.getHttpServer())
      .get(EXPORT)
      .query({ range: 'all', flagged: 'false' })
      .expect(400);
    expect(res.body.message).toEqual([
      ADMIN_V2_TRANSACTION_RANGE_MESSAGE,
      ADMIN_V2_TRANSACTION_FLAGGED_MESSAGE,
    ]);
    expect(service.exportCsv).not.toHaveBeenCalled();
  });

  it('lists the messages in the contract order: page, type, range, flagged', async () => {
    const res = await request(app.getHttpServer())
      .get(LIST)
      .query({ page: 'x', type: 'refund', range: '1y', flagged: 'false' })
      .expect(400);
    expect(res.body.message).toEqual([
      'page must be a number string',
      ADMIN_V2_TRANSACTION_TYPE_MESSAGE,
      ADMIN_V2_TRANSACTION_RANGE_MESSAGE,
      ADMIN_V2_TRANSACTION_FLAGGED_MESSAGE,
    ]);
  });

  it("still refuses any other key, the dashboard's market included", async () => {
    const res = await request(app.getHttpServer())
      .get(LIST)
      .query({ market: 'TH' })
      .expect(400);
    expect(res.body.message).toEqual(['property market should not exist']);
    expect(service.findAll).not.toHaveBeenCalled();
  });
});

/**
 * #4195 BE-31b (page 16): each row carries the admin's flag note, and the
 * search also finds a member by a whole User ID. The note is
 * `admin_flag_reason`, written only by `PUT /admin/transactions/:id/flag`
 * (on Flag and on Remove flag), never the system's own `flag_reason`. The
 * User ID matches `user_id` exactly on both lists; part of an id never finds
 * a row by its member.
 */
describe('Transactions flag note and User ID search (#4195 BE-31b)', () => {
  /** The seed with notes: c02 flagged with one, c01 cleared with one, d02 flagged with one. */
  const NOTED_CONVERSIONS: Doc[] = CONVERSIONS.map((doc) =>
    String(doc._id) === id('c02')
      ? { ...doc, admin_flag_reason: 'Partner says this order was cancelled' }
      : String(doc._id) === id('c01')
        ? { ...doc, admin_flag_reason: 'Checked with Shopee: genuine' }
        : doc,
  );
  const NOTED_WITHDRAWS: Doc[] = WITHDRAWS.map((doc) =>
    String(doc._id) === id('d02')
      ? { ...doc, admin_flag_reason: 'Bank name does not match the account' }
      : doc,
  );
  /** A GoGoTrack purchase by member 003 with no aff_sub1: only its user_id names the member. */
  const NO_SUB_CONVERSION: Doc = {
    ...storedConversion('c07', daysAgo(2)),
    user_id: oid('003'),
  };
  const noted = (
    query: ListQuery,
    access: AdminGeoAccess = HQ_ACCESS,
    conversionDocs: readonly Doc[] = NOTED_CONVERSIONS,
    withdrawDocs: readonly Doc[] = NOTED_WITHDRAWS,
  ) =>
    harness(conversionDocs, withdrawDocs).service.findAll(query, access, NOW);
  const rowOf = <Row extends { _id: string }>(
    answer: { data: Row[] },
    rowId: string,
  ): Row | undefined => answer.data.find((row) => row._id === rowId);

  it('each row carries the stored admin note: on a flagged row why it was flagged, on a cleared one why the flag was removed', async () => {
    const answer = await noted({});
    expect(rowOf(answer, id('c02'))).toEqual({
      ...ROW_C02,
      admin_flag_reason: 'Partner says this order was cancelled',
    });
    expect(rowOf(answer, id('d02'))).toEqual({
      ...ROW_D02,
      admin_flag_reason: 'Bank name does not match the account',
    });
    expect(rowOf(answer, id('c01'))).toEqual({
      ...ROW_C01,
      admin_flag_reason: 'Checked with Shopee: genuine',
    });
  });

  it('a row with no note has no admin_flag_reason key, as before', async () => {
    const answer = await noted({});
    for (const row of [ROW_D01, ROW_C03, ROW_C04, ROW_D03, ROW_C05, ROW_D04]) {
      const listed = rowOf(answer, row._id);
      expect(listed).toEqual(row);
      expect(listed).not.toHaveProperty('admin_flag_reason');
    }
  });

  it("never sends the system's own flag_reason as the note", async () => {
    // c02 is stored with flag_reason 'missing_merchant_id' and no admin note.
    const answer = await list({});
    const row = rowOf(answer, id('c02'));
    expect(row).toEqual(ROW_C02);
    expect(JSON.stringify(answer)).not.toContain('missing_merchant_id');
  });

  it.each([
    ['a blank note', ''],
    ['a null note', null],
    ['a note that is not text', 42],
  ])('sends no note for %s', async (_label, stored) => {
    const conversionDocs = CONVERSIONS.map((doc) =>
      String(doc._id) === id('c02')
        ? { ...doc, admin_flag_reason: stored }
        : doc,
    );
    const answer = await noted({}, HQ_ACCESS, conversionDocs);
    expect(rowOf(answer, id('c02'))).toEqual(ROW_C02);
    expect(rowOf(answer, id('c02'))).not.toHaveProperty('admin_flag_reason');
  });

  it('the flagged-only list carries the notes', async () => {
    const answer = await noted({ flagged: 'true' });
    expect(
      answer.data.map((row) => [
        row._id,
        (row as { admin_flag_reason?: string }).admin_flag_reason,
      ]),
    ).toEqual([
      [id('c02'), 'Partner says this order was cancelled'],
      [id('d02'), 'Bank name does not match the account'],
      [id('c05'), undefined],
    ]);
  });

  it('the export keeps its columns: no note column, and no note text', async () => {
    const { csv } = await harness(
      NOTED_CONVERSIONS,
      NOTED_WITHDRAWS,
    ).service.exportCsv({}, HQ_ACCESS, NOW);
    expect(csv.split('\n')[0]).toBe(HEADER);
    expect(csv).not.toContain('Partner says');
    expect(csv).not.toContain('Bank name does not match');
  });

  it("a whole User ID finds that member's conversions and withdrawals, by user_id, and counts only them", async () => {
    const answer = await noted({ search: member(3) }, HQ_ACCESS, [
      ...NOTED_CONVERSIONS,
      NO_SUB_CONVERSION,
    ]);
    expect(ids(answer)).toEqual([id('c07'), id('d01')]);
    expect(answer.meta.total).toBe(2);
  });

  it('reads the User ID trimmed and in any case', async () => {
    const answer = await noted(
      { search: `  ${member(3).toUpperCase()}  ` },
      HQ_ACCESS,
      [...NOTED_CONVERSIONS, NO_SUB_CONVERSION],
    );
    expect(ids(answer)).toEqual([id('c07'), id('d01')]);
  });

  it.each([
    ['part of the id', member(3).slice(0, 23)],
    ['the id and one more character', `${member(3)}0`],
    ['the id with a character changed', `${member(3).slice(0, 23)}4`],
  ])('finds no row by its member for %s', async (_label, search) => {
    const answer = await noted({ search, type: 'withdrawal' }, HQ_ACCESS, [
      ...NOTED_CONVERSIONS,
      NO_SUB_CONVERSION,
    ]);
    expect(ids(answer)).not.toContain(id('d01'));
    const conversions = await noted({ search, type: 'conversion' }, HQ_ACCESS, [
      ...NOTED_CONVERSIONS,
      NO_SUB_CONVERSION,
    ]);
    expect(ids(conversions)).not.toContain(id('c07'));
  });

  it('sends Mongo the member clause beside the text clauses, never in place of them, and only for a whole id', async () => {
    const { service, conversions, withdraws } = harness();
    await service.findAll({ search: ` ${member(3)} ` }, HQ_ACCESS, NOW);
    const text = escapeRegexLiteral(` ${member(3)} `);
    expect(conversions.finds).toEqual([
      {
        $or: [
          { offer_name: { $regex: text, $options: 'i' } },
          {
            $and: [
              { aff_sub1: { $regex: text, $options: 'i' } },
              { aff_sub1: { $not: /[0-9a-f]{24}/i } },
            ],
          },
          { user_id: oid('003') },
          { aff_sub1: { $regex: member(3), $options: 'i' } },
        ],
      },
    ]);
    expect(withdraws.finds).toEqual([
      {
        $or: [
          { account_name: { $regex: text, $options: 'i' } },
          { bank_name: { $regex: text, $options: 'i' } },
          { user_id: oid('003') },
        ],
      },
    ]);
    expect(conversions.counts).toEqual(conversions.finds);
    expect(withdraws.counts).toEqual(withdraws.finds);

    const plain = harness();
    await plain.service.findAll({ search: 'Kasikorn' }, HQ_ACCESS, NOW);
    expect(plain.withdraws.finds).toEqual([
      {
        $or: [
          { account_name: { $regex: 'Kasikorn', $options: 'i' } },
          { bank_name: { $regex: 'Kasikorn', $options: 'i' } },
        ],
      },
    ]);
  });

  it('a User ID search joins the type, status, range, flagged and market clauses', async () => {
    const answer = await noted(
      { search: member(5), type: 'withdrawal', range: '30d', flagged: 'true' },
      TH_ACCESS,
    );
    expect(ids(answer)).toEqual([id('d02')]);
    // Member 005's only withdrawal is 20 days old: 7D leaves it out.
    const week = await noted(
      { search: member(5), type: 'withdrawal', range: '7d' },
      TH_ACCESS,
    );
    expect(week.data).toEqual([]);
  });

  it("a Thai admin never finds another market's member by User ID; head office does", async () => {
    const withdrawDocs = [...NOTED_WITHDRAWS, VN_WITHDRAWAL];
    const conversionDocs = [...NOTED_CONVERSIONS, VN_CONVERSION];
    const thai = await noted(
      { search: member(10) },
      TH_ACCESS,
      conversionDocs,
      withdrawDocs,
    );
    expect(thai.data).toEqual([]);
    expect(thai.meta.total).toBe(0);
    const hq = await noted(
      { search: member(10) },
      HQ_ACCESS,
      conversionDocs,
      withdrawDocs,
    );
    expect(ids(hq)).toEqual([id('d05')]);
  });

  it('the export finds a member by User ID through the same read', async () => {
    const { csv } = await harness(
      [...NOTED_CONVERSIONS, NO_SUB_CONVERSION],
      NOTED_WITHDRAWS,
    ).service.exportCsv({ search: member(3) }, HQ_ACCESS, NOW);
    expect(csvIds(csv)).toEqual([id('c07'), id('d01')]);
  });
});

describe('Transactions search through the stored affiliate sub (#5303 review round 1)', () => {
  /**
   * Conversions as the partners' rows store them: the member is in
   * `aff_sub1` as `user_id:<id>` (`affSub1ForUserId`). c12 is a legacy row
   * known only by that tag, with no `user_id`; c16 is one whose tag holds
   * the id in upper case. c14 and c15 carry an affiliate sub that names no
   * member: a MyCashback buyer and the guest sentinel.
   */
  const tagged = (
    tail: string,
    days: number,
    owner: string | null,
    affSub1: string,
    offerName: string,
  ): Doc => {
    const row: Doc = {
      ...storedConversion(tail, daysAgo(days)),
      aff_sub1: affSub1,
      offer_name: offerName,
    };
    if (owner === null) delete row.user_id;
    else row.user_id = new Types.ObjectId(owner);
    return row;
  };
  const TAGGED: Doc[] = [
    tagged('c11', 1, member(3), `user_id:${member(3)}`, 'Shopee TH'),
    tagged('c12', 2, null, `user_id:${member(3)}`, 'Lazada TH'),
    tagged('c13', 3, member(9), `user_id:${member(9)}`, 'Agoda'),
    tagged('c14', 4, null, 'tmn.0812345678', 'Grab'),
    tagged('c15', 5, null, 'user_id:guest', 'Klook'),
    tagged('c16', 6, null, `user_id:${member(3).toUpperCase()}`, 'Traveloka'),
  ];
  /** The rows whose affiliate sub names a member. */
  const MEMBER_ROWS = [id('c11'), id('c12'), id('c13'), id('c16')];
  const conversionsFor = (search: string) =>
    list({ search, type: 'conversion' }, TAGGED, []);

  it.each([
    ['part of the id', member(3).slice(0, 23)],
    ['the last 12 characters of the id', member(3).slice(12)],
    ['part of the id in upper case', member(3).slice(1).toUpperCase()],
    ['a colon and the id', `:${member(3)}`],
    [
      'the stored form with part of the id',
      `user_id:${member(3).slice(0, 23)}`,
    ],
    ['the tag prefix alone', 'user_id:'],
  ])(
    '%s lists no row whose affiliate sub names a member',
    async (_label, search) => {
      const answer = await conversionsFor(search);
      expect(
        ids(answer).filter((rowId) => MEMBER_ROWS.includes(rowId)),
      ).toEqual([]);
      expect(answer.meta.total).toBe(answer.data.length);
    },
  );

  it.each([
    ['the whole id', member(3)],
    ['the stored form', `user_id:${member(3)}`],
    [
      'the stored form in upper case, spaces around',
      `  USER_ID:${member(3).toUpperCase()}  `,
    ],
  ])(
    '%s finds every row tagged for that member, the legacy rows with no user_id included',
    async (_label, search) => {
      const answer = await conversionsFor(search);
      expect(ids(answer)).toEqual([id('c11'), id('c12'), id('c16')]);
      expect(answer.meta.total).toBe(3);
    },
  );

  it("the stored form finds the member's withdrawals too, by user_id", async () => {
    const answer = await list({ search: `user_id:${member(3)}` }, TAGGED);
    expect(ids(answer)).toEqual([id('c11'), id('c12'), id('d01'), id('c16')]);
  });

  it.each([
    ['a MyCashback buyer', 'tmn.0812', id('c14')],
    ['the guest sentinel', 'guest', id('c15')],
  ])(
    'part of an affiliate sub that names no member still finds its row: %s',
    async (_label, search, rowId) => {
      const answer = await conversionsFor(search);
      expect(ids(answer)).toEqual([rowId]);
    },
  );

  /**
   * #5303: the real list behind the real controller. The read entry is
   * written exactly when the list can answer a member's rows by who they
   * are, so no search lists them unlogged.
   */
  const ADMIN_REQ = {
    user: { sub: 'admin-1', email: 'ops@gogocash.co', role: 'viewer' },
  };
  const searchedBy = async (search: string) => {
    const appendRead = jest.fn(async (_entry: unknown) => undefined);
    const controller = new TransactionsController(
      harness(TAGGED, WITHDRAWS).service,
      { appendRead } as never,
      { resolveFromRequest: async () => HQ_ACCESS } as never,
    );
    const answer = await controller.findAll(
      { search } as never,
      ADMIN_REQ as never,
    );
    return { answer, entries: appendRead.mock.calls.map(([entry]) => entry) };
  };

  it.each([
    ['part of the id', member(3).slice(0, 23)],
    ['part of the id in upper case', member(3).slice(1).toUpperCase()],
    ['a colon and the id', `:${member(3)}`],
    [
      'the stored form with part of the id',
      `user_id:${member(3).slice(0, 23)}`,
    ],
    ['the tag prefix alone', 'user_id:'],
  ])(
    "%s lists none of the member's rows and writes no entry",
    async (_label, search) => {
      const { answer, entries } = await searchedBy(search);
      expect(answer.data.filter((row) => row.user_id === member(3))).toEqual(
        [],
      );
      // c12 and c16 name the member only in their tag.
      expect(
        ids(answer).filter((rowId) => MEMBER_ROWS.includes(rowId)),
      ).toEqual([]);
      expect(entries).toEqual([]);
    },
  );

  it.each([
    ['the whole id', member(3)],
    ['the stored form', `user_id:${member(3)}`],
    [
      'the stored form in upper case, spaces around',
      `  USER_ID:${member(3).toUpperCase()}  `,
    ],
  ])(
    "%s lists the member's rows and writes exactly one entry naming the member",
    async (_label, search) => {
      const { answer, entries } = await searchedBy(search);
      expect(ids(answer)).toEqual([id('c11'), id('c12'), id('d01'), id('c16')]);
      expect(entries).toEqual([
        {
          actor_id: 'admin-1',
          actor_label: 'ops@gogocash.co',
          action: 'transaction.member_searched',
          entity_type: 'user',
          entity_id: member(3),
          summary: 'Searched transactions by User ID',
          metadata: {
            result_count: 4,
            page: 1,
            limit: 20,
            query_kind: 'objectid',
            query_len: 24,
            subject_ids: [],
          },
        },
      ]);
    },
  );
});

/**
 * #5341 (founder decision, 3 Nov 2026): a search that finds a person's rows
 * by their own data, and is not a whole User ID, is a personal-data read too:
 * part of a MyCashback buyer's phone sub (`tmn.<phone>`) on a conversion, or
 * part of a withdrawal's account name.
 *
 * Review round 1: `personalDataMatchesOf` checks only the rows the read
 * returned (the page, or the file). It reads each again by its id, beside the
 * search as the list reads it, and names the people of the rows that match
 * that way, in the order the rows were sent: a withdrawal's member and, for a
 * buyer's row, the MyCashback account the sub names and the member who
 * linked that account. The rows are stored as ingestion writes them: no
 * writer sets `user_id` from a `tmn.` sub, so a buyer's row has none unless
 * a claim-attach gave it the claimant (#3103). The accounts and members are
 * stored as `usermycashbacks` and `users` hold them. The entry it leads to
 * never holds the search, a phone number, a name or a row. The export writes
 * one entry per file the same way, and one for a User ID search, with the
 * number of rows in the file.
 */
describe("Transactions search by a person's own data (#5341)", () => {
  const bought = (
    tail: string,
    days: number,
    affSub1: string,
    offerName: string,
    owner?: string,
  ): Doc => {
    const row: Doc = {
      ...storedConversion(tail, daysAgo(days)),
      aff_sub1: affSub1,
      offer_name: offerName,
    };
    if (owner) row.user_id = new Types.ObjectId(owner);
    else delete row.user_id;
    return row;
  };
  /**
   * c21, c22 and c25 are MyCashback buyers' rows, known only by the phone
   * sub: no `user_id`, as ingestion stores them. c23 is a member's own
   * purchase and c24 a guest click: no phone in either sub.
   */
  const PHONE_ROWS: Doc[] = [
    bought('c21', 4, 'tmn.0812345678', 'Grab'),
    bought('c22', 2, 'tmn.0898765432', 'Lazada TH'),
    bought('c23', 1, `user_id:${member(12)}`, 'Shopee TH', member(12)),
    bought('c24', 3, 'user_id:guest', 'Klook'),
    bought('c25', 10, 'tmn.0811111111', 'Agoda'),
  ];
  /** The buyers' rows alone, c21, c22 and c25: Grab, Lazada TH and Agoda. */
  const BUYER_ROWS = PHONE_ROWS.filter((row) =>
    String(row.aff_sub1).startsWith('tmn.'),
  );
  /**
   * The people `BUYER_ROWS` name, in the page's order: each buyer's
   * MyCashback account, and the member who linked it.
   */
  const EVERY_BUYER = [id('a22'), member(11), id('a21'), id('a25'), member(13)];
  /**
   * #5536: searches that are only a piece of `tmn.`, the prefix every phone
   * sub starts with, in either case: one character, two, three, or all of
   * it. Each matches every buyer's sub.
   */
  const PREFIX_PIECES = [
    ['"n"', 'n'],
    ['"T"', 'T'],
    ['"."', '.'],
    ['"tm"', 'tm'],
    ['"mn"', 'mn'],
    ['"n."', 'n.'],
    ['"tmn"', 'tmn'],
    ['"mn."', 'mn.'],
    ['"MN."', 'MN.'],
    ['"tmn."', 'tmn.'],
    ['"TMN."', 'TMN.'],
  ] as const;
  /** A buyer's MyCashback account (`usermycashbacks`): `buyerId` is the sub. */
  const account = (tail: string, buyerId: string): Doc => ({
    _id: oid(tail),
    buyerId,
    buyerToken: 'buyer-token',
    phoneNumber: buyerId.replace(/^\D+/, ''),
    firstName: 'Ann',
  });
  /** A member and the MyCashback accounts they linked (`users`). */
  const linked = (n: number, ...accountTails: string[]): Doc => ({
    _id: oid(String(n).padStart(3, '0')),
    email: `member${n}@example.com`,
    mycashback_linked_ids: accountTails.map(oid),
  });
  /** a21's buyer linked no member. Member 13 linked a25 and another account. */
  const ACCOUNTS: Doc[] = [
    account('a21', 'tmn.0812345678'),
    account('a22', 'tmn.0898765432'),
    account('a25', 'tmn.0811111111'),
  ];
  const LINKED: Doc[] = [
    linked(11, 'a22'),
    linked(13, 'a99', 'a25'),
    linked(17),
  ];
  const hex = (n: number) => n.toString(16).padStart(24, '0');
  const hexes = (from: number, to: number) =>
    Array.from({ length: to - from + 1 }, (_, i) => hex(from + i));
  /**
   * 250 withdrawals whose account name holds "krit", member n's the nth
   * newest. Stored oldest first, so rows answered in stored order are not
   * the page's.
   */
  const NAMESAKES: Doc[] = Array.from({ length: 250 }, (_, i) => {
    const n = 250 - i;
    return {
      ...storedWithdrawal('d12', at(-n * MINUTE)),
      _id: new Types.ObjectId(hex(1000 + n)),
      user_id: new Types.ObjectId(hex(n)),
      account_name: 'Krit Sombat',
    };
  });
  const TEXT = (search: string) => ({
    $regex: escapeRegexLiteral(search),
    $options: 'i',
  });
  const over = (
    conversionDocs: readonly Doc[] = PHONE_ROWS,
    withdrawDocs: readonly Doc[] = WITHDRAWS,
    accountDocs: readonly Doc[] = ACCOUNTS,
    memberDocs: readonly Doc[] = LINKED,
  ) => harness(conversionDocs, withdrawDocs, accountDocs, memberDocs);
  /** The list read, then the check of the rows it returned, as the controller runs them. */
  const matchesOf = async (
    query: ListQuery,
    access: AdminGeoAccess = HQ_ACCESS,
    conversionDocs?: readonly Doc[],
    withdrawDocs?: readonly Doc[],
    accountDocs?: readonly Doc[],
    memberDocs?: readonly Doc[],
  ) => {
    const { service } = over(
      conversionDocs,
      withdrawDocs,
      accountDocs,
      memberDocs,
    );
    const page = await service.findAll(query, access, NOW);
    return service.personalDataMatchesOf(query.search, page.data);
  };

  it.each([
    ['part of a phone number', '0812', [id('a21')]],
    ['digits two numbers share', '081', [id('a21'), id('a25'), member(13)]],
    ['a whole phone number', '0898765432', [id('a22'), member(11)]],
    [
      'the sub prefix and digits every sub shares, in the order the page shows',
      'tmn.08',
      [id('a22'), member(11), id('a21'), id('a25'), member(13)],
    ],
    ['the prefix in upper case', 'TMN.0812', [id('a21')]],
  ])(
    "part of a MyCashback phone sub names the buyer's account and the member who linked it: %s",
    async (_label, search, subjectIds) => {
      await expect(matchesOf({ search, type: 'conversion' })).resolves.toEqual({
        subjectIds,
      });
    },
  );

  it.each([
    ['part of an account name, in any case', 'krit', [member(3)]],
    ['a whole account name', 'Tor Nakorn', [member(8)]],
    [
      'part of two account names, in the order the page shows',
      'ai',
      [member(5), member(6)],
    ],
  ])(
    'part of an account name names the members of its withdrawals: %s',
    async (_label, search, subjectIds) => {
      await expect(matchesOf({ search, type: 'withdrawal' })).resolves.toEqual({
        subjectIds,
      });
    },
  );

  it('reads both lists with no type: the people of each matching row in the order the page shows, each once', async () => {
    // "08" is in every phone sub, and in the account name of member 11's own
    // withdrawal (a shop's account), the newest row: member 11 is named
    // there, not again.
    const namesake = {
      ...storedWithdrawal('d11', daysAgo(1)),
      user_id: oid('011'),
      account_name: 'Nok Siri Shop 08',
    };
    await expect(
      matchesOf({ search: '08' }, HQ_ACCESS, PHONE_ROWS, [namesake]),
    ).resolves.toEqual({
      subjectIds: [member(11), id('a22'), id('a21'), id('a25'), member(13)],
    });
  });

  it('#5536: "n" names only the member of the withdrawal it finds by its account name, never a buyer', async () => {
    // "n" is in every phone sub's prefix, which names no buyer, and in Tor
    // Nakorn. The list also finds two withdrawals by their bank name: they
    // name no one.
    await expect(matchesOf({ search: 'n' })).resolves.toEqual({
      subjectIds: [member(8)],
    });
  });

  it('names exactly the members whose rows the read returned: a deep page, page 1 and a file', async () => {
    const { service } = over([], NAMESAKES);
    const shown = async (page: string) => {
      const answer = await service.findAll(
        { search: 'krit', type: 'withdrawal', page, limit: '20' },
        HQ_ACCESS,
        NOW,
      );
      const match = await service.personalDataMatchesOf('krit', answer.data);
      return {
        shown: answer.data.map((row) => row.user_id),
        named: match?.subjectIds,
      };
    };
    // Page 12 shows rows 221 to 240: their members, and no one else.
    await expect(shown('12')).resolves.toEqual({
      shown: hexes(221, 240),
      named: hexes(221, 240),
    });
    // Page 1 shows 20 rows: 20 members, not the 250 the search matched.
    await expect(shown('1')).resolves.toEqual({
      shown: hexes(1, 20),
      named: hexes(1, 20),
    });
    // The file holds the newest 100 rows: their 100 members.
    const file = await service.exportCsv({ search: 'krit' }, HQ_ACCESS, NOW);
    expect(file.rowCount).toBe(100);
    await expect(
      service.personalDataMatchesOf('krit', file.rows),
    ).resolves.toEqual({ subjectIds: hexes(1, 100) });
  });

  it("names a mixed file's people in the file's order, its withdrawals' members included", async () => {
    // 80 buyers bought in the last 80 minutes, each with an account a member
    // linked. 50 namesakes asked for a withdrawal before that. Stored oldest
    // first.
    const sub = (n: number) => `tmn.08${String(n).padStart(8, '0')}`;
    const buyers = Array.from({ length: 80 }, (_, i) => i + 1);
    const requests = Array.from({ length: 50 }, (_, i) => i + 1);
    const conversionDocs = buyers
      .map((n) => ({
        ...bought('c00', 0, sub(n), 'Grab'),
        _id: new Types.ObjectId(hex(2000 + n)),
        datetime_conversion: at(-n * MINUTE),
        createdAt: at(-n * MINUTE),
      }))
      .reverse();
    const accountDocs = buyers.map((n) => ({
      _id: new Types.ObjectId(hex(3000 + n)),
      buyerId: sub(n),
    }));
    const memberDocs = buyers.map((n) => ({
      _id: new Types.ObjectId(hex(4000 + n)),
      mycashback_linked_ids: [new Types.ObjectId(hex(3000 + n))],
    }));
    const withdrawDocs = requests
      .map((n) => ({
        ...storedWithdrawal('d00', at(-(80 + n) * MINUTE)),
        _id: new Types.ObjectId(hex(5000 + n)),
        user_id: new Types.ObjectId(hex(6000 + n)),
        account_name: 'Nok Siri Shop 08',
      }))
      .reverse();
    const { service } = over(
      conversionDocs,
      withdrawDocs,
      accountDocs,
      memberDocs,
    );
    // "08" is in every phone sub and in each namesake's account name.
    const file = await service.exportCsv({ search: '08' }, HQ_ACCESS, NOW);
    expect(file.rowCount).toBe(100);
    await expect(
      service.personalDataMatchesOf('08', file.rows),
    ).resolves.toEqual({
      subjectIds: [
        ...buyers.flatMap((n) => [hex(3000 + n), hex(4000 + n)]),
        // The 20 withdrawals in the file; the 30 older ones are not in it.
        ...requests.slice(0, 20).map((n) => hex(6000 + n)),
      ],
    });
  });

  it.each([
    ['a bank name', 'Kasikorn'],
    ['a shop name', 'Shopee'],
    // The list finds the buyer's row by its shop name, not by the phone sub.
    ['the shop a buyer bought from', 'Grab'],
    ['part of the guest sentinel', 'guest'],
    ['the member tag prefix', 'user_id:'],
    ['part of a User ID', member(12).slice(0, 12)],
    ['digits in no phone sub', '777'],
    ['an email', 'ann@example.com'],
  ])('%s finds no one by their own data', async (_label, search) => {
    await expect(matchesOf({ search })).resolves.toBeNull();
  });

  it.each([
    ['no search', undefined],
    ['an empty search', ''],
    ['a whole User ID', member(3)],
    ['the stored form of one', ` user_id:${member(3)} `],
  ])('%s is not checked: null, and no read', async (_label, search) => {
    const { service, conversions, withdraws, accounts, members } = over();
    const rows = [
      { _id: id('c21'), type: 'conversion' as const },
      { _id: id('d01'), type: 'withdrawal' as const },
    ];
    await expect(
      service.personalDataMatchesOf(search, rows),
    ).resolves.toBeNull();
    for (const model of [conversions, withdraws, accounts, members]) {
      expect(model.find).not.toHaveBeenCalled();
    }
  });

  it('no row to check names no one, and reads nothing (a list page past the last one is checked by its count, below)', async () => {
    const { service, conversions, withdraws } = over();
    await expect(service.personalDataMatchesOf('krit', [])).resolves.toBeNull();
    expect(conversions.find).not.toHaveBeenCalled();
    expect(withdraws.find).not.toHaveBeenCalled();
  });

  it.each([
    [
      'a type that reads the other list',
      { search: 'krit', type: 'conversion' },
      null,
    ],
    [
      'the other list, for a phone',
      { search: '0898', type: 'withdrawal' },
      null,
    ],
    [
      'a status the row does not have',
      { search: 'krit', status: 'paid' },
      null,
    ],
    ['the status it has', { search: 'krit', status: 'pending' }, [member(3)]],
    ['a window the row is outside', { search: 'Ploy', range: '7d' }, null],
    [
      'a window the row is inside',
      { search: 'Ploy', range: '30d' },
      [member(5)],
    ],
    [
      'flagged, on a row that is not',
      { search: 'krit', flagged: 'true' },
      null,
    ],
    [
      'flagged, on a row that is',
      { search: 'Ploy', flagged: 'true' },
      [member(5)],
    ],
    ['a buyer row outside the window', { search: '0811', range: '7d' }, null],
    [
      'a buyer row inside it',
      { search: '0811', range: '30d' },
      [id('a25'), member(13)],
    ],
    ['a status no buyer row has', { search: '0898', status: 'approved' }, null],
  ])(
    "checks only the rows the list's own filter returned: %s",
    async (_label, query, subjectIds) => {
      await expect(matchesOf(query)).resolves.toEqual(
        subjectIds === null ? null : { subjectIds },
      );
    },
  );

  it("a Thai admin never finds another market's person by their own data; head office does", async () => {
    const withdrawDocs = [...WITHDRAWS, VN_WITHDRAWAL];
    await expect(
      matchesOf({ search: 'Nguyen' }, TH_ACCESS, PHONE_ROWS, withdrawDocs),
    ).resolves.toBeNull();
    await expect(
      matchesOf({ search: 'Nguyen' }, HQ_ACCESS, PHONE_ROWS, withdrawDocs),
    ).resolves.toEqual({ subjectIds: [member(10)] });
  });

  it('an admin with no country lists nothing, so nothing is checked or read', async () => {
    const none: AdminGeoAccess = {
      scope: { kind: 'country', countryCodes: [] },
      countrySet: [],
    };
    const { service, conversions, withdraws, accounts, members } = over();
    const page = await service.findAll({ search: 'krit' }, none, NOW);
    await expect(
      service.personalDataMatchesOf('krit', page.data),
    ).resolves.toBeNull();
    for (const model of [conversions, withdraws, accounts, members]) {
      expect(model.find).not.toHaveBeenCalled();
    }
  });

  it('reads each returned row again by its id, beside the search as the list reads it, for only the fields it names', async () => {
    const { service, conversions, withdraws, accounts, members } = over();
    await service.personalDataMatchesOf('0898', [
      { _id: id('c22'), type: 'conversion' },
      { _id: id('d04'), type: 'withdrawal' },
    ]);
    // By the returned ids, so the `_id` index answers: no scan, and no sort
    // or cap of its own (a read returns at most 100 rows).
    expect(conversions.finds).toEqual([
      {
        $and: [
          { _id: { $in: [oid('c22')] } },
          { aff_sub1: TEXT('0898') },
          { aff_sub1: /^\s*tmn\./i },
        ],
      },
    ]);
    expect(withdraws.finds).toEqual([
      {
        $and: [{ _id: { $in: [oid('d04')] } }, { account_name: TEXT('0898') }],
      },
    ]);
    expect(conversions.limits).toEqual([]);
    expect(withdraws.limits).toEqual([]);
    // Only the fields it names people by: no amount, account number or name.
    expect(conversions.projections).toEqual([{ user_id: 1, aff_sub1: 1 }]);
    expect(withdraws.projections).toEqual([{ user_id: 1 }]);
    // The buyer's account by its unique `buyerId`, and the member who linked
    // it through `uniq_user_mycashback_linked_id`: the index's partial filter
    // is in the query, so the index can answer it.
    expect(accounts.finds).toEqual([{ buyerId: { $in: ['tmn.0898765432'] } }]);
    expect(accounts.projections).toEqual([{ buyerId: 1 }]);
    expect(members.finds).toEqual([
      {
        'mycashback_linked_ids.0': { $exists: true },
        mycashback_linked_ids: { $in: [oid('a22')] },
      },
    ]);
    expect(members.projections).toEqual([{ mycashback_linked_ids: 1 }]);
  });

  it('reads the search as text, not as a pattern', async () => {
    // "Shopee 10.10" holds "0.1" as text, so the list finds this buyer's row
    // by its shop name. Its sub holds "081", which "0.1" matches only as a
    // pattern ("." as any character): read as text, it names no one.
    const sale = [bought('c38', 1, 'tmn.0812345678', 'Shopee 10.10')];
    expect(ids(await list({ search: '0.1' }, sale, []))).toEqual([id('c38')]);
    await expect(
      matchesOf({ search: '0.1' }, HQ_ACCESS, sale, []),
    ).resolves.toBeNull();
    // As text, ".0" is each phone sub's prefix dot and the phone's first
    // digit, so it names every buyer.
    await expect(matchesOf({ search: '.0' })).resolves.toEqual({
      subjectIds: EVERY_BUYER,
    });
    await expect(matchesOf({ search: '(' })).resolves.toBeNull();
  });

  it('reads the search as text against the account name of a row the list finds by its bank name', async () => {
    // The list finds this row by its bank name. As a pattern, "." would also
    // match the account name, and "(" would not read at all.
    const withdrawDocs = [
      {
        ...storedWithdrawal('d13', daysAgo(1)),
        user_id: oid('016'),
        account_name: 'Krit Sombat',
        bank_name: 'K. Bank (TH)',
      },
    ];
    for (const search of ['.', '(']) {
      const answer = await list({ search }, [], withdrawDocs);
      expect(ids(answer)).toEqual([id('d13')]);
      await expect(
        matchesOf({ search }, HQ_ACCESS, [], withdrawDocs),
      ).resolves.toBeNull();
    }
  });

  it('reads the search as the list does, untrimmed', async () => {
    // The list finds this row by " krit" in its bank name. Its account name
    // holds "krit", not " krit", so it is not found by the person's name.
    const withdrawDocs = [
      {
        ...storedWithdrawal('d14', daysAgo(1)),
        user_id: oid('018'),
        account_name: 'Krit Sombat',
        bank_name: 'Bank krit',
      },
    ];
    const answer = await list({ search: ' krit' }, [], withdrawDocs);
    expect(ids(answer)).toEqual([id('d14')]);
    await expect(
      matchesOf({ search: ' krit' }, HQ_ACCESS, [], withdrawDocs),
    ).resolves.toBeNull();
    await expect(
      matchesOf({ search: 'krit' }, HQ_ACCESS, [], withdrawDocs),
    ).resolves.toEqual({ subjectIds: [member(18)] });
  });

  it('a phone sub stored with its prefix in upper case or after spaces is still one, and names its account', async () => {
    const conversionDocs = [
      bought('c26', 1, ' TMN.0822222222', 'Grab'),
      // The prefix must lead the sub: "tmn." inside another sub is not one.
      bought('c27', 2, 'ref.tmn.0833333333', 'Grab'),
    ];
    const { service, accounts } = over(
      conversionDocs,
      [],
      [account('a26', 'tmn.0822222222'), account('a27', 'ref.tmn.0833333333')],
      [linked(14, 'a26'), linked(15, 'a27')],
    );
    const page = await service.findAll({ search: '08' }, HQ_ACCESS, NOW);
    expect(ids(page)).toEqual([id('c26'), id('c27')]);
    await expect(
      service.personalDataMatchesOf('08', page.data),
    ).resolves.toEqual({ subjectIds: [id('a26'), member(14)] });
    // The sub trimmed, as stored and in lower case: `buyerId` is the whole
    // sub, prefix included.
    expect(accounts.finds).toEqual([
      { buyerId: { $in: ['TMN.0822222222', 'tmn.0822222222'] } },
    ]);
  });

  it('names every account stored under one buyer key, and the member who linked each (review round 2)', async () => {
    // `buyerId` is unique as stored, so the same sub in upper and in lower
    // case can be two accounts. A sub in upper case reads both.
    const { service } = over(
      [bought('c34', 1, 'TMN.0866666666', 'Grab')],
      [],
      [account('a34', 'tmn.0866666666'), account('a35', 'TMN.0866666666')],
      [linked(20, 'a34'), linked(21, 'a35')],
    );
    const page = await service.findAll({ search: '0866' }, HQ_ACCESS, NOW);
    expect(ids(page)).toEqual([id('c34')]);
    const match = await service.personalDataMatchesOf('0866', page.data);
    // Mongo answers the two accounts in no set order: the set is pinned.
    expect([...(match?.subjectIds ?? [])].sort()).toEqual(
      [id('a34'), member(20), id('a35'), member(21)].sort(),
    );
  });

  /**
   * A buyer's Involve row held as `unattributed_manual_link` and then given
   * the member who filed a missing-order claim for it. The claim-attach
   * (#3103, `attachClaimMemberToUnattributedConversion`) is the one writer
   * that sets `user_id` on a buyer's row: it writes the claimant and
   * `attribution_source`, and leaves `aff_sub1` as the partner sent it.
   */
  const claimAttached = (tail: string, sub: string, claimant: string): Doc => ({
    ...bought(tail, 1, sub, 'Grab', claimant),
    attribution_source: 'member_claim',
    raw: { claim_attached_user_id: claimant, claim_attached_by: 'admin-7' },
  });

  it.each([
    [
      'a member other than the one who linked the account',
      member(16),
      [member(16), id('a29'), member(19)],
    ],
    [
      'the member who linked the account, named once',
      member(19),
      [member(19), id('a29')],
    ],
  ])(
    "a buyer's row a claim-attach gave %s names the claimant, then the account and who linked it",
    async (_label, claimant, subjectIds) => {
      await expect(
        matchesOf(
          { search: '0855' },
          HQ_ACCESS,
          [claimAttached('c29', 'tmn.0855555555', claimant)],
          [],
          [account('a29', 'tmn.0855555555')],
          [linked(19, 'a29')],
        ),
      ).resolves.toEqual({ subjectIds });
    },
  );

  it('a phone sub that names no stored account still matches, and names no one', async () => {
    const { service, members } = over([
      bought('c28', 1, 'tmn.0844444444', 'Grab'),
    ]);
    const page = await service.findAll({ search: '0844' }, HQ_ACCESS, NOW);
    expect(ids(page)).toEqual([id('c28')]);
    await expect(
      service.personalDataMatchesOf('0844', page.data),
    ).resolves.toEqual({ subjectIds: [] });
    // No account, so no member is looked up.
    expect(members.find).not.toHaveBeenCalled();
  });

  /**
   * #5341 review round 2: three purchases by one MyCashback buyer (the
   * review's probe). Two are approved, and the newest two are inside 7 days.
   */
  const REPEAT_BUYS: Doc[] = [
    {
      ...bought('c31', 1, 'tmn.0898765432', 'Grab'),
      conversion_status: 'approved',
    },
    bought('c32', 3, 'tmn.0898765432', 'Lazada TH'),
    {
      ...bought('c33', 20, 'tmn.0898765432', 'Agoda'),
      conversion_status: 'approved',
    },
  ];

  /**
   * Makes the model's reads with a projection fail. Those are the check's
   * own reads: the list reads every field, with none.
   */
  const failChecks = (model: ReturnType<typeof modelOver>, down: Error) => {
    const read = model.find.getMockImplementation();
    if (!read) throw new Error('the fake model has no find');
    model.find.mockImplementation((filter: Filter, projection?: Filter) => {
      const query = read(filter, projection);
      const fail = () => {
        query.exec = async () => {
          throw down;
        };
      };
      // The member read sends its projection through select(). The other
      // check reads still pass it as find's second argument.
      if (projection !== undefined) fail();
      const select = query.select as (fields: Filter) => typeof query;
      query.select = (fields: Filter) => {
        select(fields);
        fail();
        return query;
      };
      return query;
    });
  };

  describe('a list page past the last one is checked by its count (review round 2)', () => {
    /**
     * Such a page sends no row, but its count still says how many rows the
     * search finds under the list's filters. The list read, then the count
     * check, as the controller runs them on such a page.
     */
    const pastTheEnd = async (
      query: ListQuery,
      access: AdminGeoAccess = HQ_ACCESS,
      conversionDocs: readonly Doc[] = REPEAT_BUYS,
      withdrawDocs: readonly Doc[] = WITHDRAWS,
    ) => {
      const { service } = over(conversionDocs, withdrawDocs);
      const page = await service.findAll(query, access, NOW);
      return {
        sent: page.data.length,
        total: page.meta.total,
        counted: await service.countsPersonalData(query, access, NOW),
      };
    };

    it.each([
      [
        'a whole phone number, page 2 of 100 rows',
        { search: '0898765432', type: 'conversion', page: '2', limit: '100' },
        3,
      ],
      [
        'a whole phone number beside a status',
        { search: '0898765432', status: 'approved', page: '9', limit: '100' },
        2,
      ],
      [
        'a whole phone number beside a window',
        { search: '0898765432', range: '7d', page: '2' },
        2,
      ],
      ['part of a phone number', { search: '0898', page: '5' }, 3],
      [
        'a whole account name',
        { search: 'Krit Sombat', type: 'withdrawal', page: '50' },
        1,
      ],
      ['part of an account name', { search: 'krit', page: '50' }, 1],
    ])(
      '%s: no row is sent, and the count finds a person by their own data',
      async (_label, query, total) => {
        await expect(pastTheEnd(query)).resolves.toEqual({
          sent: 0,
          total,
          counted: true,
        });
      },
    );

    it.each([
      ['a bank name', { search: 'Kasikorn', page: '9' }, 2],
      ['a shop name', { search: 'Grab', page: '9' }, 1],
    ])(
      "%s: the count finds rows, and none by a person's own data",
      async (_label, query, total) => {
        await expect(pastTheEnd(query)).resolves.toEqual({
          sent: 0,
          total,
          counted: false,
        });
      },
    );

    /**
     * "Siam" finds a person by their own data in one row only, d21's account
     * name (in VN, 40 days ago, pending). It also finds a shop (c36) and a
     * bank (d22, paid and flagged), which name no one. Each filter keeps d21
     * in the count, or out of it.
     */
    const SIAM_CONVERSIONS: Doc[] = [
      bought('c36', 2, 'user_id:guest', 'Siam Paragon'),
    ];
    const SIAM_WITHDRAWS: Doc[] = [
      {
        ...storedWithdrawal('d21', daysAgo(40)),
        user_id: oid('021'),
        account_name: 'Siam Rattana',
        bank_name: 'Kasikorn Bank',
        market: 'VN',
      },
      {
        ...storedWithdrawal('d22', daysAgo(2)),
        user_id: oid('022'),
        account_name: 'Ann Lee',
        bank_name: 'Siam Commercial Bank',
        status: 'paid',
        flagged: true,
      },
    ];

    it.each([
      [
        'a status it does not have',
        { search: 'Siam', status: 'paid', page: '9' },
        HQ_ACCESS,
        1,
        false,
      ],
      [
        'the status it has',
        { search: 'Siam', status: 'pending', page: '9' },
        HQ_ACCESS,
        2,
        true,
      ],
      [
        'a window it is outside',
        { search: 'Siam', range: '7d', page: '9' },
        HQ_ACCESS,
        2,
        false,
      ],
      [
        'a window it is inside',
        { search: 'Siam', range: '90d', page: '9' },
        HQ_ACCESS,
        3,
        true,
      ],
      [
        'flagged, which it is not',
        { search: 'Siam', flagged: 'true', page: '9' },
        HQ_ACCESS,
        1,
        false,
      ],
      [
        'the other type',
        { search: 'Siam', type: 'conversion', page: '9' },
        HQ_ACCESS,
        1,
        false,
      ],
      [
        'its own type',
        { search: 'Siam', type: 'withdrawal', page: '9' },
        HQ_ACCESS,
        2,
        true,
      ],
      ['a Thai admin', { search: 'Siam', page: '9' }, TH_ACCESS, 2, false],
      ['head office', { search: 'Siam', page: '9' }, HQ_ACCESS, 3, true],
    ])(
      "reads the list's own filter: %s",
      async (_label, query, access, total, counted) => {
        await expect(
          pastTheEnd(query, access, SIAM_CONVERSIONS, SIAM_WITHDRAWS),
        ).resolves.toEqual({ sent: 0, total, counted });
      },
    );

    it("reads at most one row of each list, only its id, by the list's own filter beside the clause that finds a person by their own data", async () => {
      const { service, conversions, withdraws, accounts, members } = over();
      const query = {
        search: '0898',
        status: 'pending',
        range: '30d',
        flagged: 'true',
        page: '9',
      };
      await service.findAll(query, TH_ACCESS, NOW);
      const [conversionList] = conversions.finds;
      const [withdrawalList] = withdraws.finds;
      await service.countsPersonalData(query, TH_ACCESS, NOW);
      expect(conversions.finds).toEqual([
        conversionList,
        {
          $and: [
            conversionList,
            { aff_sub1: TEXT('0898') },
            { aff_sub1: /^\s*tmn\./i },
          ],
        },
      ]);
      expect(withdraws.finds).toEqual([
        withdrawalList,
        { $and: [withdrawalList, { account_name: TEXT('0898') }] },
      ]);
      // The list asks for skip + limit rows; the count check for one.
      expect(conversions.limits).toEqual([180, 1]);
      expect(withdraws.limits).toEqual([180, 1]);
      expect(conversions.projections).toEqual([{ _id: 1 }]);
      expect(withdraws.projections).toEqual([{ _id: 1 }]);
      // It names no one, so it reads no account and no member.
      expect(accounts.find).not.toHaveBeenCalled();
      expect(members.find).not.toHaveBeenCalled();
    });

    it('reads the window at the clock it is given, the one the list read', async () => {
      // A buyer's row at the 7D window's start, 00:00 on 24/10 in Bangkok:
      // inside the window at NOW and to the end of 30/10, outside it from
      // 00:00 on 31/10, when 7D starts at 00:00 on 25/10 (#5540).
      const edge: Doc[] = [
        {
          ...bought('c37', 0, 'tmn.0898765432', 'Grab'),
          datetime_conversion: WINDOW_START['7d'],
        },
      ];
      const query = { search: '0898', range: '7d', page: '2' };
      await expect(pastTheEnd(query, HQ_ACCESS, edge, [])).resolves.toEqual({
        sent: 0,
        total: 1,
        counted: true,
      });
      const { service } = over(edge, []);
      await expect(
        service.countsPersonalData(
          query,
          HQ_ACCESS,
          new Date('2026-10-30T16:59:59.999Z'),
        ),
      ).resolves.toBe(true);
      await expect(
        service.countsPersonalData(
          query,
          HQ_ACCESS,
          new Date('2026-10-30T17:00:00.000Z'),
        ),
      ).resolves.toBe(false);
    });

    it.each([
      ['no search', {}],
      ['an empty search', { search: '' }],
      ['a whole User ID', { search: member(3) }],
      ['the stored form of one', { search: ` user_id:${member(3)} ` }],
    ])(
      '%s is not checked by its count: false, and no read',
      async (_label, query) => {
        const { service, conversions, withdraws } = over();
        await expect(
          service.countsPersonalData({ ...query, page: '9' }, HQ_ACCESS, NOW),
        ).resolves.toBe(false);
        expect(conversions.find).not.toHaveBeenCalled();
        expect(withdraws.find).not.toHaveBeenCalled();
      },
    );

    it('an admin with no country lists nothing, so the count is not checked', async () => {
      const none: AdminGeoAccess = {
        scope: { kind: 'country', countryCodes: [] },
        countrySet: [],
      };
      const { service, conversions, withdraws } = over();
      await expect(
        service.countsPersonalData({ search: 'krit', page: '9' }, none, NOW),
      ).resolves.toBe(false);
      expect(conversions.find).not.toHaveBeenCalled();
      expect(withdraws.find).not.toHaveBeenCalled();
    });
  });

  describe('fails closed: a read the check cannot make fails the check (review round 2)', () => {
    const down = new Error('read unavailable');
    /**
     * "0898" finds both rows by their own data: the buyer's phone sub, and a
     * shop's account name that holds the same digits.
     */
    const SHOP = {
      ...storedWithdrawal('d15', daysAgo(1)),
      user_id: oid('015'),
      account_name: 'Siri Shop 0898',
    };
    const BOTH_KINDS = [
      { _id: id('c22'), type: 'conversion' as const },
      { _id: id('d15'), type: 'withdrawal' as const },
    ];

    it.each([
      ['the rows of conversions', 'conversions'],
      ['the rows of withdrawals', 'withdraws'],
      ['the MyCashback accounts', 'accounts'],
      ['the members who linked them', 'members'],
    ] as const)(
      'if the check cannot read %s, it fails instead of naming fewer people',
      async (_label, failing) => {
        const models = over(PHONE_ROWS, [SHOP]);
        await expect(
          models.service.personalDataMatchesOf('0898', BOTH_KINDS),
        ).resolves.toEqual({
          subjectIds: [id('a22'), member(11), member(15)],
        });
        failChecks(models[failing], down);
        await expect(
          models.service.personalDataMatchesOf('0898', BOTH_KINDS),
        ).rejects.toBe(down);
      },
    );

    it.each([
      ['conversions', 'conversions', { search: '0898', page: '9' }],
      ['withdrawals', 'withdraws', { search: 'krit', page: '9' }],
    ] as const)(
      'if the count check cannot read the %s, it fails instead of answering no',
      async (_label, failing, query) => {
        const models = over(REPEAT_BUYS, WITHDRAWS);
        await expect(
          models.service.countsPersonalData(query, HQ_ACCESS, NOW),
        ).resolves.toBe(true);
        failChecks(models[failing], down);
        await expect(
          models.service.countsPersonalData(query, HQ_ACCESS, NOW),
        ).rejects.toBe(down);
      },
    );
  });

  /**
   * #5536 (founder decision, 4 Nov 2026, batch 4 item 10): a buyer's row is
   * found by its phone sub only when the search is more than a piece of
   * `tmn.`, the prefix every phone sub starts with. A piece of it matches
   * every buyer's sub, so it would name every buyer on the page: it names
   * none, and no buyer's row is read again. A search that reaches the phone
   * still names the buyers it finds, even one digit (R160: in effect, the
   * search holds a digit), so "0" names every buyer whose phone holds a 0.
   * The one helper that holds the rule (`ownDataClauses`) checks the list's
   * page, its count past the last page and the export.
   */
  describe('a search that is only a piece of the tmn. prefix finds no buyer by their phone (#5536)', () => {
    it.each(PREFIX_PIECES)(
      "%s lists every buyer's row, names none of them, and reads no buyer's row again",
      async (_label, search) => {
        const { service, conversions, accounts, members } = over(
          BUYER_ROWS,
          [],
        );
        const page = await service.findAll({ search }, HQ_ACCESS, NOW);
        // The list still finds each buyer's row by the prefix.
        expect(ids(page)).toEqual([id('c22'), id('c21'), id('c25')]);
        await expect(
          service.personalDataMatchesOf(search, page.data),
        ).resolves.toBeNull();
        // The list's own read only: no row is read again by its id, and no
        // account or member is looked up.
        expect(conversions.find).toHaveBeenCalledTimes(1);
        expect(accounts.find).not.toHaveBeenCalled();
        expect(members.find).not.toHaveBeenCalled();
      },
    );

    it.each([
      ['"tmn.0812", the prefix and part of a phone,', 'tmn.0812', [id('a21')]],
      ['"0812", part of a phone,', '0812', [id('a21')]],
      ['"TMN.0812", the prefix in upper case,', 'TMN.0812', [id('a21')]],
      ['"0", one digit every phone holds,', '0', EVERY_BUYER],
      ['"8", one digit every phone holds,', '8', EVERY_BUYER],
      ['"9", one digit one phone holds,', '9', [id('a22'), member(11)]],
    ])(
      '%s reaches the phone, and still names the buyers it finds',
      async (_label, search, subjectIds) => {
        await expect(
          matchesOf({ search }, HQ_ACCESS, BUYER_ROWS, []),
        ).resolves.toEqual({ subjectIds });
      },
    );

    it('a one-letter search, or ".", never names every row: a page of 100 buyers names none of them', async () => {
      // 100 buyers, each with an account a member linked: a page that named
      // them all would name 200 people.
      const sub = (n: number) => `tmn.08${String(n).padStart(8, '0')}`;
      const buyers = Array.from({ length: 100 }, (_, i) => i + 1);
      const { service, conversions } = over(
        buyers.map((n) => ({
          ...bought('c00', 0, sub(n), 'Grab'),
          _id: new Types.ObjectId(hex(2000 + n)),
          datetime_conversion: at(-n * MINUTE),
        })),
        [],
        buyers.map((n) => ({
          _id: new Types.ObjectId(hex(3000 + n)),
          buyerId: sub(n),
        })),
        buyers.map((n) => ({
          _id: new Types.ObjectId(hex(4000 + n)),
          mycashback_linked_ids: [new Types.ObjectId(hex(3000 + n))],
        })),
      );
      // An empty search is not checked at all ("is not checked", above).
      for (const search of ['t', 'm', 'n', 'T', '.']) {
        const page = await service.findAll(
          { search, limit: '100' },
          HQ_ACCESS,
          NOW,
        );
        expect(page.data).toHaveLength(100);
        await expect(
          service.personalDataMatchesOf(search, page.data),
        ).resolves.toBeNull();
      }
      // The list's own reads only: no row was read again by its id.
      expect(conversions.projections).toEqual([]);
      // A search that reaches the phone names every buyer it finds.
      const page = await service.findAll(
        { search: '08', limit: '100' },
        HQ_ACCESS,
        NOW,
      );
      await expect(
        service.personalDataMatchesOf('08', page.data),
      ).resolves.toEqual({
        subjectIds: buyers.flatMap((n) => [hex(3000 + n), hex(4000 + n)]),
      });
    });

    it('a blank search, or a piece of the prefix with spaces, names no buyer, even one whose sub is stored after spaces', async () => {
      const { service } = over(
        [bought('c26', 1, '   TMN.0822222222', 'Grab')],
        [],
        [account('a26', 'tmn.0822222222')],
        [linked(14, 'a26')],
      );
      for (const search of ['   ', ' t', '  TMN.']) {
        const page = await service.findAll({ search }, HQ_ACCESS, NOW);
        // The list finds the row by the spaces and the prefix.
        expect(ids(page)).toEqual([id('c26')]);
        await expect(
          service.personalDataMatchesOf(search, page.data),
        ).resolves.toBeNull();
      }
      // The same spaces and prefix with part of the phone name the buyer.
      const page = await service.findAll(
        { search: '  TMN.08' },
        HQ_ACCESS,
        NOW,
      );
      await expect(
        service.personalDataMatchesOf('  TMN.08', page.data),
      ).resolves.toEqual({ subjectIds: [id('a26'), member(14)] });
    });

    it.each(PREFIX_PIECES)(
      "past the last page, %s counts no buyer's row by the phone, and reads none",
      async (_label, search) => {
        const { service, conversions } = over(REPEAT_BUYS, []);
        const query = { search, type: 'conversion', page: '9' };
        const page = await service.findAll(query, HQ_ACCESS, NOW);
        // No row is sent, and the list counts the buyer's three rows.
        expect(page.data).toEqual([]);
        expect(page.meta.total).toBe(3);
        await expect(
          service.countsPersonalData(query, HQ_ACCESS, NOW),
        ).resolves.toBe(false);
        // The list's own read only.
        expect(conversions.find).toHaveBeenCalledTimes(1);
        // The prefix and part of the phone still count.
        await expect(
          service.countsPersonalData(
            { ...query, search: 'tmn.0898' },
            HQ_ACCESS,
            NOW,
          ),
        ).resolves.toBe(true);
      },
    );

    it.each([
      ['"0"', '0'],
      ['"8"', '8'],
    ])(
      "past the last page, a one-digit search %s still counts the buyer's rows",
      async (_label, search) => {
        const { service } = over(REPEAT_BUYS, []);
        const query = { search, type: 'conversion', page: '9' };
        const page = await service.findAll(query, HQ_ACCESS, NOW);
        expect(page.data).toEqual([]);
        expect(page.meta.total).toBe(3);
        await expect(
          service.countsPersonalData(query, HQ_ACCESS, NOW),
        ).resolves.toBe(true);
      },
    );
  });

  describe('behind the real controller', () => {
    const ADMIN_REQ = {
      user: { sub: 'admin-1', email: 'ops@gogocash.co', role: 'support' },
    };
    const ADMIN = { actor_id: 'admin-1', actor_label: 'ops@gogocash.co' };
    const OWN_DATA =
      'Searched transactions by a MyCashback phone or an account name';
    const EXPORTED_OWN_DATA =
      'Exported transactions searched by a MyCashback phone or an account name';
    const readsOver = (
      conversionDocs?: readonly Doc[],
      withdrawDocs?: readonly Doc[],
    ) => {
      const appendRead = jest.fn(async (_entry: unknown) => undefined);
      const { service } = over(conversionDocs, withdrawDocs);
      const controller = new TransactionsController(
        service,
        { appendRead } as never,
        { resolveFromRequest: async () => HQ_ACCESS } as never,
      );
      const entries = () => appendRead.mock.calls.map(([entry]) => entry);
      return { controller, service, entries };
    };
    const exported = async (
      query: ListQuery,
      conversionDocs?: readonly Doc[],
      withdrawDocs?: readonly Doc[],
    ) => {
      const reads = readsOver(conversionDocs, withdrawDocs);
      const res = { setHeader: jest.fn(), send: jest.fn() };
      await reads.controller.exportCsv(
        query as never,
        res as never,
        ADMIN_REQ as never,
      );
      return { ...reads, csv: String(res.send.mock.calls[0]?.[0] ?? '') };
    };

    it('part of an account name lists the withdrawal and writes one entry naming its member, never the name', async () => {
      const { controller, entries } = readsOver();
      const answer = await controller.findAll(
        { search: 'krit' } as never,
        ADMIN_REQ as never,
      );
      expect(ids(answer)).toEqual([id('d01')]);
      expect(entries()).toEqual([
        {
          ...ADMIN,
          action: 'transaction.member_searched',
          entity_type: 'user',
          summary: OWN_DATA,
          metadata: {
            result_count: 1,
            page: 1,
            limit: 20,
            query_kind: 'text',
            query_len: 4,
            subject_ids: [member(3)],
          },
        },
      ]);
      const written = JSON.stringify(entries());
      for (const shown of ['krit', 'Krit', 'Sombat', 'Kasikorn', id('d01')]) {
        expect(written).not.toContain(shown);
      }
    });

    it("a whole phone number lists the buyer's row and names the buyer's MyCashback account, never the number", async () => {
      const { controller, entries } = readsOver();
      const answer = await controller.findAll(
        { search: '0812345678' } as never,
        ADMIN_REQ as never,
      );
      expect(ids(answer)).toEqual([id('c21')]);
      // The buyer linked no member, so the account is the one named.
      expect(entries()).toEqual([
        {
          ...ADMIN,
          action: 'transaction.member_searched',
          entity_type: 'user',
          summary: OWN_DATA,
          metadata: {
            result_count: 1,
            page: 1,
            limit: 20,
            query_kind: 'phone',
            query_len: 10,
            subject_ids: [id('a21')],
          },
        },
      ]);
      const written = JSON.stringify(entries());
      for (const shown of ['0812', 'tmn.', 'Ann', 'buyer-token', id('c21')]) {
        expect(written).not.toContain(shown);
      }
    });

    it("part of a phone sub names the buyer's account and the member who linked it", async () => {
      const { controller, entries } = readsOver();
      await controller.findAll({ search: '0898' } as never, ADMIN_REQ as never);
      expect(entries()).toEqual([
        expect.objectContaining({
          action: 'transaction.member_searched',
          metadata: expect.objectContaining({
            subject_ids: [id('a22'), member(11)],
          }),
        }),
      ]);
    });

    it('a deep page writes one entry naming exactly the members it shows', async () => {
      const { controller, entries } = readsOver([], NAMESAKES);
      const answer = await controller.findAll(
        {
          search: 'krit',
          type: 'withdrawal',
          page: '12',
          limit: '20',
        } as never,
        ADMIN_REQ as never,
      );
      expect(answer.data.map((row) => row.user_id)).toEqual(hexes(221, 240));
      expect(entries()).toEqual([
        {
          ...ADMIN,
          action: 'transaction.member_searched',
          entity_type: 'user',
          summary: OWN_DATA,
          metadata: {
            result_count: 250,
            page: 12,
            limit: 20,
            query_kind: 'text',
            query_len: 4,
            subject_ids: hexes(221, 240),
          },
        },
      ]);
    });

    it("the page's count read of one row names only that row's member", async () => {
      // The admin page counts each frame with one row (`countQuery`); the
      // row is sent, so its member is named, and no one else.
      const { controller, entries } = readsOver([], NAMESAKES);
      await controller.findAll(
        { search: 'krit', type: 'withdrawal', page: '1', limit: '1' } as never,
        ADMIN_REQ as never,
      );
      expect(entries()).toEqual([
        {
          ...ADMIN,
          action: 'transaction.member_searched',
          entity_type: 'user',
          summary: OWN_DATA,
          metadata: {
            result_count: 250,
            page: 1,
            limit: 1,
            query_kind: 'text',
            query_len: 4,
            subject_ids: [hex(1)],
          },
        },
      ]);
    });

    it.each([
      ['a bank name', 'Kasikorn', [id('d01'), id('d03')]],
      ['a shop name', 'Shopee', [id('c23')]],
      ['part of the guest sentinel', 'guest', [id('c24')]],
    ])(
      'a search by %s lists its rows and writes no entry',
      async (_label, search, rows) => {
        const { controller, entries } = readsOver();
        const answer = await controller.findAll(
          { search } as never,
          ADMIN_REQ as never,
        );
        expect(ids(answer)).toEqual(rows);
        expect(entries()).toEqual([]);
      },
    );

    it.each(PREFIX_PIECES)(
      "#5536: a search of %s lists the buyers' rows, and writes no entry",
      async (_label, search) => {
        const { controller, entries } = readsOver(BUYER_ROWS, []);
        const answer = await controller.findAll(
          { search } as never,
          ADMIN_REQ as never,
        );
        expect(ids(answer)).toEqual([id('c22'), id('c21'), id('c25')]);
        expect(entries()).toEqual([]);
      },
    );

    it.each(PREFIX_PIECES)(
      "#5536: an export searched by %s holds the buyers' rows, and writes no entry",
      async (_label, search) => {
        const { csv, entries } = await exported({ search }, BUYER_ROWS, []);
        expect(csvIds(csv)).toEqual([id('c22'), id('c21'), id('c25')]);
        expect(entries()).toEqual([]);
      },
    );

    /**
     * #5536: searches that reach the phone, the rows they find, and the
     * people those rows name. R160: one digit reaches the phone, and "0" is
     * in every buyer's phone.
     */
    const REACHING: [string, string, string[], string[]][] = [
      [
        '"tmn.0812", the prefix and part of a phone,',
        'tmn.0812',
        [id('c21')],
        [id('a21')],
      ],
      ['"0812", part of a phone,', '0812', [id('c21')], [id('a21')]],
      [
        '"0", one digit every phone holds,',
        '0',
        [id('c22'), id('c21'), id('c25')],
        EVERY_BUYER,
      ],
      [
        '"9", one digit one phone holds,',
        '9',
        [id('c22')],
        [id('a22'), member(11)],
      ],
    ];

    it.each(REACHING)(
      '#5536: a search of %s writes one entry on the list, naming the buyers it finds',
      async (_label, search, rows, subjectIds) => {
        const { controller, entries } = readsOver(BUYER_ROWS, []);
        const answer = await controller.findAll(
          { search } as never,
          ADMIN_REQ as never,
        );
        expect(ids(answer)).toEqual(rows);
        expect(entries()).toEqual([
          {
            ...ADMIN,
            action: 'transaction.member_searched',
            entity_type: 'user',
            summary: OWN_DATA,
            metadata: {
              result_count: rows.length,
              page: 1,
              limit: 20,
              query_kind: 'text',
              query_len: search.length,
              subject_ids: subjectIds,
            },
          },
        ]);
      },
    );

    it.each(REACHING)(
      '#5536: an export searched by %s writes one entry, naming the buyers in the file',
      async (_label, search, rows, subjectIds) => {
        const { csv, entries } = await exported({ search }, BUYER_ROWS, []);
        expect(csvIds(csv)).toEqual(rows);
        expect(entries()).toEqual([
          {
            ...ADMIN,
            action: 'transaction.member_exported',
            entity_type: 'user',
            summary: EXPORTED_OWN_DATA,
            metadata: {
              result_count: rows.length,
              query_kind: 'text',
              query_len: search.length,
              subject_ids: subjectIds,
            },
          },
        ]);
      },
    );

    it('a whole User ID is not checked, and still writes exactly one entry naming the member', async () => {
      const { controller, service, entries } = readsOver();
      const check = jest.spyOn(service, 'personalDataMatchesOf');
      await controller.findAll(
        { search: member(12) } as never,
        ADMIN_REQ as never,
      );
      expect(check).not.toHaveBeenCalled();
      expect(entries()).toEqual([
        {
          ...ADMIN,
          action: 'transaction.member_searched',
          entity_type: 'user',
          entity_id: member(12),
          summary: 'Searched transactions by User ID',
          metadata: {
            result_count: 1,
            page: 1,
            limit: 20,
            query_kind: 'objectid',
            query_len: 24,
            subject_ids: [],
          },
        },
      ]);
    });

    describe('past the last page (review round 2)', () => {
      it('a whole phone number sends no row and writes one entry with the count, naming no one, never the number or a row', async () => {
        const { controller, entries } = readsOver(REPEAT_BUYS);
        const answer = await controller.findAll(
          {
            search: '0898765432',
            type: 'conversion',
            page: '2',
            limit: '100',
          } as never,
          ADMIN_REQ as never,
        );
        expect(answer).toEqual({
          data: [],
          meta: { total: 3, page: 2, limit: 100, totalPages: 1 },
        });
        expect(entries()).toEqual([
          {
            ...ADMIN,
            action: 'transaction.member_searched',
            entity_type: 'user',
            summary: OWN_DATA,
            metadata: {
              result_count: 3,
              page: 2,
              limit: 100,
              query_kind: 'phone',
              query_len: 10,
              subject_ids: [],
            },
          },
        ]);
        const written = JSON.stringify(entries());
        for (const shown of [
          '0898',
          'tmn.',
          id('c31'),
          id('c32'),
          id('c33'),
          id('a22'),
        ]) {
          expect(written).not.toContain(shown);
        }
      });

      it.each([
        [
          'an account name',
          { search: 'Krit Sombat', type: 'withdrawal', page: '50' },
          {
            result_count: 1,
            page: 50,
            limit: 20,
            query_kind: 'text',
            query_len: 11,
          },
        ],
        [
          'a phone number beside a status',
          {
            search: '0898765432',
            status: 'approved',
            page: '9',
            limit: '100',
          },
          {
            result_count: 2,
            page: 9,
            limit: 100,
            query_kind: 'phone',
            query_len: 10,
          },
        ],
      ])(
        '%s writes one entry with the count, naming no one',
        async (_label, query, counts) => {
          const { controller, entries } = readsOver(REPEAT_BUYS);
          const answer = await controller.findAll(
            query as never,
            ADMIN_REQ as never,
          );
          expect(answer.data).toEqual([]);
          expect(entries()).toEqual([
            {
              ...ADMIN,
              action: 'transaction.member_searched',
              entity_type: 'user',
              summary: OWN_DATA,
              metadata: { ...counts, subject_ids: [] },
            },
          ]);
        },
      );

      it.each([
        ['a bank name', { search: 'Kasikorn', page: '9' }],
        ['a shop name', { search: 'Grab', page: '9' }],
      ])(
        '%s writes no entry: its count finds no one by their own data',
        async (_label, query) => {
          const { controller, entries } = readsOver(REPEAT_BUYS);
          const answer = await controller.findAll(
            query as never,
            ADMIN_REQ as never,
          );
          expect(answer.data).toEqual([]);
          expect(answer.meta.total).toBeGreaterThan(0);
          expect(entries()).toEqual([]);
        },
      );

      it('a whole User ID is not checked by its count, and still writes its own entry', async () => {
        const { controller, service, entries } = readsOver(REPEAT_BUYS);
        const counted = jest.spyOn(service, 'countsPersonalData');
        await controller.findAll(
          { search: member(3), type: 'withdrawal', page: '50' } as never,
          ADMIN_REQ as never,
        );
        expect(counted).not.toHaveBeenCalled();
        expect(entries()).toEqual([
          {
            ...ADMIN,
            action: 'transaction.member_searched',
            entity_type: 'user',
            entity_id: member(3),
            summary: 'Searched transactions by User ID',
            metadata: {
              result_count: 1,
              page: 50,
              limit: 20,
              query_kind: 'objectid',
              query_len: 24,
              subject_ids: [],
            },
          },
        ]);
      });
    });

    it('an export searched by User ID writes one entry: the member and the rows in the file', async () => {
      const { csv, entries } = await exported({ search: member(3) });
      expect(csvIds(csv)).toEqual([id('d01')]);
      expect(entries()).toEqual([
        {
          ...ADMIN,
          action: 'transaction.member_exported',
          entity_type: 'user',
          entity_id: member(3),
          summary: 'Exported transactions searched by User ID',
          metadata: {
            result_count: 1,
            query_kind: 'objectid',
            query_len: 24,
            subject_ids: [],
          },
        },
      ]);
    });

    it('the count is the rows in the file, not the rows the search matched', async () => {
      // 150 purchases of member 001: the file holds 100.
      const { csv, entries } = await exported({ search: member(1) }, MANY, []);
      expect(csv.split('\n')).toHaveLength(101);
      expect(entries()).toEqual([
        expect.objectContaining({
          action: 'transaction.member_exported',
          entity_id: member(1),
          metadata: expect.objectContaining({ result_count: 100 }),
        }),
      ]);
    });

    it('an export searched by part of an account name writes one entry naming its member', async () => {
      const { csv, entries } = await exported({ search: 'krit' });
      expect(csvIds(csv)).toEqual([id('d01')]);
      expect(entries()).toEqual([
        {
          ...ADMIN,
          action: 'transaction.member_exported',
          entity_type: 'user',
          summary: EXPORTED_OWN_DATA,
          metadata: {
            result_count: 1,
            query_kind: 'text',
            query_len: 4,
            subject_ids: [member(3)],
          },
        },
      ]);
      expect(JSON.stringify(entries())).not.toContain('Sombat');
    });

    it("an export searched by part of a phone sub names the buyer's account and the member who linked it", async () => {
      const { csv, entries } = await exported({ search: '0898' });
      expect(csvIds(csv)).toEqual([id('c22')]);
      expect(entries()).toEqual([
        {
          ...ADMIN,
          action: 'transaction.member_exported',
          entity_type: 'user',
          summary: EXPORTED_OWN_DATA,
          metadata: {
            result_count: 1,
            query_kind: 'text',
            query_len: 4,
            subject_ids: [id('a22'), member(11)],
          },
        },
      ]);
    });

    it('an export names the members of the rows in the file, not of every row the search matched', async () => {
      const { csv, entries } = await exported(
        { search: 'krit' },
        [],
        NAMESAKES,
      );
      expect(csv.split('\n')).toHaveLength(101);
      expect(entries()).toEqual([
        {
          ...ADMIN,
          action: 'transaction.member_exported',
          entity_type: 'user',
          summary: EXPORTED_OWN_DATA,
          metadata: {
            result_count: 100,
            query_kind: 'text',
            query_len: 4,
            subject_ids: hexes(1, 100),
          },
        },
      ]);
    });

    it.each([
      ['no search', {}],
      ['a shop name', { search: 'Shopee' }],
      ['a bank name', { search: 'Kasikorn' }],
    ])('an export with %s writes no entry', async (_label, query) => {
      const { csv, entries } = await exported(query);
      expect(csv.split('\n')[0]).toBe(HEADER);
      expect(entries()).toEqual([]);
    });
  });

  describe('over HTTP, the real service behind the real controller: a check that cannot read answers 500 and writes nothing (review round 2)', () => {
    const allow = {
      canActivate: (context: {
        switchToHttp(): { getRequest(): Record<string, unknown> };
      }) => {
        context.switchToHttp().getRequest().user = {
          sub: 'admin-1',
          email: 'ops@gogocash.co',
          role: 'support',
        };
        return true;
      },
    };
    /** The real service over these rows; the check's reads of one model fail. */
    const serve = async (
      failing: 'conversions' | 'withdraws' | 'accounts' | null,
      conversionDocs?: readonly Doc[],
    ) => {
      const models = over(conversionDocs);
      if (failing) failChecks(models[failing], new Error('read unavailable'));
      const appendRead = jest.fn(async (_entry: unknown) => undefined);
      const moduleRef = await Test.createTestingModule({
        controllers: [TransactionsController],
        providers: [
          Reflector,
          { provide: TransactionsService, useValue: models.service },
          {
            provide: AdminScopeService,
            useValue: { resolveFromRequest: async () => HQ_ACCESS },
          },
          { provide: AdminActivityService, useValue: { appendRead } },
        ],
      })
        .overrideGuard(AuthAdminGuard)
        .useValue(allow)
        .overrideGuard(RolesGuard)
        .useValue(allow)
        .compile();
      const app = moduleRef.createNestApplication({ logger: false });
      app.useGlobalPipes(new ValidationPipe(GLOBAL_VALIDATION_PIPE_OPTIONS));
      await app.init();
      return { app, appendRead };
    };

    it.each([
      [
        'the list, its rows found by an account name',
        '/admin/transactions',
        { search: 'krit' },
        'withdraws',
        undefined,
      ],
      [
        "the list, its rows found by a phone sub, the buyer's account unread",
        '/admin/transactions',
        { search: '0898' },
        'accounts',
        undefined,
      ],
      [
        'the export, its rows found by an account name',
        '/admin/transactions/export',
        { search: 'krit' },
        'withdraws',
        undefined,
      ],
      [
        'the list past the last page, its count found by a phone sub',
        '/admin/transactions',
        { search: '0898765432', type: 'conversion', page: '2', limit: '100' },
        'conversions',
        REPEAT_BUYS,
      ],
    ] as const)(
      '%s: 200 and one entry when the check reads, 500 and none when it cannot',
      async (_label, path, query, failing, conversionDocs) => {
        const healthy = await serve(null, conversionDocs);
        try {
          await request(healthy.app.getHttpServer())
            .get(path)
            .query(query)
            .expect(200);
          expect(healthy.appendRead).toHaveBeenCalledTimes(1);
        } finally {
          await healthy.app.close();
        }
        const broken = await serve(failing, conversionDocs);
        try {
          const res = await request(broken.app.getHttpServer())
            .get(path)
            .query(query)
            .expect(500);
          expect(res.headers['content-type']).not.toContain('text/csv');
          expect(broken.appendRead).not.toHaveBeenCalled();
        } finally {
          await broken.app.close();
        }
      },
    );
  });
});
