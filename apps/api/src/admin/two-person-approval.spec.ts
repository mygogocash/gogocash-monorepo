import { ForbiddenException } from '@nestjs/common';
import {
  OWN_MEMBER_CONTACT_FORBIDDEN_MESSAGE,
  SELF_APPROVAL_FORBIDDEN_MESSAGE,
  approvalEmailKey,
  assertNotOwnMemberContact,
  assertTwoPersonApproval,
  isSameApprovalPerson,
} from './two-person-approval';
import { requireMoneyApprovalActor } from './activity/admin-activity.actor';

/**
 * #3113, owner decision 2 Oct 2026: "requested by" and "approved by" must be
 * two different people. The admin's sign-in email is the only link between an
 * admin and a member account, so that is what is compared.
 */
describe('two-person approval (#3113)', () => {
  it('matches the same mailbox across case, padding, full-width forms and +tags', () => {
    expect(
      isSameApprovalPerson('owner@gogocash.co', '  OWNER@GoGoCash.co '),
    ).toBe(true);
    expect(
      isSameApprovalPerson('owner@gogocash.co', 'owner+payouts@gogocash.co'),
    ).toBe(true);
    // Full-width 'owner' (U+FF4F U+FF57 U+FF4E U+FF45 U+FF52) folds to ASCII
    // under NFKC.
    expect(
      isSameApprovalPerson(
        'owner@gogocash.co',
        '\uff4f\uff57\uff4e\uff45\uff52@gogocash.co',
      ),
    ).toBe(true);
  });

  it('folds Gmail dots and googlemail.com, which reach the same Gmail inbox', () => {
    expect(isSameApprovalPerson('j.doe@gmail.com', 'JDoe@googlemail.com')).toBe(
      true,
    );
    // Dots are only ignored on Gmail.
    expect(isSameApprovalPerson('j.doe@gogocash.co', 'jdoe@gogocash.co')).toBe(
      false,
    );
  });

  it('keeps different people apart', () => {
    expect(
      isSameApprovalPerson('owner@gogocash.co', 'accounts@gogocash.co'),
    ).toBe(false);
    expect(
      isSameApprovalPerson('owner@gogocash.co', 'owner@gogocash.com'),
    ).toBe(false);
  });

  it.each([undefined, null, '', '   ', 'not-an-email', '@gogocash.co', 42])(
    'never matches a missing or malformed email (%p)',
    (email) => {
      expect(approvalEmailKey(email)).toBe('');
      expect(isSameApprovalPerson(email, email)).toBe(false);
      expect(isSameApprovalPerson('owner@gogocash.co', email)).toBe(false);
    },
  );

  it('throws a 403 that says who must act instead', () => {
    let caught: unknown;
    try {
      assertTwoPersonApproval({
        approverEmail: 'owner@gogocash.co',
        requesterEmail: 'Owner@GoGoCash.co',
      });
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(ForbiddenException);
    expect((caught as ForbiddenException).message).toBe(
      SELF_APPROVAL_FORBIDDEN_MESSAGE,
    );
    expect(() =>
      assertTwoPersonApproval({
        approverEmail: 'owner@gogocash.co',
        requesterEmail: 'member@example.com',
      }),
    ).not.toThrow();
  });

  it('refuses an admin editing the contacts of their own member account', () => {
    expect(() =>
      assertNotOwnMemberContact({
        adminEmail: 'owner@gogocash.co',
        memberEmail: 'OWNER@gogocash.co',
      }),
    ).toThrow(OWN_MEMBER_CONTACT_FORBIDDEN_MESSAGE);
    expect(() =>
      assertNotOwnMemberContact({
        adminEmail: 'owner@gogocash.co',
        memberEmail: 'member@example.com',
      }),
    ).not.toThrow();
  });

  describe('requireMoneyApprovalActor', () => {
    it('adds the database-authoritative admin email to the audit actor', () => {
      expect(
        requireMoneyApprovalActor({
          user: {
            sub: 'admin-1',
            username: 'Owner',
            email: 'owner@gogocash.co',
            role: 'accountant',
          },
        }),
      ).toEqual({
        id: 'admin-1',
        label: 'Owner',
        role: 'accountant',
        email: 'owner@gogocash.co',
      });
    });

    it('leaves the email out when the session has none', () => {
      expect(requireMoneyApprovalActor({ user: { sub: 'admin-1' } })).toEqual({
        id: 'admin-1',
        label: 'admin-1',
      });
    });

    it('still fails closed without a subject', () => {
      expect(() =>
        requireMoneyApprovalActor({ user: { email: 'owner@gogocash.co' } }),
      ).toThrow('Your admin session is missing an identity');
    });
  });
});
