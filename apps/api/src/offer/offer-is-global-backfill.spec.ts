import {
  OFFER_IS_GLOBAL_CANDIDATE_FILTER,
  offerIsWorldwide,
  parseOfferIsGlobalBackfillOptions,
  planOfferIsGlobalBackfill,
} from '../../scripts/backfill-offer-is-global';

/**
 * #2186 backfill selector. The flag is being promoted to the worldwide floor
 * while the legacy `INTERNATIONAL` / `GLOBAL` tokens still carry every market,
 * so the two properties that matter are: the selector agrees with the tokenizer
 * the writers use, and the plan never proposes touching the tokens themselves.
 */
describe('offer is_global backfill', () => {
  describe('parseOfferIsGlobalBackfillOptions', () => {
    it('defaults to a dry run', () => {
      expect(parseOfferIsGlobalBackfillOptions([])).toEqual({ apply: false });
    });

    it('writes only for an explicit --apply', () => {
      expect(parseOfferIsGlobalBackfillOptions(['--apply'])).toEqual({
        apply: true,
      });
    });

    it('resolves a contradictory invocation to the non-writing reading', () => {
      expect(
        parseOfferIsGlobalBackfillOptions(['--apply', '--dry-run']),
      ).toEqual({ apply: false });
    });
  });

  describe('candidate filter', () => {
    it('matches rows with no is_global key, not just is_global false', () => {
      // Rows predate the field, so `$ne: true` is the only shape that reaches
      // them — an equality check on `false` would skip the entire backlog.
      expect(OFFER_IS_GLOBAL_CANDIDATE_FILTER.is_global).toEqual({ $ne: true });
    });

    it('loads unstamped country strings as well as stamped tokens', () => {
      expect(OFFER_IS_GLOBAL_CANDIDATE_FILTER.$or).toEqual([
        { countries_iso: { $in: ['INTERNATIONAL', 'GLOBAL'] } },
        { countries: { $type: 'string', $ne: '' } },
      ]);
    });
  });

  describe('offerIsWorldwide', () => {
    it('selects a stamped INTERNATIONAL or GLOBAL token', () => {
      expect(offerIsWorldwide({ countries_iso: ['INTERNATIONAL'] })).toBe(true);
      expect(offerIsWorldwide({ countries_iso: ['TH', 'GLOBAL'] })).toBe(true);
    });

    it('selects an unstamped legacy countries string', () => {
      expect(offerIsWorldwide({ countries: 'International' })).toBe(true);
      expect(offerIsWorldwide({ countries: 'Thailand, Global' })).toBe(true);
    });

    it('leaves a real single-market offer alone', () => {
      expect(offerIsWorldwide({ countries_iso: ['TH'] })).toBe(false);
      expect(offerIsWorldwide({ countries: 'Thailand' })).toBe(false);
      expect(offerIsWorldwide({})).toBe(false);
    });
  });

  describe('planOfferIsGlobalBackfill', () => {
    it('collects each worldwide offer and its distinct brand', () => {
      const plan = planOfferIsGlobalBackfill([
        { _id: 'a', brand_id: 'brand-1', countries_iso: ['INTERNATIONAL'] },
        { _id: 'b', brand_id: 'brand-1', countries: 'Global' },
        { _id: 'c', brand_id: 'brand-2', countries_iso: ['TH'] },
      ]);
      expect(plan.offerIds).toEqual(['a', 'b']);
      expect(plan.brandIds).toEqual(['brand-1']);
      expect(plan.skipped).toBe(1);
    });

    it('never proposes a countries or countries_iso rewrite', () => {
      // The invariant the whole expand→backfill sequence rests on: while the
      // tokens survive, either arm of the eligibility `$or` can carry a market
      // on its own, so a half-finished run cannot empty a catalogue.
      const plan = planOfferIsGlobalBackfill([
        { _id: 'a', brand_id: 'brand-1', countries_iso: ['INTERNATIONAL'] },
      ]);
      expect(Object.keys(plan).sort()).toEqual([
        'brandIds',
        'offerIds',
        'skipped',
      ]);
    });
  });
});
