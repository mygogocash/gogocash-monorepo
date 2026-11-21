import { HQ_ACCESS } from '../scope/admin-geo-scope';
import type { CreditScoresPort } from './credit-scores.port';
import { CreditScoresService } from './credit-scores.service';

/**
 * #6402 Part 23a: `CreditScoresService` on a stub port. Its reads that write
 * nothing reach the store only through the port (every model here throws when
 * touched), each read gets the arguments main's query was built from, and the
 * three `Promise.all` lists start and stop as main's inline queries did: a
 * read that cannot be built throws at once and stops the list there, while a
 * read that fails when it runs leaves the later reads started.
 */

const HEX = 'c5a10000000000000000000a';
const NOW = new Date('2026-11-15T05:00:00.000Z');
const OPENED = new Date('2025-06-10T05:00:00.000Z');

/** A model the moved reads must never touch. */
const untouchable = (name: string) =>
  new Proxy(
    {},
    {
      get(_target, key) {
        throw new Error(`the ${name} model was touched (${String(key)})`);
      },
    },
  );

type Stub = jest.Mocked<CreditScoresPort>;

function stubPort(): Stub {
  return {
    listMembers: jest.fn().mockResolvedValue([]),
    countMembers: jest.fn().mockResolvedValue(0),
    countMembersPerTier: jest.fn().mockResolvedValue([]),
    listMatchedMemberIds: jest.fn().mockResolvedValue([]),
    findConfig: jest.fn().mockResolvedValue(null),
    findDetailMember: jest
      .fn()
      .mockResolvedValue({ _id: HEX, createdAt: OPENED }),
    findAuditMember: jest.fn().mockResolvedValue({}),
    listScoreChanges: jest.fn().mockResolvedValue([]),
    findHistoryMember: jest.fn().mockResolvedValue({ createdAt: OPENED }),
    findScoreChangeBefore: jest.fn().mockResolvedValue(null),
    listScoreChangesFrom: jest.fn().mockResolvedValue([]),
    findScoredMember: jest.fn().mockResolvedValue({ createdAt: OPENED }),
    countConversions: jest.fn().mockResolvedValue(0),
    sumConversionSpend: jest.fn().mockResolvedValue(0),
    countReferredMembers: jest.fn().mockResolvedValue(0),
  } as unknown as Stub;
}

function serviceOn(port: Stub): CreditScoresService {
  return new CreditScoresService(
    untouchable('User') as never,
    untouchable('CreditScoreConfig') as never,
    untouchable('CreditScoreAudit') as never,
    untouchable('Conversion') as never,
    untouchable('AdminActivityService') as never,
    untouchable('Membership') as never,
    {} as never,
    port,
  );
}

