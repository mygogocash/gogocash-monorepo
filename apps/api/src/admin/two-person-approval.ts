import { ForbiddenException } from '@nestjs/common';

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
 * `owner@x.co` reach the same mailbox. A missing email on either side cannot
 * be matched, so it does not refuse.
 */
export const SELF_APPROVAL_FORBIDDEN_MESSAGE =
  'You cannot approve, mark paid or return a withdrawal from your own member account. Another admin with the Accountant role must do it.';

/** The comparable form of an email address; empty when there is none. */
export function approvalEmailKey(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  const email = raw.normalize('NFKC').trim().toLowerCase();
  const at = email.lastIndexOf('@');
  if (at <= 0 || at === email.length - 1) return '';
  const local = email.slice(0, at).split('+')[0];
  if (!local) return '';
  return `${local}@${email.slice(at + 1)}`;
}

/** True when the approving admin and the requesting member are one person. */
export function isSameApprovalPerson(
  approverEmail: unknown,
  requesterEmail: unknown,
): boolean {
  const approver = approvalEmailKey(approverEmail);
  return approver !== '' && approver === approvalEmailKey(requesterEmail);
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
