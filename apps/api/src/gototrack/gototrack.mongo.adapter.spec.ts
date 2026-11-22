import { Types } from 'mongoose';

import { MongoGototrackAdapter } from './gototrack.mongo.adapter';

type Step = [string, unknown[]];

function query(answer: unknown) {
  const steps: Step[] = [];
  const chain: Record<string, jest.Mock> = {};
  for (const name of ['select', 'sort', 'limit']) {
    chain[name] = jest.fn((...args: unknown[]) => {
      steps.push([name, args]);
      return chain;
    });
  }
  chain.lean = jest.fn((...args: unknown[]) => {
    steps.push(['lean', args]);
    return Promise.resolve(answer);
  });
  return { chain, steps };
}

const USER = '64b000000000000000000001';

describe('MongoGototrackAdapter command pins (#6398 Part 6)', () => {
  it('listEnabledMerchants filters on enabled and leans', async () => {
    const find = jest.fn(() => query([]).chain);
    await new MongoGototrackAdapter(
      { find } as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
    ).listEnabledMerchants();
    expect(find).toHaveBeenCalledWith({ enabled: true });
  });

  it('readUserSettings finds one row by user id and leans', async () => {
    const { chain, steps } = query(null);
    const findOne = jest.fn(() => chain);
    await new MongoGototrackAdapter(
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      { findOne } as never,
      {} as never,
    ).readUserSettings(USER);
    expect(findOne).toHaveBeenCalledWith({ user_id: USER });
    expect(steps).toEqual([['lean', []]]);
  });

  it('upsertUserSettings sends findOneAndUpdate with upsert and after', async () => {
    const update = { enabled: true };
    const findOneAndUpdate = jest.fn(() => ({
      lean: () => Promise.resolve({ user_id: USER, enabled: true }),
    }));
    await new MongoGototrackAdapter(
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      { findOneAndUpdate } as never,
      {} as never,
    ).upsertUserSettings(USER, update);
    expect(findOneAndUpdate).toHaveBeenCalledWith(
      { user_id: USER },
      { $set: update },
      { returnDocument: 'after', upsert: true },
    );
  });

  it('listMemberDetections sorts by observed_at descending with limit 50', async () => {
    const { chain, steps } = query([]);
    const find = jest.fn(() => chain);
    await new MongoGototrackAdapter(
      {} as never,
      { find } as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
    ).listMemberDetections(USER);
    expect(find).toHaveBeenCalledWith({ user_id: USER });
    expect(steps).toEqual([
      ['sort', [{ observed_at: -1 }]],
      ['limit', [50]],
      ['lean', []],
    ]);
  });

  it('findActiveScreenshotJob checks expiry with now', async () => {
    const now = new Date('2026-11-15T05:00:00.000Z');
    const jobId = new Types.ObjectId('64b0000000000000000000aa');
    const { chain, steps } = query(null);
    const findOne = jest.fn(() => chain);
    await new MongoGototrackAdapter(
      {} as never,
      {} as never,
      {} as never,
      { findOne } as never,
      {} as never,
      {} as never,
    ).findActiveScreenshotJob(jobId, USER, now);
    expect(findOne).toHaveBeenCalledWith({
      _id: jobId,
      user_id: USER,
      expires_at: { $gt: now },
    });
    expect(steps).toEqual([['lean', []]]);
  });
});
