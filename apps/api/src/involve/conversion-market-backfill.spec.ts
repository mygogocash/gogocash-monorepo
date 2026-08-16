import {
  conversionMarketBackfillFilter,
  parseConversionMarketBackfillOptions,
} from '../../scripts/backfill-conversion-market';
import { conversionRowMarket } from './conversion-row-market';

/**
 * #1890 — the historical half of the market denormalisation. Ingest now stamps
 * `conversions.market` going forward; every row written before that still has
 * no market, so `?market=VN` would show a Vietnamese member's brand-new
 * conversion and none of their history.
 *
 * The two things worth pinning here are the ones whose failure is silent: the
 * selection filter (too wide and it rewrites rows that were already filed) and
 * the decision function (disagree with ingest and the same account's rows split
 * across two buckets).
 */
describe('conversions.market backfill', () => {
  describe('option parsing', () => {
    it('given no flags > then it is a dry run', () => {
      // This writes to money rows, so the default must be the mode that
      // cannot: an operator who forgets the flag gets counts, not writes.
      expect(parseConversionMarketBackfillOptions([]).apply).toBe(false);
    });

    it('given --apply > then it applies', () => {
      expect(parseConversionMarketBackfillOptions(['--apply']).apply).toBe(
        true,
      );
    });

    it('given --dry-run and --apply together > then dry run wins', () => {
      // An operator passing both is contradicting themselves; ambiguity must
      // not resolve to the writing reading.
      expect(
        parseConversionMarketBackfillOptions(['--apply', '--dry-run']).apply,
      ).toBe(false);
    });
  });

  describe('selection filter', () => {
    it('selects attributed rows that carry no market', () => {
      // `market: null` is Mongo's "missing OR null", which is what makes a
      // re-run after a partial failure resume rather than redo: a row filed by
      // an earlier pass no longer matches. `$exists: false` would leave an
      // explicit null behind forever.
      expect(conversionMarketBackfillFilter()).toEqual({
        market: null,
        user_id: { $ne: null },
      });
    });

    it('never selects an unattributed row', () => {
      // A row with no `user_id` has no owner to copy a market from. Including
      // it would only produce rows the script reports as skipped on every
      // future run — and tempt a later edit into defaulting them to TH.
      expect(conversionMarketBackfillFilter().user_id).toEqual({ $ne: null });
    });
  });

  describe('decision function (shared with ingest)', () => {
    it('files the account market, canonicalised', () => {
      expect(conversionRowMarket('VN')).toBe('VN');
      expect(conversionRowMarket('vn')).toBe('VN');
      expect(conversionRowMarket(' Vietnam ')).toBe('VN');
      expect(conversionRowMarket('TH')).toBe('TH');
    });

    it('leaves a market-less account UNFILED rather than asserting TH', () => {
      // The read side already folds a missing market into the TH view. Writing
      // TH here would turn that display default into a claim about a legacy
      // money row — the same reason the schema field has no Mongoose default.
      expect(conversionRowMarket(undefined)).toBeUndefined();
      expect(conversionRowMarket(null)).toBeUndefined();
      expect(conversionRowMarket('')).toBeUndefined();
      expect(conversionRowMarket('   ')).toBeUndefined();
      expect(conversionRowMarket(42)).toBeUndefined();
    });

    it('folds an unlaunched region to the home market, as registration does', () => {
      // `toMarket` is the write-side canonicaliser: an account can only ever
      // hold a supported market, so an 'SG' value is corrupt data, and the
      // account itself is already being served the TH experience.
      expect(conversionRowMarket('SG')).toBe('TH');
    });
  });
});
