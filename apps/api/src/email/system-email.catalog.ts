/**
 * Every email the API sends outside the member notification events
 * (`notification/notification-event.catalog.ts`) and the ops alerts
 * (`ops-alert/ops-alert-event.catalog.ts`), for the admin's Transactional
 * emails page (#5723, slice 2.1, from the email audit of 7 Nov 2026).
 *
 * Read only and dependency-free. `sentFrom` names the code that sends each
 * email: the file, relative to `apps/api/src`, and the method in it that calls
 * `EmailService`. It stays on the server. `system-email.catalog.spec.ts`
 * parses the source and checks each of those methods really calls
 * `EmailService`, and that every method calling it is listed here or in one
 * of the two catalogs above. So a new email with no row, or a row whose send
 * is gone, turns it red, even when one file sends two emails (the admin invite
 * and the admin password reset). Add a row with any new email.
 *
 * `languages` is what the sending code can write today, English first.
 */

import type { AdminEmailSystemEmail } from '@gogocash/contracts';

/** One method that sends the email through `EmailService`. */
export interface SystemEmailSender {
  /** Relative to `apps/api/src`. */
  readonly file: string;
  /** The class method or function around the `EmailService` call. */
  readonly method: string;
}

export interface SystemEmailDefinition {
  readonly key: string;
  readonly label: string;
  readonly audience: AdminEmailSystemEmail['audience'];
  readonly when: string;
  readonly languages: readonly AdminEmailSystemEmail['languages'][number][];
  readonly sentFrom: readonly SystemEmailSender[];
}

export const SYSTEM_EMAILS: readonly SystemEmailDefinition[] = [
  {
    key: 'otp.email_verification',
    label: 'Email verification code',
    audience: 'member',
    when: 'A member asks for a code to verify an email address, as LINE sign-up does.',
    languages: ['en'],
    sentFrom: [{ file: 'auth/auth.controller.ts', method: 'requestOtp' }],
  },
  {
    key: 'otp.mycashback_claim',
    label: 'MyCashback claim code',
    audience: 'member',
    when: 'A member asks for a code to claim their MyCashback balance by email.',
    languages: ['en'],
    sentFrom: [
      { file: 'user/mycashback-claim.service.ts', method: 'requestEmailClaim' },
    ],
  },
  {
    key: 'otp.contact_change',
    label: 'Contact change code',
    audience: 'member',
    when: "An approver starts a change to a member's email, and the member gets a code to confirm it.",
    languages: ['en'],
    sentFrom: [
      { file: 'withdraw/user-contact-otp.service.ts', method: 'sendOtp' },
    ],
  },
  {
    key: 'otp.mycashback_link',
    label: 'MyCashback link code',
    audience: 'member',
    when: "An operator links a MyCashback balance to a member's account, and the member gets a code to give that operator.",
    languages: ['en'],
    sentFrom: [
      {
        file: 'admin/mycashback-claim/admin-mycashback-claim.service.ts',
        method: 'requestClaim',
      },
    ],
  },
  {
    key: 'campaign.email',
    label: 'Campaign email',
    audience: 'member',
    when: 'An admin sends a campaign with email on; it reaches members who verified their email and turned email on.',
    languages: ['en', 'th', 'vi'],
    sentFrom: [
      {
        file: 'notification-campaign/campaign-outbox-consumer.service.ts',
        method: 'dispatchCampaignEmail',
      },
    ],
  },
  {
    key: 'pdpa.data_export',
    label: 'Personal data export',
    audience: 'member',
    when: 'A member asks for a copy of their data; the email carries the file or a link to it.',
    languages: ['en', 'th'],
    sentFrom: [
      { file: 'pdpa/pdpa-export.service.ts', method: 'exportForMember' },
    ],
  },
  {
    key: 'beta.invite',
    label: 'Closed beta invite',
    audience: 'member',
    when: 'A Super Admin invites testers to the closed beta on Google Play.',
    languages: ['en', 'th'],
    sentFrom: [
      { file: 'admin/closed-beta-invite.service.ts', method: 'sendInvites' },
    ],
  },
  {
    key: 'admin.invite',
    label: 'Admin invite',
    audience: 'admin',
    when: 'An approver or a higher role invites someone to GoGoCash Admin.',
    languages: ['en'],
    sentFrom: [{ file: 'admin/admin-invite.service.ts', method: 'invite' }],
  },
  {
    key: 'admin.password_reset',
    label: 'Admin password reset',
    audience: 'admin',
    when: 'An admin asks to reset their GoGoCash Admin password from the sign-in page.',
    languages: ['en'],
    sentFrom: [
      { file: 'admin/admin-invite.service.ts', method: 'forgotPassword' },
    ],
  },
  {
    key: 'admin.problem_report',
    label: 'Problem report',
    audience: 'admin',
    when: 'An admin presses Send to Super Admin in Report this problem; it goes to the address a head-office Super Admin set on Alert routing.',
    languages: ['en'],
    sentFrom: [
      { file: 'problem-report/problem-report.service.ts', method: 'send' },
    ],
  },
];
