import {
  formatPostReleaseReport,
  nextBangkokFiveAm,
  runPostReleaseChecks,
  summarisePostReleaseChecks,
  type SyncOfferRow,
} from '../../scripts/check-post-release-partner-syncs';
import type { ReadOnlyAuditDb } from '../../scripts/read-only-audit-cli';

/*
 * #2877: the read-only report the team runs after the release to prove the
 * partner syncs and the claims one-time fix actually ran in production.
 */

const SINCE = new Date('2026-09-29T00:00:00.000Z');
const AFTER = new Date('2026-09-29T22:00:30.000Z');
const BEFORE = new Date('2026-09-20T00:00:00.000Z');

function shopeeLinks(overrides: Partial<SyncOfferRow>[] = [{}, {}]) {
  return overrides.map((over, index) => ({
    _id: `s${index}`,
    source: 'involve',
    offer_id: 5031 + index,
    offer_name: index ? 'Shopee TH (App) - CPS' : 'Shopee TH - CPS',
    countries_iso: ['TH'],
    merchant_domains: ['shopee.co.th'],
    status: 'approved',
    ...over,
  }));
}

const base = {
  since: SINCE,
  claimsUnsentSubmitted: 0,
  catalogueOffers: [] as SyncOfferRow[],
  integrityState: { status: 'ready', updatedAt: BEFORE },
};

describe('summarisePostReleaseChecks (#2877)', () => {
  it('passes the claims fix only when no Submitted-but-unsent claim remains', () => {
    expect(
      summarisePostReleaseChecks({ ...base, partnerOffers: [] }).claims.status,
    ).toBe('PASS');
    const pending = summarisePostReleaseChecks({
      ...base,
      claimsUnsentSubmitted: 3,
      partnerOffers: [],
    }).claims;
    expect(pending.status).toBe('FAIL');
    expect(pending.detail).toMatch(/3 claim/);
  });

  it('reports NOT_YET when no multi-link was touched since the release', () => {
    const multi = summarisePostReleaseChecks({
      ...base,
      partnerOffers: shopeeLinks([
        { partner_last_synced_at: BEFORE, updatedAt: BEFORE },
        { updatedAt: BEFORE },
      ]),
    }).multiLink;
    expect(multi.status).toBe('NOT_YET');
    expect(multi.brands).toBe(1);
    expect(multi.links).toBe(2);
  });

  it('passes when every link succeeded since the release, and fails with codes otherwise', () => {
    const ok = summarisePostReleaseChecks({
      ...base,
      partnerOffers: shopeeLinks([
        {
          partner_last_sync_state: 'succeeded',
          partner_last_synced_at: AFTER,
          updatedAt: AFTER,
        },
        {
          partner_last_sync_state: 'succeeded',
          partner_last_synced_at: AFTER,
          updatedAt: AFTER,
        },
      ]),
    }).multiLink;
    expect(ok).toMatchObject({ status: 'PASS', succeeded: 2, failed: 0 });

    const bad = summarisePostReleaseChecks({
      ...base,
      partnerOffers: shopeeLinks([
        {
          partner_last_sync_state: 'succeeded',
          partner_last_synced_at: AFTER,
          updatedAt: AFTER,
        },
        {
          partner_last_sync_state: 'failed',
          partner_last_sync_error: 'provider_request_failed',
          partner_last_synced_at: BEFORE,
          updatedAt: AFTER,
        },
      ]),
    }).multiLink;
    expect(bad).toMatchObject({
      status: 'FAIL',
      succeeded: 1,
      failed: 1,
      errors: { provider_request_failed: 1 },
    });
  });

  it('checks the monthly catalogue sync per partner, including a partner with no rows', () => {
    const summary = summarisePostReleaseChecks({
      ...base,
      partnerOffers: [],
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
      synced_since: 1,
      has_lazada_th_520: true,
    });
    const optimise = summary.catalogue.find((c) => c.source === 'optimise')!;
    expect(optimise.status).toBe('NOT_YET');
    expect(optimise.rows).toBe(0);
  });

  it('fails the category-integrity check unless the latch reads ready', () => {
    expect(
      summarisePostReleaseChecks({
        ...base,
        partnerOffers: [],
        integrityState: null,
      }).categoryIntegrity.status,
    ).toBe('FAIL');
    expect(
      summarisePostReleaseChecks({ ...base, partnerOffers: [] })
        .categoryIntegrity.status,
    ).toBe('PASS');
  });

  it('formats every section with a status word and the next 05:00 Bangkok run', () => {
    const text = formatPostReleaseReport(
      summarisePostReleaseChecks({ ...base, partnerOffers: [] }),
    );
    expect(text).toMatch(/Claims one-time fix \(#2833\): PASS/);
    expect(text).toMatch(/Daily multi-link refresh \(#2834\): NOT_YET/);
    expect(text).toMatch(/2026-09-29T22:00:00.000Z/);
  });
});

describe('nextBangkokFiveAm', () => {
  it('returns 22:00Z, the next 05:00 in Asia/Bangkok (UTC+7)', () => {
    expect(
      nextBangkokFiveAm(new Date('2026-09-29T10:00:00Z')).toISOString(),
    ).toBe('2026-09-29T22:00:00.000Z');
    expect(
      nextBangkokFiveAm(new Date('2026-09-29T23:00:00Z')).toISOString(),
    ).toBe('2026-09-30T22:00:00.000Z');
  });
});

describe('runPostReleaseChecks', () => {
  it('reads the three collections it needs and nothing else', async () => {
    const names: string[] = [];
    const empty = Object.assign((async function* () {})(), {
      toArray: async () => [],
    });
    const db: ReadOnlyAuditDb = {
      collection: (name) => {
        names.push(name);
        return { find: () => empty, countDocuments: async () => 0 };
      },
    };
    const summary = await runPostReleaseChecks(db, { since: SINCE });
    expect(summary.claims.status).toBe('PASS');
    expect([...new Set(names)].sort()).toEqual([
      'missionorders',
      'offers',
      'policy_integrity_states',
    ]);
  });
});
