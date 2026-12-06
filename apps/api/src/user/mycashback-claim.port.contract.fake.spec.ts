import { Types } from 'mongoose';

import {
  BROKEN_ADMIN_MYCASHBACK_CLAIM_STORE_MESSAGE,
  brokenAdminMyCashbackClaimModels,
  fakeAdminMyCashbackClaimStore,
} from 'src/admin/mycashback-claim/testing/fake-admin-mycashback-claim-store';

import { MongoMyCashbackClaimAdapter } from './mycashback-claim.mongo.adapter';
import { describeMyCashbackClaimPortContract } from './mycashback-claim.port.contract';

/**
 * #6399 Part 12, PR B: the member MyCashback claim port's contract in CI.
 * The REAL MongoDB adapter runs over the in-memory stand-ins for the same
 * three models that the admin claim's contract uses (#6405 Part Q1b), so the
 * adapter's own calls are part of the CI gate; `mycashback-claim.port
 * .contract.mongo.spec.ts` runs the same contract on a real replica set.
 * The stand-in refuses any operator, step or option it was not built for,
 * so an adapter call outside the claim's shapes fails here too.
 */
const store = fakeAdminMyCashbackClaimStore();

type Models = {
  otpModel: unknown;
  userModel: unknown;
  myCashbackModel: unknown;
};
const adapterOn = (models: Models) =>
  new MongoMyCashbackClaimAdapter(
    models.otpModel as never,
    models.userModel as never,
    models.myCashbackModel as never,
  );

describeMyCashbackClaimPortContract('fake models', () => ({
  port: () => adapterOn(store),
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
