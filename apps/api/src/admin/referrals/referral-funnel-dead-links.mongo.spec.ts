import mongoose, { Connection, Model } from 'mongoose';

import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import {
  ReferralFunnelDay,
  ReferralFunnelDaySchema,
} from 'src/user/schemas/referral-funnel-day.schema';
import {
  ReferralLinkOpen,
  ReferralLinkOpenSchema,
} from 'src/user/schemas/referral-link-open.schema';
import {
  ReferralVisit,
  ReferralVisitSchema,
} from 'src/user/schemas/referral-visit.schema';

import { HQ_ACCESS } from '../scope/admin-geo-scope';
import { DEAD_PERCENT_EXPRESSION } from './referral-funnel';
import { ReferralsService } from './referrals.service';

/**
 * #5233: the "Links that go nowhere" list, against a real MongoDB. The query
 * used to `$limit` the grouped codes before anything sorted them, so with more
 * than twenty busy codes the panel showed an arbitrary twenty and could say
 * that no invite code lost anyone while dead codes existed. CI skips this file;
 * `npm run test:mongo` runs it on a throwaway local replica set.
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

/** Far ahead, so the retention index (not built here) could never matter. */
const EXPIRES = new Date('2099-01-01T00:00:00.000Z');

type DeadLink = {
  referral_code: string;
  opened: number;
  shown: number;
  dead_percent: number;
};