describe('CreditScoresService on its port (#6402 Part 23a)', () => {
  it('findAll: one query for the rows and the count, the page as a window', async () => {
    const port = stubPort();
    port.listMembers.mockResolvedValue([
      { _id: HEX, email: 'a@example.invalid', credit_score: 7 },
    ]);
    port.countMembers.mockResolvedValue(41);

    const answer = await serviceOn(port).findAll(
      {
        page: '3',
        limit: '20',
        search: ' ann ',
        tier: 'Gold',
        minScore: '1.5',
        maxScore: '',
      },
      { countrySet: ['VN', 'TH'] } as never,
    );

    const sent = {
      countrySet: ['VN', 'TH'],
      search: ' ann ',
      tier: 'Gold',
      minScore: 1.5,
      maxScore: undefined,
    };
    expect(port.listMembers.mock.calls).toStrictEqual([
      [sent, { skip: 40, limit: 20 }],
    ]);
    expect(port.countMembers.mock.calls).toStrictEqual([[sent]]);
    expect(port.listMembers.mock.calls[0][0]).toBe(
      port.countMembers.mock.calls[0][0],
    );
    expect(answer).toStrictEqual({
      data: [
        {
          _id: HEX,
          email: 'a@example.invalid',
          username: '',
          credit_score: 7,
          credit_tier: 'none',
          createdAt: undefined,
        },
      ],
      meta: { total: 41, page: 3, limit: 20, totalPages: 3 },
    });
  });

  it('findAll: an unreadable score bound is a 400 before any read', async () => {
    const port = stubPort();

    await expect(
      serviceOn(port).findAll({ maxScore: 'many' }, HQ_ACCESS),
    ).rejects.toMatchObject({ status: 400 });
    expect(port.listMembers).not.toHaveBeenCalled();
    expect(port.countMembers).not.toHaveBeenCalled();
  });

  it('summary and summaryMatchedIds: the filters without the tier; null and a stored none count as none', async () => {
    const port = stubPort();
    port.countMembersPerTier.mockResolvedValue([
      { tier: null, count: 2 },
      { tier: 'none', count: 1 },
      { tier: 'constructor', count: 4 },
    ]);
    port.listMatchedMemberIds.mockResolvedValue([HEX]);
    const service = serviceOn(port);
    const query = { search: 'ann', tier: 'Gold', minScore: '3' };

    const summary = await service.summary(query, HQ_ACCESS, NOW);
    const matched = await service.summaryMatchedIds(query, HQ_ACCESS);

    const sent = {
      countrySet: 'all',
      search: 'ann',
      tier: undefined,
      minScore: 3,
      maxScore: undefined,
    };
    expect(port.countMembersPerTier.mock.calls).toStrictEqual([[sent]]);
    expect(port.listMatchedMemberIds.mock.calls).toStrictEqual([[sent]]);
    expect(summary.summary.counts).toStrictEqual({ none: 3, constructor: 4 });
    expect(matched).toStrictEqual([HEX]);
  });

  it('getUserDetail, getAudit and getScoreHistory hand on the member id in lower case', async () => {
    const port = stubPort();
    const service = serviceOn(port);
    const upper = HEX.toUpperCase();

    await service.getUserDetail(upper, HQ_ACCESS);
    await service.getAudit(upper, HQ_ACCESS);
    await service.getScoreHistory(upper, { from: '2026-10' }, HQ_ACCESS, NOW);

    expect(port.findDetailMember.mock.calls).toStrictEqual([[HEX]]);
    expect(port.findScoredMember.mock.calls).toStrictEqual([[HEX]]);
    expect(port.countConversions.mock.calls).toStrictEqual([[HEX]]);
    expect(port.sumConversionSpend.mock.calls).toStrictEqual([[HEX]]);
    expect(port.countReferredMembers.mock.calls).toStrictEqual([[HEX]]);
    expect(port.findAuditMember.mock.calls).toStrictEqual([[HEX]]);
    expect(port.listScoreChanges.mock.calls).toStrictEqual([[HEX]]);
    expect(port.findHistoryMember.mock.calls).toStrictEqual([[HEX]]);
    const start = new Date('2026-09-30T17:00:00.000Z');
    expect(port.findScoreChangeBefore.mock.calls).toStrictEqual([[HEX, start]]);
    expect(port.listScoreChangesFrom.mock.calls).toStrictEqual([[HEX, start]]);
  });

  it("getAudit answers the port's rows as they are", async () => {
    const port = stubPort();
    const rows = [{ _id: HEX, user_id: HEX, new_score: 5 }];
    port.listScoreChanges.mockResolvedValue(rows);

    await expect(serviceOn(port).getAudit(HEX, HQ_ACCESS)).resolves.toBe(rows);
  });

  it("calculateScore: the score's four inputs as the port gives them", async () => {
    const port = stubPort();
    port.countConversions.mockResolvedValue(50);
    port.sumConversionSpend.mockResolvedValue(25_000);
    port.countReferredMembers.mockResolvedValue(10);
    port.findScoredMember.mockResolvedValue(null);

    const breakdown = await serviceOn(port).calculateScore(HEX);

    expect(breakdown).toMatchObject({
      conversion_count: 50,
      total_spend: 25_000,
      referral_count: 10,
      account_age_days: 0,
      final_score: 238,
    });
  });

  describe('a read that cannot be built stops its list; one that fails when it runs does not', () => {
    const cannotBuild = new Error('cannot build');
    const failsWhenRun = new Error('mongo down');

    it('findAll: the rows read', async () => {
      const port = stubPort();
      port.listMembers.mockImplementation(() => {
        throw cannotBuild;
      });
      await expect(serviceOn(port).findAll({}, HQ_ACCESS)).rejects.toBe(
        cannotBuild,
      );
      expect(port.countMembers).not.toHaveBeenCalled();

      const later = stubPort();
      later.listMembers.mockRejectedValue(failsWhenRun);
      await expect(serviceOn(later).findAll({}, HQ_ACCESS)).rejects.toBe(
        failsWhenRun,
      );
      expect(later.countMembers).toHaveBeenCalledTimes(1);
    });

    it('getScoreHistory: the read before the range', async () => {
      const port = stubPort();
      port.findScoreChangeBefore.mockImplementation(() => {
        throw cannotBuild;
      });
      await expect(
        serviceOn(port).getScoreHistory(HEX, {}, HQ_ACCESS, NOW),
      ).rejects.toBe(cannotBuild);
      expect(port.listScoreChangesFrom).not.toHaveBeenCalled();

      const later = stubPort();
      later.findScoreChangeBefore.mockRejectedValue(failsWhenRun);
      await expect(
        serviceOn(later).getScoreHistory(HEX, {}, HQ_ACCESS, NOW),
      ).rejects.toBe(failsWhenRun);
      expect(later.listScoreChangesFrom).toHaveBeenCalledTimes(1);
    });

    it("calculateScore: the conversion count, the second of the score's four reads", async () => {
      const port = stubPort();
      port.countConversions.mockImplementation(() => {
        throw cannotBuild;
      });
      await expect(serviceOn(port).calculateScore(HEX)).rejects.toBe(
        cannotBuild,
      );
      expect(port.findScoredMember).toHaveBeenCalledTimes(1);
      expect(port.sumConversionSpend).not.toHaveBeenCalled();
      expect(port.countReferredMembers).not.toHaveBeenCalled();

      const later = stubPort();
      later.countConversions.mockRejectedValue(failsWhenRun);
      await expect(serviceOn(later).calculateScore(HEX)).rejects.toBe(
        failsWhenRun,
      );
      expect(later.sumConversionSpend).toHaveBeenCalledTimes(1);
      expect(later.countReferredMembers).toHaveBeenCalledTimes(1);
    });
  });

  it('a bad member id in the score is refused before any read, as main refused it', async () => {
    const port = stubPort();

    await expect(serviceOn(port).calculateScore('not-an-id')).rejects.toThrow();
    expect(port.findConfig).not.toHaveBeenCalled();
    expect(port.findScoredMember).not.toHaveBeenCalled();
  });
});
