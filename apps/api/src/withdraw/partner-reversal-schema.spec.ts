import { WalletAdjustmentSchema } from 'src/admin/wallets/schemas/wallet-adjustment.schema';

import { ConversionSchema } from './schemas/conversion.schema';

/*
 * #3107 D3-B: a strict schema drops an undeclared field on write, so the take-back
 * marker and the partner reversal record must be declared where they are stored.
 */
describe('partner reversal schema fields (#3107 D3-B)', () => {
  it('the conversion schema keeps the take-back marker fields', () => {
    expect(ConversionSchema.path('partner_reversal_open_at')).toBeDefined();
    expect(ConversionSchema.path('partner_reversal_count')).toBeDefined();
  });

  it('the wallet adjustment schema keeps the partner reversal record', () => {
    const declared = [
      'partner_reversal.kind',
      'partner_reversal.conversion_object_id',
      'partner_reversal.episode',
      'partner_reversal.reason_type',
    ].map((path) => [path, WalletAdjustmentSchema.path(path) !== undefined]);
    expect(declared).toEqual([
      ['partner_reversal.kind', true],
      ['partner_reversal.conversion_object_id', true],
      ['partner_reversal.episode', true],
      ['partner_reversal.reason_type', true],
    ]);
  });
});
