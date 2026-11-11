import { Types } from 'mongoose';
import { UserSchema } from 'src/user/schemas/user.schema';

import { holdReleaseOf } from './hold-release-receipt';
import {
  isLiveMember,
  isNoClickReceipt,
  mayAcceptNoClickOrder,
  NO_CLICK_MEMBER_PROJECTION,
  noClickAcceptanceEnabled,
  noClickReceipt,
} from './no-click-acceptance';

/**
 * #3095, the owner's rule "GGC gets paid = member gets paid" (4 Nov 2026): the
 * partner's own daily report is proof enough for an order that names a live
 * member, so a missing click record no longer holds it. These are the pure
 * decisions; conversion-hold-release.lifecycle.spec.ts runs them through the
 * ingest and the real lifecycle.
 */
const MEMBER_ID = 'aaaaaaaaaaaaaaaaaaaa3516';

describe('noClickAcceptanceEnabled', () => {
  it('is on only for the literal 1', () => {
    expect(
      noClickAcceptanceEnabled({ PULL_ACCEPTS_NO_CLICK_ORDERS_ENABLED: '1' }),
    ).toBe(true);
  });

  it.each([undefined, '', '0', 'true', 'TRUE', ' 1', '1 ', 'yes', 'on'])(
    'is off for %p',
    (value) => {
      expect(
        noClickAcceptanceEnabled({
          PULL_ACCEPTS_NO_CLICK_ORDERS_ENABLED: value,
        }),
      ).toBe(false);
    },
  );

  it('is off when the variable is absent', () => {
    expect(noClickAcceptanceEnabled({})).toBe(false);
  });
});

describe('mayAcceptNoClickOrder', () => {
  const ELIGIBLE = {
    enabled: true,
    source: 'involve',
    adapter: 'authoritative_pull',
    authoritative: true,
    claimedUserId: MEMBER_ID,
    conversionStatus: 'approved',
    kept: false,
  };

  it('is yes for an Involve pull row that names a member and is not turned down', () => {
    expect(mayAcceptNoClickOrder(ELIGIBLE)).toBe(true);
  });

  it.each(['pending', 'approved', 'paid', 'processing', undefined])(
    'is yes while the partner status is %p',
    (conversionStatus) => {
      expect(mayAcceptNoClickOrder({ ...ELIGIBLE, conversionStatus })).toBe(
        true,
      );
    },
  );

  it.each(['rejected', 'cancelled', 'reversed', 'declined', ' Rejected '])(
    'is no once the partner turned the order down (%p)',
    (conversionStatus) => {
      expect(mayAcceptNoClickOrder({ ...ELIGIBLE, conversionStatus })).toBe(
        false,
      );
    },
  );

  it('is no while the switch is off', () => {
    expect(mayAcceptNoClickOrder({ ...ELIGIBLE, enabled: false })).toBe(false);
  });

  it.each(['optimise', 'accesstrade', 'impact', 'unknown'])(
    'is no for the %s network',
    (source) => {
      expect(mayAcceptNoClickOrder({ ...ELIGIBLE, source })).toBe(false);
    },
  );

  it.each(['postback', 'admin', 'break_glass', undefined])(
    'is no for the %p adapter: a postback alone stays held',
    (adapter) => {
      expect(mayAcceptNoClickOrder({ ...ELIGIBLE, adapter })).toBe(false);
    },
  );

  it('is no unless the write is the authoritative one', () => {
    expect(mayAcceptNoClickOrder({ ...ELIGIBLE, authoritative: false })).toBe(
      false,
    );
    expect(
      mayAcceptNoClickOrder({ ...ELIGIBLE, authoritative: undefined }),
    ).toBe(false);
  });

  it('is no for an order a person Kept: no automatic rule ends a Keep', () => {
    expect(mayAcceptNoClickOrder({ ...ELIGIBLE, kept: true })).toBe(false);
  });

  it('is no when the row names no member (a hand-pasted link, a guest)', () => {
    expect(mayAcceptNoClickOrder({ ...ELIGIBLE, claimedUserId: null })).toBe(
      false,
    );
  });
});

describe('isLiveMember', () => {
  const LIVE = { _id: new Types.ObjectId(MEMBER_ID) };

  it('is yes for an account with none of the closing flags', () => {
    expect(isLiveMember(LIVE)).toBe(true);
    expect(
      isLiveMember({
        ...LIVE,
        disabled: false,
        anonymized_at: null,
        deletion_scheduled_for: null,
        deletion_requested_at: null,
        merged_into_user_id: null,
      }),
    ).toBe(true);
  });

  it.each([
    ['no account', null],
    ['an unreadable row', 'not a row'],
    ['disabled', { ...LIVE, disabled: true }],
    ['anonymized', { ...LIVE, anonymized_at: new Date('2026-10-01') }],
    [
      'a deletion scheduled',
      { ...LIVE, deletion_scheduled_for: new Date('2026-12-01') },
    ],
    [
      'a deletion requested',
      { ...LIVE, deletion_requested_at: new Date('2026-11-01') },
    ],
    [
      'a merge into another account',
      { ...LIVE, merged_into_user_id: new Types.ObjectId() },
    ],
    // A pointer the schema cannot cast reads as absent on a hydrated document;
    // read lean, it is a merge that cannot be followed, so it is not live.
    ['a blank merge pointer', { ...LIVE, merged_into_user_id: '' }],
    ['a numeric merge pointer', { ...LIVE, merged_into_user_id: 0 }],
    ['an object merge pointer', { ...LIVE, merged_into_user_id: {} }],
    ['a name for a merge pointer', { ...LIVE, merged_into_user_id: 'nobody' }],
  ])('is no for %s', (_name, member) => {
    expect(isLiveMember(member)).toBe(false);
  });

  it('is asked only for fields the User schema declares', () => {
    // A misspelt key in an inclusion projection reads as an absent field, and
    // an absent closing flag reads as a live member.
    for (const field of Object.keys(NO_CLICK_MEMBER_PROJECTION)) {
      expect(UserSchema.path(field)).toBeDefined();
    }
  });

  it('is asked through a projection that names every field it reads', () => {
    expect(Object.keys(NO_CLICK_MEMBER_PROJECTION).sort()).toEqual([
      '_id',
      'anonymized_at',
      'deletion_requested_at',
      'deletion_scheduled_for',
      'disabled',
      'merged_into_user_id',
    ]);
    expect(
      Object.values(NO_CLICK_MEMBER_PROJECTION).every((value) => value === 1),
    ).toBe(true);
  });
});

describe('the receipt the pull writes', () => {
  const NOW = new Date('2026-11-11T03:30:00.000Z');

  it('is one the stored-row reader accepts, so every re-read counts it', () => {
    expect(holdReleaseOf({ hold_release: noClickReceipt(NOW) })).toEqual({
      at: NOW,
      by: 'authoritative_pull',
      reason: 'unmatched_attribution',
    });
  });

  it('is told apart from the pull confirming a SEC-9 hold and from a reviewed release', () => {
    expect(isNoClickReceipt(noClickReceipt(NOW))).toBe(true);
    expect(
      isNoClickReceipt({
        at: NOW,
        by: 'authoritative_pull',
        reason: 'predates_mint',
      }),
    ).toBe(false);
    expect(
      isNoClickReceipt({
        at: NOW,
        by: 'ops@gogocash.co',
        reason: 'unmatched_attribution',
      }),
    ).toBe(false);
    expect(isNoClickReceipt(null)).toBe(false);
  });
});
