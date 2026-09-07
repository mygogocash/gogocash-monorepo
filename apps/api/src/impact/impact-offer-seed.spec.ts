import {
  buildImpactOfferSeed,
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
    it('defaults to dry-run (no apply)', () => {
      expect(parseImpactIngestCliOptions([])).toEqual({
        apply: false,
        confirm: false,
        writeSeed: false,
      });
    });

    it('refuses apply when --dry-run is also present', () => {
      expect(
        parseImpactIngestCliOptions(['--apply', '--confirm', '--dry-run']),
      ).toMatchObject({ apply: false, confirm: true });
    });

    it('apply is true only with --apply and without --dry-run', () => {
      expect(parseImpactIngestCliOptions(['--apply', '--confirm'])).toEqual({
        apply: true,
        confirm: true,
        writeSeed: false,
      });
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
      expect(result.offer.commission_store).toBe(35);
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
      });
      expect(parseImpactPayoutRate('$12 CPA')).toEqual({
        minRate: 0,
        maxRate: 0,
        rateLabel: '$12 CPA',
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
});
