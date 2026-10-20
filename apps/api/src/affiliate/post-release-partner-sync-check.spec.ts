import {
  formatPostReleaseReport,
  parseSince,
  runPostReleaseChecks,
  summarisePostReleaseChecks,
} from '../../scripts/check-post-release-partner-syncs';
import type { ReadOnlyAuditDb } from '../../scripts/read-only-audit-cli';
import { ReadOnlyAuditUsageError } from '../../scripts/read-only-audit-cli';
import { CATEGORY_INTEGRITY_MIGRATION_VERSION } from 'src/policy/policy-integrity-fence.service';
import { UNSENT_SUBMITTED_FILTER } from 'src/admin/missing-orders/missing-orders.unsent-submitted.migration';

/*
 * #2877: the read-only report the team runs after a release to prove the
 * partner syncs actually ran in production.
 */

const SINCE = new Date('2026-10-01T00:00:00.000Z');
const AFTER = new Date('2026-10-01T12:00:30.000Z');
const BEFORE = new Date('2026-09-20T00:00:00.000Z');
const READY = {
  status: 'ready',
  migration_version: CATEGORY_INTEGRITY_MIGRATION_VERSION,
  updatedAt: BEFORE,
};

const base = {
  since: SINCE,
  claimsUnsentSubmitted: 0,
  catalogueOffers: [],
  multiLinkOffers: [],
  integrityState: READY,
};

/** A live link of one grouped brand in Thailand. */
function brandLink(id: string, overrides: Record<string, unknown> = {}) {
  return {
    _id: id,
    brand_id: 'brand-shopee',
    source: 'involve',
    offer_name: `Shopee ${id}`,
    countries_iso: ['TH'],
    ...overrides,
  };
}

