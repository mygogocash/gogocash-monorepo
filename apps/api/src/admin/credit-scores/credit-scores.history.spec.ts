import 'reflect-metadata';
import {
  HttpException,
  INestApplication,
  ValidationPipe,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import {
  ADMIN_V2_SCORE_HISTORY_MONTH_MESSAGE,
  ADMIN_V2_SCORE_HISTORY_ORDER_MESSAGE,
  ADMIN_V2_SCORE_HISTORY_RANGE_MESSAGE,
  adminV2ScoreHistoryPath,
  type AdminV2ScoreHistoryPoint,
} from '@gogocash/contracts';
import { Types } from 'mongoose';
import request from 'supertest';

import { AuthAdminGuard } from 'src/admin/jwt-auth-admin.guard';
import { RolesGuard } from 'src/admin/roles.guard';
import { GLOBAL_VALIDATION_PIPE_OPTIONS } from 'src/common/validation-pipe.options';

import { AdminScopeService } from '../scope/admin-scope.service';
import { AdminActivityService } from '../activity/admin-activity.service';
import {
  ADMIN_GEO_OUT_OF_SCOPE,
  HQ_ACCESS,
  type AdminGeoAccess,
} from '../scope/admin-geo-scope';
import { CreditScoresController } from './credit-scores.controller';
import { CreditScoresService } from './credit-scores.service';
import { MongoCreditScoresAdapter } from './credit-scores.mongo.adapter';

/*
 * #3480 (BE-25, board 3A): a member's credit score by Bangkok month, built
 * from `creditscoreaudits`. The fake collections below evaluate the very
 * filters, sorts and projections the service sends (and throw on anything
 * else), so each test runs the real reads against stored rows. The fixture
 * member mirrors the admin mock's u1 (apps/admin/src/lib/mockAdminV2MembersQuest.ts).
 */

type Row = Record<string, unknown>;
type Read = {
  op: 'find' | 'findOne';
  filter: Row;
  sort?: Record<string, 1 | -1>;
  projection?: unknown;
  limit?: number;
};

const USER_ID = '665f0c0ffee0000000000001';
const OTHER_ID = '665f0c0ffee0000000000002';
const BAD_USER_ID_MESSAGE = 'The user id you provided is not valid.';

/** 12:00 on 31 October in Bangkok: the current month is 2026-10. */
const NOW = new Date('2026-10-31T05:00:00.000Z');

const TH_ONLY: AdminGeoAccess = {
  scope: { kind: 'country', countryCodes: ['TH'] },
  countrySet: ['TH'],
};

/** The fields one history read may return. */
const SCORE_FIELDS = [
  'previous_score',
  'new_score',
  'previous_tier',
  'new_tier',
  'createdAt',
];

const member = (fields: Row = {}): Row => ({
  _id: new Types.ObjectId(USER_ID),
  email: 'ann@gogocash.co',
  createdAt: new Date('2026-02-10T03:00:00.000Z'),
  credit_score: 200,
  credit_tier: 'Bronze',
  market: 'TH',
  ...fields,
});

let rowSeq = 0;
const auditRow = (
  at: string,
  previous_score: number,
  new_score: number,
  previous_tier: string,
  new_tier: string,
  userId = USER_ID,
): Row => ({
  // Ascending ids in insertion order, as MongoDB assigns them.
  _id: new Types.ObjectId(
    `66${String((rowSeq += 1)).padStart(22, '0')}`.slice(0, 24),
  ),
  user_id: new Types.ObjectId(userId),
  previous_score,
  new_score,
  previous_tier,
  new_tier,
  change_type: 'calculated',
  reason: 'auto_recompute_on_read',
  admin_id: null,
  score_breakdown: { final_score: new_score },
  createdAt: new Date(at),
});

/**
 * u1's three changes (the last at 00:30 Bangkok on 1 July, still 30 June in
 * UTC), plus another member's row the reads must never pick up.
 */
const U1_ROWS: Row[] = [
  auditRow('2026-04-05T02:00:00.000Z', 120, 260, 'Bronze', 'Silver'),
  auditRow('2026-06-20T09:30:00.000Z', 260, 240, 'Silver', 'Silver'),
  auditRow('2026-06-30T17:30:00.000Z', 240, 200, 'Silver', 'Bronze'),
  auditRow('2026-05-15T05:00:00.000Z', 900, 999, 'Gold', 'Platinum', OTHER_ID),
];

/* ---------- fake collections ---------- */

function sameId(a: unknown, b: unknown): boolean {
  return a != null && b != null && String(a) === String(b);
}

function matches(row: Row, filter: Row): boolean {
  return Object.entries(filter).every(([key, condition]) => {
    // `CreditScoreAudit.user_id` is an ObjectId path (#2867), so a real model
    // would cast a hex string here too. This fake is stricter on purpose: only
    // an ObjectId matches, so a service that sent a string would find no rows.
    if (key === 'user_id') {
      return (
        condition instanceof Types.ObjectId && sameId(row.user_id, condition)
      );
    }
    if (key !== 'createdAt') throw new Error(`fake: unsupported field ${key}`);
    const at = row.createdAt instanceof Date ? row.createdAt.getTime() : NaN;
    return Object.entries(condition as Row).every(([op, arg]) => {
      if (!(arg instanceof Date)) throw new Error(`fake: ${op} needs a Date`);
      const bound = arg.getTime();
      if (Number.isNaN(at)) return false;
      switch (op) {
        case '$lt':
          return at < bound;
        case '$lte':
          return at <= bound;
        case '$gt':
          return at > bound;
        case '$gte':
          return at >= bound;
        default:
          throw new Error(`fake: unsupported operator ${op}`);
      }
    });
  });
}

/** Included field names, `_id` counted unless the projection drops it. */
function includedFields(projection: unknown): string[] {
  if (projection === undefined) throw new Error('fake: unprojected read');
  const entries: Array<[string, boolean]> =
    typeof projection === 'string'
      ? projection
          .split(/\s+/)
          .filter(Boolean)
          .map((field) =>
            field.startsWith('-')
              ? [field.slice(1), false]
              : [field.replace(/^\+/, ''), true],
          )
      : Object.entries(projection as Row).map(([field, on]) => [
          field,
          Boolean(on),
        ]);
  const included = entries.filter(([, on]) => on).map(([field]) => field);
  const dropsId = entries.some(([field, on]) => field === '_id' && !on);
  return dropsId || included.includes('_id') ? included : ['_id', ...included];
}

function project(row: Row, projection: unknown): Row {
  return Object.fromEntries(
    includedFields(projection)
      .filter((field) => field in row)
      .map((field) => [field, row[field]]),
  );
}

function compareBy(sort: Record<string, 1 | -1>) {
  return (a: Row, b: Row): number => {
    for (const [field, direction] of Object.entries(sort)) {
      const left =
        a[field] instanceof Date
          ? (a[field] as Date).getTime()
          : String(a[field]);
      const right =
        b[field] instanceof Date
          ? (b[field] as Date).getTime()
          : String(b[field]);
      if (left < right) return -direction;
      if (left > right) return direction;
    }
    return 0;
  };
}

function fakeAuditModel(rows: Row[]) {
  const reads: Read[] = [];
  const query = (op: Read['op'], filter: Row) => {
    const read: Read = { op, filter };
    reads.push(read);
    const chain = {
      sort: (sort: Record<string, 1 | -1>) => {
        read.sort = sort;
        return chain;
      },
      select: (projection: unknown) => {
        read.projection = projection;
        return chain;
      },
      limit: (limit: number) => {
        read.limit = limit;
        return chain;
      },
      lean: () => chain,
      exec: async () => {
        if (!read.sort) throw new Error('fake: unsorted read');
        const found = rows
          .filter((row) => matches(row, filter))
          .sort(compareBy(read.sort))
          .slice(0, op === 'findOne' ? 1 : read.limit)
          .map((row) => project(row, read.projection));
        return op === 'findOne' ? (found[0] ?? null) : found;
      },
    };
    return chain;
  };
  return {
    reads,
    model: {
      find: jest.fn((filter: Row) => query('find', filter)),
      findOne: jest.fn((filter: Row) => query('findOne', filter)),
    },
  };
}

function fakeUserModel(users: Row[]) {
  const lookups: Array<{ id: unknown; projection?: unknown }> = [];
  return {
    lookups,
    model: {
      findById: jest.fn((id: unknown) => {
        const lookup: { id: unknown; projection?: unknown } = { id };
        lookups.push(lookup);
        const chain = {
          select: (projection: unknown) => {
            lookup.projection = projection;
            return chain;
          },
          lean: () => chain,
          exec: async () => {
            const user = users.find((row) => sameId(row._id, id));
            return user ? project(user, lookup.projection) : null;
          },
        };
        return chain;
      }),
    },
  };
}

function makeService(users: Row[] = [member()], rows: Row[] = U1_ROWS) {
  const audit = fakeAuditModel(rows);
  const user = fakeUserModel(users);
  const service = new CreditScoresService(
    user.model as never,
    {} as never,
    audit.model as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    new MongoCreditScoresAdapter(
      user.model as never,
      {} as never,
      audit.model as never,
      {} as never,
    ),
  );
  return { service, audit, user };
}

async function refusal(
  promise: Promise<unknown>,
): Promise<{ status: number; message: unknown }> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof HttpException) {
      const body = error.getResponse() as { message?: unknown };
      return { status: error.getStatus(), message: body.message };
    }
    throw error;
  }
  throw new Error('expected a refusal, got an answer');
}

