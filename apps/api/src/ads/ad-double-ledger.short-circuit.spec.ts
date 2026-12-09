import { Types } from 'mongoose';

import { MongoAdDoubleLedgerAdapter } from './ad-double-ledger.mongo.adapter';
import { PostgresAdDoubleLedgerAdapter } from './ad-double-ledger.postgres.adapter';
import { MongoRewardedAdPermitAdapter } from './rewarded-ad-permit.mongo.adapter';
import { PostgresRewardedAdPermitAdapter } from './rewarded-ad-permit.postgres.adapter';

describe('ads adapters empty-input / zero-limit short-circuits', () => {
  it('short-circuits empty grantKeys in consumedGrantKeys without querying DB', async () => {
    const mongoModel = { find: jest.fn() };
    const pgPool = { query: jest.fn(), connect: jest.fn() };
    const mongo = new MongoRewardedAdPermitAdapter(mongoModel as never);
    const pg = new PostgresRewardedAdPermitAdapter(pgPool as never);

    expect(await mongo.consumedGrantKeys([])).toEqual([]);
    expect(await pg.consumedGrantKeys([])).toEqual([]);
    expect(mongoModel.find).not.toHaveBeenCalled();
    expect(pgPool.query).not.toHaveBeenCalled();
  });

  it('short-circuits empty actions, zero limit, and empty keys in AdDoubleLedger adapters', async () => {
    const pointsModel = { find: jest.fn() };
    const pgPool = { query: jest.fn(), connect: jest.fn() };
    const mongo = new MongoAdDoubleLedgerAdapter(pointsModel as never);
    const pg = new PostgresAdDoubleLedgerAdapter(pgPool as never);
    const member = new Types.ObjectId('65a000000000000000000001');
    const from = new Date('2026-01-01T00:00:00Z');
    const to = new Date('2026-01-02T00:00:00Z');

    expect(
      await mongo.grantCandidates({ member, actions: [], from, to, limit: 10 }),
    ).toEqual([]);
    expect(
      await mongo.grantCandidates({
        member,
        actions: ['ad_reward'],
        from,
        to,
        limit: 0,
      }),
    ).toEqual([]);
    expect(await mongo.rowsByKeys([])).toEqual([]);
    expect(
      await pg.grantCandidates({ member, actions: [], from, to, limit: 10 }),
    ).toEqual([]);
    expect(
      await pg.grantCandidates({
        member,
        actions: ['ad_reward'],
        from,
        to,
        limit: 0,
      }),
    ).toEqual([]);
    expect(pointsModel.find).not.toHaveBeenCalled();
    expect(pgPool.query).not.toHaveBeenCalled();
  });
});
