import { Types } from 'mongoose';

import { SpendService } from './spend.service';
import { SpendMissedCashbackOfferPort } from './spend-missed-cashback-offer.port';
import { createInMemorySpendPorts } from './testing/in-memory-spend-ports';

/*
 * `matchMissedCashback` suggests "you could have earned cashback here" against a
 * member's imported bank rows. Offer catalogue liveness is enforced in
 * `MongoSpendMissedCashbackOfferAdapter` via `ACTIVE_OFFER_FILTER` (#6404 Part 3).
 */

function makeService(offers: Array<Record<string, unknown>>) {
  const userId = new Types.ObjectId().toHexString();
  const txRow = {
    _id: new Types.ObjectId().toHexString(),
    user_id: userId,
    wallet_id: new Types.ObjectId().toHexString(),
    category_id: new Types.ObjectId().toHexString(),
    type: 'expense' as const,
    amount_minor: 12345,
    occurred_on: '2026-09-01',
    note: '',
    merchant: 'HomePro Rama 9',
    tags: [] as string[],
    source: 'spendee' as const,
    import_id: null,
    external_ref: '',
    fingerprint: 'import:1',
  };

  const { spend } = createInMemorySpendPorts();
  const offerPort: SpendMissedCashbackOfferPort = {
    listActiveOffersForMatch: jest.fn(async () => offers),
  };

  const listSpy = jest.spyOn(offerPort, 'listActiveOffersForMatch');
  const service = new SpendService(spend, undefined, offerPort);

  return {
    service,
    userId,
    listSpy,
    seed: async () => {
      await spend.createTx(txRow);
    },
  };
}

describe('spend missed-cashback offer selection', () => {
  it('given list txs > then the offer port is consulted', async () => {
    const { service, userId, listSpy, seed } = makeService([]);
    await seed();
    await service.listTxs(userId, '2026-09');
    expect(listSpy).toHaveBeenCalledTimes(1);
  });

  it('given a live brand row from the port > then it is suggested', async () => {
    const { service, userId, seed } = makeService([
      { offer_name: 'HomePro', merchant_id: 'homepro-1' },
    ]);
    await seed();

    const rows = await service.listTxs(userId, '2026-09');

    expect(rows[0].missed_cashback).toEqual({
      href: '/offer/homepro-1',
      offer_name: 'HomePro',
    });
  });
});
