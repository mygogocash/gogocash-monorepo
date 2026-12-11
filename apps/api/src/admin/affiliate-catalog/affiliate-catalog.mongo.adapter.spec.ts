import { fakeCatalogueModels } from '../testing/fake-catalogue-models';
import { MongoAffiliateCatalogAdapter } from './affiliate-catalog.mongo.adapter';

/**
 * #6402 Part 41: the catalogue coverage adapter sends the aggregation the
 * service sent before the move, stage for stage and key for key, awaited as
 * it was (no `.exec()`, no option: the in-memory model has no `option`). The
 * recordings hold the wire pipeline; this pins it in CI.
 */
const PIPELINE = [
  {
    $group: {
      _id: {
        $cond: [
          {
            $or: [
              { $eq: [{ $ifNull: ['$source', null] }, null] },
              { $eq: ['$source', ''] },
            ],
          },
          'involve',
          '$source',
        ],
      },
      total: { $sum: 1 },
      approved: {
        $sum: {
          $cond: [
            {
              $and: [
                { $ne: ['$status', 'pending_review'] },
                { $ne: ['$status', 'rejected'] },
              ],
            },
            1,
            0,
          ],
        },
      },
      pending_review: {
        $sum: { $cond: [{ $eq: ['$status', 'pending_review'] }, 1, 0] },
      },
      rejected: {
        $sum: { $cond: [{ $eq: ['$status', 'rejected'] }, 1, 0] },
      },
      last_synced_at: { $max: '$partner_last_synced_at' },
    },
  },
];

function adapterOn() {
  const models = fakeCatalogueModels();
  const adapter = new MongoAffiliateCatalogAdapter(models.offers as never);
  return { models, adapter };
}

describe('MongoAffiliateCatalogAdapter call shapes (#6402 Part 41)', () => {
  it('sends the coverage aggregation stage for stage, awaited with no option', async () => {
    const { models, adapter } = adapterOn();
    await adapter.coverageBySource();
    expect(models.calls).toHaveLength(1);
    const [call] = models.calls;
    expect(call).toMatchObject({ model: 'Offer', method: 'aggregate' });
    expect(JSON.stringify(call.pipeline)).toBe(JSON.stringify(PIPELINE));
    expect(call.chain).toEqual(['then']);
  });

  it('names each group by its source, then its counts and time', async () => {
    const { models, adapter } = adapterOn();
    models.offers.docs.push({ source: 'optimise', status: 'approved' });
    const [row] = await adapter.coverageBySource();
    expect(Object.keys(row)).toEqual([
      'source',
      'total',
      'approved',
      'pending_review',
      'rejected',
      'last_synced_at',
    ]);
  });

  it('rejects, and does not throw at once, when the model cannot build the read', async () => {
    const { models, adapter } = adapterOn();
    const broken = new Error('cannot build');
    models.offers.throwAtBuild = broken;
    let pending: Promise<unknown> | undefined;
    expect(() => {
      pending = adapter.coverageBySource();
    }).not.toThrow();
    await expect(pending).rejects.toBe(broken);
  });
});