const point = (
  month: string,
  score: number,
  tier: string,
  recorded: boolean,
): AdminV2ScoreHistoryPoint => ({ month, score, tier, recorded });

/* ---------- the answer ---------- */

describe('CreditScoresService.getScoreHistory (#3480)', () => {
  it('defaults to the account-open month through the current Bangkok month, one point per month, oldest first', async () => {
    const { service } = makeService();
    await expect(
      service.getScoreHistory(USER_ID, {}, HQ_ACCESS, NOW),
    ).resolves.toEqual({
      userId: USER_ID,
      from: '2026-02',
      to: '2026-10',
      accountOpenedMonth: '2026-02',
      points: [
        point('2026-02', 120, 'Bronze', false),
        point('2026-03', 120, 'Bronze', false),
        point('2026-04', 260, 'Silver', true),
        point('2026-05', 260, 'Silver', false),
        point('2026-06', 240, 'Silver', true),
        point('2026-07', 200, 'Bronze', true),
        point('2026-08', 200, 'Bronze', false),
        point('2026-09', 200, 'Bronze', false),
        point('2026-10', 200, 'Bronze', false),
      ],
    });
  });

  it('answers the ticket example: 2026-04 to 2026-09 is six points in month order', async () => {
    const { service } = makeService();
    const answer = await service.getScoreHistory(
      USER_ID,
      { from: '2026-04', to: '2026-09' },
      HQ_ACCESS,
      NOW,
    );
    expect(answer.from).toBe('2026-04');
    expect(answer.to).toBe('2026-09');
    expect(answer.points).toEqual([
      point('2026-04', 260, 'Silver', true),
      point('2026-05', 260, 'Silver', false),
      point('2026-06', 240, 'Silver', true),
      point('2026-07', 200, 'Bronze', true),
      point('2026-08', 200, 'Bronze', false),
      point('2026-09', 200, 'Bronze', false),
    ]);
  });

  it('answers one month when from and to are the same month', async () => {
    const { service } = makeService();
    const answer = await service.getScoreHistory(
      USER_ID,
      { from: '2026-06', to: '2026-06' },
      HQ_ACCESS,
      NOW,
    );
    expect(answer.points).toEqual([point('2026-06', 240, 'Silver', true)]);
  });

  it('moves an earlier from up to the account-open month', async () => {
    const { service } = makeService();
    const answer = await service.getScoreHistory(
      USER_ID,
      { from: '2025-01', to: '2026-03' },
      HQ_ACCESS,
      NOW,
    );
    expect(answer).toMatchObject({
      from: '2026-02',
      to: '2026-03',
      accountOpenedMonth: '2026-02',
    });
    expect(answer.points.map((p) => p.month)).toEqual(['2026-02', '2026-03']);
  });

  it('moves a later to back to the current month', async () => {
    const { service } = makeService();
    const answer = await service.getScoreHistory(
      USER_ID,
      { from: '2026-09', to: '2026-12' },
      HQ_ACCESS,
      NOW,
    );
    expect(answer).toMatchObject({ from: '2026-09', to: '2026-10' });
    expect(answer.points.map((p) => p.month)).toEqual(['2026-09', '2026-10']);
  });

  it.each([
    [
      'a range wholly after the current month',
      '2027-01',
      '2027-03',
      '2027-01',
      '2026-10',
    ],
    [
      'a range wholly before the account opened',
      '2025-01',
      '2025-06',
      '2026-02',
      '2025-06',
    ],
  ])(
    'answers no points, and reads no audit rows, for %s (contract step 4)',
    async (_label, from, to, shownFrom, shownTo) => {
      const { service, audit } = makeService();
      await expect(
        service.getScoreHistory(USER_ID, { from, to }, HQ_ACCESS, NOW),
      ).resolves.toEqual({
        userId: USER_ID,
        from: shownFrom,
        to: shownTo,
        accountOpenedMonth: '2026-02',
        points: [],
      });
      expect(audit.reads).toHaveLength(0);
    },
  );

  it('carries the last row before from into the range, with recorded false until a row lands', async () => {
    const { service } = makeService();
    const answer = await service.getScoreHistory(
      USER_ID,
      { from: '2026-05', to: '2026-08' },
      HQ_ACCESS,
      NOW,
    );
    expect(answer.points).toEqual([
      point('2026-05', 260, 'Silver', false),
      point('2026-06', 240, 'Silver', true),
      point('2026-07', 200, 'Bronze', true),
      point('2026-08', 200, 'Bronze', false),
    ]);
  });

  it("takes the last row before from over the first in-range row's previous score when the two disagree", async () => {
    const { service } = makeService(
      [member()],
      [
        auditRow('2026-03-10T05:00:00.000Z', 100, 150, 'Bronze', 'Bronze'),
        auditRow('2026-05-10T05:00:00.000Z', 140, 170, 'Bronze', 'Silver'),
      ],
    );
    const answer = await service.getScoreHistory(
      USER_ID,
      { from: '2026-04', to: '2026-05' },
      HQ_ACCESS,
      NOW,
    );
    expect(answer.points).toEqual([
      point('2026-04', 150, 'Bronze', false),
      point('2026-05', 170, 'Silver', true),
    ]);
  });

  it("gives the months before the first row that row's previous score and tier", async () => {
    const { service } = makeService();
    const answer = await service.getScoreHistory(
      USER_ID,
      { from: '2026-02', to: '2026-04' },
      HQ_ACCESS,
      NOW,
    );
    expect(answer.points).toEqual([
      point('2026-02', 120, 'Bronze', false),
      point('2026-03', 120, 'Bronze', false),
      point('2026-04', 260, 'Silver', true),
    ]);
  });

  it("uses the first row's previous score even when that row lands after the range", async () => {
    // The member's only change came in July; March to May is the score
    // before it, not the score stored on the account today.
    const { service } = makeService(
      [member({ credit_score: 320, credit_tier: 'Silver' })],
      [auditRow('2026-07-02T05:00:00.000Z', 300, 320, 'Bronze', 'Silver')],
    );
    const answer = await service.getScoreHistory(
      USER_ID,
      { from: '2026-03', to: '2026-05' },
      HQ_ACCESS,
      NOW,
    );
    expect(answer.points).toEqual([
      point('2026-03', 300, 'Bronze', false),
      point('2026-04', 300, 'Bronze', false),
      point('2026-05', 300, 'Bronze', false),
    ]);
  });

  it('gives a member with no rows the stored score and tier for every month, none recorded', async () => {
    const { service } = makeService(
      [
        member({
          createdAt: new Date('2026-08-03T01:00:00.000Z'),
          credit_score: 213,
          credit_tier: 'Silver',
        }),
      ],
      [],
    );
    const answer = await service.getScoreHistory(USER_ID, {}, HQ_ACCESS, NOW);
    expect(answer).toMatchObject({
      from: '2026-08',
      to: '2026-10',
      accountOpenedMonth: '2026-08',
    });
    expect(answer.points).toEqual([
      point('2026-08', 213, 'Silver', false),
      point('2026-09', 213, 'Silver', false),
      point('2026-10', 213, 'Silver', false),
    ]);
  });

  it('gives a member with no rows and no stored score 0 and "none"', async () => {
    const stored = member({ createdAt: new Date('2026-09-03T01:00:00.000Z') });
    delete stored.credit_score;
    delete stored.credit_tier;
    const { service } = makeService([stored], []);
    const answer = await service.getScoreHistory(USER_ID, {}, HQ_ACCESS, NOW);
    expect(answer.points).toEqual([
      point('2026-09', 0, 'none', false),
      point('2026-10', 0, 'none', false),
    ]);
  });

  it('returns tiers exactly as stored, a legacy lower-case one included', async () => {
    const { service } = makeService(
      [member()],
      [auditRow('2026-09-10T05:00:00.000Z', 400, 610, 'silver', 'gold')],
    );
    const answer = await service.getScoreHistory(
      USER_ID,
      { from: '2026-08', to: '2026-09' },
      HQ_ACCESS,
      NOW,
    );
    expect(answer.points).toEqual([
      point('2026-08', 400, 'silver', false),
      point('2026-09', 610, 'gold', true),
    ]);
  });

  /* ---------- Bangkok month boundaries ---------- */

  it('puts a row at 23:30 UTC on the last day of a month in the next Bangkok month', async () => {
    const { service } = makeService(
      [member()],
      [auditRow('2026-08-31T23:30:00.000Z', 200, 330, 'Bronze', 'Silver')],
    );
    const answer = await service.getScoreHistory(
      USER_ID,
      { from: '2026-08', to: '2026-09' },
      HQ_ACCESS,
      NOW,
    );
    expect(answer.points).toEqual([
      point('2026-08', 200, 'Bronze', false),
      point('2026-09', 330, 'Silver', true),
    ]);
  });

  it('cuts the range at Bangkok midnight: 16:59:59.999Z is before from, 17:00Z is inside it', async () => {
    const { service } = makeService(
      [member()],
      [
        auditRow('2026-08-31T16:59:59.999Z', 100, 150, 'Bronze', 'Bronze'),
        auditRow('2026-08-31T17:00:00.000Z', 150, 180, 'Bronze', 'Silver'),
      ],
    );
    const answer = await service.getScoreHistory(
      USER_ID,
      { from: '2026-09', to: '2026-09' },
      HQ_ACCESS,
      NOW,
    );
    expect(answer.points).toEqual([point('2026-09', 180, 'Silver', true)]);
  });

  it('reads the current month in Bangkok: 17:30Z on 31 October is already November', async () => {
    const { service } = makeService([member()], []);
    const late = await service.getScoreHistory(
      USER_ID,
      {},
      HQ_ACCESS,
      new Date('2026-10-31T17:30:00.000Z'),
    );
    expect(late.to).toBe('2026-11');
    const early = await service.getScoreHistory(
      USER_ID,
      {},
      HQ_ACCESS,
      new Date('2026-10-31T16:59:59.999Z'),
    );
    expect(early.to).toBe('2026-10');
  });

  it("reads the account-open month in Bangkok from the account's createdAt", async () => {
    const { service } = makeService(
      [member({ createdAt: new Date('2026-01-31T17:00:00.000Z') })],
      [],
    );
    const answer = await service.getScoreHistory(USER_ID, {}, HQ_ACCESS, NOW);
    expect(answer.accountOpenedMonth).toBe('2026-02');
    expect(answer.from).toBe('2026-02');
  });

  it('falls back to the id timestamp for an account with no createdAt', async () => {
    const id = Types.ObjectId.createFromTime(
      Date.parse('2026-03-15T00:00:00.000Z') / 1000,
    ).toHexString();
    const stored = member({ _id: new Types.ObjectId(id) });
    delete stored.createdAt;
    const { service } = makeService([stored], []);
    const answer = await service.getScoreHistory(id, {}, HQ_ACCESS, NOW);
    expect(answer.accountOpenedMonth).toBe('2026-03');
    expect(answer.points[0]?.month).toBe('2026-03');
  });

  /* ---------- the reads ---------- */

  it("reads the member once, then exactly two projected audit reads on this member's rows", async () => {
    const { service, audit, user } = makeService();
    await service.getScoreHistory(
      USER_ID,
      { from: '2026-05', to: '2026-08' },
      HQ_ACCESS,
      NOW,
    );

    expect(user.lookups).toHaveLength(1);
    expect(includedFields(user.lookups[0]?.projection).sort()).toEqual(
      ['_id', 'createdAt', 'credit_score', 'credit_tier', 'market'].sort(),
    );

    expect(audit.reads).toHaveLength(2);
    // 1 May 00:00 in Bangkok.
    const from = new Date('2026-04-30T17:00:00.000Z').getTime();
    const bound = (read: Read, op: string) =>
      op in ((read.filter.createdAt as Row | undefined) ?? {});
    const before = audit.reads.find((read) => bound(read, '$lt'));
    const inRange = audit.reads.find((read) => bound(read, '$gte'));
    for (const read of audit.reads) {
      expect(Object.keys(read.filter).sort()).toEqual(['createdAt', 'user_id']);
      expect(read.filter.user_id).toBeInstanceOf(Types.ObjectId);
      expect(String(read.filter.user_id)).toBe(USER_ID);
      for (const field of includedFields(read.projection)) {
        expect(SCORE_FIELDS).toContain(field);
      }
    }
    if (!before || !inRange) {
      throw new Error('expected one read before the range and one from it');
    }
    // The newest row before 1 May, one row only.
    expect(before.filter.createdAt).toEqual({ $lt: new Date(from) });
    expect(before.sort).toEqual({ createdAt: -1, _id: -1 });
    expect(before.op === 'findOne' || before.limit === 1).toBe(true);
    // The rows from 1 May on, oldest first. No upper bound: a range that ends
    // before the first row still needs that row's previous score.
    expect(inRange.filter.createdAt).toEqual({ $gte: new Date(from) });
    expect(inRange.sort).toEqual({ createdAt: 1, _id: 1 });
  });

  it('breaks a createdAt tie by insertion order (_id), before and inside the range', async () => {
    const tie = (at: string, score: number) =>
      auditRow(at, score - 1, score, 'Bronze', `Tier${score}`);
    const firstBefore = tie('2026-03-10T05:00:00.000Z', 101);
    const secondBefore = tie('2026-03-10T05:00:00.000Z', 102);
    const firstInside = tie('2026-04-10T05:00:00.000Z', 201);
    const secondInside = tie('2026-04-10T05:00:00.000Z', 202);
    // Stored newest id first, so a read without the _id tie-break takes the
    // wrong row.
    const { service } = makeService(
      [member()],
      [secondBefore, firstBefore, secondInside, firstInside],
    );
    const answer = await service.getScoreHistory(
      USER_ID,
      { from: '2026-04', to: '2026-04' },
      HQ_ACCESS,
      NOW,
    );
    expect(answer.points).toEqual([point('2026-04', 202, 'Tier202', true)]);
    const carried = await service.getScoreHistory(
      USER_ID,
      { from: '2026-03', to: '2026-03' },
      HQ_ACCESS,
      NOW,
    );
    expect(carried.points).toEqual([point('2026-03', 102, 'Tier102', true)]);
    // The last row before May decides May alone. Stored oldest id first, so
    // a newest-first read without the _id tie-break takes the wrong row.
    const before = makeService([member()], [firstInside, secondInside]);
    const may = await before.service.getScoreHistory(
      USER_ID,
      { from: '2026-05', to: '2026-05' },
      HQ_ACCESS,
      NOW,
    );
    expect(may.points).toEqual([point('2026-05', 202, 'Tier202', false)]);
  });

  it('crosses a year: a row at 17:00Z on 31 December lands in January', async () => {
    const { service } = makeService(
      [member({ createdAt: new Date('2025-10-02T03:00:00.000Z') })],
      [auditRow('2025-12-31T17:00:00.000Z', 150, 275, 'Bronze', 'Silver')],
    );
    const answer = await service.getScoreHistory(
      USER_ID,
      { from: '2025-11', to: '2026-02' },
      HQ_ACCESS,
      NOW,
    );
    expect(answer).toMatchObject({
      from: '2025-11',
      to: '2026-02',
      accountOpenedMonth: '2025-10',
    });
    expect(answer.points).toEqual([
      point('2025-11', 150, 'Bronze', false),
      point('2025-12', 150, 'Bronze', false),
      point('2026-01', 275, 'Silver', true),
      point('2026-02', 275, 'Silver', false),
    ]);
  });

  it("never picks up another member's rows", async () => {
    const { service } = makeService();
    const answer = await service.getScoreHistory(
      USER_ID,
      { from: '2026-05', to: '2026-05' },
      HQ_ACCESS,
      NOW,
    );
    expect(answer.points).toEqual([point('2026-05', 260, 'Silver', false)]);
  });

  /* ---------- refusals, in the contract's order ---------- */

  it('refuses a malformed user id with 400 before any read', async () => {
    const { service, audit, user } = makeService();
    await expect(
      refusal(
        service.getScoreHistory('nope', { from: '2026-13' }, HQ_ACCESS, NOW),
      ),
    ).resolves.toEqual({ status: 400, message: BAD_USER_ID_MESSAGE });
    expect(user.lookups).toHaveLength(0);
    expect(audit.reads).toHaveLength(0);
  });

  it('answers 404 for an unknown member before judging the months', async () => {
    const { service, audit } = makeService([]);
    await expect(
      refusal(
        service.getScoreHistory(USER_ID, { from: '2026-13' }, HQ_ACCESS, NOW),
      ),
    ).resolves.toEqual({ status: 404, message: `User ${USER_ID} not found` });
    expect(audit.reads).toHaveLength(0);
  });

  it('answers 403 for a member outside the admin markets before judging the months', async () => {
    const { service, audit } = makeService([member({ market: 'VN' })]);
    await expect(
      refusal(
        service.getScoreHistory(USER_ID, { from: '2026-13' }, TH_ONLY, NOW),
      ),
    ).resolves.toEqual({ status: 403, message: ADMIN_GEO_OUT_OF_SCOPE });
    expect(audit.reads).toHaveLength(0);
  });

  it('lets a market admin read a member in their market', async () => {
    const { service } = makeService();
    const answer = await service.getScoreHistory(
      USER_ID,
      { from: '2026-10', to: '2026-10' },
      TH_ONLY,
      NOW,
    );
    expect(answer.points).toEqual([point('2026-10', 200, 'Bronze', false)]);
  });

  it.each([
    ['month 13', { from: '2026-13' }],
    ['month 00', { to: '2026-00' }],
    ['a one-digit month', { from: '2026-4' }],
    ['a two-digit year', { from: '26-04' }],
    ['a full date', { to: '2026-04-01' }],
    ['an empty value', { from: '' }],
    ['letters', { to: 'abcd-ef' }],
    ['padding', { from: ' 2026-04' }],
    ['a repeated key', { from: ['2026-04', '2026-05'] }],
    ['an object', { to: { $gt: '' } }],
  ])(
    'refuses %s with 400 MONTH, before any audit read',
    async (_label, query) => {
      const { service, audit } = makeService();
      await expect(
        refusal(service.getScoreHistory(USER_ID, query, HQ_ACCESS, NOW)),
      ).resolves.toEqual({
        status: 400,
        message: ADMIN_V2_SCORE_HISTORY_MONTH_MESSAGE,
      });
      expect(audit.reads).toHaveLength(0);
    },
  );

  it('says MONTH once when both values are bad, and before ORDER', async () => {
    const { service } = makeService();
    await expect(
      refusal(
        service.getScoreHistory(
          USER_ID,
          { from: '2026-99', to: '2020-13' },
          HQ_ACCESS,
          NOW,
        ),
      ),
    ).resolves.toEqual({
      status: 400,
      message: ADMIN_V2_SCORE_HISTORY_MONTH_MESSAGE,
    });
  });

  it.each([
    ['a sent from after a sent to', { from: '2026-06', to: '2026-05' }],
    // from defaults to 2026-02, the opening month.
    ['a sent to before the opening month', { to: '2025-12' }],
    // to defaults to 2026-10, the current month.
    ['a sent from after the current month', { from: '2026-11' }],
    // Order is judged before the 120-month cap.
    [
      'a reversed range longer than 120 months',
      { from: '2040-01', to: '2020-01' },
    ],
  ])('refuses %s with 400 ORDER', async (_label, query) => {
    const { service, audit } = makeService();
    await expect(
      refusal(service.getScoreHistory(USER_ID, query, HQ_ACCESS, NOW)),
    ).resolves.toEqual({
      status: 400,
      message: ADMIN_V2_SCORE_HISTORY_ORDER_MESSAGE,
    });
    expect(audit.reads).toHaveLength(0);
  });

  it.each([
    ['121 months', { from: '2016-10', to: '2026-10' }],
    // Judged on the asked range, before from moves up to the opening month.
    ['an early from with the default to', { from: '2010-01' }],
  ])('refuses %s with 400 RANGE', async (_label, query) => {
    const { service, audit } = makeService();
    await expect(
      refusal(service.getScoreHistory(USER_ID, query, HQ_ACCESS, NOW)),
    ).resolves.toEqual({
      status: 400,
      message: ADMIN_V2_SCORE_HISTORY_RANGE_MESSAGE,
    });
    expect(audit.reads).toHaveLength(0);
  });

  it('accepts exactly 120 months, then clamps it to the opening month', async () => {
    const { service } = makeService();
    const answer = await service.getScoreHistory(
      USER_ID,
      { from: '2016-11', to: '2026-10' },
      HQ_ACCESS,
      NOW,
    );
    expect(answer).toMatchObject({ from: '2026-02', to: '2026-10' });
    expect(answer.points).toHaveLength(9);
  });
});

