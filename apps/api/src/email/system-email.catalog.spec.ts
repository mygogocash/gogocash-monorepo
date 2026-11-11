import {
  emailSendSites,
  emailServiceSendMethods,
  readProductionSources,
  type EmailSendSite,
  type SourceFile,
} from 'src/test-support/source-scan';

import { SYSTEM_EMAILS, type SystemEmailSender } from './system-email.catalog';

/**
 * #5723 (slice 2.1): the admin's Transactional emails page lists every email
 * the API sends. Member notification events come from the event catalog and
 * ops alerts from the ops alert catalog; every other email is a row in
 * `SYSTEM_EMAILS`. This spec ties that list to the code, method by method:
 * each row names the methods that send it, each of those methods really calls
 * `EmailService`, and every method that calls `EmailService` is accounted
 * for. A new email with no row, or a row whose send is gone, turns it red,
 * also when one file sends two emails (the admin invite and the admin password
 * reset, review M1). The source is parsed, so comments never count and `//`
 * inside a string never hides a call.
 */

const EMAIL_SERVICE_FILE = 'email/email.service.ts';

/** The methods that send the emails the other two catalogs list. */
const CATALOG_SENDERS: readonly SystemEmailSender[] = [
  // Member notification events (`notification-event.catalog.ts`).
  { file: 'notification/notification.service.ts', method: 'dispatchEmail' },
  // Ops alerts (`ops-alert-event.catalog.ts`), listed on Alert routing.
  { file: 'ops-alert/ops-alert.service.ts', method: 'dispatchEmail' },
];

const ALL_SOURCES = readProductionSources();

const EMAIL_SERVICE = ALL_SOURCES.find(
  ({ file }) => file === EMAIL_SERVICE_FILE,
)!;

/** EmailService's public send methods, read from its class, async or not. */
const SEND_METHODS = emailServiceSendMethods(
  EMAIL_SERVICE.file,
  EMAIL_SERVICE.text,
);

/**
 * Every method outside `email.service.ts` that calls a send method on an
 * `EmailService` it holds, `email/` included. Only files that name
 * `EmailService` can hold one, so only those are parsed.
 */
function sendSites(sources: readonly SourceFile[]): EmailSendSite[] {
  return sources
    .filter(
      ({ file, text }) =>
        file !== EMAIL_SERVICE_FILE && /\bEmailService\b/.test(text),
    )
    .flatMap(({ file, text }) => emailSendSites(file, text, SEND_METHODS));
}

const SEND_SITES = sendSites(ALL_SOURCES);

function siteId({ file, method }: SystemEmailSender): string {
  return `${file}#${method}`;
}

/** The rows that name a send the code no longer has. */
function rowsWithMissingSends(sites: readonly EmailSendSite[]): string[] {
  const live = new Set(sites.map(siteId));
  return SYSTEM_EMAILS.filter((email) =>
    email.sentFrom.some((sender) => !live.has(siteId(sender))),
  ).map((email) => email.key);
}

/** The sends no row and no catalog accounts for. */
function unlistedSends(sites: readonly EmailSendSite[]): string[] {
  const listed = new Set(
    [
      ...CATALOG_SENDERS,
      ...SYSTEM_EMAILS.flatMap((email) => email.sentFrom),
    ].map(siteId),
  );
  return sites.map(siteId).filter((id) => !listed.has(id));
}

