import {
  brandIdOf,
  diffOfferProgrammeFields,
  offerProgrammeActivityMetadata,
  partnerSyncCommercialSummary,
  partnerSyncHideSummary,
  programmeDisplayName,
  summarizeOfferProgrammeChanges,
} from './offer-programme-activity';

describe('offer-programme-activity (#3982)', () => {
  it('diffOfferProgrammeFields > returns only changed audited keys', () => {
    expect(
      diffOfferProgrammeFields(
        { max_cap: 400, commission_store: 10, disabled: false },
        { max_cap: 500, commission_store: 10, disabled: false },
      ),
    ).toEqual([{ field: 'max_cap', from: 400, to: 500 }]);
  });

  // #4969: a program that never saved a GoGoCash fee mode is Auto.
  it('diffOfferProgrammeFields > a fee mode never saved reads as auto', () => {
    expect(diffOfferProgrammeFields({}, { fee_mode: 'auto' })).toEqual([]);
    expect(diffOfferProgrammeFields({}, { fee_mode: 'manual' })).toEqual([
      { field: 'fee_mode', from: 'auto', to: 'manual' },
    ]);
    expect(
      diffOfferProgrammeFields({ fee_mode: 'manual' }, { fee_mode: 'auto' }),
    ).toEqual([{ field: 'fee_mode', from: 'manual', to: 'auto' }]);
  });

  it('summarizeOfferProgrammeChanges > names the GoGoCash fee mode', () => {
    expect(
      summarizeOfferProgrammeChanges({
        program: 'Shopee TH - CPS',
        changes: [{ field: 'fee_mode', from: 'auto', to: 'manual' }],
      }),
    ).toBe('Changed GoGoCash fee on Shopee TH - CPS: auto → manual');
  });

  it('diffOfferProgrammeFields > empty when nothing audited changed', () => {
    expect(
      diffOfferProgrammeFields(
        { max_cap: 400, logo: 'a.png' },
        { max_cap: 400, logo: 'b.png' },
      ),
    ).toEqual([]);
  });

  it('summarizeOfferProgrammeChanges > max cap with currency', () => {
    expect(
      summarizeOfferProgrammeChanges({
        program: 'Shopee TH - CPS',
        currency: 'THB',
        changes: [{ field: 'max_cap', from: 400, to: 500 }],
      }),
    ).toBe('Changed max cap on Shopee TH - CPS: 400.00 → 500.00 THB');
  });

  it('partnerSyncHideSummary > Involve Asia wording', () => {
    expect(
      partnerSyncHideSummary({
        actorLabel: 'Involve Asia',
        program: 'Shopee TH NEW',
      }),
    ).toBe('Involve Asia hid Shopee TH NEW · Partner sync');
  });

  it('partnerSyncCommercialSummary > rate rewrite', () => {
    expect(
      partnerSyncCommercialSummary({
        actorLabel: 'Involve catalogue sync',
        program: 'Shopee TH - CPS',
        currency: 'THB',
        changes: [{ field: 'max_cap', from: 400, to: 500 }],
      }),
    ).toBe(
      'Involve catalogue sync changed max cap on Shopee TH - CPS: 400.00 → 500.00 THB · Partner sync',
    );
  });

  it('offerProgrammeActivityMetadata > stamps brand_id and subject_ids', () => {
    expect(
      offerProgrammeActivityMetadata({
        brandId: 'brand-1',
        changes: [{ field: 'max_cap', from: 1, to: 2 }],
      }),
    ).toEqual({
      changes: [{ field: 'max_cap', from: 1, to: 2 }],
      brand_id: 'brand-1',
      subject_ids: ['brand-1'],
    });
  });

  it('programmeDisplayName / brandIdOf > prefer display name', () => {
    expect(
      programmeDisplayName({
        offer_name: 'raw',
        offer_name_display: 'Shopee TH - CPS',
        _id: 'x',
      }),
    ).toBe('Shopee TH - CPS');
    expect(brandIdOf({ brand_id: { toString: () => 'abc' } })).toBe('abc');
    expect(brandIdOf({})).toBeNull();
  });
});
