import { ForbiddenException } from '@nestjs/common';
import { AdminEmailsService } from './admin-emails.service';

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
      { aggregate } as never,
      { find } as never,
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