describeLocalMongo('invite funnel dead links (#5233, local Mongo)', () => {
  const databaseName = `gogocash_funnel_dead_links_${process.pid}_${Date.now()}`;
  let connection: Connection;
  let opens: Model<ReferralLinkOpen>;
  let service: ReferralsService;

  beforeAll(async () => {
    connection = await mongoose
      .createConnection(localMongoDatabaseUri(baseMongoUri!, databaseName), {
        autoIndex: false,
      })
      .asPromise();
    opens = connection.model(ReferralLinkOpen.name, ReferralLinkOpenSchema);
    service = new ReferralsService(
      {} as never,
      {} as never,
      {} as never,
      connection.model(ReferralFunnelDay.name, ReferralFunnelDaySchema),
      connection.model(ReferralVisit.name, ReferralVisitSchema),
      opens,
    );
  });

  beforeEach(async () => {
    await connection.dropDatabase();
  });

  afterAll(async () => {
    await connection.dropDatabase();
    await connection.close();
  });

  /** One code opened `opened` times, `shown` of them resolved to an inviter. */
  async function seedCode(code: string, opened: number, shown: number) {
    await opens.insertMany(
      Array.from({ length: opened }, (_, index) => ({
        referral_code: code,
        link_shape: 'ref',
        resolved: index < shown,
        expires_at: EXPIRES,
      })),
    );
  }

  async function deadLinks(): Promise<DeadLink[]> {
    const funnel = await service.getFunnel({ range: 'all' }, HQ_ACCESS);
    return funnel.dead_links;
  }

  const link = (
    code: string,
    opened: number,
    shown: number,
    percent: number,
  ): DeadLink => ({
    referral_code: code,
    opened,
    shown,
    dead_percent: percent,
  });

  it('lists the one dead code among many busy healthy ones (the case as filed)', async () => {
    for (let index = 0; index < 60; index += 1) {
      await seedCode(`OK${String(index).padStart(4, '0')}`, 6, 6);
    }
    await seedCode('DEAD01', 5, 0);

    expect(await deadLinks()).toEqual([link('DEAD01', 5, 0, 100)]);
  });

  it('with more than twenty dead codes, lists the twenty worst, worst first, not an arbitrary twenty', async () => {
    // D01 lost 50 of 50 (100%), D02 lost 49 (98%), ... D30 lost 21 (42%).
    for (let index = 0; index < 30; index += 1) {
      await seedCode(`D${String(index + 1).padStart(2, '0')}`, 50, index);
    }
    // Healthy codes that the old query let take places in the list.
    for (let index = 0; index < 30; index += 1) {
      await seedCode(`H${String(index + 1).padStart(2, '0')}`, 50, 50);
    }

    expect(await deadLinks()).toEqual(
      Array.from({ length: 20 }, (_, index) =>
        link(
          `D${String(index + 1).padStart(2, '0')}`,
          50,
          index,
          100 - 2 * index,
        ),
      ),
    );
  });

  it('says none only when none is dead, however many healthy codes there are', async () => {
    for (let index = 0; index < 25; index += 1) {
      await seedCode(`OK${String(index).padStart(4, '0')}`, 7, 7);
    }

    expect(await deadLinks()).toEqual([]);
  });

  it('breaks a tie on the rate by the busier code, then by the code', async () => {
    await seedCode('BBBBBB', 10, 5);
    await seedCode('AAAAAA', 10, 5);
    await seedCode('CCCCCC', 12, 6);
    await seedCode('DDDDDD', 8, 4);

    expect(await deadLinks()).toEqual([
      link('CCCCCC', 12, 6, 50),
      link('AAAAAA', 10, 5, 50),
      link('BBBBBB', 10, 5, 50),
      link('DDDDDD', 8, 4, 50),
    ]);
  });

  it('never lists a code opened fewer than five times, however dead', async () => {
    await seedCode('FEW001', 4, 0);
    await seedCode('FIVE01', 5, 0);

    expect(await deadLinks()).toEqual([link('FIVE01', 5, 0, 100)]);
  });

  it('keeps the same twenty and the same order when codes differ in case at a tie', async () => {
    // 11 upper and 11 lower case codes, all 50% of 10: 22 tied codes, 20 places.
    for (let index = 1; index <= 11; index += 1) {
      const suffix = String(index).padStart(2, '0');
      await seedCode(`A${suffix}`, 10, 5);
      await seedCode(`a${suffix}`, 10, 5);
    }

    const codes = (await deadLinks()).map((row) => row.referral_code);

    // Code-unit order: every capital before any small letter. The twenty kept
    // are A01 to A11, then a01 to a09.
    expect(codes).toEqual([
      ...Array.from(
        { length: 11 },
        (_, index) => `A${String(index + 1).padStart(2, '0')}`,
      ),
      ...Array.from(
        { length: 9 },
        (_, index) => `a${String(index + 1).padStart(2, '0')}`,
      ),
    ]);
  });

  /*
   * The query sorts by the rate the page prints, which the shaper computes
   * with `Math.round`. `$round` rounds a half to even (12.5 is 12), so the
   * expression uses `$floor` of the value plus a half. MongoDB evaluates it
   * here for every pair of opens (5 to 300) and shown, and JavaScript is asked
   * the same question; the two must never differ.
   */
  it('computes the rate it sorts by exactly as the page does, for every opens and shown up to 300', async () => {
    const rows = await connection
      .db!.aggregate<{ opened: number; shown: number; deadPercent: number }>([
        { $documents: [{}] },
        { $set: { opened: { $range: [5, 301] } } },
        { $unwind: '$opened' },
        { $set: { shown: { $range: [0, '$opened'] } } },
        { $unwind: '$shown' },
        { $addFields: { deadPercent: DEAD_PERCENT_EXPRESSION } },
        { $project: { _id: 0, opened: 1, shown: 1, deadPercent: 1 } },
      ])
      .toArray();

    // Every opens from 5 to 300, with every shown below it: 45,140 pairs.
    expect(rows).toHaveLength(45_140);
    const apart = rows.filter(
      ({ opened, shown, deadPercent }) =>
        deadPercent !== Math.round(((opened - shown) / opened) * 100),
    );
    // A sample first, so a failure prints a readable diff and not thousands of
    // rows; then the count, which prints one number.
    expect(apart.slice(0, 5)).toEqual([]);
    expect(apart.length).toBe(0);
    // The halves that `$round` would have taken the other way are in the set.
    expect(
      rows.find(({ opened, shown }) => opened === 8 && shown === 7)
        ?.deadPercent,
    ).toBe(13);
  });
});
