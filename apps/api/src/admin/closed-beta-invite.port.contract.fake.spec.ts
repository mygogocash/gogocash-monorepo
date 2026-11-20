import { mongoFilterMatches } from 'src/test-support/mongo-filter-match';

import { MongoClosedBetaInviteAdapter } from './closed-beta-invite.mongo.adapter';
import { describeClosedBetaInvitePortContract } from './closed-beta-invite.port.contract';

/**
 * #6402 Part 8: the closed-beta invite port's shared contract, run in CI on
 * the REAL MongoDB adapter over an in-memory `User` model, and the shape of
 * the one query it sends. The same contract runs on a real replica set in
 * `closed-beta-invite.port.contract.mongo.spec.ts`.
 *
 * The model answers exactly the call the adapter sends, `findOne` then `lean`
 * and `exec`; any other method is missing. Its filter runs through
 * `mongoFilterMatches`, which reads a regular expression as MongoDB does. A
 * read that is not lean answers a document, so only the call log can show
 * the flag: the driver command is the same either way.
 */
type Row = Record<string, unknown>;
type UserCall = { method: 'findOne'; filter: Row; lean: boolean };

class FakeUserDocument {
  constructor(fields: Row) {
    Object.assign(this, fields);
  }
}

class FakeUserModel {
  docs: Row[] = [];
  failWith: unknown = undefined;
  readonly calls: UserCall[] = [];

  findOne(filter: Row) {
    const call: UserCall = { method: 'findOne', filter, lean: false };
    this.calls.push(call);
    const query = {
      lean: () => {
        call.lean = true;
        return query;
      },
      exec: async (): Promise<unknown> => {
        if (this.failWith !== undefined) throw this.failWith;
        const found = this.docs.find((doc) => mongoFilterMatches(doc, filter));
        if (!found) return null;
        return call.lean ? { ...found } : new FakeUserDocument(found);
      },
    };
    return query;
  }
}

const adapterOn = (model: FakeUserModel) =>
  new MongoClosedBetaInviteAdapter(model as never);

describeClosedBetaInvitePortContract('an in-memory User model', () => {
  let model = new FakeUserModel();
  return {
    port: () => adapterOn(model),
    reset: async () => {
      model = new FakeUserModel();
    },
    storeMembers: async (...rows) => {
      model.docs.push(...rows.map((row) => ({ ...row })));
    },
    brokenPort: () => {
      const broken = new FakeUserModel();
      broken.failWith = new Error('store down');
      return adapterOn(broken);
    },
  };
});

describe('MongoClosedBetaInviteAdapter query shape (#6402 Part 8)', () => {
  it('sends one lean findOne on the anchored, escaped, case-insensitive address', async () => {
    const model = new FakeUserModel();
    await adapterOn(model).findMemberIdByEmail(
      'plus+tag.member@example.invalid',
    );
    expect(model.calls).toStrictEqual([
      {
        method: 'findOne',
        filter: { email: /^plus\+tag\.member@example\.invalid$/i },
        lean: true,
      },
    ]);
  });

  it('rejects, never throws at once, when the model throws as the query is built', async () => {
    const adapter = new MongoClosedBetaInviteAdapter({
      findOne: () => {
        throw new Error('built badly');
      },
    } as never);
    let pending: Promise<unknown> | undefined;
    expect(() => {
      pending = adapter.findMemberIdByEmail('first.member@example.invalid');
    }).not.toThrow();
    await expect(pending).rejects.toThrow('built badly');
  });
});
