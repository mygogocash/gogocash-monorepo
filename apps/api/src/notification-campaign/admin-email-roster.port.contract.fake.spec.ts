import {
  ADMIN_EMAIL_ROSTER_PORT_PROVIDER,
  MongoAdminEmailRosterAdapter,
} from './admin-email-roster.mongo.adapter';
import { AdminEmailRosterPort } from './admin-email-roster.port';
import { describeAdminEmailRosterPortContract } from './admin-email-roster.port.contract';
import {
  FAKE_STORE_DOWN,
  FakeCampaignMemberStore,
} from './testing/fake-campaign-member-store';

/**
 * #6400 Part 24b: the admin email roster port's shared contract, run in CI.
 * `admin-email-roster.port.contract.mongo.spec.ts` runs the same suite on a
 * real MongoDB replica set and stays the authority, but it skips in CI. Here
 * the real adapter runs over the in-memory `useradmins` collection.
 */
describe('MongoAdminEmailRosterAdapter on the fake store (CI)', () => {
  const store = new FakeCampaignMemberStore();

  describeAdminEmailRosterPortContract('fake store', () => ({
    port: () => new MongoAdminEmailRosterAdapter(store.admins as never),
    reset: async () => store.reset(),
    storeAdmins: async (...rows) => store.insertAdmins(rows),
    brokenPort: () =>
      new MongoAdminEmailRosterAdapter(store.brokenAdmins as never),
    isStoreDownError: (error) =>
      error instanceof Error && error.message === FAKE_STORE_DOWN,
  }));

  it('the provider binds the port to this adapter', () => {
    expect(ADMIN_EMAIL_ROSTER_PORT_PROVIDER).toEqual({
      provide: AdminEmailRosterPort,
      useClass: MongoAdminEmailRosterAdapter,
    });
  });
});

describe('MongoAdminEmailRosterAdapter calls (#6400 Part 24b)', () => {
  it('listOpsRoutingAdmins sends find({ role: { $in: roles } }).select({ _id: 0, email: 1, role: 1 }).lean()', async () => {
    const query = {
      select: jest.fn(() => query),
      lean: jest.fn(() => query),
      then: (ok: (value: unknown) => unknown, ko?: (e: unknown) => unknown) =>
        Promise.resolve([]).then(ok, ko),
    };
    const model = { find: jest.fn(() => query) };
    await new MongoAdminEmailRosterAdapter(model as never).listOpsRoutingAdmins(
      ['superadmin', 'accountant'],
    );
    expect(model.find).toHaveBeenCalledWith({
      role: { $in: ['superadmin', 'accountant'] },
    });
    expect(query.select).toHaveBeenCalledWith({ _id: 0, email: 1, role: 1 });
    expect(query.lean).toHaveBeenCalledTimes(1);
  });
});
