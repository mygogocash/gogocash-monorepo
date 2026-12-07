import { MongoTransactionAdapter } from 'src/data-access/transaction.mongo.adapter';

import { describePayoutRecordPortContract } from './payout-record.port.contract';
import { MongoPayoutRecordAdapter } from './payout-record.mongo.adapter';
import {
  FAKE_READ_REFUSED,
  FAKE_WRITE_REFUSED,
  fakePayoutRecordStore,
} from './testing/fake-payout-record-store';

function codeOf(error: unknown): unknown {
  return (error as { code?: unknown } | null)?.code;
}

describe('payout record port on an in-memory native database', () => {
  const clean = fakePayoutRecordStore();
  const broken = fakePayoutRecordStore(true);

  describePayoutRecordPortContract('fake', () => ({
    port: () => new MongoPayoutRecordAdapter(clean.db as never),
    brokenPort: () => new MongoPayoutRecordAdapter(broken.db as never),
    transactions: () => new MongoTransactionAdapter(clean.connection as never),
    db: () => clean.db as never,
    startSession: () => clean.connection.startSession() as never,
    reset: () => clean.reset(),
    seed: (rows) => clean.seed(rows),
    stored: (name) => clean.stored(name),
    indexes: () => clean.indexes(),
    buildIndex: (key, options) => clean.buildIndex(key, options),
    recordsCollectionExists: () => clean.recordsCollectionExists(),
    stageSource: (session, name, row) => clean.stageSource(session, name, row),
    isRefusal: (error) =>
      codeOf(error) === FAKE_READ_REFUSED ||
      codeOf(error) === FAKE_WRITE_REFUSED,
    isIndexConflict: (error) => codeOf(error) === 85 || codeOf(error) === 86,
  }));

  it('the adapter asks only for the three collections the helpers have always used', async () => {
    await clean.reset();
    const port = new MongoPayoutRecordAdapter(clean.db as never);
    await port.hasOriginIndex();
    await port.pagePayoutConversions(undefined, 1);
    await port.pageWalletAdjustments(undefined, 1);
    await port.pageRecords(undefined, 1);
    expect([...new Set(clean.names)].sort()).toStrictEqual([
      'conversions',
      'payout_records',
      'walletadjustments',
    ]);
  });
});
