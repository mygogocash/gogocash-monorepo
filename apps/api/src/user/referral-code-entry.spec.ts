import { Types } from 'mongoose';

import {
  REFERRAL_CODE_ENTRY_SOURCES,
  recordReferralCodeEntry,
} from './referral-code-entry';
import { MongoReferralAdapter } from './referral.mongo.adapter';

const FRIEND = new Types.ObjectId('6a78a0fa0b79a708a0801115');
const INVITER = '6a78a0fa0b79a708a0801999';

/* #6467 Part 6: the helper writes through the port, here over the mock. */
function withPort<D extends { entryModel: unknown }>(d: D) {
  return {
    ...d,
    referrals: MongoReferralAdapter.over({ codeEntryModel: d.entryModel }),
  };
}

function deps() {
  return withPort({ entryModel: { create: jest.fn().mockResolvedValue({}) } });
}

describe('recording a typed referral code', () => {
  it('given the vocabulary > then it says where the keystroke happened', () => {
    expect(REFERRAL_CODE_ENTRY_SOURCES).toEqual([
      'signup',
      'named_after',
      'post_signup',
      'referral_page',
    ]);
  });

  it('given a code that resolved > then the owner is recorded with it', async () => {
    const d = deps();

    await recordReferralCodeEntry(d, {
      resolvedInviterId: INVITER,
      source: 'signup',
      typed: 'k7m2qx',
      userId: FRIEND,
    });

    expect(d.entryModel.create).toHaveBeenCalledWith(
      expect.objectContaining({
        resolved_inviter_id: new Types.ObjectId(INVITER),
        source: 'signup',
        typed: 'K7M2QX',
        user_id: FRIEND,
      }),
    );
  });

  /*
   * The owner's point exactly: the wrong one is kept. A code one character off
   * a real one is an invitation that happened and was missed, and it is only
   * findable later if it was written down at the time.
   */
  it('given a code nobody owns > then it is still recorded, with no owner', async () => {
    const d = deps();

    await recordReferralCodeEntry(d, {
      resolvedInviterId: null,
      source: 'named_after',
      typed: 'K7M2QQ',
      userId: FRIEND,
    });

    const doc = d.entryModel.create.mock.calls[0][0];
    expect(doc.typed).toBe('K7M2QQ');
    expect(doc.resolved_inviter_id).toBeUndefined();
  });

  /*
   * Normalising on the way in is what makes a near-miss search possible at
   * all: `k7m2-qq` and `K7M2QQ` are one typo, not two different ones.
   */
  it('given look-alike characters > then they are folded before storing', async () => {
    const d = deps();

    await recordReferralCodeEntry(d, {
      source: 'signup',
      typed: 'k7m2-ox',
      userId: FRIEND,
    });

    expect(d.entryModel.create.mock.calls[0][0].typed).toBe('K7M20X');
  });

  it('given nothing typed > then nothing is recorded', async () => {
    const d = deps();

    await recordReferralCodeEntry(d, {
      source: 'signup',
      typed: '   ',
      userId: FRIEND,
    });

    expect(d.entryModel.create).not.toHaveBeenCalled();
  });

  /*
   * Same contract as every write in this system: a member is signing up, and
   * no part of that may fail because an evidence row did.
   */
  it('given the database throwing > then it never throws', async () => {
    const d = withPort({
      entryModel: {
        create: jest.fn().mockRejectedValue(new Error('mongo is down')),
      },
    });

    await expect(
      recordReferralCodeEntry(d, {
        source: 'signup',
        typed: 'K7M2QX',
        userId: FRIEND,
      }),
    ).resolves.toBeUndefined();
  });
});
