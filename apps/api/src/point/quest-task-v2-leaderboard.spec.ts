import { Types } from 'mongoose';
import {
  buildTaskV2QuestRankPipeline,
  questTaskV2LedgerKeyPrefix,
  questTaskV2LedgerKeyPrefixRange,
  questTaskV2NetPointExpression,
} from './quest-task-v2-leaderboard';

describe('quest-task-v2-leaderboard', () => {
  const questId = '6942b79d7b9f8214ada6eed5';

  it('questTaskV2LedgerKeyPrefix > given quest id > then anchors quest:task prefix', () => {
    expect(questTaskV2LedgerKeyPrefix(questId)).toBe(`quest:${questId}:task:`);
  });

  it('questTaskV2LedgerKeyPrefixRange > given quest id > then emits index-usable gte/lt bounds', () => {
    const prefix = `quest:${questId}:task:`;
    expect(questTaskV2LedgerKeyPrefixRange(questId)).toEqual({
      $gte: prefix,
      $lt: `${prefix}\uffff`,
    });
    // Award and compensation keys stay inside the closed-open range.
    const award = `${prefix}user:u1:epoch:0`;
    const compensation = `${prefix}user:u1:epoch:0:compensation`;
    const foreign = `quest:other:task:user:u1:epoch:0`;
    const range = questTaskV2LedgerKeyPrefixRange(questId);
    expect(award >= range.$gte && award < range.$lt).toBe(true);
    expect(compensation >= range.$gte && compensation < range.$lt).toBe(true);
    expect(foreign >= range.$gte && foreign < range.$lt).toBe(false);
  });

  it('questTaskV2NetPointExpression > given add/remove > then nets signed points', () => {
    const expr = questTaskV2NetPointExpression();
    expect(expr).toEqual({
      $cond: [
        { $eq: ['$type', 'add'] },
        '$point',
        {
          $cond: [
            { $eq: ['$type', 'remove'] },
            { $multiply: ['$point', -1] },
            0,
          ],
        },
      ],
    });
  });

  it('buildTaskV2QuestRankPipeline > given optional userId > then scopes match and drops non-positive nets', () => {
    const userId = new Types.ObjectId().toHexString();
    const pipeline = buildTaskV2QuestRankPipeline(questId, userId);
    expect(pipeline[0]).toEqual({
      $match: {
        idempotency_key: questTaskV2LedgerKeyPrefixRange(questId),
        type: { $in: ['add', 'remove'] },
        user_id: new Types.ObjectId(userId),
      },
    });
    expect(pipeline).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          $group: expect.objectContaining({
            point: { $sum: questTaskV2NetPointExpression() },
          }),
        }),
        { $match: { point: { $gt: 0 } } },
      ]),
    );
  });

  it('buildTaskV2QuestRankPipeline > given referral award keys > then nets them into extra_point_referral (#4940)', () => {
    // Real Mongo proof: quest-referral-leaderboard.mongo.spec.ts. CI runs no
    // Mongo, so this pins the stage shape the app's My Rank split depends on.
    const pipeline = buildTaskV2QuestRankPipeline(questId);
    const group = pipeline.find((stage) => '$group' in stage) as {
      $group: Record<string, unknown>;
    };
    expect(group.$group.extra_point_referral).toEqual({
      $sum: {
        $cond: [
          { $gte: [{ $indexOfCP: ['$idempotency_key', ':referrer:'] }, 0] },
          questTaskV2NetPointExpression(),
          0,
        ],
      },
    });
    const project = pipeline.find((stage) => '$project' in stage) as {
      $project: Record<string, unknown>;
    };
    expect(project.$project.extra_point_referral).toBe(1);
  });
});
