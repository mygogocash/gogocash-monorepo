import { Types } from 'mongoose';

import { MongoAdminDeepLinkListAdapter } from './admin-deep-link-list.mongo.adapter';

/**
 * #6402 Part 31: what `MongoAdminDeepLinkListAdapter` sends, as
 * `AdminService.getDeepLinkList` sent it before the move: one `aggregate` on
 * the Deeplink model, with today's pipeline (pinned as JSON text, so the key
 * order of every stage and `$lookup` is too), awaited as it is (`then`, never
 * `exec`), the member scope built from the country set. Ids leave as text,
 * nested ones included; a model's error reaches the caller unchanged.
 */

/** The pipeline main's `getDeepLinkList` sent, for a member scope or none. */
function todaysPipeline(memberScope: Record<string, unknown> | null) {
  return [
    {
      $lookup: {
        from: 'offers',
        let: {
          oid: '$offer_id',
          src: { $ifNull: ['$source', 'involve'] },
        },
        pipeline: [
          {
            $match: {
              $expr: {
                $and: [
                  { $eq: [{ $ifNull: ['$source', 'involve'] }, '$$src'] },
                  { $eq: ['$offer_id', '$$oid'] },
                ],
              },
            },
          },
          { $limit: 1 },
        ],
        as: 'offer',
      },
    },
    { $unwind: '$offer' },
    {
      $lookup: {
        from: 'users',
        localField: 'user_id',
        foreignField: '_id',
        pipeline: [
          ...(memberScope ? [{ $match: memberScope }] : []),
          { $project: { email: 1 } },
        ],
        as: 'user',
      },
    },
    { $unwind: '$user' },
  ];
}

/** A Deeplink model stand-in whose aggregate answers `rows` when awaited. */
function recordingModel(rows: unknown, error?: Error) {
  const exec = jest.fn();
  const then = jest.fn(
    (
      onFulfilled?: (value: unknown) => unknown,
      onRejected?: (reason: unknown) => unknown,
    ) =>
      (error ? Promise.reject(error) : Promise.resolve(rows)).then(
        onFulfilled,
        onRejected,
      ),
  );
  const aggregate = jest.fn((_pipeline: unknown[]) => ({ exec, then }));
  return { model: { aggregate }, aggregate, exec, then };
}

const hex = (n: number) => `6865${String(n).padStart(20, '0')}`;

describe('MongoAdminDeepLinkListAdapter call shape (#6402 Part 31)', () => {
  it("sends today's pipeline for head office, with no member $match, as one aggregate awaited as it is", async () => {
    const m = recordingModel([]);
    await new MongoAdminDeepLinkListAdapter(m.model as never).listDeepLinks(
      'all',
    );
    expect(m.aggregate).toHaveBeenCalledTimes(1);
    expect(m.aggregate.mock.calls[0]).toHaveLength(1);
    expect(JSON.stringify(m.aggregate.mock.calls[0][0])).toBe(
      JSON.stringify(todaysPipeline(null)),
    );
    expect(m.then).toHaveBeenCalledTimes(1);
    expect(m.exec).not.toHaveBeenCalled();
  });

  it.each([
    [['TH'], { market: { $in: ['TH', null] } }],
    [['VN'], { market: { $in: ['VN'] } }],
    [['VN', 'TH'], { market: { $in: ['VN', 'TH', null] } }],
    [[], { market: { $in: [] } }],
  ])(
    'joins only the members of %j',
    async (countrySet: string[], memberScope) => {
      const m = recordingModel([]);
      await new MongoAdminDeepLinkListAdapter(m.model as never).listDeepLinks(
        countrySet,
      );
      expect(JSON.stringify(m.aggregate.mock.calls[0][0])).toBe(
        JSON.stringify(todaysPipeline(memberScope)),
      );
    },
  );

  // Moved from admin.service.spec.ts (#6402 Part 31), against the same kind
  // of stand-in: the shape keeps one home, beside the pipeline. Same
  // collision hazard as getConversionAll: a deeplink joins its offer by
  // offer_id, which is unique only within a source. Key the join off the
  // deeplink's own source (defaulted to 'involve') so a same-id offer from a
  // different network can't be $unwind-joined. Involve-only data is unchanged.
  it('getDeepLinkList > offers $lookup is source-constrained keyed off the deeplink source', async () => {
    const m = recordingModel([]);
    await new MongoAdminDeepLinkListAdapter(m.model as never).listDeepLinks(
      'all',
    );

    const pipeline = m.aggregate.mock.calls[0][0] as any[];
    const offerLookup = pipeline.find(
      (s: any) => s.$lookup && s.$lookup.from === 'offers',
    ).$lookup;
    expect(offerLookup.localField).toBeUndefined();
    expect(offerLookup.foreignField).toBeUndefined();
    expect(offerLookup.let).toEqual({
      oid: '$offer_id',
      src: { $ifNull: ['$source', 'involve'] },
    });
    const innerMatch = offerLookup.pipeline.find((s: any) => s.$match).$match;
    expect(innerMatch.$expr.$and).toEqual(
      expect.arrayContaining([
        { $eq: [{ $ifNull: ['$source', 'involve'] }, '$$src'] },
        { $eq: ['$offer_id', '$$oid'] },
      ]),
    );
    expect(offerLookup.pipeline.some((s: any) => s.$limit === 1)).toBe(true);
    // The users join is a different collection (no source dimension) and
    // stays a plain localField/foreignField lookup.
    const userLookup = pipeline.find(
      (s: any) => s.$lookup && s.$lookup.from === 'users',
    ).$lookup;
    expect(userLookup.localField).toBe('user_id');
  });

  it('hands the rows over with every id as text, nested ones included, and everything else as given', async () => {
    const at = new Date('2026-10-01T00:00:00.000Z');
    const m = recordingModel([
      {
        _id: new Types.ObjectId(hex(1)),
        user_id: new Types.ObjectId(hex(2)),
        offer_id: 5001,
        source: null,
        createdAt: at,
        offer: {
          _id: new Types.ObjectId(hex(3)),
          brand_id: new Types.ObjectId(hex(4)),
          terms: [{ _id: new Types.ObjectId(hex(5)), text: 'kept' }],
        },
        user: { _id: new Types.ObjectId(hex(2)), email: 'a@example.invalid' },
      },
    ]);
    expect(
      await new MongoAdminDeepLinkListAdapter(m.model as never).listDeepLinks(
        'all',
      ),
    ).toEqual([
      {
        _id: hex(1),
        user_id: hex(2),
        offer_id: 5001,
        source: null,
        createdAt: at,
        offer: {
          _id: hex(3),
          brand_id: hex(4),
          terms: [{ _id: hex(5), text: 'kept' }],
        },
        user: { _id: hex(2), email: 'a@example.invalid' },
      },
    ]);
  });

  it("lets the aggregate's error through unchanged", async () => {
    const down = new Error('the store is down');
    const m = recordingModel([], down);
    await expect(
      new MongoAdminDeepLinkListAdapter(m.model as never).listDeepLinks('all'),
    ).rejects.toBe(down);
  });
});
