import { ADMIN_LOGIN_FAILURES_COLLECTION } from './admin-login-lockout';
import { MongoAdminLoginLockoutAdapter } from './admin-login-lockout.mongo.adapter';
import { describeAdminLoginLockoutPortContract } from './admin-login-lockout.port.contract';
import {
  BROKEN_ADMIN_LOGIN_LOCKOUT_STORE_MESSAGE,
  brokenAdminLoginLockoutConnection,
  fakeAdminLoginLockoutStore,
} from './testing/fake-admin-login-lockout-store';

/**
 * #6402 Part 16: the sign-in lockout port's contract on the real MongoDB
 * adapter over an in-memory stand-in for its connection
 * (`testing/fake-admin-login-lockout-store.ts`), so the contract runs in CI,
 * where the real-MongoDB spec skips.
 */
describeAdminLoginLockoutPortContract('in-memory stand-in (CI)', () => {
  const store = fakeAdminLoginLockoutStore();
  return {
    port: () => new MongoAdminLoginLockoutAdapter(store.connection as never),
    reset: async () => store.clear(),
    store: async (rows) => store.insert(ADMIN_LOGIN_FAILURES_COLLECTION, rows),
    stored: async () => store.stored(ADMIN_LOGIN_FAILURES_COLLECTION),
    indexes: async () =>
      store.indexes(ADMIN_LOGIN_FAILURES_COLLECTION).map((index) => ({
        key: index.key,
        ...(index.expireAfterSeconds === undefined
          ? {}
          : { forgetAfterSeconds: index.expireAfterSeconds }),
        ...(index.partialFilterExpression === undefined
          ? {}
          : { partialFilter: index.partialFilterExpression }),
        ...(index.unique ? { unique: true } : {}),
      })),
    brokenPort: () =>
      new MongoAdminLoginLockoutAdapter(
        brokenAdminLoginLockoutConnection() as never,
      ),
    isStoreDownError: (error) =>
      error instanceof Error &&
      error.message === BROKEN_ADMIN_LOGIN_LOCKOUT_STORE_MESSAGE,
  };
});
