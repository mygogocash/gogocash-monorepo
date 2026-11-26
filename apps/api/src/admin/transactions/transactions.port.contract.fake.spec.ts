import { Types } from 'mongoose';

import {
  TRANSACTIONS_STORE_DOWN,
  fakeTransactionsStore,
  serverRegexSource,
  storeMatches,
  type FakeTransactionsStore,
} from './testing/fake-transactions-store';
import { MongoTransactionsAdapter } from './transactions.mongo.adapter';
import {
  describeTransactionsPortContract,
  type TransactionsContractHarness,
} from './transactions.port.contract';

/**
 * #6405 Part 2: the transactions port's contract on the real
 * `MongoTransactionsAdapter` over in-memory stand-ins for its four models, in
 * CI. The real-MongoDB run of the same contract is
 * `transactions.port.contract.mongo.spec.ts`.
 */
const adapterOver = (store: FakeTransactionsStore) =>
  new MongoTransactionsAdapter(
    store.conversionModel as never,
    store.withdrawModel as never,
    store.myCashbackModel as never,
    store.activityModel as never,
  );

const harness = (): TransactionsContractHarness => {
  const store = fakeTransactionsStore();
  const broken = fakeTransactionsStore({ broken: true });
  return {
    port: () => adapterOver(store),
    portRacing: (hook) => {
      store.beforeNextWrite(hook);
      return adapterOver(store);
    },
    reset: async () => store.clear(),
    insert: async (rows) => store.insert(rows),
    stored: async (collection) => store.stored(collection),
    set: async (collection, id, fields) => store.set(collection, id, fields),
    idOf: (hex) => new Types.ObjectId(hex),
    hexOf: (id) => (id as Types.ObjectId).toHexString(),
    brokenPort: () => adapterOver(broken),
    isStoreDownError: (error) =>
      error instanceof Error && error.message === TRANSACTIONS_STORE_DOWN,
  };
};

describeTransactionsPortContract('in-memory models', harness);

describe('the in-memory models themselves (#6405 Part 2)', () => {
  /** The six characters the server's `\s` takes (#6846 round 4). */
  const SERVER_SPACES = [0x09, 0x0a, 0x0b, 0x0c, 0x0d, 0x20];
  /** The nineteen JavaScript also takes as white space, and the server not. */
  const JAVASCRIPT_ONLY_SPACES = [
    0x00a0, 0x1680, 0x2000, 0x2001, 0x2002, 0x2003, 0x2004, 0x2005, 0x2006,
    0x2007, 0x2008, 0x2009, 0x200a, 0x2028, 0x2029, 0x202f, 0x205f, 0x3000,
    0xfeff,
  ];

  it('read `\\s` and `\\S` as the server does: ASCII white space only, so each of the nineteen others is a character to `\\S`', () => {
    const blank = (char: number) =>
      !storeMatches(
        { reason: String.fromCharCode(char) },
        { reason: { $regex: /\S/ } },
      );
    expect(SERVER_SPACES.filter(blank)).toEqual(SERVER_SPACES);
    expect(JAVASCRIPT_ONLY_SPACES.filter(blank)).toEqual([]);
    // JavaScript itself reads every one of the 25 as white space.
    expect(
      [...SERVER_SPACES, ...JAVASCRIPT_ONLY_SPACES].every((char) =>
        /^\s$/.test(String.fromCharCode(char)),
      ),
    ).toBe(true);
  });

  it('keep every other escape as written, and refuse `\\S` inside a class', () => {
    expect(serverRegexSource(String.raw`^\s*tmn\.`)).toBe(
      String.raw`^[\t\n\x0b\f\r ]*tmn\.`,
    );
    expect(serverRegexSource(String.raw`\\s`)).toBe(String.raw`\\s`);
    expect(() => serverRegexSource(String.raw`[\S]`)).toThrow(
      'the fake transactions store takes no \\S inside a character class',
    );
  });

  it('compare values within one type: an ObjectId matches only an ObjectId, never its text', () => {
    const id = new Types.ObjectId('c00000000000000000000001');
    expect(storeMatches({ _id: id }, { _id: id.toHexString() })).toBe(false);
    expect(
      storeMatches(
        { _id: id },
        { _id: new Types.ObjectId('c00000000000000000000001') },
      ),
    ).toBe(true);
  });

  it('answer documents, not plain rows, to a read that never called lean()', async () => {
    const store = fakeTransactionsStore();
    store.insert({
      conversions: [{ _id: new Types.ObjectId('c00000000000000000000001') }],
    });
    const models = store.conversionModel as {
      find(filter: unknown): { exec(): Promise<unknown[]> };
    };
    const [row] = await models.find({}).exec();
    expect(Object.getPrototypeOf(row)).not.toBe(Object.prototype);
    expect(store.calls).toEqual([
      expect.objectContaining({ method: 'find', chain: [['exec']] }),
    ]);
  });
});
