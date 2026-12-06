import { Types } from 'mongoose';
import { fakeQuestCatalogInsightsStore } from './quest-catalog-insights.fake';

/**
 * The in-memory collections' sort order, tested on its own (#7608 review, CR1).
 * The contract fake specs prove the adapters over the fake; they would not
 * notice a fake that ordered values differently from MongoDB.
 */
describe('quest catalog fake store sort order', () => {
  const store = fakeQuestCatalogInsightsStore();
  afterAll(async () => store.close());
  beforeEach(async () => store.reset());

  const rowId = (n: number) =>
    new Types.ObjectId(n.toString(16).padStart(24, '0'));
  const hex = '0000000000000000000000aa';
  const objectId = new Types.ObjectId(hex);
  const labels = ['missing', 'number', 'string', 'objectId', 'date'] as const;
  const stored: Record<(typeof labels)[number], unknown> = {
    missing: undefined,
    number: 7,
    string: hex,
    objectId,
    date: new Date('2026-11-25T03:00:00.000Z'),
  };

  async function sortedLabels(
    order: readonly (typeof labels)[number][],
    direction: 1 | -1,
  ) {
    await store.seed({
      quests: order.map((label, index) => ({
        _id: rowId(index + 1),
        label,
        ...(label === 'missing' ? {} : { start_date: stored[label] }),
      })),
    });
    const rows = await store.models.quest.collection
      .find({}, { sort: { start_date: direction } })
      .toArray();
    return rows.map((row) => row.label);
  }

  it.each([
    ['ascending', 1, [...labels]],
    ['descending', -1, [...labels].reverse()],
  ] as const)(
    'orders a missing field, numbers, strings, ObjectIds and Dates as MongoDB does, %s',
    async (_name, direction, expected) => {
      for (const order of [labels, [...labels].reverse()]) {
        await store.reset();
        expect(await sortedLabels(order, direction)).toEqual(expected);
      }
    },
  );

  it('keeps an ObjectId and its hex string apart in either input order', async () => {
    for (const order of [
      ['string', 'objectId'],
      ['objectId', 'string'],
    ] as const) {
      await store.reset();
      expect(await sortedLabels(order, 1)).toEqual(['string', 'objectId']);
    }
  });

  it('refuses a sort key type it does not model', async () => {
    await store.seed({
      quests: [
        { _id: rowId(1), start_date: { nested: 1 } },
        { _id: rowId(2), start_date: { nested: 2 } },
      ],
    });
    await expect(
      Promise.resolve().then(() =>
        store.models.quest.collection
          .find({}, { sort: { start_date: 1 } })
          .toArray(),
      ),
    ).rejects.toThrow('Unsupported stand-in sort values');
  });
});
