import { MongoQuestBrandPopularityAdapter } from './quest-brand-popularity.mongo.adapter';
import { describeQuestBrandPopularityPortContract } from './quest-brand-popularity.port.contract';
import { fakeAggregationModel } from './testing/fake-aggregation-model';

/**
 * The brand popularity port contract on an in-memory fake of the Conversion
 * model (#6403 Part 2a). CI runs this file;
 * `quest-brand-popularity.port.contract.mongo.spec.ts` runs the same suite on
 * a real MongoDB and skips in CI. The real adapter runs over the fake, so the
 * pipeline it sends is what the fake answers.
 */
describe('MongoQuestBrandPopularityAdapter over the in-memory fake', () => {
  let stored: Array<Record<string, unknown>> = [];

  describeQuestBrandPopularityPortContract('in-memory fake', () => ({
    port: () =>
      new MongoQuestBrandPopularityAdapter(
        fakeAggregationModel(() => stored) as never,
      ),
    brokenPort: () =>
      new MongoQuestBrandPopularityAdapter(
        fakeAggregationModel(() => stored, { down: true }) as never,
      ),
    reset: async () => {
      stored = [];
    },
    storeConversions: async (rows) => {
      stored.push(...rows.map((row) => ({ ...row })));
    },
  }));
});
