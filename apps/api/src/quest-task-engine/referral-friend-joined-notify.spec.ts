import { buildReferralFriendJoinedNotifyHook } from 'src/notification/reward-notify.hooks';

/**
 * The referrer's first signal. Before this, the only referral message in the
 * system fired when the friend SPENT — so inviting someone produced silence for
 * days and read as a broken feature.
 */
describe('referral friend-joined notification', () => {
  it('dispatches to the REFERRER, keyed on the base referral ledger key', async () => {
    const dispatch = jest.fn().mockResolvedValue({ delivered: true });
    const hook = buildReferralFriendJoinedNotifyHook({ dispatch } as never);

    await hook({
      userId: 'referrer-1',
      idempotencyKey: 'referral:base:v1:referrer:referrer-1:referee:referee-9',
    });

    expect(dispatch).toHaveBeenCalledWith({
      userId: 'referrer-1',
      event: 'referral.friend_joined',
      // Same grain as the money ledger, so a retried registration cannot mail
      // the same member twice.
      occurrenceId: 'referral:base:v1:referrer:referrer-1:referee:referee-9',
      vars: {},
    });
  });

  it('carries no personal detail about the friend', async () => {
    const dispatch = jest.fn().mockResolvedValue({ delivered: true });
    const hook = buildReferralFriendJoinedNotifyHook({ dispatch } as never);

    await hook({ userId: 'referrer-1', idempotencyKey: 'k' });

    // The referee's name, email and phone are none of the referrer's business,
    // and an email is a copyable, forwardable artifact.
    expect(dispatch.mock.calls[0][0].vars).toEqual({});
  });
});
