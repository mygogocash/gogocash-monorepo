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

  it('questTaskV2LedgerKeyPrefixRange > given quest id > then emits index-usable gte/lt bounds typed as string', () => {
    const prefix = `quest:${questId}:task:`;
    // `$type: 'string'` is load-bearing: `uniq_point_idempotency_key` is
    // partial on `{ $type: 'string', $gt: '' }` and the planner only uses a
    // partial index when the query implies its filter. Without it the
    // leaderboard $match is a COLLSCAN (see point-ledger-keyed-writes e2e).
    expect(questTaskV2LedgerKeyPrefixRange(questId)).toStrictEqual({
      $gte: prefix,
      $lt: `${prefix}\uffff`,
      $type: 'string',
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
    const prefix = `quest:${questId}:task:`;
    expect(pipeline[0]).toStrictEqual({
      $match: {
        idempotency_key: {
          $gte: prefix,
          $lt: `${prefix}￿`,
          $type: 'string',
        },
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
});
