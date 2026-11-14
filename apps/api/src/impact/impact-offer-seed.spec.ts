import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { parse } from 'csv-parse/sync';

import {
  DEFAULT_SYSTEM_FEE_PERCENT,
  memberRateCheck,
  type MemberRateOfferRow,
} from 'src/offer/member-rate-rule';

import {
  buildImpactOfferSeed,
  impactSeedsAtStoredFee,
  impactSeedUpsert,
  merchantDomainFromAdvertiserUrl,
  parseImpactIngestCliOptions,
  parseImpactPayoutRate,
  seedImpactOffersFromCsv,
} from './impact-offer-seed';

const ACTIVE = {
  advertiserUrl: 'https://www.popai.pro',
  category: 'Website Hosting',
  programId: 50251,
  programName: 'PopAi AI Sheets',
  contractStatus: 'Active',
  trackingLink: 'https://sheetspopaipro.sjv.io/c/6999675/3834578/50251',
  allowsDeepLinking: true,
  payout: 'Online Sale: 35%-45%',
};

describe('impact-offer-seed', () => {
  describe('parseImpactIngestCliOptions', () => {
    it('defaults to dry-run (no apply) and takes the export path', () => {
      expect(parseImpactIngestCliOptions(['/tmp/export.csv'])).toEqual({
        apply: false,
        confirm: false,
        writeSeed: false,
        file: '/tmp/export.csv',
      });
    });

    it('refuses apply when --dry-run is also present', () => {
      expect(
        parseImpactIngestCliOptions([
          '--apply',
          '--confirm',
          '--dry-run',
          '/tmp/export.csv',
        ]),
      ).toMatchObject({ apply: false, confirm: true });
    });

    it('apply is true only with --apply and without --dry-run', () => {
      expect(
        parseImpactIngestCliOptions([
          '--apply',
          '--confirm',
          '/tmp/export.csv',
        ]),
      ).toEqual({
        apply: true,
        confirm: true,
        writeSeed: false,
        file: '/tmp/export.csv',
      });
    });

    it('takes the path before or after the flags', () => {
      expect(
        parseImpactIngestCliOptions(['/tmp/a.csv', '--write-seed']),
      ).toMatchObject({ file: '/tmp/a.csv', writeSeed: true });
      expect(
        parseImpactIngestCliOptions(['--write-seed', '/tmp/a.csv']),
      ).toMatchObject({ file: '/tmp/a.csv', writeSeed: true });
    });

    it('requires an export path, so no run can silently read a stale default file', () => {
      for (const argv of [[], ['--apply', '--confirm'], ['--dry-run']]) {
        expect(() => parseImpactIngestCliOptions(argv)).toThrow(
          'A My Brands export path is required',
        );
      }
    });

    it('refuses a second path and an option it does not know, naming each', () => {
      expect(() =>
        parseImpactIngestCliOptions(['/tmp/a.csv', '/tmp/b.csv']),
      ).toThrow(
        new Error(
          'Expected one export path, got 2: "/tmp/a.csv", "/tmp/b.csv".',
        ),
      );
      expect(() =>
        parseImpactIngestCliOptions(['--aply', '/tmp/a.csv']),
      ).toThrow(
        new Error(
          'Unknown option "--aply". Options: --apply, --confirm, --dry-run, --write-seed.',
        ),
      );
    });
  });

  describe('buildImpactOfferSeed', () => {
    it('seeds Active contracts as pending_review + disabled', () => {
      const result = buildImpactOfferSeed(ACTIVE);
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(result.offer.status).toBe('pending_review');
      expect(result.offer.disabled).toBe(true);
      expect(result.offer.source).toBe('impact');
      expect(result.offer.offer_name).toBe('PopAi AI Sheets');
      expect(result.offer.tracking_link).toBe(ACTIVE.trackingLink);
      expect(result.offer.preview_url).toBe('https://www.popai.pro');
      expect(result.offer.merchant_domains).toEqual(['popai.pro']);
      expect(result.offer.commission_store).toBe(24.5);
    });

    it('does not copy the tracking hop onto preview_url', () => {
      const result = buildImpactOfferSeed({
        ...ACTIVE,
        advertiserUrl: 'https://sheetspopaipro.sjv.io/c/6999675/3834578/50251',
      });
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(result.offer.preview_url).toBeUndefined();
      expect(result.offer.merchant_domains).toBeUndefined();
    });

    it('rejects non-Active contracts', () => {
      expect(
        buildImpactOfferSeed({ ...ACTIVE, contractStatus: 'Pending' }),
      ).toEqual({ ok: false, reason: 'not_active' });
    });

    it('rejects untrusted tracking hosts', () => {
      expect(
        buildImpactOfferSeed({
          ...ACTIVE,
          trackingLink: 'https://evil.example/click',
        }),
      ).toEqual({ ok: false, reason: 'untrusted_tracking_host' });
    });

    it('accepts this account click path on a brand vanity domain', () => {
      const result = buildImpactOfferSeed({
        ...ACTIVE,
        trackingLink: 'https://lenovo-in.zlvv.net/c/6999675/584269/9634',
      });
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(result.offer.tracking_link).toContain('zlvv.net');
    });

    it('rejects another publisher click path on a vanity domain', () => {
      expect(
        buildImpactOfferSeed({
          ...ACTIVE,
          trackingLink: 'https://lenovo-in.zlvv.net/c/1111111/584269/9634',
        }),
      ).toEqual({ ok: false, reason: 'untrusted_tracking_host' });
    });
  });

  describe('merchantDomainFromAdvertiserUrl', () => {
    it('strips www and refuses Impact hop hosts', () => {
      expect(merchantDomainFromAdvertiserUrl('https://www.popai.pro/x')).toBe(
        'popai.pro',
      );
      expect(
        merchantDomainFromAdvertiserUrl('https://brand.sjv.io/c/1/2/3'),
      ).toBeNull();
    });
  });

  describe('parseImpactPayoutRate', () => {
    it('reads a percent range without inventing a dollar rate', () => {
      expect(parseImpactPayoutRate('Online Sale: 35%-45%')).toEqual({
        minRate: 35,
        maxRate: 45,
        rateLabel: '35% - 45%',
        isPercent: true,
      });
      expect(parseImpactPayoutRate('$12 CPA')).toEqual({
        minRate: 0,
        maxRate: 0,
        rateLabel: '$12 CPA',
        isPercent: false,
      });
    });
  });

  describe('seedImpactOffersFromCsv', () => {
    it('keeps only Active trusted rows', () => {
      const csv = [
        'Advertiser URL,Advertiser Category,Program ID,Program Name,Contract Status,Tracking Link,Allows Deep Linking,Payout',
        'https://www.popai.pro,Website Hosting,50251,PopAi AI Sheets,Active,https://sheetspopaipro.sjv.io/c/6999675/3834578/50251,true,35%',
        'https://pending.example,Other,1,Nope,Pending,https://x.sjv.io/c/1/2/3,true,1%',
      ].join('\n');
      const { offers, skipped } = seedImpactOffersFromCsv(csv);
      expect(offers).toHaveLength(1);
      expect(offers[0]?.offer_id).toBe(50251);
      expect(skipped).toEqual([{ programId: 1, reason: 'not_active' }]);
    });
  });

  describe('member rate and partner rate (#3112)', () => {
    function seed(payout: string, feePercent?: number) {
      const built = buildImpactOfferSeed({ ...ACTIVE, payout }, feePercent);
      if (built.ok === false) throw new Error(built.reason);
      return built.offer;
    }

    it('keeps the partner range as the partner rate and seeds its minimum x 70%, cut', () => {
      const offer = seed('Online Sale: 35%-45%');
      expect(offer.commissions).toEqual([{ Commission: '35% - 45%' }]);
      expect(offer.commission_store).toBe(24.5);
    });

    it('lets the member-rate check compare a seeded row with its partner rate', () => {
      const offer = seed('Online Sale: 35%-45%');
      expect(memberRateCheck(offer, DEFAULT_SYSTEM_FEE_PERCENT)).toMatchObject({
        status: 'ok',
        percent_ceiling: 31.5,
        has_member_rate: true,
        above_partner: false,
      });
      expect(
        memberRateCheck(
          { ...offer, commission_store: 31.51 },
          DEFAULT_SYSTEM_FEE_PERCENT,
        ).above_partner,
      ).toBe(true);
    });

    it('cuts at the fee it is given, and at 30% when that fee is unusable', () => {
      expect(seed('Online Sale: 35%', 25).commission_store).toBe(26.25);
      expect(seed('Online Sale: 35%', 150).commission_store).toBe(24.5);
      expect(seed('Online Sale: 35%', Number.NaN).commission_store).toBe(24.5);
    });

    it('cuts the member rate to 2 decimals and never rounds it', () => {
      expect(seed('Online Sale: 0.25%').commission_store).toBe(0.17);
      expect(seed('Online Sale: 3.75%').commission_store).toBe(2.62);
      expect(seed('Online Sale: 14%').commission_store).toBe(9.8);
      expect(seed('Consumed Booking: 6.5%').commission_store).toBe(4.55);
    });

    it('seeds no member rate when the cut leaves 0, and keeps the partner rate', () => {
      const offer = seed('Media Streaming Apps: 0.01%');
      expect(offer.commissions).toEqual([{ Commission: '0.01%' }]);
      expect(offer).not.toHaveProperty('commission_store');
    });

    it('keeps a 0% partner rate and seeds no member rate', () => {
      const offer = seed('Online Sale: 0%');
      expect(offer.commissions).toEqual([{ Commission: '0%' }]);
      expect(offer).not.toHaveProperty('commission_store');
    });

    it('seeds neither rate for a fixed-amount or empty payout', () => {
      for (const payout of [
        'Subscription Purchase: $60.00',
        'Trade: USD150.00',
        '',
      ]) {
        const offer = seed(payout);
        expect(offer).not.toHaveProperty('commissions');
        expect(offer).not.toHaveProperty('commission_store');
      }
    });

    it('passes the fee through the CSV seed', () => {
      const csv = [
        'Advertiser URL,Advertiser Category,Program ID,Program Name,Contract Status,Tracking Link,Allows Deep Linking,Payout',
        'https://www.popai.pro,Website Hosting,50251,PopAi AI Sheets,Active,https://sheetspopaipro.sjv.io/c/6999675/3834578/50251,true,35%',
      ].join('\n');
      expect(seedImpactOffersFromCsv(csv).offers[0]?.commission_store).toBe(
        24.5,
      );
      expect(seedImpactOffersFromCsv(csv, 25).offers[0]?.commission_store).toBe(
        26.25,
      );
    });

    it('seeds no member rate when a later event pays less than the first percent', () => {
      const v2fun = seed(
        'Initial Subscription: 30%\nPurchase Credit: 20%\nRecurring Subscription: 20%\nSign Up: USD0.00',
      );
      expect(v2fun.commissions).toEqual([{ Commission: '30%' }]);
      expect(v2fun).not.toHaveProperty('commission_store');
      const mulerun = seed(
        'Subscribe: 50%\nPurchase: 0%\nCreator Post: USD0.00\nSign-up: USD0.00',
      );
      expect(mulerun.commissions).toEqual([{ Commission: '50%' }]);
      expect(mulerun).not.toHaveProperty('commission_store');
    });

    it('seeds no member rate when a fixed amount comes before the first percent', () => {
      const myebikes = seed('Online Sale: EUR30.00,5%-8%');
      expect(myebikes.commissions).toEqual([{ Commission: '5% - 8%' }]);
      expect(myebikes).not.toHaveProperty('commission_store');
      const preply = seed('Subscription: $50.00\nNew Trials: 70%');
      expect(preply.commissions).toEqual([{ Commission: '70%' }]);
      expect(preply).not.toHaveProperty('commission_store');
    });

    it('keeps the member rate when only a zero amount comes before the first percent', () => {
      const offer = seed('Sign Up: USD0.00\nOnline Sale: 35%');
      expect(offer.commissions).toEqual([{ Commission: '35%' }]);
      expect(offer.commission_store).toBe(24.5);
    });

    it('seeds no member rate when only a middle event pays less', () => {
      const offer = seed('Online Sale: 10%\nApp Install: 2%\nRenewal: 15%');
      expect(offer.commissions).toEqual([{ Commission: '10%' }]);
      expect(offer).not.toHaveProperty('commission_store');
    });

    it('keeps the member rate when every later event pays at least the first percent', () => {
      const offer = seed('Online Sale: 35%-45%\nLead: 35%\nRenewal: 40%');
      expect(offer.commissions).toEqual([{ Commission: '35% - 45%' }]);
      expect(offer.commission_store).toBe(24.5);
    });
  });

  describe('impactSeedsAtStoredFee (#3112)', () => {
    const csv = [
      'Advertiser URL,Advertiser Category,Program ID,Program Name,Contract Status,Tracking Link,Allows Deep Linking,Payout',
      'https://www.popai.pro,Website Hosting,50251,PopAi AI Sheets,Active,https://sheetspopaipro.sjv.io/c/6999675/3834578/50251,true,35%',
    ].join('\n');

    it('builds the member rate at the stored system fee', () => {
      const result = impactSeedsAtStoredFee(csv, { system: 25 });
      expect(result.feePercent).toBe(25);
      expect(result.offers[0]?.commission_store).toBe(26.25);
    });

    it('falls back to the 30% default when no usable fee is stored', () => {
      for (const fee of [null, {}, { system: 'abc' }, { system: 100 }]) {
        const result = impactSeedsAtStoredFee(csv, fee);
        expect(result.feePercent).toBe(30);
        expect(result.offers[0]?.commission_store).toBe(24.5);
      }
    });
  });

  describe('impactSeedUpsert (#3112)', () => {
    const now = new Date('2026-10-28T00:00:00.000Z');
    function seeded(payout = ACTIVE.payout) {
      const built = buildImpactOfferSeed({ ...ACTIVE, payout });
      if (built.ok === false) throw new Error(built.reason);
      return built.offer;
    }

    it('writes both rates and the review defaults on insert only', () => {
      expect(impactSeedUpsert(seeded(), now)).toEqual({
        filter: { source: 'impact', offer_id: 50251 },
        update: {
          $set: {
            source: 'impact',
            sync_mode: 'managed',
            partner_last_synced_at: now,
            partner_last_sync_state: 'succeeded',
            partner_last_sync_error: null,
            affiliate_network_id: 'impact',
          },
          $setOnInsert: {
            offer_id: 50251,
            merchant_id: 50251,
            offer_name: 'PopAi AI Sheets',
            provider_external_id: '50251',
            status: 'pending_review',
            disabled: true,
            partner_availability: 'available',
            cashback_allowed: null,
            tracking_link: ACTIVE.trackingLink,
            preview_url: 'https://www.popai.pro',
            merchant_domains: ['popai.pro'],
            categories: 'Website Hosting',
            allows_deep_linking: true,
            currency: 'USD',
            partner_display_name: 'PopAi AI Sheets',
            commissions: [{ Commission: '35% - 45%' }],
            commission_store: 24.5,
          },
        },
      });
    });

    it('refreshes only the sync stamp and the managed-source markers on a re-run, never a rate or a review field', () => {
      const { update } = impactSeedUpsert(seeded(), now);
      expect(Object.keys(update.$set).sort()).toEqual([
        'affiliate_network_id',
        'partner_last_sync_error',
        'partner_last_sync_state',
        'partner_last_synced_at',
        'source',
        'sync_mode',
      ]);
    });

    it('sends no rate keys for a payout with no percent', () => {
      const { update } = impactSeedUpsert(
        seeded('Subscription Purchase: $60.00'),
        now,
      );
      expect(update.$setOnInsert).not.toHaveProperty('commissions');
      expect(update.$setOnInsert).not.toHaveProperty('commission_store');
    });
  });

  describe('committed seed export (#3112)', () => {
    const exportsDir = resolve(__dirname, '../../../../docs/ops/exports');
    const csv = readFileSync(
      resolve(exportsDir, 'impact-my-brands-2026-09-06.csv'),
      'utf8',
    );
    const committed = JSON.parse(
      readFileSync(
        resolve(exportsDir, 'impact-active-offers-seed-2026-09-06.json'),
        'utf8',
      ),
    ) as MemberRateOfferRow[];

    it('is exactly what the seed builds from the committed CSV at the default fee', () => {
      expect(committed).toEqual(seedImpactOffersFromCsv(csv).offers);
    });

    it('gives every seeded member rate a partner rate it is within', () => {
      const rows = committed.filter(
        (row) => row.commission_store !== undefined,
      );
      expect(rows.length).toBeGreaterThan(0);
      for (const row of rows) {
        expect({
          offer_id: row.offer_id,
          status: memberRateCheck(row, DEFAULT_SYSTEM_FEE_PERCENT).status,
        }).toEqual({ offer_id: row.offer_id, status: 'ok' });
      }
    });

    it('seeds no member rate on a row whose later event pays less, and pins those rows', () => {
      const laterLower = (
        parse(csv, {
          columns: true,
          skip_empty_lines: true,
          trim: true,
        }) as Record<string, string>[]
      )
        .filter((record) => record['Contract Status'] === 'Active')
        .filter((record) => {
          const percents = (
            record['Payout'].match(/\d+(?:\.\d+)?\s*%/g) ?? []
          ).map((percent) => Number.parseFloat(percent));
          return percents.length > 1 && Math.min(...percents) < percents[0];
        })
        .map((record) => Number(record['Program ID']))
        .sort((a, b) => a - b);
      expect(laterLower).toEqual([12258, 48395, 48402, 48404, 48791, 55878]);
      for (const offerId of laterLower) {
        const row = committed.find((seeded) => seeded.offer_id === offerId);
        expect(row?.commissions).toBeDefined();
        expect(row).not.toHaveProperty('commission_store');
      }
    });

    it('pins every row with a number before its first percent; only a real amount drops the member rate', () => {
      const amountFirst = (
        parse(csv, {
          columns: true,
          skip_empty_lines: true,
          trim: true,
        }) as Record<string, string>[]
      )
        .filter((record) => record['Contract Status'] === 'Active')
        .filter((record) => {
          const payout = record['Payout'];
          const firstPercent = payout.search(/\d+(?:\.\d+)?\s*%/);
          if (firstPercent < 0) return false;
          return (
            payout.slice(0, firstPercent).match(/\d+(?:\.\d+)?/g) ?? []
          ).some((amount) => Number.parseFloat(amount) > 0);
        })
        .map((record) => Number(record['Program ID']))
        .sort((a, b) => a - b);
      expect(amountFirst).toEqual([5709, 24422, 48219, 49352]);
      for (const offerId of amountFirst) {
        const row = committed.find((seeded) => seeded.offer_id === offerId);
        if (offerId === 5709) {
          // "Arbiship-1: 16%": the 1 names the event, it is not an amount, so
          // the production rule keeps this member rate.
          expect(row?.commission_store).toBe(11.2);
          continue;
        }
        expect(row?.commissions).toBeDefined();
        expect(row).not.toHaveProperty('commission_store');
      }
    });
  });
});
