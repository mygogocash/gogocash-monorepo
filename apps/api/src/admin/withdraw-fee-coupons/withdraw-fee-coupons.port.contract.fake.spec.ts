import { Types } from 'mongoose';

import { MongoTransactionAdapter } from 'src/data-access/transaction.mongo.adapter';

import {
  BROKEN_WITHDRAW_FEE_COUPONS_STORE_MESSAGE,
  brokenWithdrawFeeCouponsModels,
  fakeWithdrawFeeCouponsStore,
} from './testing/fake-withdraw-fee-coupons-store';
import { MongoWithdrawFeeCouponsAdapter } from './withdraw-fee-coupons.mongo.adapter';
import { describeWithdrawFeeCouponsPortContract } from './withdraw-fee-coupons.port.contract';

/**
 * #6405 Part Q1a, PR B: the withdrawal fee coupon port's contract in CI. The
 * REAL MongoDB adapter, and the real transaction runner, run over in-memory
 * stand-ins for the three models and the connection, so the adapter's own
 * calls are part of the CI gate; `withdraw-fee-coupons.port.contract.mongo
 * .spec.ts` runs the same contract on a real replica set.
 */
const store = fakeWithdrawFeeCouponsStore();

type Models = {
  couponModel: unknown;
  redemptionModel: unknown;
  withdrawModel: unknown;
};
const adapterOn = (models: Models) =>
  new MongoWithdrawFeeCouponsAdapter(
    models.couponModel as never,
    models.redemptionModel as never,
    models.withdrawModel as never,
  );
const withId = (rows: Array<Record<string, unknown>>) =>
  rows.map((row) => ({ ...row, _id: new Types.ObjectId(row._id as string) }));

describeWithdrawFeeCouponsPortContract('fake models', () => ({
  port: () => adapterOn(store),
  transactions: () => new MongoTransactionAdapter(store.connection as never),
  reset: async () => store.clear(),
  storeCoupons: async (rows) => store.insertCoupons(withId(rows)),
  storeUses: async (rows) => store.insertUses(withId(rows)),
  storeWithdrawals: async (rows) => store.insertWithdrawals(withId(rows)),
  storedCoupons: async () => store.storedCoupons(),
  idOf: (hex) => new Types.ObjectId(hex),
  brokenPort: () => adapterOn(brokenWithdrawFeeCouponsModels()),
  isStoreDownError: (error) =>
    error instanceof Error &&
    error.message === BROKEN_WITHDRAW_FEE_COUPONS_STORE_MESSAGE,
  slowPort: async () => adapterOn(store.slowModels()),
  isTimeLimitError: (error) =>
    (error as { code?: unknown } | null)?.code === 50,
}));
