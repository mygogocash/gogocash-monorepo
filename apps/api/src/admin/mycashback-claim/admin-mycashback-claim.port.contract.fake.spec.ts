import { Types } from 'mongoose';

import { MongoTransactionAdapter } from 'src/data-access/transaction.mongo.adapter';

import { MongoAdminMyCashbackClaimAdapter } from './admin-mycashback-claim.mongo.adapter';
import { describeAdminMyCashbackClaimPortContract } from './admin-mycashback-claim.port.contract';
import {
  BROKEN_ADMIN_MYCASHBACK_CLAIM_STORE_MESSAGE,
  brokenAdminMyCashbackClaimModels,
  fakeAdminMyCashbackClaimStore,
} from './testing/fake-admin-mycashback-claim-store';

/**
 * #6405 Part Q1b, PR B: the MyCashback claim port's contract in CI. The REAL
 * MongoDB adapter, and the real transaction runner, run over in-memory
 * stand-ins for the three models and the connection, so the adapter's own
 * calls are part of the CI gate; `admin-mycashback-claim.port.contract.mongo
 * .spec.ts` runs the same contract on a real replica set.
 */
const store = fakeAdminMyCashbackClaimStore();

type Models = {
  otpModel: unknown;
  userModel: unknown;
  myCashbackModel: unknown;
};
const adapterOn = (models: Models) =>
  new MongoAdminMyCashbackClaimAdapter(
    models.otpModel as never,
    models.userModel as never,
    models.myCashbackModel as never,
  );

describeAdminMyCashbackClaimPortContract('fake models', () => ({
  port: () => adapterOn(store),
  transactions: () => new MongoTransactionAdapter(store.connection as never),
  reset: async () => store.clear(),
  storeCodes: async (rows) => store.insertCodes(rows),
  storeMembers: async (rows) => store.insertMembers(rows),
  storeAccounts: async (rows) => store.insertAccounts(rows),
  storedCodes: async () => store.storedCodes(),
  storedMembers: async () => store.storedMembers(),
  removeCode: async (hex) => store.removeCode(new Types.ObjectId(hex)),
  fenceCodeHashes: async () => store.fenceCodeHashes(),
  idOf: (hex) => new Types.ObjectId(hex),
  brokenPort: () => adapterOn(brokenAdminMyCashbackClaimModels()),
  isStoreDownError: (error) =>
    error instanceof Error &&
    error.message === BROKEN_ADMIN_MYCASHBACK_CLAIM_STORE_MESSAGE,
}));
