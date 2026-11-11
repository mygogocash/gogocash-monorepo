import { ADMIN_V2_INVITE_CODE_JOURNEYS_READ_MAX } from '@gogocash/contracts';
import { ServiceUnavailableException } from '@nestjs/common';
import mongoose, { Connection, Model, Types } from 'mongoose';

import { selectedPlanUsesNamedIxscan } from 'src/involve/mongo-explain-index-proof';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import {
  INVITE_CODE_JOURNEY_VISIT_SORT,
  REFERRAL_VISITS_COLLECTION,
  REFERRAL_VISIT_CODE_CONVERTED_AT_INDEX,
  inviteCodeJourneyVisitFilter,
  migrateReferralVisitConvertedIndex,
  type ReferralVisitConvertedIndexDatabase,
} from 'src/user/referral-visit-converted-index.migration';
import {
  ReferralVisit,
  ReferralVisitSchema,
} from 'src/user/schemas/referral-visit.schema';

import { HQ_ACCESS } from '../scope/admin-geo-scope';
import { ReferralsService } from './referrals.service';
import { inviteCodeJourneysSince } from './referral-invite-code-journeys';

/**
 * #5359: the journey read must stop at its bound inside MongoDB. Before the
 * converted-at index the funnel's code/last-seen index walks every visit for
 * the code, joined or not, and sorts them in memory. After it, the route's
 * own query (captured from the service, not retyped here) ranges on the
 * index, comes back in the sort's order, and stops at the limit. A hint to an
 * index that is gone fails the read; it never scans. CI skips this file;
 * `npm run test:mongo` runs it on a throwaway local replica set.
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

const CODE = 'GG7N2K';
const OTHER = 'OTHER1';
const INVITER = new Types.ObjectId('665f0c0ffee00000000c0001');
const INVITER_ID = INVITER.toHexString();
// A searched code uses Crockford letters only: the route folds look-alikes
// (an L reads as a 1), so any other code would search a string the rows do
// not hold.
const POPULAR = 'PQ4R7M';
const POPULAR_INVITER = new Types.ObjectId('665f0c0ffee00000000c0002');
const POPULAR_INVITER_ID = POPULAR_INVITER.toHexString();
const NOW = new Date('2026-11-03T05:00:00.000Z');
const SINCE = inviteCodeJourneysSince(NOW);
const FRIEND = new Types.ObjectId('665f0c0ffee00000000c0101');
const FRIEND_BY_MEMBER_ID = new Types.ObjectId('665f0c0ffee00000000c0102');
const JOINED = new Date('2026-11-01T03:00:00.000Z');
const IN_WINDOW = new Date('2026-11-01T03:00:00.000Z');
const OUTSIDE = new Date('2026-01-01T00:00:00.000Z');
const NOISE = 40;
const READ_LIMIT = ADMIN_V2_INVITE_CODE_JOURNEYS_READ_MAX + 1;
// A popular invite: its code and its inviter's member id hold 300 joined
// visits each, past the read bound together, beside 100 that never joined.
const POPULAR_JOINED_EACH = 300;
const POPULAR_NEVER_JOINED = 100;

type VisitRow = Record<string, unknown> & { marker: string };

/** The read as it was before #5359: no `$exists`, no hint. */
function originalFilter(values: string[]) {
  return {
    referral_code: { $in: values },
    converted_user_id: { $ne: null },
    converted_at: { $gte: SINCE },
  };
}

function executionStats(explain: unknown): {
  nReturned: number;
  totalDocsExamined: number;
} {
  const stats = (
    explain as {
      executionStats?: { nReturned?: unknown; totalDocsExamined?: unknown };
    }
  ).executionStats;
  if (
    !stats ||
    typeof stats.totalDocsExamined !== 'number' ||
    typeof stats.nReturned !== 'number'
  ) {
    throw new Error('explain has no executionStats document counts');
  }
  return {
    nReturned: stats.nReturned,
    totalDocsExamined: stats.totalDocsExamined,
  };
}

/**
 * The stage names of the selected plan, in tree order. `SORT` is the blocking
 * in-memory sort; `SORT_MERGE` (one index scan per code value, merged in the
 * index's order) is not.
 */
