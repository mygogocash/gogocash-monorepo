import { ForbiddenException, HttpException } from '@nestjs/common';

/**
 * Two-person approval of withdrawals (#3113, owner decision 2 Oct 2026):
 * "requested by" and "approved by" must be two different people.
 *
 * A member requests a withdrawal and an admin approves it, marks it paid or
 * records it returned. The only link between an admin account and a member
 * account is the email address, so an admin whose sign-in email is the
 * member's email may not take a money decision on that member's withdrawal.
 *
 * Always on, unlike the Accountant-only switch: it refuses nobody who may act
 * today except on their own withdrawal, so deploying it cannot stop payouts.
 * The admin email is the database-authoritative one AuthAdminGuard puts on
 * `req.user` (see `requireAdminActor`), never a value from the request body.
 *
 * Fails toward refusing: emails compare after NFKC, trimming and lowercasing,
 * and a `+tag` in the local part is ignored, because `owner+test@x.co` and
 * `owner@x.co` reach the same mailbox. Gmail also ignores dots and answers
 * on googlemail.com, so those fold too. A missing email on either side cannot
 * be matched, so it does not refuse.
 *
 * Limitation: the email is the only link. An admin whose member account uses
 * a different address is not recognised; a firm link needs an explicit
 * admin-to-member association. So an admin may also not edit the contact
 * details of their own member account (`assertNotOwnMemberContact`), which
 * would otherwise switch this rule off for them.
 */
export const SELF_APPROVAL_FORBIDDEN_MESSAGE =
  'You cannot approve, mark paid or return a withdrawal from your own member account. Another admin with the Accountant role must do it.';

/** The comparable form of an email address; empty when there is none. */
export function approvalEmailKey(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  const email = raw.normalize('NFKC').trim().toLowerCase();
  const at = email.lastIndexOf('@');
  if (at <= 0 || at === email.length - 1) return '';
  let local = email.slice(0, at).split('+')[0];
  let domain = email.slice(at + 1);
  if (domain === 'googlemail.com') domain = 'gmail.com';
  if (domain === 'gmail.com') local = local.replace(/\./g, '');
  if (!local) return '';
  return `${local}@${domain}`;
}

/** True when the approving admin and the requesting member are one person. */
export function isSameApprovalPerson(
  approverEmail: unknown,
  requesterEmail: unknown,
): boolean {
  const approver = approvalEmailKey(approverEmail);
  return approver !== '' && approver === approvalEmailKey(requesterEmail);
}

/** Shown when an admin edits the contacts of their own member account. */
export const OWN_MEMBER_CONTACT_FORBIDDEN_MESSAGE =
  'You cannot change the contact details of your own member account. Ask another admin to make the change.';

/**
 * Throws 403 when an admin edits the contact details of the member account
 * that has their own sign-in email. Clearing or replacing that email is how
 * the two-person rule would otherwise be switched off.
 */
export function assertNotOwnMemberContact(input: {
  adminEmail: unknown;
  memberEmail: unknown;
}): void {
  if (isSameApprovalPerson(input.adminEmail, input.memberEmail)) {
    throw new ForbiddenException(OWN_MEMBER_CONTACT_FORBIDDEN_MESSAGE);
  }
}

/** Throws 403 when the approver is the member who requested the withdrawal. */
export function assertTwoPersonApproval(input: {
  approverEmail: unknown;
  requesterEmail: unknown;
}): void {
  if (isSameApprovalPerson(input.approverEmail, input.requesterEmail)) {
    throw new ForbiddenException(SELF_APPROVAL_FORBIDDEN_MESSAGE);
  }
}

/**
 * #5862 R-M1 (security hunt, 8 Nov 2026): no admin credit goes to the acting
 * admin's own member account. Every admin-initiated credit (Create Reward,
 * its list and the quest rank prize, "Add extra cashback", a wallet credit,
 * the approval of an "Extra cashback" request, "Give points now") calls
 * `assertNotOwnMemberCredit` inside its write transaction, on the member row
 * it locked, after a spent key replays and before anything is written.
 * Debits and take-backs are not credits and are not refused.
 *
 * Same comparison as the two-person rule above (`isSameApprovalPerson`):
 * trimmed, lower-cased and NFKC-folded, `+tag` and Gmail dots ignored, so it
 * fails toward refusing; a blank email on either side never matches. The
 * admin email is the database-authoritative one AuthAdminGuard puts on
 * `req.user`, carried by `requireMoneyApprovalActor`. Same limitation too: an
 * admin whose member account uses another address is not recognised.
 *
 * On the client allowlist (`feature-error-codes.ts`); the admin shows the
 * message as written. A coded 403 that depends on stored state comes after
 * the replay, so a client may release its key on it
 * (`gogocash-money-write`, section 3).
 */
const ADMIN_SELF_CREDIT_REFUSED = 'ADMIN_SELF_CREDIT_REFUSED';

const ADMIN_SELF_CREDIT_REFUSED_MESSAGE =
  'You cannot give money or points to your own member account. Ask another admin to do it. Nothing was credited.';

/** Throws 403 `ADMIN_SELF_CREDIT_REFUSED` when the admin credits their own member account. */
export function assertNotOwnMemberCredit(input: {
  adminEmail: unknown;
  memberEmail: unknown;
}): void {
  if (isSameApprovalPerson(input.adminEmail, input.memberEmail)) {
    throw new ForbiddenException({
      code: ADMIN_SELF_CREDIT_REFUSED,
      message: ADMIN_SELF_CREDIT_REFUSED_MESSAGE,
    });
  }
}

/**
 * #5862 review round 1, L-3: whether `error` is `assertNotOwnMemberCredit`'s
 * refusal, so the reward list answers that row `own_account` (final for its
 * key) instead of reading it as an unknown commit and answering `failed`.
 */
export function isOwnMemberCreditRefusal(error: unknown): boolean {
  if (!(error instanceof HttpException) || error.getStatus() !== 403) {
    return false;
  }
  const body = error.getResponse();
  return (
    typeof body === 'object' &&
    body !== null &&
    (body as { code?: unknown }).code === ADMIN_SELF_CREDIT_REFUSED
  );
}
