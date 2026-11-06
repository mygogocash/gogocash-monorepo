import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

import { SYSTEM_EMAILS } from './system-email.catalog';

/**
 * #5723 (slice 2.1): the admin's Transactional emails page lists every email
 * the API sends. Member notification events come from the event catalog and
 * ops alerts from the ops alert catalog; every other email is a row in
 * `SYSTEM_EMAILS`. This spec ties that list to the code: each row names the
 * files that send it, each of those files really calls `EmailService`, and
 * every file that calls `EmailService` is accounted for. A new email with no
 * row, or a row whose sender is gone, turns it red.
 */

const API_SRC = join(__dirname, '..');

/** Files that send the emails the other two catalogs list. */
const CATALOG_SENDERS = new Set([
  // Member notification events (`notification-event.catalog.ts`).
  'notification/notification.service.ts',
  // Ops alerts (`ops-alert-event.catalog.ts`), listed on Alert routing.
  'ops-alert/ops-alert.service.ts',
]);

function listProductionTs(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) {
      if (entry === 'node_modules' || entry === 'dist') continue;
      out.push(...listProductionTs(full));
      continue;
    }
    if (
      entry.endsWith('.ts') &&
      !entry.endsWith('.d.ts') &&
      !entry.endsWith('.spec.ts')
    ) {
      out.push(full);
    }
  }
  return out;
}

function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, (match) =>
    match.replace(/[^\n]/g, ' '),
  );
}

/** EmailService's public send methods, read from its source. */
const SEND_METHODS = [
  ...readFileSync(join(API_SRC, 'email/email.service.ts'), 'utf8').matchAll(
    /^ {2}async (send\w*)\(/gm,
  ),
].map((match) => match[1]);

const SEND_CALL = new RegExp(`\\.(?:${SEND_METHODS.join('|')})\\(`);

/**
 * Files outside `email/` that hold an `EmailService` and call one of its send
 * methods. Holding one is required, so `userContactOtpService.sendOtp(` in a
 * controller that has no `EmailService` does not count.
 */
const EMAIL_SENDERS = listProductionTs(API_SRC)
  .map((file) => ({
    file: relative(API_SRC, file).split('\\').join('/'),
    source: stripComments(readFileSync(file, 'utf8')),
  }))
  .filter(
    ({ file, source }) =>
      !file.startsWith('email/') &&
      /\bEmailService\b/.test(source) &&
      SEND_CALL.test(source),
  )
  .map(({ file }) => file)
  .sort();

describe('system email catalog (#5723)', () => {
  it('reads real source: the send methods and the senders are found', () => {
    expect(SEND_METHODS).toEqual(
      expect.arrayContaining([
        'sendEmail',
        'sendOtp',
        'sendMyCashbackLinkOtp',
        'sendBetaInvite',
      ]),
    );
    expect(EMAIL_SENDERS).toEqual(expect.arrayContaining([...CATALOG_SENDERS]));
  });

  it('lists the nine system emails once each', () => {
    const keys = SYSTEM_EMAILS.map((email) => email.key);
    expect(keys).toEqual([
      'otp.email_verification',
      'otp.mycashback_claim',
      'otp.contact_change',
      'otp.mycashback_link',
      'campaign.email',
      'pdpa.data_export',
      'beta.invite',
      'admin.invite',
      'admin.password_reset',
    ]);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it.each(SYSTEM_EMAILS.map((email) => [email.key, email]))(
    '%s: every file it names sends email through EmailService',
    (_key, email) => {
      expect(email.sentFrom.length).toBeGreaterThan(0);
      for (const file of email.sentFrom) {
        expect({ file, sends: EMAIL_SENDERS.includes(file) }).toEqual({
          file,
          sends: true,
        });
      }
    },
  );

  it('accounts for every file that sends email', () => {
    const listed = new Set([
      ...CATALOG_SENDERS,
      ...SYSTEM_EMAILS.flatMap((email) => [...email.sentFrom]),
    ]);
    expect(EMAIL_SENDERS.filter((file) => !listed.has(file))).toEqual([]);
  });

  it('says who gets each email and in which languages', () => {
    for (const email of SYSTEM_EMAILS) {
      expect(['member', 'admin']).toContain(email.audience);
      expect(email.languages.length).toBeGreaterThan(0);
      expect(email.languages[0]).toBe('en');
      expect(email.label.trim()).toBe(email.label);
      expect(email.when.endsWith('.')).toBe(true);
    }
  });
});
