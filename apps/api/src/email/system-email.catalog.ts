/**
 * Every email the API sends outside the member notification events
 * (`notification/notification-event.catalog.ts`) and the ops alerts
 * (`ops-alert/ops-alert-event.catalog.ts`), for the admin's Transactional
 * emails page (#5723, slice 2.1, from the email audit of 7 Nov 2026).
 *
 * Read only and dependency-free. `sentFrom` names the files that send each
 * email, relative to `apps/api/src`; it stays on the server.
 * `system-email.catalog.spec.ts` checks each of those files calls
 * `EmailService`, and that every file calling `EmailService` is listed here or
 * in one of the two catalogs above. Add a row with any new email.
 *
 * `languages` is what the sending code can write today, English first.
 */

import type { AdminEmailSystemEmail } from '@gogocash/contracts';

export interface SystemEmailDefinition {
  readonly key: string;
  readonly label: string;
  readonly audience: AdminEmailSystemEmail['audience'];
  readonly when: string;
  readonly languages: readonly AdminEmailSystemEmail['languages'][number][];
  readonly sentFrom: readonly string[];
}

export const SYSTEM_EMAILS: readonly SystemEmailDefinition[] = [
  {
    key: 'otp.email_verification',
    label: 'Email verification code',
    audience: 'member',
    when: 'A member asks for a code to verify an email address, as LINE sign-up does.',
    languages: ['en'],
    sentFrom: ['auth/auth.controller.ts'],
  },
  {
    key: 'otp.mycashback_claim',
    label: 'MyCashback claim code',
    audience: 'member',
    when: 'A member asks for a code to claim their MyCashback balance by email.',
    languages: ['en'],
    sentFrom: ['user/mycashback-claim.service.ts'],
  },
  {
    key: 'otp.contact_change',
    label: 'Contact change code',
    audience: 'member',
    when: "An approver starts a change to a member's email, and the member gets a code to confirm it.",
    languages: ['en'],
    sentFrom: ['withdraw/user-contact-otp.service.ts'],
  },
  {
    key: 'otp.mycashback_link',
    label: 'MyCashback link code',
    audience: 'member',
    when: "An operator links a MyCashback balance to a member's account, and the member gets a code to give that operator.",
    languages: ['en'],
    sentFrom: ['admin/mycashback-claim/admin-mycashback-claim.service.ts'],
  },
  {
    key: 'campaign.email',
    label: 'Campaign email',
    audience: 'member',
    when: 'An admin sends a campaign with email on; it reaches members who verified their email and turned email on.',
    languages: ['en', 'th', 'vi'],
    sentFrom: ['notification-campaign/campaign-outbox-consumer.service.ts'],
  },
  {
    key: 'pdpa.data_export',
    label: 'Personal data export',
    audience: 'member',
    when: 'A member asks for a copy of their data; the email carries the file or a link to it.',
    languages: ['en', 'th'],
    sentFrom: ['pdpa/pdpa-export.service.ts'],
  },
  {
    key: 'beta.invite',
    label: 'Closed beta invite',
    audience: 'member',
    when: 'A Super Admin invites testers to the closed beta on Google Play.',
    languages: ['en', 'th'],
    sentFrom: ['admin/closed-beta-invite.service.ts'],
  },
  {
    key: 'admin.invite',
    label: 'Admin invite',
    audience: 'admin',
    when: 'An approver or a higher role invites someone to GoGoCash Admin.',
    languages: ['en'],
    sentFrom: ['admin/admin-invite.service.ts'],
  },
  {
    key: 'admin.password_reset',
    label: 'Admin password reset',
    audience: 'admin',
    when: 'An admin asks to reset their GoGoCash Admin password from the sign-in page.',
    languages: ['en'],
    sentFrom: ['admin/admin-invite.service.ts'],
  },
];
