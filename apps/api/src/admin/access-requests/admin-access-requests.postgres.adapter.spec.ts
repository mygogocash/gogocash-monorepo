import type { PgPoolConnection } from 'src/data-access/postgres/pg-sql';

import { PostgresAdminAccessRequestsAdapter } from './admin-access-requests.postgres.adapter';

function makeSqlRow(overrides: Record<string, unknown> = {}) {
  return {
    id: '507f1f77bcf86cd799439099',
    email: 'teammate@gogocash.co',
    display_name: 'Teammate',
    purpose: 'Inspect TH campaign payouts and conversion logs.',
    requested_role: 'editor',
    requested_markets: ['TH'],
    status: 'pending',
    reviewed_by_id: null,
    reviewed_by_label: null,
    reviewed_at: null,
    review_note: null,
    granted_role: null,
    granted_scope_kind: null,
    granted_scope_region_ids: null,
    granted_scope_country_codes: null,
    created_at: '2026-12-09T06:00:00.000Z',
    updated_at: '2026-12-09T06:00:00.000Z',
    ...overrides,
  };
}

describe('PostgresAdminAccessRequestsAdapter', () => {
  function setup(rowsByCall: unknown[][] = [[]]) {
    const calls: { text: string; values: unknown[] }[] = [];
    let index = 0;
    const pool = {
      query: jest.fn(async (text: string, values: unknown[]) => {
        calls.push({ text, values });
        const rows = rowsByCall[Math.min(index, rowsByCall.length - 1)] ?? [];
        index += 1;
        return { rows, rowCount: rows.length };
      }),
    } as unknown as PgPoolConnection;
    const adapter = new PostgresAdminAccessRequestsAdapter(pool, 'public');
    return { adapter, calls };
  }

  it('normalizes email on findLatestByEmail and returns plain mapped Date/array fields', async () => {
    const { adapter, calls } = setup([[makeSqlRow()]]);
    const row = await adapter.findLatestByEmail('  TeamMate@GoGoCash.CO ');
    expect(calls[0].text).toContain('WHERE lower(email) = $1');
    expect(calls[0].values).toEqual(['teammate@gogocash.co']);
    expect(row).toMatchObject({
      id: '507f1f77bcf86cd799439099',
      email: 'teammate@gogocash.co',
      requestedMarkets: ['TH'],
      reviewedAt: null,
    });
    expect(row?.createdAt).toBeInstanceOf(Date);
    expect(row?.updatedAt).toBeInstanceOf(Date);
    expect(await adapter.findLatestByEmail('   ')).toBeNull();
  });

  it('uses FOR UPDATE in findByIdForUpdate and rejects blank ids without querying', async () => {
    const { adapter, calls } = setup([[makeSqlRow()]]);
    expect(await adapter.findByIdForUpdate('   ')).toBeNull();
    expect(calls).toHaveLength(0);

    const locked = await adapter.findByIdForUpdate('507f1f77bcf86cd799439099');
    expect(calls[0].text).toContain('FOR UPDATE');
    expect(locked?.id).toBe('507f1f77bcf86cd799439099');
  });

  it('enforces pending-only predicate on markApproved / markRejected and returns null on lost race', async () => {
    const { adapter, calls } = setup([[], []]);

    const approved = await adapter.markApproved(
      {
        id: 'req-lost-race',
        reviewedById: 'admin-1',
        reviewedByLabel: 'fronk.kunanon@gogocash.co',
        reviewNote: null,
        grantedRole: 'editor',
        grantedScope: { kind: 'country', countryCodes: ['TH'] },
      },
      null,
    );
    expect(approved).toBeNull();
    expect(calls[0].text).toContain("AND status = 'pending'");

    const rejected = await adapter.markRejected(
      {
        id: 'req-lost-race',
        reviewedById: 'admin-1',
        reviewedByLabel: 'fronk.kunanon@gogocash.co',
        reviewNote: 'Already handled',
      },
      null,
    );
    expect(rejected).toBeNull();
    expect(calls[1].text).toContain("AND status = 'pending'");
  });

  it('upserts pending requests case-insensitively on the pending email unique index', async () => {
    const { adapter, calls } = setup([[makeSqlRow()]]);
    const row = await adapter.upsertPending(
      {
        email: 'NEW@GoGoCash.co',
        displayName: 'New User',
        purpose: 'Review Vietnam merchants daily.',
        requestedRole: 'viewer',
        requestedMarkets: ['VN'],
      },
      null,
    );
    expect(calls[0].text).toContain(
      "ON CONFLICT (lower(email)) WHERE status = 'pending' DO UPDATE",
    );
    expect(calls[0].values).toContain('new@gogocash.co');
    expect(row.status).toBe('pending');
  });
});
