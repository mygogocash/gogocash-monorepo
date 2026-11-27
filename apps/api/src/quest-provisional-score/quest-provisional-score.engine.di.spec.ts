import { Test } from '@nestjs/testing';
import { getModelToken } from '@nestjs/mongoose';

import { Offer } from 'src/offer/schemas/offer.schema';
import { Point } from 'src/point/schemas/point.schema';
import { Quest } from 'src/point/schemas/quest.schema';
import { Conversion } from 'src/withdraw/schemas/conversion.schema';

import {
  MongoQuestProvisionalScoreEngineAdapter,
  QUEST_PROVISIONAL_SCORE_ENGINE_PROVIDER,
} from './quest-provisional-score.engine.mongo.adapter';
import { QuestProvisionalScoreEnginePort } from './quest-provisional-score.engine.port';
import { QuestConversionScoreEvent } from './schemas/quest-conversion-score-event.schema';
import { QuestConversionScoreState } from './schemas/quest-conversion-score-state.schema';
import { QuestProvisionalScoreLease } from './schemas/quest-provisional-score-lease.schema';
import { QuestUserScoreProjection } from './schemas/quest-user-score-projection.schema';

/**
 * Each model token answers with its own name. A constructor parameter whose
 * `@InjectModel` token points at a different model returns that other name.
 */
function stub(name: string) {
  const query = (value: unknown) => {
    const result = Promise.resolve(value);
    return Object.assign(result, {
      lean: () => Promise.resolve(value),
      select: () => query(value),
      sort: () => query(value),
      limit: () => query(value),
    });
  };
  return {
    findById: () => query(name),
    find: () => query([name]),
    findOne: () => query(name),
    findOneAndUpdate: () => Promise.resolve({ owner: name }),
    updateOne: () => Promise.resolve({ matchedCount: 1, who: name }),
    create: () => Promise.resolve(name),
    collection: { countDocuments: async () => (name === 'event' ? 7 : 0) },
  };
}

const TOKENS = [
  [Quest, 'quest'],
  [Conversion, 'conversion'],
  [Point, 'point'],
  [Offer, 'offer'],
  [QuestConversionScoreEvent, 'event'],
  [QuestConversionScoreState, 'state'],
  [QuestUserScoreProjection, 'projection'],
  [QuestProvisionalScoreLease, 'lease'],
] as const;

describe('provisional-score engine model tokens', () => {
  it('each call reaches the model its token names', async () => {
    const moduleRef = await Test.createTestingModule({
      providers: [
        QUEST_PROVISIONAL_SCORE_ENGINE_PROVIDER,
        ...TOKENS.map(([token, name]) => ({
          provide: getModelToken(token.name),
          useValue: stub(name),
        })),
      ],
    }).compile();
    const port = moduleRef.get(QuestProvisionalScoreEnginePort);
    expect(port).toBeInstanceOf(MongoQuestProvisionalScoreEngineAdapter);
    expect(await port.findQuestById('64b1000000000000000000a1')).toBe('quest');
    expect(await port.findConversionById('64b1000000000000000000c1')).toBe(
      'conversion',
    );
    expect(await port.findPointById('64b1000000000000000000d1')).toBe('point');
    expect(await port.findPurchasePoints(640301)).toEqual(['point']);
    expect(await port.findOffers({})).toEqual(['offer']);
    expect(await port.findQuests({})).toEqual(['quest']);
    expect(await port.findState({})).toBe('state');
    expect(await port.findEvent({})).toBe('event');
    expect(await port.countEvents({})).toBe(7);
    expect(await port.findStates({})).toEqual(['state']);
    expect(await port.findPoints({})).toEqual(['point']);
    expect(await port.findProjection({})).toBe('projection');
    expect(await port.scanPointGap({}, 1)).toEqual(['point']);
    const lease = (await port.acquirePointGapLease(
      'k',
      new Date(),
      'owner',
      new Date(),
    )) as { owner: string };
    expect(lease.owner).toBe('lease');
    expect(
      (await port.renewPointGapLease('k', 'owner', new Date())).matchedCount,
    ).toBe(1);
  });
});
