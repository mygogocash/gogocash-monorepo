import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import {
  brandTermsVersionRecord,
  feeStructureTermsChange,
  loadTermsReplacedAfter,
  offerTermsChange,
  offerTermsVersionRecord,
  resolveBrandTermsHistoryFrom,
} from './brand-terms-versions';

/*
 * #3106: the dated history of the brand terms. The helpers are pure;
 * `loadTermsReplacedAfter` takes a reader, so these run without Mongo.
 */

const PURCHASED = new Date('2026-10-20T10:00:00.000Z');
const SAVED_AT = new Date('2026-10-21T04:00:00.000Z');

describe('brand terms versions (#3106)', () => {
  it('feeStructureTermsChange: a fee % change is a version, with the values before and after', () => {
    expect(
      feeStructureTermsChange(
        { system: 30, max_cap: 1000, global_withdraw_fee: 20 },
        { system: 25 },
      ),
    ).toEqual({
      before: { fee_percent: 30, global_max_cap: 1000 },
      after: { fee_percent: 25, global_max_cap: 1000 },
    });
  });

  it('feeStructureTermsChange: a global Max cap change is a version', () => {
    expect(
      feeStructureTermsChange({ system: 30, max_cap: 1000 }, { max_cap: 500 }),
    ).toEqual({
      before: { fee_percent: 30, global_max_cap: 1000 },
      after: { fee_percent: 30, global_max_cap: 500 },
    });
  });

  it('feeStructureTermsChange: a withdrawal-fee-only save or a re-sent value is not a version', () => {
    expect(
      feeStructureTermsChange({ system: 30 }, { global_withdraw_fee: 25 }),
    ).toBeNull();
    expect(feeStructureTermsChange({ system: 30 }, { system: 30 })).toBeNull();
  });

  it('feeStructureTermsChange: the first save of a new Fee Structure records nulls before', () => {
    expect(feeStructureTermsChange(null, { system: 30 })).toEqual({
      before: { fee_percent: null, global_max_cap: null },
      after: { fee_percent: 30, global_max_cap: null },
    });
  });

  it('offerTermsChange: switching the Max cap on is a version', () => {
    expect(
      offerTermsChange(
        { max_cap: 0, commission_store: 2.94 },
        { max_cap: 10, commission_store: 2.94 },
      ),
    ).toEqual({
      before: { max_cap: 0, member_rate: 2.94, cap_currency: null },
      after: { max_cap: 10, member_rate: 2.94, cap_currency: null },
    });
  });

  it('offerTermsChange: each side records the currency its Max cap was typed in (#5438 slice 2)', () => {
    expect(
      offerTermsChange(
        { max_cap: 500, commission_store: 3, currency: 'THB' },
        {
          max_cap: 15,
          commission_store: 3,
          currency: 'VND',
          cap_currency: 'USD',
        },
      ),
    ).toEqual({
      before: { max_cap: 500, member_rate: 3, cap_currency: 'THB' },
      after: { max_cap: 15, member_rate: 3, cap_currency: 'USD' },
    });
    // A recorded caps currency counts even when the read left out the
    // program's currency.
    expect(
      offerTermsChange(
        { max_cap: 500, commission_store: 3, cap_currency: 'THB' },
        { max_cap: 0, commission_store: 3 },
      )?.before.cap_currency,
    ).toBe('THB');
    // The caps' recorded currency wins over the program's.
    expect(
      offerTermsChange(
        {
          max_cap: 500,
          commission_store: 3,
          currency: 'USD',
          cap_currency: 'THB',
        },
        {
          max_cap: 0,
          commission_store: 3,
          currency: 'USD',
          cap_currency: null,
        },
      )?.before.cap_currency,
    ).toBe('THB');
  });

  it('offerTermsChange: the same cap typed again in another currency is a version; an unknown currency is not a change (#5438 slice 2)', () => {
    expect(
      offerTermsChange(
        { max_cap: 500, commission_store: 3, currency: 'THB' },
        { max_cap: 500, commission_store: 3, currency: 'USD' },
      ),
    ).toEqual({
      before: { max_cap: 500, member_rate: 3, cap_currency: 'THB' },
      after: { max_cap: 500, member_rate: 3, cap_currency: 'USD' },
    });
    expect(
      offerTermsChange(
        { max_cap: 500, commission_store: 3 },
        { max_cap: 500, commission_store: 3, currency: 'USD' },
      ),
    ).toBeNull();
  });

  it('offerTermsChange: a member rate change alone is a version', () => {
    const change = offerTermsChange(
      { max_cap: 50, commission_store: 2.94 },
      { max_cap: 50, commission_store: 5 },
    );
    expect(change).not.toBeNull();
    expect(change?.after.member_rate).toBe(5);
  });

  it('offerTermsChange: an unchanged save or a missing document is not a version', () => {
    const same = { max_cap: 50, commission_store: 2.94 };
    expect(offerTermsChange(same, { ...same })).toBeNull();
    expect(offerTermsChange(null, same)).toBeNull();
    expect(offerTermsChange(same, null)).toBeNull();
  });

  it('brandTermsVersionRecord: names who saved, or null when the save had no identity', () => {
    const change = {
      before: { max_cap: 0, member_rate: 2.94 },
      after: { max_cap: 10, member_rate: 2.94 },
    };
    expect(
      brandTermsVersionRecord({
        scope: 'offer',
        change,
        effectiveFrom: SAVED_AT,
        actor: { id: 'admin-7', label: 'ploy.k', role: 'superadmin' },
        offer: { ref: 'o-1', source: 'involve', offerId: 42 },
      }),
    ).toEqual({
      scope: 'offer',
      effective_from: SAVED_AT,
      before: change.before,
      after: change.after,
      actor_id: 'admin-7',
      actor_label: 'ploy.k',
      actor_role: 'superadmin',
      offer_ref: 'o-1',
      offer_source: 'involve',
      offer_id: 42,
    });

    const anonymous = brandTermsVersionRecord({
      scope: 'offer',
      change,
      effectiveFrom: SAVED_AT,
      offer: { ref: 'o-1', source: 'involve', offerId: 42 },
    });
    expect(anonymous).toMatchObject({
      actor_id: null,
      actor_label: null,
      actor_role: null,
    });

    const feeRecord = brandTermsVersionRecord({
      scope: 'fee_structure',
      change: {
        before: { fee_percent: 30, global_max_cap: null },
        after: { fee_percent: 25, global_max_cap: null },
      },
      effectiveFrom: SAVED_AT,
      feeRateId: 'fee-1',
    });
    expect(feeRecord).toMatchObject({
      scope: 'fee_structure',
      fee_rate_id: 'fee-1',
    });
    expect(Object.keys(feeRecord).some((key) => key.startsWith('offer_'))).toBe(
      false,
    );
  });

  it('resolveBrandTermsHistoryFrom: only an ISO instant with time and zone turns it on', () => {
    for (const raw of [
      undefined,
      '',
      '  ',
      '2026-11-03',
      'soon',
      '2026-13-45T00:00:00Z',
    ]) {
      expect(
        resolveBrandTermsHistoryFrom({ BRAND_TERMS_HISTORY_FROM: raw }),
      ).toBeNull();
    }
    expect(resolveBrandTermsHistoryFrom({})).toBeNull();
    expect(
      resolveBrandTermsHistoryFrom({
        BRAND_TERMS_HISTORY_FROM: '2026-11-03T00:00:00+07:00',
      }),
    ).toEqual(new Date('2026-11-02T17:00:00.000Z'));
    expect(
      resolveBrandTermsHistoryFrom({
        BRAND_TERMS_HISTORY_FROM: ' 2026-11-03T00:00:00Z ',
      }),
    ).toEqual(new Date('2026-11-03T00:00:00.000Z'));
  });

  it('loadTermsReplacedAfter: no later save in a scope reads as null', async () => {
    const reader = { findOne: jest.fn(() => ({ lean: async () => null })) };
    await expect(
      loadTermsReplacedAfter(reader, {
        purchasedAt: PURCHASED,
        offer: { source: 'involve', offerId: 42 },
      }),
    ).resolves.toEqual({ feeStructure: null, offer: null });

    const noOffer = { findOne: jest.fn(() => ({ lean: async () => null })) };
    await loadTermsReplacedAfter(noOffer, {
      purchasedAt: PURCHASED,
      offer: null,
    });
    expect(noOffer.findOne).toHaveBeenCalledTimes(1);
  });

  it('loadTermsReplacedAfter: unreadable before values read as null, never 0', async () => {
    const reader = {
      findOne: jest.fn((filter: Record<string, unknown>) => ({
        lean: async () =>
          filter.scope === 'offer'
            ? { before: { max_cap: '10', member_rate: null } }
            : null,
      })),
    };
    const result = await loadTermsReplacedAfter(reader, {
      purchasedAt: PURCHASED,
      offer: { source: 'involve', offerId: 42 },
    });
    expect(result.offer).toEqual({
      max_cap: null,
      member_rate: null,
      cap_currency: null,
    });

    // A stored NaN or Infinity is not a term: it reads as null.
    const nonFinite = {
      findOne: jest.fn((filter: Record<string, unknown>) => ({
        lean: async () =>
          filter.scope === 'offer'
            ? {
                before: {
                  max_cap: Number.NaN,
                  member_rate: Number.POSITIVE_INFINITY,
                },
              }
            : null,
      })),
    };
    const nonFiniteResult = await loadTermsReplacedAfter(nonFinite, {
      purchasedAt: PURCHASED,
      offer: { source: 'involve', offerId: 42 },
    });
    expect(nonFiniteResult.offer).toEqual({
      max_cap: null,
      member_rate: null,
      cap_currency: null,
    });
  });

  it('offerTermsVersionRecord: an offer with no stored source is keyed to Involve, and an unchanged save is not a version', () => {
    expect(
      offerTermsVersionRecord({
        before: {
          _id: 'o-1',
          offer_id: 42,
          max_cap: 0,
          commission_store: 2.94,
        },
        after: { max_cap: 10, commission_store: 2.94 },
        effectiveFrom: SAVED_AT,
      }),
    ).toMatchObject({
      scope: 'offer',
      offer_ref: 'o-1',
      offer_source: 'involve',
      offer_id: 42,
    });
    expect(
      offerTermsVersionRecord({
        before: {
          _id: 'o-1',
          offer_id: 42,
          max_cap: 10,
          commission_store: 2.94,
        },
        after: { max_cap: 10, commission_store: 2.94 },
        effectiveFrom: SAVED_AT,
      }),
    ).toBeNull();
  });

  it('offerTermsVersionRecord: an offer whose offer id is not a number is recorded with a null offer_id, never the id as given (#4515 Y4)', () => {
    const change = (offer_id: unknown) =>
      offerTermsVersionRecord({
        before: {
          _id: 'o-1',
          source: 'involve',
          offer_id,
          max_cap: 0,
          commission_store: 2.94,
        },
        after: { max_cap: 10, commission_store: 2.94 },
        effectiveFrom: SAVED_AT,
      });
    expect(change('42')).toMatchObject({ scope: 'offer', offer_id: null });
    expect(change(undefined)).toMatchObject({ scope: 'offer', offer_id: null });
  });

  it('the API registers the history where it is written and read', () => {
    const read = (...parts: string[]) =>
      readFileSync(join(__dirname, '..', ...parts), 'utf8');
    const registration =
      '{ name: BrandTermsVersion.name, schema: BrandTermsVersionSchema }';
    expect(read('admin', 'admin.module.ts')).toContain(registration);
    expect(read('involve', 'involve.module.ts')).toContain(registration);
    expect(read('brand', 'brand.module.ts')).toContain(registration);
    expect(read('brand', 'brand-ops.mongo.adapter.ts')).toContain(
      '@InjectModel(BrandTermsVersion.name)',
    );
    expect(read('brand', 'brand.service.ts')).toContain(
      'this.ops().createBrandTermsVersion(record)',
    );
    // #6466 Part 9: the ingest's purchase-terms stamp runs in its adapter,
    // which injects the history model itself and hands it to the stamp.
    expect(read('involve', 'conversion-ingest.mongo.adapter.ts')).toContain(
      'termsVersionModel: (this.brandTermsVersionModel ?? null)',
    );
    expect(read('involve', 'conversion-ingest.mongo.adapter.ts')).toContain(
      '@InjectModel(BrandTermsVersion.name)',
    );
    // The ingest logs a failed read on its own logger.
    expect(read('involve', 'conversion-ingest.service.ts')).toContain(
      '(message: string) => this.logger.warn(message)',
    );
    // The stamp reads BRAND_TERMS_HISTORY_FROM from the environment at each
    // stamp: neither the ingest nor its adapter may pass it, or the switch
    // would silently do nothing.
    for (const file of [
      'conversion-ingest.service.ts',
      'conversion-ingest.mongo.adapter.ts',
    ]) {
      expect(read('involve', file)).not.toMatch(/historyFrom\s*:/);
    }
  });
});
