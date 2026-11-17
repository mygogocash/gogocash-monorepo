import {
  TRACKING_TAPS_COLLECTION,
  TrackingTapsFailedTapsReader,
} from './failed-taps.reader';
import { MongoTapReportsAdapter } from './tap-reports.mongo.adapter';

/** The reader on the real adapter over a stand-in for the Offer model. */
const readerOn = (offerModel: unknown) =>
  new TrackingTapsFailedTapsReader(
    new MongoTapReportsAdapter(offerModel as never, {} as never),
  );

const WINDOW = {
  from: new Date('2026-09-26T17:00:00.000Z'),
  to: new Date('2026-09-27T17:00:00.000Z'),
};

function harness(opts: {
  recorded: unknown;
  buckets?: unknown[];
  offers?: unknown[];
}) {
  const findOne = jest.fn().mockResolvedValue(opts.recorded);
  const aggregate = jest.fn(() => ({
    toArray: async () => opts.buckets ?? [],
  }));
  const collection = jest.fn(() => ({ findOne, aggregate }));
  const find = jest.fn(() => ({
    select: () => ({ lean: () => ({ exec: async () => opts.offers ?? [] }) }),
  }));
  const reader = readerOn({
    db: { collection },
    find,
  });
  return { reader, collection, findOne, aggregate, find };
}

describe('TrackingTapsFailedTapsReader', () => {
  it('reads #2873 tap collection by name', async () => {
    const { reader, collection } = harness({ recorded: null });
    await reader.failedTaps(WINDOW);
    expect(TRACKING_TAPS_COLLECTION).toBe('tracking_taps');
    expect(collection).toHaveBeenCalledWith('tracking_taps');
  });

  it('says not available while no tap was recorded before the day ended (#2873 not live)', async () => {
    const { reader, findOne, aggregate } = harness({ recorded: null });
    await expect(reader.failedTaps(WINDOW)).resolves.toEqual({
      available: false,
    });
    expect(findOne).toHaveBeenCalledWith(
      { occurred_at: { $lt: WINDOW.to } },
      { projection: { _id: 1 } },
    );
    expect(aggregate).not.toHaveBeenCalled();
  });

  it('reports a real zero once recording exists', async () => {
    const { reader } = harness({ recorded: { _id: 'x' }, buckets: [] });
    await expect(reader.failedTaps(WINDOW)).resolves.toEqual({
      available: true,
      total: 0,
      groups: [],
    });
  });

  it('counts yesterday failures per shop, partner and country, with the commonest reason in plain words', async () => {
    const { reader, aggregate } = harness({
      recorded: { _id: 'x' },
      buckets: [
        {
          _id: { offer_id: 101, partner: 'involve', countries: ['TH'] },
          failed: 5,
          codes: [
            { code: 'SPONSOR_MINT_FAILED', n: 1 },
            { code: 'OFFER_NOT_AVAILABLE', n: 4 },
          ],
        },
        {
          _id: { offer_id: 202, partner: 'optimise', countries: ['TH', 'MY'] },
          failed: 2,
          codes: [{ code: null, n: 2 }],
        },
        {
          _id: { partner: 'involve', shop_id: 'xs-9', countries: null },
          failed: 1,
          codes: [],
        },
      ],
      offers: [
        { offer_id: 101, source: 'involve', offer_name: 'Shopee TH - CPS' },
        {
          offer_id: 202,
          source: 'optimise',
          offer_name_display: 'Lazada Thailand',
        },
      ],
    });

    await expect(reader.failedTaps(WINDOW)).resolves.toEqual({
      available: true,
      total: 8,
      groups: [
        {
          shop: 'Shopee TH - CPS',
          source: 'involve',
          country: 'TH',
          failed: 5,
          topReason: 'Offer not available',
        },
        {
          shop: 'Lazada Thailand',
          source: 'optimise',
          country: 'TH, MY',
          failed: 2,
          topReason: undefined,
        },
        {
          shop: 'Xtra shop xs-9',
          source: 'involve',
          country: '',
          failed: 1,
          topReason: undefined,
        },
      ],
    });

    const pipeline = (aggregate.mock.calls[0] as unknown[])[0] as Array<
      Record<string, unknown>
    >;
    expect(pipeline[0]).toEqual({
      $match: {
        result: 'failure',
        occurred_at: { $gte: WINDOW.from, $lt: WINDOW.to },
      },
    });
  });

  it('never reads or groups by the member id (PDPA)', async () => {
    const { reader, aggregate } = harness({ recorded: { _id: 'x' } });
    await reader.failedTaps(WINDOW);
    expect(JSON.stringify(aggregate.mock.calls)).not.toContain('user_id');
  });
});

describe('TrackingTapsFailedTapsReader.droppedTaps (#3109)', () => {
  function reader(row: unknown) {
    const findOne = jest.fn().mockResolvedValue(row);
    const collection = jest.fn(() => ({ findOne }));
    return {
      reader: readerOn({
        db: { collection },
      }),
      collection,
      findOne,
    };
  }

  it("reads the Bangkok day's count by its key from the drop-count collection", async () => {
    const {
      reader: r,
      collection,
      findOne,
    } = reader({
      _id: '2026-09-27',
      count: 12,
    });
    // Yesterday 00:00 Bangkok = 17:00 UTC the day before.
    await expect(r.droppedTaps(WINDOW.from)).resolves.toBe(12);
    expect(collection).toHaveBeenCalledWith('tracking_tap_drop_counts');
    expect(findOne).toHaveBeenCalledWith({ _id: '2026-09-27' });
  });

  it('a day with no count, or a malformed one, dropped none', async () => {
    await expect(reader(null).reader.droppedTaps(WINDOW.from)).resolves.toBe(0);
    await expect(
      reader({ _id: '2026-09-27', count: 'x' }).reader.droppedTaps(WINDOW.from),
    ).resolves.toBe(0);
  });

  it('lets a failed read reach the report, which prints "Could not be read"', async () => {
    const findOne = jest.fn().mockRejectedValue(new Error('mongo down'));
    const r = readerOn({
      db: { collection: () => ({ findOne }) },
    });
    await expect(r.droppedTaps(WINDOW.from)).rejects.toThrow('mongo down');
  });
});