/** The real source with one file's text changed; the change must land. */
function withChange(
  file: string,
  from: string | RegExp,
  to: string,
): readonly SourceFile[] {
  let changed = false;
  const sources = ALL_SOURCES.map((source) => {
    if (source.file !== file) return source;
    const text = source.text.replace(from, to);
    changed = text !== source.text;
    return { file, text };
  });
  expect({ file, changed }).toEqual({ file, changed: true });
  return sources;
}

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
    expect(SEND_SITES.map(siteId)).toEqual(
      expect.arrayContaining(CATALOG_SENDERS.map(siteId)),
    );
  });

  it('lists the ten system emails once each', () => {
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
      'admin.problem_report',
    ]);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it.each(SYSTEM_EMAILS.map((email) => [email.key, email]))(
    '%s: every method it names sends email through EmailService',
    (_key, email) => {
      expect(email.sentFrom.length).toBeGreaterThan(0);
      const live = new Set(SEND_SITES.map(siteId));
      for (const sender of email.sentFrom) {
        expect({ sender, sends: live.has(siteId(sender)) }).toEqual({
          sender,
          sends: true,
        });
      }
    },
  );

  it('no two rows claim the same send', () => {
    const ids = SYSTEM_EMAILS.flatMap((email) => email.sentFrom.map(siteId));
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('accounts for every method that sends email', () => {
    expect(rowsWithMissingSends(SEND_SITES)).toEqual([]);
    expect(unlistedSends(SEND_SITES)).toEqual([]);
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

describe('system email catalog: the scan sees what it must (#5723 review M1, L5)', () => {
  it('removing the admin password reset send goes red, although the file still sends the invite', () => {
    const sites = sendSites(
      withChange(
        'admin/admin-invite.service.ts',
        /await this\.emailService\.sendEmail\(\{(\s*to: normalizedEmail,\s*subject: 'Reset your GoGoCash Admin password')/,
        'await this.logger.log({$1',
      ),
    );
    expect(sites.map(siteId)).toContain('admin/admin-invite.service.ts#invite');
    expect(rowsWithMissingSends(sites)).toEqual(['admin.password_reset']);
  });

  it('a new send in a file that already sends one goes red until a row lists it', () => {
    const sites = sendSites(
      withChange(
        'admin/admin-invite.service.ts',
        /\n  async invite\(/,
        "\n  async welcome(): Promise<void> {\n    await this.emailService.sendEmail({ to: 'a@b.co', subject: 'x', html: 'x', text: 'x' });\n  }\n\n  async invite(",
      ),
    );
    expect(unlistedSends(sites)).toEqual([
      'admin/admin-invite.service.ts#welcome',
    ]);
  });

  it('reads every public send method of EmailService, async or not', () => {
    expect(
      emailServiceSendMethods(
        'email/email.service.ts',
        `@Injectable()
        export class EmailService {
          async sendEmail(o: unknown): Promise<void> {}
          sendDigest(o: unknown): Promise<void> { return this.sendEmail(o); }
          private sendRaw(o: unknown) {}
          protected sendGuarded(o: unknown) {}
          static sendStatic() {}
          render() {}
        }`,
      ),
    ).toEqual(['sendEmail', 'sendDigest']);
  });

  it('counts a call on a held EmailService only, wherever the file sits', () => {
    const text = `
      export class Mailer {
        constructor(
          private readonly emailService: EmailService,
          private readonly otp: UserContactOtpService,
        ) {}
        async welcome() {
          const url = 'https://gogocash.co/*';
          await this.emailService.sendEmail({ to: url });
        }
        async code() {
          await this.otp.sendOtp('a', 'b');
        }
      }
      export async function digest(mail: EmailService) {
        /* a comment that names this.emailService.sendOtp( */
        await mail.sendOtp('a', 'b');
      }`;
    expect(
      emailSendSites('email/mailer.ts', text, ['sendEmail', 'sendOtp']),
    ).toEqual([
      { file: 'email/mailer.ts', method: 'welcome' },
      { file: 'email/mailer.ts', method: 'digest' },
    ]);
  });

  it('scans email/ too, apart from EmailService itself', () => {
    const scanned = ALL_SOURCES.filter(
      ({ file, text }) =>
        file !== EMAIL_SERVICE_FILE && /\bEmailService\b/.test(text),
    ).map(({ file }) => file);
    expect(scanned.some((file) => file.startsWith('email/'))).toBe(true);
    expect(scanned).not.toContain(EMAIL_SERVICE_FILE);
  });
});