function selectedStages(explain: unknown, found: string[] = []): string[] {
  const root = explain as { queryPlanner?: { winningPlan?: unknown } };
  const walk = (node: unknown): void => {
    if (Array.isArray(node)) {
      node.forEach(walk);
    } else if (node && typeof node === 'object') {
      const record = node as Record<string, unknown>;
      if (typeof record.stage === 'string') found.push(record.stage);
      for (const [key, child] of Object.entries(record)) {
        if (key !== 'rejectedPlans') walk(child);
      }
    }
  };
  walk(root.queryPlanner?.winningPlan);
  return found;
}

function visitRow(
  marker: string,
  referralCode: string,
  extra: Record<string, unknown> = {},
): VisitRow {
  return {
    marker,
    view_id: marker,
    referral_code: referralCode,
    device: 'android',
    consent_granted: false,
    first_seen_at: IN_WINDOW,
    last_seen_at: IN_WINDOW,
    ...extra,
  };
}

function popularRows(): VisitRow[] {
  const joined = (referralCode: string, shape: string) =>
    Array.from({ length: POPULAR_JOINED_EACH }, (_, index): VisitRow => {
      const at = new Date(IN_WINDOW.getTime() + index * 1000);
      return visitRow(`popular-${shape}-${index}`, referralCode, {
        first_seen_at: new Date(at.getTime() - 60_000),
        last_seen_at: at,
        converted_at: at,
        converted_user_id: new Types.ObjectId(),
        link_shape: shape,
      });
    });
  const strangers = Array.from(
    { length: POPULAR_NEVER_JOINED },
    (_, index): VisitRow => visitRow(`popular-stranger-${index}`, POPULAR),
  );
  return [
    ...strangers,
    ...joined(POPULAR, 'ref'),
    ...joined(POPULAR_INVITER_ID, 'referral_id'),
  ];
}