describe('summarisePostReleaseChecks (#2877)', () => {
  it('passes the #2833 claims fix once no Submitted-but-unsent claim is left', () => {
    const none = summarisePostReleaseChecks(base).claims;
    expect(none).toMatchObject({ status: 'PASS', would_move: 0 });
  });

  it('reports the #2833 claims fix as not yet applied while claims wait on it, naming the script', () => {
    const some = summarisePostReleaseChecks({
      ...base,
      claimsUnsentSubmitted: 3,
    }).claims;
    expect(some).toMatchObject({ status: 'NOT_YET', would_move: 3 });
    expect(some.detail).toMatch(/3 claim/);
    expect(some.detail).toMatch(/migrate:missing-orders-unsent-to-new:dry/);
  });

  it('reports the #2834 multi-link refresh as not yet run when no grouped brand has two live links', () => {
    const multiLink = summarisePostReleaseChecks({
      ...base,
      multiLinkOffers: [brandLink('a'), brandLink('b', { brand_id: 'other' })],
    }).multiLink;
    expect(multiLink).toMatchObject({ status: 'NOT_YET', pairs: 0, links: 0 });
    expect(multiLink.detail).toMatch(/nothing to refresh/);
  });

  it('passes the #2834 refresh once every link it owns was refreshed since the release', () => {
    const multiLink = summarisePostReleaseChecks({
      ...base,
      multiLinkOffers: [
        brandLink('a', {
          partner_last_sync_state: 'succeeded',
          partner_last_synced_at: AFTER,
        }),
        brandLink('b', {
          partner_last_sync_state: 'succeeded',
          partner_last_synced_at: AFTER,
        }),
      ],
    }).multiLink;
    expect(multiLink).toMatchObject({
      status: 'PASS',
      pairs: 1,
      links: 2,
      refreshed_since: 2,
      failed: 0,
    });
  });

  it('reports the #2834 refresh as not yet run while its links are older than the release, naming the switch', () => {
    const multiLink = summarisePostReleaseChecks({
      ...base,
      multiLinkOffers: [
        brandLink('a', {
          partner_last_sync_state: 'succeeded',
          partner_last_synced_at: BEFORE,
        }),
        brandLink('b'),
      ],
    }).multiLink;
    expect(multiLink).toMatchObject({ status: 'NOT_YET', refreshed_since: 0 });
    expect(multiLink.detail).toMatch(/MULTI_LINK_RATE_REFRESH_ENABLED=1/);
  });

  it('fails the #2834 refresh when a link failed since the release, with its codes', () => {
    const multiLink = summarisePostReleaseChecks({
      ...base,
      multiLinkOffers: [
        brandLink('a', {
          partner_last_sync_state: 'succeeded',
          partner_last_synced_at: AFTER,
        }),
        brandLink('b', {
          partner_last_sync_state: 'failed',
          partner_last_sync_error: 'provider_request_failed',
          partner_last_synced_at: BEFORE,
          updatedAt: AFTER,
        }),
      ],
    }).multiLink;
    expect(multiLink).toMatchObject({
      status: 'FAIL',
      failed: 1,
      errors: { provider_request_failed: 1 },
    });
  });

  it('leaves a link that disallows cashback out of the #2834 links, as the job does', () => {
    const multiLink = summarisePostReleaseChecks({
      ...base,
      multiLinkOffers: [
        brandLink('a'),
        brandLink('kol-5030', { cashback_allowed: false }),
      ],
    }).multiLink;
    expect(multiLink).toMatchObject({ pairs: 0, links: 0 });
  });

  it('checks the monthly catalogue sync per partner, including a partner with no rows', () => {
    const summary = summarisePostReleaseChecks({
      ...base,
      catalogueOffers: [
        {
          _id: 'a',
          source: 'accesstrade',
          offer_id: 520,
          partner_last_sync_state: 'succeeded',
          partner_last_synced_at: AFTER,
          createdAt: BEFORE,
        },
      ],
    });
    const accesstrade = summary.catalogue.find(
      (c) => c.source === 'accesstrade',
    )!;
    expect(accesstrade).toMatchObject({
      status: 'PASS',
      rows: 1,
      live: 1,
      synced_since: 1,
      has_lazada_th_520: true,
    });
    const optimise = summary.catalogue.find((c) => c.source === 'optimise')!;
    expect(optimise.status).toBe('NOT_YET');
    expect(optimise.rows).toBe(0);
  });

  it('fails a partner with a failed row since the release and counts its codes', () => {
    const summary = summarisePostReleaseChecks({
      ...base,
      catalogueOffers: [
        {
          source: 'optimise',
          offer_id: 1,
          partner_last_sync_state: 'failed',
          partner_last_sync_error: 'provider_request_failed',
          partner_last_synced_at: AFTER,
          updatedAt: AFTER,
        },
        {
          source: 'optimise',
          offer_id: 2,
          partner_last_sync_state: 'failed',
          partner_last_sync_error: 'provider_request_failed',
          partner_last_synced_at: BEFORE,
          updatedAt: BEFORE,
        },
      ],
    });
    expect(
      summary.catalogue.find((c) => c.source === 'optimise'),
    ).toMatchObject({
      status: 'FAIL',
      failed: 1,
      errors: { provider_request_failed: 1 },
    });
  });

  it('does not count a programme the partner forbids cashback on as live', () => {
    const summary = summarisePostReleaseChecks({
      ...base,
      catalogueOffers: [
        { source: 'accesstrade', offer_id: 520, cashback_allowed: false },
        { source: 'accesstrade', offer_id: 521, cashback_allowed: true },
        { source: 'accesstrade', offer_id: 522 },
      ],
    });
    expect(
      summary.catalogue.find((c) => c.source === 'accesstrade')!.live,
    ).toBe(2);
  });

  it('fails the category-integrity check unless the latch reads ready at the current version', () => {
    const status = (integrityState: typeof READY | null) =>
      summarisePostReleaseChecks({ ...base, integrityState }).categoryIntegrity
        .status;
    expect(status(null)).toBe('FAIL');
    expect(status({ ...READY, status: 'applying' })).toBe('FAIL');
    expect(
      status({
        ...READY,
        migration_version: CATEGORY_INTEGRITY_MIGRATION_VERSION - 1,
      }),
    ).toBe('FAIL');
    expect(status(READY)).toBe('PASS');
  });

  it('formats every section with a status word', () => {
    const text = formatPostReleaseReport(summarisePostReleaseChecks(base));
    expect(text).toMatch(/Claims one-time fix \(#2833\): PASS/);
    expect(text).toMatch(/Daily multi-link refresh \(#2834\): NOT_YET/);
    expect(text).toMatch(/optimise: NOT_YET/);
    expect(text).toMatch(/#2850 category integrity: PASS/);
  });
});

describe('parseSince', () => {
  it('requires a valid release time', () => {
    expect(parseSince(['2026-10-01T00:00:00Z']).toISOString()).toBe(
      '2026-10-01T00:00:00.000Z',
    );
    expect(() => parseSince(undefined)).toThrow(ReadOnlyAuditUsageError);
    expect(() => parseSince(['yesterday'])).toThrow(ReadOnlyAuditUsageError);
  });
});

describe('runPostReleaseChecks', () => {
  it('reads the three collections it needs and nothing else', async () => {
    const names: string[] = [];
    const counted: unknown[] = [];
    const found: unknown[] = [];
    const empty = Object.assign((async function* () {})(), {
      toArray: async () => [],
    });
    const db: ReadOnlyAuditDb = {
      collection: (name) => {
        names.push(name);
        return {
          find: (filter) => {
            found.push(filter);
            return empty;
          },
          countDocuments: async (filter) => {
            counted.push(filter);
            return 0;
          },
        };
      },
    };
    const summary = await runPostReleaseChecks(db, { since: SINCE });
    expect(summary.claims.status).toBe('PASS');
    expect([...new Set(names)].sort()).toEqual([
      'missionorders',
      'offers',
      'policy_integrity_states',
    ]);
    // The same filter the one-time fix moves with.
    expect(counted).toEqual([UNSENT_SUBMITTED_FILTER]);
    // #2834: the daily refresh's candidates, grouped partner links only.
    expect(found).toContainEqual({
      source: { $in: ['involve', 'optimise', 'accesstrade'] },
      brand_id: { $ne: null },
    });
  });
});
