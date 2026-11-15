import type { Connection } from 'mongoose';

import { changedRowsIn } from './recorded-rows';

describe('changedRowsIn (#6401)', () => {
  let store: Record<string, unknown>[];

  const connection = (): Connection =>
    ({
      collection: () => ({
        find: () => ({
          toArray: async () => store.map((doc) => ({ ...doc })),
        }),
      }),
    }) as unknown as Connection;

  beforeEach(() => {
    store = [
      {
        _id: 'row-1',
        name: 'Alpha',
        count: 1,
        at: new Date('2026-11-15T05:00:00.000Z'),
        __v: 0,
      },
      {
        _id: 'row-2',
        name: 'Beta',
        count: 2,
      },
    ];
  });

  it('returns an empty list when nothing changes', async () => {
    const source = changedRowsIn(connection, 'offers');
    await source.begin();
    await expect(source.end()).resolves.toEqual([]);
  });

  it('records inserted, updated, and deleted rows in deterministic order', async () => {
    const source = changedRowsIn(connection, 'offers');
    await source.begin();

    store = [
      {
        _id: 'row-1',
        name: 'Alpha',
        count: 1,
        at: new Date('2026-11-15T05:00:00.000Z'),
        ops_alerted_at: new Date('2026-11-15T05:00:00.000Z'),
        __v: 1,
      },
      {
        _id: 'row-3',
        name: 'Gamma',
        count: 3,
      },
    ];

    await expect(source.end()).resolves.toEqual([
      {
        op: 'inserted',
        row: { _id: 'row-3', name: 'Gamma', count: 3 },
      },
      {
        op: 'updated',
        row: {
          _id: 'row-1',
          name: 'Alpha',
          count: 1,
          at: '2026-11-15T05:00:00.000Z',
          ops_alerted_at: '2026-11-15T05:00:00.000Z',
        },
      },
      {
        op: 'deleted',
        row: { _id: 'row-2', name: 'Beta', count: 2 },
      },
    ]);
  });

  it('omits _id on inserted rows when omitInsertedId is enabled', async () => {
    const source = changedRowsIn(connection, 'partner_order_notices', {
      omitInsertedId: true,
    });
    await source.begin();

    store.push({ _id: 'generated-1', partner: 'involve', outcome: 'saved' });
    store.push({ _id: 'generated-2', partner: 'involve', outcome: 'held' });

    await expect(source.end()).resolves.toEqual([
      {
        op: 'inserted',
        row: { partner: 'involve', outcome: 'held' },
      },
      {
        op: 'inserted',
        row: { partner: 'involve', outcome: 'saved' },
      },
    ]);
  });

  it('resets the baseline on the next begin call', async () => {
    const source = changedRowsIn(connection, 'offers');
    await source.begin();
    store.push({ _id: 'row-3', name: 'Gamma' });
    await source.end();

    await source.begin();
    await expect(source.end()).resolves.toEqual([]);
  });
});
