import { ForbiddenException } from '@nestjs/common';
import { OPS_ALERT_EVENT_KEYS } from 'src/ops-alert/ops-alert-event.catalog';
import { MongoAdminEmailRosterAdapter } from './admin-email-roster.mongo.adapter';
import { AdminEmailsService } from './admin-emails.service';
import { MongoCampaignMemberReadAdapter } from './campaign-member-read.mongo.adapter';

describe('AdminEmailsService', () => {
  function build(
    options: {
      facet?: {
        total?: Array<{ count?: number }>;
        page?: Record<string, unknown>[];
      };
      admins?: Array<{ email?: string; role?: string }>;
      mailbox?: string;
    } = {},
  ) {
    const aggregate = jest.fn().mockResolvedValue([
      options.facet ?? {
        total: [{ count: 1 }],
        page: [
          {
            _id: 'aaaaaaaaaaaaaaaaaaaaaaaa',
            email: 'member@example.com',
            market: 'TH',
            country: 'TH',
            membership_tier: 'gogopass',
          },
        ],
      },
    ]);
    const find = jest.fn(() => ({
      select: () => ({
        lean: () => Promise.resolve(options.admins ?? []),
      }),
    }));
    const service = new AdminEmailsService(
      new MongoCampaignMemberReadAdapter({ aggregate } as never),
      new MongoAdminEmailRosterAdapter({ find } as never),
      { get: () => options.mailbox ?? 'ops@gogocash.co' } as never,
      { listIso2Codes: () => Promise.resolve(['TH', 'VN', 'LA']) } as never,
    );
    return { service, aggregate, find };
  }

  it('lists only the aggregation page and never puts the search term in the result shape', async () => {
    const { service, aggregate } = build();
    await expect(service.listMembers('TH', 1, 50)).resolves.toEqual({
      members: [
        {
          id: 'aaaaaaaaaaaaaaaaaaaaaaaa',
          email: 'member@example.com',
          market: 'TH',
          country: 'TH',
          membership_tier: 'gogopass',
        },
      ],
      pagination: { page: 1, limit: 50, total: 1 },
    });
    const pipeline = aggregate.mock.calls[0][0] as unknown[];
    expect(JSON.stringify(pipeline)).toContain('email_verified');
    expect(JSON.stringify(pipeline)).toContain('email_enabled');
    expect(JSON.stringify(pipeline)).toContain('$limit');
  });

  // A country-scoped admin used to list any market's deliverable member
  // emails by passing ?market=. The list now stays inside the admin's markets.
  describe('geo scope', () => {
    const TH_ACCESS = {
      scope: { kind: 'country' as const, countryCodes: ['TH'] },
      countrySet: ['TH'] as const,
    };
    const VN_ACCESS = {
      scope: { kind: 'country' as const, countryCodes: ['VN'] },
      countrySet: ['VN'] as const,
    };

    it('refuses a market outside the admin scope with 403 and reads nothing', async () => {
      const { service, aggregate } = build();
      await expect(
        service.listMembers('VN', 1, 50, TH_ACCESS),
      ).rejects.toBeInstanceOf(ForbiddenException);
      expect(aggregate).not.toHaveBeenCalled();
    });

    it('defaults to the admin first market instead of TH when no market is given', async () => {
      const { service, aggregate } = build({ facet: { total: [], page: [] } });
      await service.listMembers(undefined, 1, 50, VN_ACCESS);
      const match = JSON.stringify(aggregate.mock.calls[0][0]);
      expect(match).toContain('VN');
      expect(match).not.toContain('"TH"');
    });

    // `?market=TH` parses to the TH kind, not to a market code, so it used to
    // fall through to the non-HQ default and answer with another market.
    const VN_TH_ACCESS = {
      scope: { kind: 'country' as const, countryCodes: ['VN', 'TH'] },
      countrySet: ['VN', 'TH'] as const,
    };

    it('reads TH when a multi-market admin asks for TH explicitly', async () => {
      const { service, aggregate } = build({ facet: { total: [], page: [] } });
      await service.listMembers('TH', 1, 50, VN_TH_ACCESS);
      const match = JSON.stringify(aggregate.mock.calls[0][0]);
      expect(match).toContain('"market":"TH"');
      expect(match).not.toContain('"VN"');
    });

    it('refuses an explicit TH outside the admin scope with 403 and reads nothing', async () => {
      const { service, aggregate } = build();
      await expect(
        service.listMembers('TH', 1, 50, VN_ACCESS),
      ).rejects.toBeInstanceOf(ForbiddenException);
      expect(aggregate).not.toHaveBeenCalled();
    });

    // The admin client leaves `market` off for TH, so no market must still
    // mean TH whenever the admin may read it.
    it('defaults to TH when no market is given and TH is in scope', async () => {
      const { service, aggregate } = build({ facet: { total: [], page: [] } });
      await service.listMembers(undefined, 1, 50, VN_TH_ACCESS);
      const match = JSON.stringify(aggregate.mock.calls[0][0]);
      expect(match).toContain('"market":"TH"');
      expect(match).not.toContain('"VN"');
    });

    it('reads nothing for an empty country assignment', async () => {
      const { service, aggregate } = build();
      await expect(
        service.listMembers(undefined, 1, 50, {
          scope: { kind: 'region', regionIds: ['missing-region'] },
          countrySet: [],
        }),
      ).resolves.toEqual({
        members: [],
        pagination: { page: 1, limit: 50, total: 0 },
      });
      expect(aggregate).not.toHaveBeenCalled();
    });
  });

  it('omits unverified rows by requiring email_verified in the match', async () => {
    const { service, aggregate } = build({ facet: { total: [], page: [] } });
    await service.listMembers('TH');
    expect(JSON.stringify(aggregate.mock.calls[0][0])).toContain(
      '"email_verified":true',
    );
  });

  it('exposes the transactional catalog including always-send security events', () => {
    const { service } = build();
    const catalog = service.catalog();
    expect(
      catalog.events.some((event) => event.key === 'withdrawal.paid'),
    ).toBe(true);
    expect(
      catalog.events.find((event) => event.key === 'security.email_changed'),
    ).toMatchObject({ always_send: true, category: 'security' });
  });

  it('attaches English and Thai sample words on every catalog event (#4262)', () => {
    const { service } = build();
    const catalog = service.catalog();
    expect(catalog.events.length).toBeGreaterThan(0);
    for (const event of catalog.events) {
      expect(event.words.en).toMatchObject({
        locale: 'en',
        subject: expect.any(String),
        lines: expect.any(Array),
        push: { title: expect.any(String), body: expect.any(String) },
      });
      expect(event.words.en.subject.trim().length).toBeGreaterThan(0);
      expect(event.words.en.lines.length).toBeGreaterThan(0);
      expect(
        event.words.th.locale === 'en' || event.words.th.locale === 'th',
      ).toBe(true);
      expect(event.words.th.subject.trim().length).toBeGreaterThan(0);
    }
    const paid = catalog.events.find(
      (event) => event.key === 'withdrawal.paid',
    );
    expect(paid?.words.en.subject).toMatch(/1,290\.00/);
    expect(paid?.words.th.locale).toBe('th');
  });

  // #5723 (slice 2.1): the catalog tells the truth about what is sent.
  describe('catalog truth (#5723)', () => {
    it('marks cashback.confirmed as not sent by code and every other event as sent', () => {
      const { service } = build();
      const events = service.catalog().events;
      expect(events).toHaveLength(18);
      const notSent = events
        .filter((event) => event.sent_by_code === false)
        .map((event) => event.key);
      expect(notSent).toEqual(['cashback.confirmed']);
      for (const event of events) {
        expect(typeof event.sent_by_code).toBe('boolean');
      }
    });

    it('attaches Vietnamese sample words on every event, written in Vietnamese', () => {
      const { service } = build();
      for (const event of service.catalog().events) {
        expect(event.words.vi).toMatchObject({
          locale: 'vi',
          subject: expect.any(String),
          lines: expect.any(Array),
          push: { title: expect.any(String), body: expect.any(String) },
        });
        expect(event.words.vi.subject.trim().length).toBeGreaterThan(0);
        expect(event.words.vi.subject).not.toBe(event.words.en.subject);
      }
      const paid = service
        .catalog()
        .events.find((event) => event.key === 'withdrawal.paid');
      expect(paid?.words.vi.subject).toMatch(/1,290\.00/);
    });

    it('lists the system emails once each, in order, with audience and languages', () => {
      const { service } = build();
      const system = service.catalog().system_emails;
      expect(
        system.map((email) => [email.key, email.audience, email.languages]),
      ).toEqual([
        ['otp.email_verification', 'member', ['en']],
        ['otp.mycashback_claim', 'member', ['en']],
        ['otp.contact_change', 'member', ['en']],
        ['otp.mycashback_link', 'member', ['en']],
        ['campaign.email', 'member', ['en', 'th', 'vi']],
        ['pdpa.data_export', 'member', ['en', 'th']],
        ['beta.invite', 'member', ['en', 'th']],
        ['admin.invite', 'admin', ['en']],
        ['admin.password_reset', 'admin', ['en']],
        ['admin.problem_report', 'admin', ['en']],
      ]);
      for (const email of system) {
        expect(email.label.trim().length).toBeGreaterThan(0);
        expect(email.when.trim().length).toBeGreaterThan(0);
        expect(email.sent_by_code).toBe(true);
      }
    });

    it('serves only the documented fields: the source file of a sender never reaches the admin', () => {
      const { service } = build();
      for (const email of service.catalog().system_emails) {
        expect(Object.keys(email).sort()).toEqual(
          [
            'audience',
            'key',
            'label',
            'languages',
            'sent_by_code',
            'when',
          ].sort(),
        );
      }
    });

    it('counts the ops alert kinds for the Alert routing link', () => {
      const { service } = build();
      expect(service.catalog().ops_alert_count).toBe(
        OPS_ALERT_EVENT_KEYS.length,
      );
      expect(service.catalog().ops_alert_count).toBeGreaterThan(0);
    });

    it('lists every email once: no key is both an event and a system email', () => {
      const { service } = build();
      const catalog = service.catalog();
      const keys = [
        ...catalog.events.map((event) => event.key),
        ...catalog.system_emails.map((email) => email.key),
      ];
      expect(new Set(keys).size).toBe(keys.length);
      expect(keys).toHaveLength(18 + 10);
    });

    it('returns a fresh copy each time, so a caller cannot change the catalog', () => {
      const { service } = build();
      const first = service.catalog();
      first.system_emails[0].languages.push('vi');
      first.system_emails.pop();
      const second = service.catalog();
      expect(second.system_emails).toHaveLength(10);
      expect(second.system_emails[0].languages).toEqual(['en']);
    });
  });

  /**
   * #5722 slice 1.1: the sample time is an ISO instant, the same shape a live
   * send now carries, so the page shows the time exactly as the member reads
   * it: on the Bangkok clock, in each language. Before, the sample printed the
   * raw instant while live sends printed "... UTC".
   */
  it('shows the sample sign-in and email-change time as members read it, on the Bangkok clock', () => {
    const { service } = build();
    const catalog = service.catalog();
    for (const key of ['security.new_sign_in', 'security.email_changed']) {
      const event = catalog.events.find((row) => row.key === key);
      // 2026-07-25T00:00:00.000Z is 07:00 on 25 July in Bangkok.
      expect(event?.words.en.lines).toContain('When: 25 Jul 2026, 07:00 GMT+7');
      expect(event?.words.th.lines).toContain(
        'เมื่อ: 25 ก.ค. 2569 07:00 น. GMT+7',
      );
      expect(JSON.stringify(event?.words)).not.toContain('2026-07-25T');
    }
  });

  it('reports mailbox configuration without returning the address', async () => {
    const { service } = build({
      mailbox: 'ops@gogocash.co',
      admins: [
        { email: 'boss@gogocash.co', role: 'super_admin' },
        { email: 'not-an-email', role: 'admin' },
      ],
    });
    const routing = await service.opsRouting();
    expect(routing.shared_mailbox_configured).toBe(true);
    expect(JSON.stringify(routing)).not.toContain('ops@gogocash.co');
    expect(routing.admin_emails).toEqual([
      { email: 'boss@gogocash.co', role: 'super_admin' },
    ]);
    expect(routing.events.length).toBeGreaterThan(0);
  });
});