describeLocalMongo('invite code journey index (#5359, local Mongo)', () => {
  const databaseName = `gogocash_invite_journeys_${process.pid}_${Date.now()}`;
  let connection: Connection;
  let visitModel: Model<ReferralVisit>;

  beforeAll(async () => {
    connection = await mongoose
      .createConnection(localMongoDatabaseUri(baseMongoUri!, databaseName), {
        autoIndex: false,
      })
      .asPromise();
    visitModel = connection.model(ReferralVisit.name, ReferralVisitSchema);
  });

  beforeEach(async () => {
    await connection.dropDatabase();
    const noise: VisitRow[] = Array.from({ length: NOISE }, (_, index) =>
      visitRow(`noise-${index}`, CODE),
    );
    const rows: VisitRow[] = [
      ...noise,
      visitRow('friend', CODE, {
        device: 'iphone',
        consent_granted: true,
        first_seen_at: new Date('2026-11-01T02:48:00.000Z'),
        converted_at: IN_WINDOW,
        converted_user_id: FRIEND,
        link_shape: 'ref',
        steps_reached: ['link_opened', 'signup_completed'],
        trail: [],
      }),
      // A friend who arrived on the inviter's `referral_id` link is recorded
      // under the inviter's member id, so the search asks for both values.
      visitRow('by-member-id', INVITER_ID, {
        first_seen_at: new Date('2026-11-01T02:50:00.000Z'),
        converted_at: IN_WINDOW,
        converted_user_id: FRIEND_BY_MEMBER_ID,
        link_shape: 'referral_id',
      }),
      visitRow('missing-user', CODE, { converted_at: IN_WINDOW }),
      visitRow('null-user', CODE, {
        converted_at: IN_WINDOW,
        converted_user_id: null,
      }),
      visitRow('outside', CODE, {
        first_seen_at: OUTSIDE,
        last_seen_at: OUTSIDE,
        converted_at: OUTSIDE,
        converted_user_id: FRIEND,
      }),
      visitRow('other-code', OTHER, {
        converted_at: IN_WINDOW,
        converted_user_id: FRIEND,
      }),
      ...popularRows(),
    ];
    await collection().insertMany(rows);
    await collection().createIndex(
      { referral_code: 1, last_seen_at: -1 },
      { name: 'referral_visit_code_last_seen' },
    );
  });

  afterAll(async () => {
    await connection.dropDatabase();
    await connection.close();
  });

  function collection() {
    const database = connection.db;
    if (!database) throw new Error('Mongo connection has no database.');
    return database.collection(REFERRAL_VISITS_COLLECTION);
  }

  function migrate(apply = true) {
    const database = connection.db;
    if (!database) throw new Error('Mongo connection has no database.');
    return migrateReferralVisitConvertedIndex(
      database as unknown as ReferralVisitConvertedIndexDatabase,
      { apply },
    );
  }

  /** The route's service over the real visits; members answer from a double. */
  function service(inviter: Types.ObjectId | null = null): {
    findOne: jest.Mock;
    journeys: ReferralsService;
  } {
    const query = (result: unknown) => {
      const chain = {
        exec: jest.fn().mockResolvedValue(result),
        lean: jest.fn(),
        select: jest.fn(),
      };
      chain.lean.mockReturnValue(chain);
      chain.select.mockReturnValue(chain);
      return chain;
    };
    const findOne = jest
      .fn()
      .mockReturnValue(query(inviter ? { _id: inviter } : null));
    const userModel = {
      find: jest.fn().mockReturnValue(
        query([
          { _id: FRIEND, createdAt: JOINED },
          { _id: FRIEND_BY_MEMBER_ID, createdAt: JOINED },
        ]),
      ),
      findById: jest.fn().mockReturnValue(query(null)),
      findOne,
    };
    return {
      findOne,
      journeys: new ReferralsService(
        userModel as never,
        {} as never,
        {} as never,
        undefined,
        visitModel,
      ),
    };
  }

  /**
   * One search through the service, with the visits query the service built
   * captured and explained as it ran. A clone, because a Mongoose query runs
   * once.
   */
  async function readThroughRoute(
    code: string,
    inviter: Types.ObjectId | null,
  ) {
    const find = jest.spyOn(visitModel, 'find');
    try {
      const { journeys } = service(inviter);
      const { answer } = await journeys.getInviteCodeJourneys(
        { code },
        HQ_ACCESS,
        NOW,
      );
      const query = find.mock.results[0]?.value as ReturnType<
        typeof visitModel.find
      >;
      const explained: unknown = await query.clone().explain('executionStats');
      return {
        answer,
        explained,
        filter: query.getFilter(),
        options: query.getOptions(),
      };
    } finally {
      find.mockRestore();
    }
  }

  it('before the index, the old read walks every visit of a popular invite and sorts them in memory, and the route refuses', async () => {
    const values = [POPULAR, POPULAR_INVITER_ID];
    const explained: unknown = await collection()
      .find(originalFilter(values))
      .sort(INVITE_CODE_JOURNEY_VISIT_SORT)
      .limit(READ_LIMIT)
      .explain('executionStats');
    const everyVisit = await collection().countDocuments({
      referral_code: { $in: values },
    });
    // Joined or not: strangers' rows are fetched and filtered after the fact.
    expect(everyVisit).toBe(POPULAR_NEVER_JOINED + 2 * POPULAR_JOINED_EACH);
    expect(executionStats(explained).totalDocsExamined).toBe(everyVisit);
    expect(selectedStages(explained)).toContain('SORT');

    const { findOne, journeys } = service(POPULAR_INVITER);
    const error = await journeys
      .getInviteCodeJourneys({ code: POPULAR }, HQ_ACCESS, NOW)
      .catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(ServiceUnavailableException);
    expect((error as ServiceUnavailableException).getResponse()).toMatchObject({
      code: 'INVITE_CODE_JOURNEYS_INDEX_NOT_READY',
    });
    expect(findOne).not.toHaveBeenCalled();

    // A dry run on the real server is only a report: it builds nothing.
    const dryRun = await migrate(false);
    expect(dryRun.indexes[0]?.action).toBe('missing');
    expect(
      (await collection().indexes()).map((index) => index.name),
    ).not.toContain(REFERRAL_VISIT_CODE_CONVERTED_AT_INDEX);
  });

  it('the partial predicate does not change which rows an exact code matches', async () => {
    const values = [CODE, INVITER_ID];
    const oldRows = await collection().find(originalFilter(values)).toArray();
    const nextRows = await collection()
      .find(inviteCodeJourneyVisitFilter(values, SINCE))
      .toArray();
    const markers = (rows: readonly object[]) =>
      rows
        .map((row) =>
          'marker' in row ? (row as { marker?: unknown }).marker : undefined,
        )
        .sort();
    // `$ne: null` keeps a stored account id. A missing account and an
    // explicit null are not in that set on this server, and `$exists`
    // beside `$gte` must not change it.
    expect(markers(oldRows)).toEqual(['by-member-id', 'friend']);
    expect(markers(nextRows)).toEqual(markers(oldRows));
  });

  it("after the migration, the route's own read uses the index, skips the unconverted visits and lists the friends", async () => {
    const report = await migrate();
    expect(report.ready).toBe(true);
    expect((await migrate()).indexes[0]?.action).toBe('ready');
    const names = (await collection().indexes()).map((index) => index.name);
    expect(names).toContain('referral_visit_code_last_seen');
    expect(names).toContain(REFERRAL_VISIT_CODE_CONVERTED_AT_INDEX);

    const { answer, explained, filter, options } = await readThroughRoute(
      CODE,
      INVITER,
    );
    expect(filter).toEqual(
      inviteCodeJourneyVisitFilter([CODE, INVITER_ID], SINCE),
    );
    expect(options).toMatchObject({
      hint: REFERRAL_VISIT_CODE_CONVERTED_AT_INDEX,
      limit: READ_LIMIT,
      sort: INVITE_CODE_JOURNEY_VISIT_SORT,
    });
    expect(
      selectedPlanUsesNamedIxscan(
        explained,
        REFERRAL_VISIT_CODE_CONVERTED_AT_INDEX,
      ),
    ).toBe(true);
    expect(selectedStages(explained)).not.toContain('COLLSCAN');
    // In-window rows with a stored account: the friend under the code and the
    // friend under the member id. A missing or null account is not returned.
    // The 40 unconverted visits, the out-of-window row and the other code's
    // row stay outside the examined set.
    const stats = executionStats(explained);
    expect(stats.nReturned).toBe(2);
    expect(stats.totalDocsExamined).toBeLessThan(NOISE);
    expect(stats.totalDocsExamined).toBeLessThanOrEqual(4);

    expect(answer.total).toBe(2);
    expect(answer.total_capped).toBe(false);
    expect(answer.journeys.map((journey) => journey.friend_id).sort()).toEqual(
      [FRIEND.toHexString(), FRIEND_BY_MEMBER_ID.toHexString()].sort(),
    );
  });

  it("after the migration, a popular member's invite is read to the bound through the index, with no sort in memory", async () => {
    await migrate();
    const { answer, explained, filter, options } = await readThroughRoute(
      POPULAR,
      POPULAR_INVITER,
    );
    // Both values of the invite: the code and its inviter's member id.
    expect(filter).toEqual(
      inviteCodeJourneyVisitFilter([POPULAR, POPULAR_INVITER_ID], SINCE),
    );
    expect(options).toMatchObject({ limit: READ_LIMIT });
    const stats = executionStats(explained);
    expect(stats.nReturned).toBe(READ_LIMIT);
    // Stops at the limit: not the 700 visits of the two values, and not even
    // the 600 joined ones. One scan per value, merged in the index's order.
    expect(stats.totalDocsExamined).toBeLessThanOrEqual(READ_LIMIT);
    const stages = selectedStages(explained);
    expect(stages).toContain('SORT_MERGE');
    expect(stages).not.toContain('SORT');
    expect(stages).not.toContain('COLLSCAN');
    expect(
      selectedPlanUsesNamedIxscan(
        explained,
        REFERRAL_VISIT_CODE_CONVERTED_AT_INDEX,
      ),
    ).toBe(true);
    // One past the bound is what tells the answer a longer history exists.
    expect(answer.total_capped).toBe(true);
  });

  it('a hint to an index that is gone fails the read; it never falls back to a scan', async () => {
    await migrate();
    const { journeys } = service();
    // The first search sees the index; the service then trusts it.
    await journeys.getInviteCodeJourneys({ code: CODE }, HQ_ACCESS, NOW);

    await collection().dropIndex(REFERRAL_VISIT_CODE_CONVERTED_AT_INDEX);
    await expect(
      journeys.getInviteCodeJourneys({ code: CODE }, HQ_ACCESS, NOW),
    ).rejects.toMatchObject({
      codeName: 'BadValue',
      message: expect.stringContaining('hint provided does not correspond'),
    });
  });
});
