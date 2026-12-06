import { MongoPersonProfileSyncAdapter } from './person-profile-sync.mongo.adapter';
import {
  describePersonProfileSyncPortContract,
  SINCE,
  type PersonProfileStoreKind,
} from './person-profile-sync.port.contract';
import {
  fakePersonProfileStore,
  type FakePersonProfileStore,
} from './testing/fake-person-profile-store';
import {
  commandText,
  personProfilePipelineOnMain,
} from './testing/person-profile-command';

/**
 * #6466 Part 12: the person-profile port's shared contract, run in CI on the
 * REAL MongoDB adapter over the in-memory collections (the pipeline
 * evaluated, values compared as MongoDB compares them, a stage, operator or
 * value the read does not build refused). The same contract runs on a real
 * replica set in `person-profile-sync.port.contract.mongo.spec.ts`.
 */
const COLLECTION: Record<
  PersonProfileStoreKind,
  keyof FakePersonProfileStore['collections']
> = {
  conversions: 'conversions',
  points: 'points',
  users: 'users',
  consents: 'pdpa-consent',
};

const adapterOn = (store: FakePersonProfileStore) =>
  new MongoPersonProfileSyncAdapter(store.conversions as never);

describePersonProfileSyncPortContract('in-memory collections', () => {
  let store = fakePersonProfileStore();
  return {
    port: () => adapterOn(store),
    reset: async () => {
      store = fakePersonProfileStore();
    },
    store: async (kind, ...rows) => {
      store.collections[COLLECTION[kind]].push(
        ...rows.map((row) => ({ ...row })),
      );
    },
    brokenPort: () => {
      const broken = fakePersonProfileStore();
      broken.conversions.failWith = new Error('store down');
      return adapterOn(broken);
    },
  };
});

describe('MongoPersonProfileSyncAdapter on the in-memory collections (fake only)', () => {
  it('sends one aggregation on the conversion model: the pipeline main sent, with allowDiskUse true, and runs it', async () => {
    const store = fakePersonProfileStore();

    await adapterOn(store).activeProfiles(SINCE);

    expect(store.conversions.calls).toHaveLength(1);
    const [call] = store.conversions.calls;
    expect(commandText(call.pipeline)).toBe(
      commandText(personProfilePipelineOnMain(SINCE)),
    );
    expect(call.allowDiskUse).toEqual([true]);
    expect(call.exec).toBe(true);
  });

  it('hands a store failure to the caller as it came', async () => {
    const store = fakePersonProfileStore();
    const failure = new Error('store down');
    store.conversions.failWith = failure;

    await expect(adapterOn(store).activeProfiles(SINCE)).rejects.toBe(failure);
  });
});