/* ---------- over HTTP ---------- */

describe('GET /admin/credit-scores/:userId/history over HTTP (#3480)', () => {
  let app: INestApplication;
  let actor: { sub: string; role: string } = {
    sub: 'hq-admin',
    role: 'viewer',
  };
  const { service, audit } = makeService(
    [member(), member({ _id: new Types.ObjectId(OTHER_ID), market: 'VN' })],
    U1_ROWS,
  );
  const scope = {
    resolveFromRequest: jest.fn(async (req: { user?: { sub?: string } }) =>
      req?.user?.sub === 'th-admin' ? TH_ONLY : HQ_ACCESS,
    ),
  };

  beforeAll(async () => {
    const allow = {
      canActivate: (context: {
        switchToHttp(): { getRequest(): Record<string, unknown> };
      }) => {
        context.switchToHttp().getRequest().user = actor;
        return true;
      },
    };
    const moduleRef = await Test.createTestingModule({
      controllers: [CreditScoresController],
      providers: [
        Reflector,
        { provide: CreditScoresService, useValue: service },
        { provide: AdminActivityService, useValue: { appendRead: jest.fn() } },
        { provide: AdminScopeService, useValue: scope },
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

  beforeEach(() => {
    actor = { sub: 'hq-admin', role: 'viewer' };
    audit.reads.length = 0;
  });

  it('answers the contract shape at adminV2ScoreHistoryPath', async () => {
    const res = await request(app.getHttpServer())
      .get(adminV2ScoreHistoryPath(USER_ID))
      .query({ from: '2026-04', to: '2026-09' })
      .expect(200);
    expect(Object.keys(res.body).sort()).toEqual(
      ['accountOpenedMonth', 'from', 'points', 'to', 'userId'].sort(),
    );
    expect(res.body).toMatchObject({
      userId: USER_ID,
      from: '2026-04',
      to: '2026-09',
      accountOpenedMonth: '2026-02',
    });
    expect(res.body.points).toHaveLength(6);
    expect(res.body.points[0]).toEqual(point('2026-04', 260, 'Silver', true));
    expect(audit.reads).toHaveLength(2);
  });

  it('refuses a bad user id with its own 400 even when the months are bad too', async () => {
    const res = await request(app.getHttpServer())
      .get(adminV2ScoreHistoryPath('nope'))
      .query({ from: '2026-13' })
      .expect(400);
    expect(res.body.message).toBe(BAD_USER_ID_MESSAGE);
  });

  it('answers 404 for an unknown member even when the months are bad', async () => {
    const unknown = '665f0c0ffee00000000000ff';
    const res = await request(app.getHttpServer())
      .get(adminV2ScoreHistoryPath(unknown))
      .query({ from: '2026-13' })
      .expect(404);
    expect(res.body.message).toBe(`User ${unknown} not found`);
  });

  it('answers 403 to a market admin for a member outside their markets, like the audit route', async () => {
    actor = { sub: 'th-admin', role: 'viewer' };
    const history = await request(app.getHttpServer())
      .get(adminV2ScoreHistoryPath(OTHER_ID))
      .query({ from: '2026-13' })
      .expect(403);
    expect(history.body.message).toBe(ADMIN_GEO_OUT_OF_SCOPE);
    expect(audit.reads).toHaveLength(0);
  });

  it('says MONTH once for two bad months', async () => {
    const res = await request(app.getHttpServer())
      .get(adminV2ScoreHistoryPath(USER_ID))
      .query('from=2026-13&to=2026-00')
      .expect(400);
    expect(res.body.message).toBe(ADMIN_V2_SCORE_HISTORY_MONTH_MESSAGE);
  });

  it('refuses a repeated from with MONTH', async () => {
    const res = await request(app.getHttpServer())
      .get(adminV2ScoreHistoryPath(USER_ID))
      .query('from=2026-04&from=2026-05')
      .expect(400);
    expect(res.body.message).toBe(ADMIN_V2_SCORE_HISTORY_MONTH_MESSAGE);
  });

  it('refuses any key other than from and to through the global pipe', async () => {
    await request(app.getHttpServer())
      .get(adminV2ScoreHistoryPath(USER_ID))
      .query({ from: '2026-04', tier: 'Gold' })
      .expect(400);
    expect(audit.reads).toHaveLength(0);
  });
});
