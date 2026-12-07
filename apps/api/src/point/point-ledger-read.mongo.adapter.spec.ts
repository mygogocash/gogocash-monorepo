import { Types } from 'mongoose';

import { MongoPointLedgerReadAdapter } from './point-ledger-read.mongo.adapter';

/**
 * #6403 Part 11c-1: the three reads `PointService.summariseInvitedFriends`
 * runs side by side in one `Promise.all` were bare queries on main, sent by
 * `Promise.all` itself. The adapter hands back the model's own query, so
 * nothing is sent while the list is still being built, and a query that
 * cannot be built throws at once, stopping the list where main's array
 * stopped. The contract specs read real data and cannot see either.
 */
const REFERRER = new Types.ObjectId('64b000000000000000000001');
const FRIENDS = [new Types.ObjectId('64b000000000000000000002')];

function deferredQuery() {
  return { then: jest.fn(), exec: jest.fn() };
}

function adapterOver(models: { conversion?: unknown; payout?: unknown }) {
  return new MongoPointLedgerReadAdapter(
    {} as never,
    {} as never,
    (models.conversion ?? {}) as never,
    (models.payout ?? {}) as never,
    {} as never,
  );
}

const refusedBuild = () => {
  throw new Error('refused while building');
};

describe('MongoPointLedgerReadAdapter: the friend summary reads stay lazy', () => {
  it('approvedPurchaserIds hands back the distinct query unsent', () => {
    const query = deferredQuery();
    const adapter = adapterOver({ conversion: { distinct: () => query } });
    expect(adapter.approvedPurchaserIds(FRIENDS)).toBe(query);
    expect(query.then).not.toHaveBeenCalled();
    expect(query.exec).not.toHaveBeenCalled();
  });

  it('referralPayouts hands back the lean query unsent', () => {
    const query = deferredQuery();
    const adapter = adapterOver({
      payout: { find: () => ({ lean: () => query }) },
    });
    expect(adapter.referralPayouts(REFERRER, FRIENDS)).toBe(query);
    expect(query.then).not.toHaveBeenCalled();
    expect(query.exec).not.toHaveBeenCalled();
  });

  it('latestReferralBonusCurrency hands back the sorted lean query unsent', () => {
    const query = deferredQuery();
    const adapter = adapterOver({
      conversion: { findOne: () => ({ sort: () => ({ lean: () => query }) }) },
    });
    expect(adapter.latestReferralBonusCurrency(REFERRER)).toBe(query);
    expect(query.then).not.toHaveBeenCalled();
    expect(query.exec).not.toHaveBeenCalled();
  });

  it.each([
    [
      'approvedPurchaserIds',
      (adapter: MongoPointLedgerReadAdapter) =>
        adapter.approvedPurchaserIds(FRIENDS),
      { conversion: { distinct: refusedBuild } },
    ],
    [
      'referralPayouts',
      (adapter: MongoPointLedgerReadAdapter) =>
        adapter.referralPayouts(REFERRER, FRIENDS),
      { payout: { find: refusedBuild } },
    ],
    [
      'latestReferralBonusCurrency',
      (adapter: MongoPointLedgerReadAdapter) =>
        adapter.latestReferralBonusCurrency(REFERRER),
      { conversion: { findOne: refusedBuild } },
    ],
  ])(
    '%s throws at once when the query cannot be built',
    (_name, read, models) => {
      const adapter = adapterOver(models);
      expect(() => read(adapter)).toThrow('refused while building');
    },
  );
});
