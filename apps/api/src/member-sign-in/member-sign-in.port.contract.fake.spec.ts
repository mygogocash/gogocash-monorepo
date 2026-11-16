import { Types } from 'mongoose';

import { MongoMemberSignInAdapter } from './member-sign-in.mongo.adapter';
import {
  describeMemberSignInPortContract,
  type MemberSignInSeed,
  type MemberSignInStoredView,
} from './member-sign-in.port.contract';
import { FakeMemberSignInModel } from './testing/fake-member-sign-in-model';

/**
 * The sign-in port's shared contract, run in CI (#6399 Part 1).
 *
 * `member-sign-in.port.contract.mongo.spec.ts` runs the same suite on a real
 * MongoDB replica set and stays the authority, but it skips in CI. Here the
 * real adapter runs over the in-memory model, which compares an ObjectId only
 * with an equal ObjectId. A test that passes here and fails on the server
 * means the fake drifted from MongoDB: fix the fake.
 */

const MEMBER = '665f0c0ffee0000000000001';

function view(doc: Record<string, unknown>): MemberSignInStoredView {
  const id = doc._id as Types.ObjectId;
  const userId = doc.user_id as Types.ObjectId;
  return {
    id: id.toHexString(),
    userId: userId.toHexString(),
    at: (doc.at as Date).toISOString(),
    action: String(doc.action),
    authMethod: String(doc.auth_method),
    ip: String(doc.ip),
    ipTrusted: doc.ip_trusted === true,
    platform: typeof doc.platform === 'string' ? doc.platform : null,
    appVersion: typeof doc.app_version === 'string' ? doc.app_version : null,
    userAgent: typeof doc.user_agent === 'string' ? doc.user_agent : null,
    expiresAt: (doc.expires_at as Date).toISOString(),
  };
}

function brokenModel(): unknown {
  const failure = () => Promise.reject(new Error('database unavailable'));
  const query: Record<string, unknown> = {
    select: () => query,
    sort: () => query,
    skip: () => query,
    limit: () => query,
    lean: () => query,
    exec: failure,
  };
  return {
    create: failure,
    find: () => query,
    countDocuments: () => ({ exec: failure }),
    deleteMany: failure,
    init: failure,
    listIndexes: failure,
  };
}

describe('MongoMemberSignInAdapter on the fake store (CI)', () => {
  let store: FakeMemberSignInModel;

  beforeEach(() => {
    store = new FakeMemberSignInModel();
  });

  describeMemberSignInPortContract('fake store', () => ({
    port: () => new MongoMemberSignInAdapter(store as never),
    reset: async () => {
      store.docs.length = 0;
    },
    seed: async (rows: readonly MemberSignInSeed[]) => {
      for (const row of rows) {
        store.docs.push({
          _id: new Types.ObjectId(row.id),
          user_id: new Types.ObjectId(row.userId),
          at: new Date(row.at),
          action: row.action,
          auth_method: row.authMethod,
          ip: row.ip,
          ip_trusted: row.ipTrusted,
          platform: row.platform,
          app_version: row.appVersion,
          user_agent: row.userAgent,
          expires_at: new Date(row.expiresAt),
        });
      }
    },
    stored: async () =>
      [...store.docs]
        .sort((a, b) =>
          String(a._id).localeCompare(String(b._id)) < 0 ? -1 : 1,
        )
        .map(view),
    brokenPort: () => new MongoMemberSignInAdapter(brokenModel() as never),
    withoutRetention: () =>
      new MongoMemberSignInAdapter(new FakeMemberSignInModel(false) as never),
  }));

  it('finds a member id stored as an ObjectId by an equal ObjectId only, never by its hex string', async () => {
    const id = new Types.ObjectId(MEMBER);
    store.docs.push({
      _id: new Types.ObjectId(),
      user_id: id,
      at: new Date('2026-10-28T05:00:00.000Z'),
      ip: '203.0.113.24',
    });

    const byId = await store.find({ user_id: id }).exec();
    const byHex = await store.find({ user_id: id.toHexString() }).exec();

    expect(byId).toHaveLength(1);
    expect(byHex).toHaveLength(0);
  });
});
