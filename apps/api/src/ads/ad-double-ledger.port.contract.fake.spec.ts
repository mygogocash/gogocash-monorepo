import { MongoTransactionAdapter } from 'src/data-access/transaction.mongo.adapter';

import { MongoAdDoubleLedgerAdapter } from './ad-double-ledger.mongo.adapter';
import { describeAdDoubleLedgerPortContract } from './ad-double-ledger.port.contract';
import {
  brokenPointModel,
  createFakeAdDoubleLedger,
  isBrokenLedgerError,
  type FakeAdDoubleLedger,
} from './testing/fake-ad-double-ledger';

/**
 * The double's ledger port contract in CI (#6403 Part 14a).
 *
 * `ad-double-ledger.port.contract.mongo.spec.ts` runs the same suite on a
 * real MongoDB replica set and stays the authority, but it skips in CI. Here
 * the real `MongoAdDoubleLedgerAdapter` and the real `MongoTransactionAdapter`
 * run over the in-memory ledger (`testing/fake-ad-double-ledger.ts`), which
 * keeps the unique key, compares values as MongoDB does and keeps a
 * transaction's writes apart until it commits. So an adapter change that
 * drops a filter condition, the session or the duplicate handling fails the
 * CI gate, not only `npm run test:mongo`. A test that passes here and fails on
 * the real server means the fake drifted from MongoDB: fix the fake.
 */

const NOW = new Date('2026-11-20T05:00:00.000Z');

describe('MongoAdDoubleLedgerAdapter on the fake ledger (CI)', () => {
  let ledger: FakeAdDoubleLedger;

  describeAdDoubleLedgerPortContract('fake ledger', () => ({
    port: () => new MongoAdDoubleLedgerAdapter(ledger.pointModel as never),
    transactions: () => new MongoTransactionAdapter(ledger.connection as never),
    reset: async () => {
      ledger = createFakeAdDoubleLedger(() => NOW);
    },
    store: async (...rows) => {
      for (const row of rows) ledger.points.insertRaw(row);
    },
    stored: async () => ledger.storedRows(),
    brokenPort: () =>
      new MongoAdDoubleLedgerAdapter(brokenPointModel() as never),
    racedPort: (rival) =>
      new MongoAdDoubleLedgerAdapter(ledger.racedModel(rival) as never),
    isStoreDuplicate: (error) =>
      (error as { code?: unknown } | null)?.code === 11000 &&
      String((error as Error).message).startsWith('E11000 '),
    isStoreDownError: isBrokenLedgerError,
  }));
});
