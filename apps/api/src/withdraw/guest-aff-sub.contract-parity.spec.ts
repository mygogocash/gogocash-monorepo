// Guards the deliberate duplication between the API's runtime guest aff_sub
// sentinel and the canonical @gogocash/contracts value the customer app writes.
// The API SWC runtime cannot load the source-consumed contracts package, so the
// sentinel lives twice — this spec turns silent drift into a red build.
//
// Drift here is invisible at runtime: the app would keep writing "user_id:guest",
// Involve would keep echoing it, and the API would keep quarantining those
// conversions — just under the hand-pasted-link reason instead of the guest one,
// misdirecting ops indefinitely with nothing failing.
import { GUEST_AFF_SUB_ID } from '../../../../packages/contracts/src/index';
import {
  isGuestAffSub,
  parseUserIdFromAffSub1,
} from './conversion-user-id.util';

describe('guest aff_sub contract parity', () => {
  it('recognises the aff_sub the app builds from the contract sentinel', () => {
    // Mirrors appendUserAffSub's construction: `user_id:${sub}`.
    expect(isGuestAffSub(`user_id:${GUEST_AFF_SUB_ID}`)).toBe(true);
  });

  it('does not recognise a different sentinel spelling', () => {
    expect(isGuestAffSub('user_id:anonymous')).toBe(false);
    expect(isGuestAffSub('guest')).toBe(false);
    expect(isGuestAffSub(undefined)).toBe(false);
  });

  it('the guest sentinel can never parse as a real user id', () => {
    // Load-bearing: a "guest" that parsed to a user would credit cashback to
    // whatever that id resolved to. 24-hex is the only accepted user shape.
    expect(parseUserIdFromAffSub1(`user_id:${GUEST_AFF_SUB_ID}`)).toBeNull();
    expect(GUEST_AFF_SUB_ID).not.toMatch(/^[0-9a-fA-F]{24}$/);
  });
});
