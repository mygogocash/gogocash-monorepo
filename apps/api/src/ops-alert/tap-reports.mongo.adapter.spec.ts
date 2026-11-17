import { MongoTapReportsAdapter } from './tap-reports.mongo.adapter';

/**
 * #6401 Part 6: what `MongoTapReportsAdapter` asks of its models, with
 * stand-ins, so the CI run (which skips the real-MongoDB specs) still pins the
 * options the contract cannot reach: the sort, the field selection, the time
 * limit, the dropped store id and the store error that must pass through.
 */
const WINDOW = {
  baselineStart: new Date('2026-10-24T17:00:00.000Z'),
  recentStart: new Date('2026-11-07T17:00:00.000Z'),
  recentEnd: new Date('2026-11-14T17:00:00.000Z'),
};
const FROM = new Date('2026-11-14T17:00:00.000Z');
const TO = new Date('2026-11-15T17:00:00.000Z');
const STORE_ERROR = Object.assign(new Error('mongo down'), { code: 6 });

/** A query chain whose every builder returns it, so a test can read what was asked. */
function chain(result: () => Promise<unknown>) {
  const query = {
    select: jest.fn(),
    lean: jest.fn(),
    maxTimeMS: jest.fn(),
    option: jest.fn(),
    exec: jest.fn(result),
  };
  query.select.mockReturnValue(query);
  query.lean.mockReturnValue(query);
  query.maxTimeMS.mockReturnValue(query);
  query.option.mockReturnValue(query);
  return query;
}

function harness(failWith?: Error) {
  const answer = (value: unknown) => () =>
    failWith ? Promise.reject(failWith) : Promise.resolve(value);
  const taps = {
    findOne: jest.fn(answer(null)),
    aggregate: jest.fn(() => ({ toArray: jest.fn(answer([])) })),
  };
  const offerQuery = chain(answer([]));
  const conversionQuery = chain(answer([]));
  const offerModel = {
    db: { collection: jest.fn(() => taps) },
    find: jest.fn(() => offerQuery),
  };
  const conversionModel = { aggregate: jest.fn(() => conversionQuery) };
  const adapter = new MongoTapReportsAdapter(
    offerModel as never,
    conversionModel as never,
  );
  return { adapter, taps, offerModel, conversionModel, offerQuery };
}

describe('MongoTapReportsAdapter (#6401 Part 6)', () => {
  it('ends the failed-tap pipeline with the most failures first', async () => {
    const { adapter, taps } = harness();
    await adapter.failedTapBuckets(FROM, TO);
    const [pipeline, options] = taps.aggregate.mock.calls[0] as unknown as [
      Array<Record<string, unknown>>,
      unknown,
    ];
    expect(pipeline.map((stage) => Object.keys(stage)[0])).toEqual([
      '$match',
      '$group',
      '$group',
      '$sort',
    ]);
    expect(pipeline[3]).toEqual({ $sort: { failed: -1 } });
    expect(options).toBeUndefined();
  });

  it('reads the offers by id with the four name fields, and hands over no store id', async () => {
    const { adapter, offerModel, offerQuery } = harness();
    offerQuery.exec.mockResolvedValue([
      {
        _id: 'store-id-1',
        offer_id: 101,
        source: 'involve',
        offer_name: 'Shopee TH - CPS',
        offer_name_display: 'Shopee',
      },
      { _id: 'store-id-2', offer_id: 202, source: 'optimise' },
    ]);
    await expect(adapter.offerNames([101, 202])).resolves.toEqual([
      {
        offer_id: 101,
        source: 'involve',
        offer_name: 'Shopee TH - CPS',
        offer_name_display: 'Shopee',
      },
      { offer_id: 202, source: 'optimise' },
    ]);
    expect(offerModel.find).toHaveBeenCalledWith({
      offer_id: { $in: [101, 202] },
    });
    expect(offerQuery.select).toHaveBeenCalledWith(
      'offer_id source offer_name offer_name_display',
    );
    expect(offerQuery.maxTimeMS).not.toHaveBeenCalled();
  });

  it('bounds the watch shop-name read at 60 seconds, with the same fields', async () => {
    const { adapter, offerQuery } = harness();
    await adapter.offerNamesBounded([101]);
    expect(offerQuery.select).toHaveBeenCalledWith(
      'offer_id source offer_name offer_name_display',
    );
    expect(offerQuery.maxTimeMS).toHaveBeenCalledWith(60_000);
  });

  it('answers a stored drop count of zero as zero, and a day with no row as null', async () => {
    const { adapter, taps } = harness();
    taps.findOne.mockResolvedValueOnce({ _id: '2026-11-15', count: 0 });
    await expect(adapter.droppedTapCount('2026-11-15')).resolves.toBe(0);
    taps.findOne.mockResolvedValueOnce(null);
    await expect(adapter.droppedTapCount('2026-11-16')).resolves.toBeNull();
    expect(taps.findOne).toHaveBeenLastCalledWith({ _id: '2026-11-16' });
  });

  describe('a store error', () => {
    it.each<[string, (adapter: MongoTapReportsAdapter) => Promise<unknown>]>([
      ['hasTapBefore', (a) => a.hasTapBefore(TO)],
      ['failedTapBuckets', (a) => a.failedTapBuckets(FROM, TO)],
      ['droppedTapCount', (a) => a.droppedTapCount('2026-11-15')],
      ['offerNames', (a) => a.offerNames([101])],
      ['successTapCounts', (a) => a.successTapCounts(FROM, TO)],
      ['conversionCounts', (a) => a.conversionCounts(FROM, TO)],
      ['hasSuccessTapBefore', (a) => a.hasSuccessTapBefore(TO)],
      ['successTapWindowCounts', (a) => a.successTapWindowCounts(WINDOW)],
      ['conversionWindowCounts', (a) => a.conversionWindowCounts(WINDOW)],
      ['offerNamesBounded', (a) => a.offerNamesBounded([101])],
    ])('from %s reaches the caller as it came', async (_name, call) => {
      const { adapter } = harness(STORE_ERROR);
      await expect(call(adapter)).rejects.toBe(STORE_ERROR);
    });
  });
});
