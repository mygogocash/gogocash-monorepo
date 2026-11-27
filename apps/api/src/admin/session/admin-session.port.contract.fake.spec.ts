import { Types } from 'mongoose';

import { MongoAdminSessionAdapter } from './admin-session.mongo.adapter';
import { describeAdminSessionPortContract } from './admin-session.port.contract';
import {
  BROKEN_ADMIN_SESSION_STORE_MESSAGE,
  brokenAdminSessionModel,
  fakeAdminSessionStores,
} from './testing/fake-admin-session-store';

/**
 * #6402 Part 16: the session port's contract on the real MongoDB adapter over
 * in-memory stand-ins for its two models (`testing/fake-admin-session-store.ts`),
 * so the contract runs in CI, where the real-MongoDB spec skips. Rows are
 * stored with ObjectId ids, as MongoDB holds them.
 */
const CHAIN_FIELDS = [
  'admin_id',
  'chain_id',
  'session_channel',
  'current_jti',
  'revoked_at',
  'expires_at',
];

describeAdminSessionPortContract('in-memory stand-ins (CI)', () => {
  const stores = fakeAdminSessionStores();
  return {
    port: () =>
      new MongoAdminSessionAdapter(
        stores.adminModel as never,
        stores.chainModel as never,
      ),
    reset: async () => stores.clear(),
    storeAdmins: async (rows) =>
      stores.insert({
        admins: rows.map((row) => ({
          ...row,
          _id: new Types.ObjectId(row._id),
        })),
      }),
    storeChains: async (rows) =>
      stores.insert({
        chains: rows.map((row) => ({
          _id: new Types.ObjectId(),
          ...row,
          admin_id: new Types.ObjectId(row.admin_id),
        })),
      }),
    storedAdmins: async () =>
      stores.storedAdmins().map((row) => ({
        _id: (row._id as Types.ObjectId).toHexString(),
        ...('session_version' in row
          ? { session_version: row.session_version }
          : {}),
      })),
    storedChains: async () =>
      stores.storedChains().map((row) => {
        const out: Record<string, unknown> = {};
        for (const field of CHAIN_FIELDS) {
          if (!(field in row)) continue;
          out[field] =
            field === 'admin_id'
              ? (row[field] as Types.ObjectId).toHexString()
              : row[field];
        }
        return out;
      }),
    brokenPort: () =>
      new MongoAdminSessionAdapter(
        brokenAdminSessionModel() as never,
        brokenAdminSessionModel() as never,
      ),
    isStoreDownError: (error) =>
      error instanceof Error &&
      error.message === BROKEN_ADMIN_SESSION_STORE_MESSAGE,
  };
});
