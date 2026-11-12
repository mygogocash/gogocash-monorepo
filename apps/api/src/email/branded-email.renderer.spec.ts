import { BrandedEmailRenderer } from './branded-email.renderer';

function makeRenderer(
  logo = 'https://logo.test/gogocash-logo.png',
): BrandedEmailRenderer {
  return new BrandedEmailRenderer({ get: () => logo } as never);
}

describe('BrandedEmailRenderer', () => {
  describe('renderOpsAlert', () => {
    it('renders detail rows and an action button so the reader is not left hunting', async () => {
      const html = await makeRenderer().renderOpsAlert({
        subject: 'New withdrawal request — 1,500.00 THB',
        tag: 'Withdrawals',
        lines: ['A member submitted a withdrawal request — 1,500.00 THB.'],
        rows: [
          { label: 'Withdrawal request', value: '1,500.00 THB' },
          { label: 'Requested at', value: '01-09-2026 (14:22)' },
        ],
        cta: {
          label: 'Review now',
          href: 'https://admin.test/withdraw/68f2a41c',
        },
      });

      expect(html).toContain('Withdrawal request');
      expect(html).toContain('01-09-2026 (14:22)');
      expect(html).toContain('Review now');
      expect(html).toContain('https://admin.test/withdraw/68f2a41c');
    });

    /**
     * The blank line the operator asked for. In HTML it is a spacer row inside
     * the detail box, so the money facts and the identifiers read as two
     * groups rather than one flat list of equally weighted facts.
     */
    it('breaks the detail box where the row group changes', async () => {
      const html = await makeRenderer().renderOpsAlert({
        subject: 'New withdrawal request — 1,500.00 THB',
        tag: 'Withdrawals',
        lines: ['A member submitted a withdrawal request — 1,500.00 THB.'],
        rows: [
          { label: 'Withdrawal request', value: '1,500.00 THB', group: 1 },
          { label: 'Method', value: 'bank_transfer', group: 1 },
          { label: 'Withdrawal id', value: '68f2a41c', group: 2 },
        ],
      });

      expect(html).toContain('data-ops-row-break');
      expect(html.match(/data-ops-row-break/g)).toHaveLength(1);
    });

    it('renders bulleted items for a batch alert', async () => {
      const html = await makeRenderer().renderOpsAlert({
        subject: '3 offer(s) awaiting review',
        tag: 'Catalog',
        lines: ['A catalogue sync found 3 offer(s) waiting for your review.'],
        items: ['Shein SEA', 'Trip.com', 'Agoda'],
      });

      expect(html).toContain('Shein SEA');
      expect(html).toContain('Agoda');
    });

    /**
     * A digest lists many records with the same shape, so label:value rows
     * would repeat every label once per record. A real table names each column
     * once. The number column is the component's own — the caller supplies
     * data, not presentation, so the numbering cannot drift from row order.
     */
    it('renders a numbered table for a digest', async () => {
      const html = await makeRenderer().renderOpsAlert({
        subject: '2 conversion(s) was "On hold" and frozen.',
        tag: 'Conversions',
        lines: ['The shop told us about it and will pay us.'],
        tableHeader: ['Partner', 'Shop', 'Conversion ID'],
        table: [
          ['Involve Asia', 'Shopee TH', 'cv_8842119'],
          ['Involve Asia', 'Lazada TH', 'cv_8842120'],
        ],
      });

      expect(html).toContain('Partner');
      expect(html).toContain('Conversion ID');
      expect(html).toContain('cv_8842119');
      expect(html).toContain('cv_8842120');
      expect(html).toContain('>1<');
      expect(html).toContain('>2<');
    });

    it('renders an alert with no rows, items or CTA exactly as a plain body', async () => {
      const html = await makeRenderer().renderOpsAlert({
        subject: 'Scheduled-job owner is down',
        tag: 'Scheduler',
        lines: ['The legacy-cron owner has stopped writing its heartbeat.'],
      });

      expect(html).toContain('stopped writing its heartbeat');
      expect(html).not.toContain('Review now');
    });
  });

  describe('renderPdpaExport', () => {
    it('renders the signed download URL and CTA for the link variant (en)', async () => {
      const html = await makeRenderer().renderPdpaExport({
        locale: 'en',
        variant: 'link',
        url: 'https://signed.example/export.zip?sig=1',
      });
      expect(html).toContain('https://signed.example/export.zip');
      expect(html).toContain('Download your data');
      expect(html).toContain('<!DOCTYPE');
      expect(html).toContain('https://logo.test/gogocash-logo.png');
    });

    it('renders the attachment variant without a download link (en)', async () => {
      const html = await makeRenderer().renderPdpaExport({
        locale: 'en',
        variant: 'attachment',
      });
      expect(html).toContain('attached to this email');
      expect(html).not.toContain('Download your data');
    });

    it('renders Thai copy for the th locale', async () => {
      const html = await makeRenderer().renderPdpaExport({
        locale: 'th',
        variant: 'attachment',
      });
      expect(html).toContain('ไฟล์ ZIP การส่งออกข้อมูล');
    });
  });

  describe('renderBetaInvite', () => {
    it('renders the join CTA, User ID + app version chips, and member identity (en)', async () => {
      const html = await makeRenderer().renderBetaInvite({
        locale: 'en',
        url: 'https://play.google.com/apps/testing/co.gogocash.app',
        userId: 'usr_9f3a21',
        appVersion: '0.3.1',
      });
      expect(html).toContain(
        'https://play.google.com/apps/testing/co.gogocash.app',
      );
      expect(html).toContain('Join on Google Play');
      expect(html).toContain('usr_9f3a21'); // User ID chip for bug reports
      expect(html).toContain('0.3.1'); // Play app version chip
      expect(html).toContain('#00B14F'); // member identity green (not admin graphite)
      expect(html).toContain('<!DOCTYPE');
    });

    it('carries the corrected #1156 messaging: closed/invite-only, Android-only, real money', async () => {
      const html = await makeRenderer().renderBetaInvite({
        locale: 'en',
        url: 'https://play.google.com/apps/testing/co.gogocash.app',
        userId: 'usr_1',
        appVersion: '0.3.1',
      });
      expect(html).toContain('invite-only');
      expect(html).toContain('Android-only');
      expect(html).toContain('real money');
      // iOS/TestFlight is explicitly ruled out, not advertised (old draft did).
      expect(html).toContain('no iOS or TestFlight');
      // The old draft's wrong framing must not survive.
      expect(html).not.toContain('public beta');
      expect(html).not.toContain('open testing');
    });

    it('renders Thai copy for the th locale', async () => {
      const html = await makeRenderer().renderBetaInvite({
        locale: 'th',
        url: 'https://play.google.com/apps/testing/co.gogocash.app',
        userId: 'usr_2',
        appVersion: '0.3.1',
      });
      expect(html).toContain('เข้าร่วมบน Google Play');
      expect(html).toContain('เฉพาะผู้ได้รับเชิญ'); // invite-only
      expect(html).toContain('เงินจริง'); // real money
    });
  });

  describe('renderAdminInvite', () => {
    it('renders the invite link, role, and graphite admin identity', async () => {
      const html = await makeRenderer().renderAdminInvite(
        'editor',
        'https://admin.test/accept-invite?token=abc&email=a%40b.co',
      );
      expect(html).toContain('https://admin.test/accept-invite');
      expect(html).toContain('editor');
      expect(html).toContain('Accept invitation');
      expect(html).toContain('#33474F'); // graphite admin masthead
      expect(html).toContain('ADMIN');
    });
  });

  describe('renderAdminReset', () => {
    it('renders the reset link and graphite admin identity', async () => {
      const html = await makeRenderer().renderAdminReset(
        'https://admin.test/reset-password?token=xyz',
      );
      expect(html).toContain('https://admin.test/reset-password');
      expect(html).toContain('Reset password');
      expect(html).toContain('#33474F');
    });
  });

  describe('renderNotification', () => {
    it('renders subject, body lines, and the opt-out notice (member identity)', async () => {
      const html = await makeRenderer().renderNotification({
        subject: 'You were paid 25.00 USDT',
        lines: ['We sent 25.00 USDT to your account.', 'Reference: abc123'],
        category: 'money',
      });
      expect(html).toContain('25.00 USDT');
      expect(html).toContain('Reference: abc123');
      expect(html).toContain('Account settings'); // opt-out notice
      expect(html).toContain('#00B14F'); // member identity green
    });

    it('escapes HTML in body lines (the injection guard moved from the catalog)', async () => {
      const html = await makeRenderer().renderNotification({
        subject: 'Cashback tracked',
        lines: ['<script>alert(1)</script>'],
        category: 'rewards',
      });
      expect(html).not.toContain('<script>');
      expect(html).toContain('&lt;script&gt;');
    });

    // #5722 slice 1.1: the document language follows the body, so a
    // Vietnamese email is lang="vi" even though it borrows the English chrome.
    it.each([
      [undefined, 'en'],
      ['en', 'en'],
      ['th', 'th'],
      ['vi', 'vi'],
    ] as const)(
      'given a body rendered in %s > then the document language is %s',
      async (locale, lang) => {
        const html = await makeRenderer().renderNotification({
          subject: 'Subject',
          lines: ['Line'],
          category: 'security',
          ...(locale ? { locale } : {}),
        });
        expect(/<html\b[^>]*\blang="([^"]*)"/.exec(html)?.[1]).toBe(lang);
        // #5722 review round 1 (L4): the borrowed English footer of a
        // Vietnamese email carries its own mark; no other email gets one.
        expect(
          [...html.matchAll(/\blang="([^"]*)"/g)].map((match) => match[1]),
        ).toEqual(lang === 'vi' ? ['vi', 'en'] : [lang]);
      },
    );

    // #5726 slice 5.6: the welcome email has its own header tag and its own
    // fine print, because the shared opt-out line says email notifications are
    // on and the welcome is sent whether or not they are.
    it.each([
      ['en', 'Welcome'],
      ['th', 'ยินดีต้อนรับ'],
      ['vi', 'Chào mừng'],
    ] as const)(
      'given the welcome category in %s > then the header tag reads %s',
      async (locale, tag) => {
        const html = await makeRenderer().renderNotification({
          subject: 'Subject',
          lines: ['Line'],
          category: 'welcome',
          locale,
        });
        expect(html).toContain(tag);
      },
    );

    it('given any other category > then the header carries no Welcome tag', async () => {
      const html = await makeRenderer().renderNotification({
        subject: 'Subject',
        lines: ['Line'],
        category: 'security',
      });
      expect(html).not.toContain('Welcome');
    });

    it('given fine print > then it replaces the shared opt-out line, and is escaped like any line', async () => {
      const html = await makeRenderer().renderNotification({
        subject: 'Subject',
        lines: ['Line'],
        category: 'welcome',
        finePrint: 'You are receiving this one-time email <b>once</b>.',
      });
      expect(html).toContain(
        'You are receiving this one-time email &lt;b&gt;once&lt;/b&gt;.',
      );
      expect(html).not.toContain('<b>once</b>');
      expect(html).not.toContain('Account settings');
      expect(html).not.toContain('email notifications are on');
    });

    it.each([undefined, '', '   '])(
      'given blank fine print (%p) > then the shared opt-out line stays',
      async (finePrint) => {
        const html = await makeRenderer().renderNotification({
          subject: 'Subject',
          lines: ['Line'],
          category: 'security',
          ...(finePrint === undefined ? {} : { finePrint }),
        });
        expect(html).toContain('Account settings');
        expect(html).toContain('email notifications are on');
      },
    );
  });

  describe('renderOtp / renderLoginOtp', () => {
    it('renders the OTP code intact in the English verification email', async () => {
      const html = await makeRenderer().renderOtp('824159', 5);
      expect(html).toContain('824159');
      expect(html).toContain('verification code');
      expect(html).toContain('<!DOCTYPE');
    });

    // #5722 slice 1.1: the minutes are the flow's own, not a fixed 5.
    it('states the minutes the caller says the code lives', async () => {
      const html = await makeRenderer().renderOtp('824159', 10);
      expect(html).toContain('This code expires in 10 minutes.');
      expect(html).not.toContain('5 minutes');
    });

    it('renders the OTP code intact in the Thai login email', async () => {
      const html = await makeRenderer().renderLoginOtp('508213');
      expect(html).toContain('508213');
      expect(html).toContain('รหัสเข้าสู่ระบบ');
    });

    it('renders the MyCashback link mail without telling the customer to hide the code from staff', async () => {
      const html = await makeRenderer().renderMyCashbackLinkOtp(
        '824159',
        '…9011',
        10,
      );
      expect(html).toContain('824159');
      expect(html).toContain('…9011');
      expect(html).toContain('It is valid for 10 minutes.');
      expect(html).not.toContain('not even GoGoCash staff');
    });

    // #5722 review round 1 (L3): the minutes are the sender's, not a literal.
    it('states the minutes the MyCashback link sender says the code lives', async () => {
      const html = await makeRenderer().renderMyCashbackLinkOtp(
        '824159',
        '…9011',
        7,
      );
      expect(html).toContain('It is valid for 7 minutes.');
      expect(html).not.toContain('10 minutes');
    });
  });
});
