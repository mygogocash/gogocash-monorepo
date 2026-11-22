/**
 * #6398 Part 6: runnable mutant killers for the adapter command pins.
 * Each M-row must fail if the named behaviour is removed.
 */
import { Types } from 'mongoose';

import { OfferCashbackAllowedPort } from 'src/offer/offer-cashback-allowed.port';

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

describe('Gototrack adapter mutant killers (#6398 Part 6)', () => {
  it('M1 — listEnabledMerchants keeps enabled:true', async () => {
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

  it('M2 — readUserSettings keeps user_id filter', async () => {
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

  it('M3 — upsertUserSettings keeps upsert:true', async () => {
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

  it('M5 — listMemberDetections sorts observed_at desc', async () => {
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
    expect(steps).toEqual(
      expect.arrayContaining([['sort', [{ observed_at: -1 }]]]),
    );
  });

  it('M6 — listMemberDetections keeps limit 50', async () => {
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
    expect(steps).toEqual(expect.arrayContaining([['limit', [50]]]));
  });

  it('M7 — findActiveScreenshotJob keeps expires_at $gt', async () => {
    const now = new Date('2099-11-15T05:00:00.000Z');
    const jobId = new Types.ObjectId('64b0000000000000000000aa');
    const { chain } = query(null);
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
  });

  it('M10 — offerCashbackAllowedReads is an OfferCashbackAllowedPort', () => {
    const adapter = new MongoGototrackAdapter(
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      { exists: jest.fn(), distinct: jest.fn() } as never,
    );
    expect(adapter.offerCashbackAllowedReads()).toBeInstanceOf(
      OfferCashbackAllowedPort,
    );
  });
});
