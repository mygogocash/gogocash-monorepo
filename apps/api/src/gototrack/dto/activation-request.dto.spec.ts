import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';

import {
  ActivationRequestDto,
  activationSources,
} from './activation-request.dto';

/**
 * Issue #971 — the pre-fix DTO accepted `golink`, `shop_detail`, and `line`
 * as activation sources. The service then bypassed the settings/consent
 * gate for anything outside the "gototrack*" set, so any authenticated
 * caller could mint against the paid Involve provider by picking one of
 * those bypass values. Only the three gototrack sources remain.
 */
describe('ActivationRequestDto activationSources — #971 source bypass fix', () => {
  it('activationSources > does not include the bypass sources golink/shop_detail/line', () => {
    expect(activationSources).not.toContain('golink');
    expect(activationSources).not.toContain('shop_detail');
    expect(activationSources).not.toContain('line');
  });

  it('activationSources > still includes the three real gototrack sources', () => {
    expect(activationSources).toEqual(
      expect.arrayContaining([
        'gototrack',
        'gototrack_background_prompt',
        'gototrack_agent',
      ]),
    );
  });

  it('given source: golink > class-validator rejects the payload', () => {
    const dto = plainToInstance(ActivationRequestDto, {
      merchantId: 'merchant-shopee',
      source: 'golink',
    });
    const errors = validateSync(dto);
    expect(errors.length).toBeGreaterThan(0);
    expect(
      errors.some((e) => e.property === 'source' && e.constraints?.isIn),
    ).toBe(true);
  });

  it('given source: shop_detail > class-validator rejects the payload', () => {
    const dto = plainToInstance(ActivationRequestDto, {
      merchantId: 'merchant-shopee',
      source: 'shop_detail',
    });
    const errors = validateSync(dto);
    expect(
      errors.some((e) => e.property === 'source' && e.constraints?.isIn),
    ).toBe(true);
  });

  it('given source: line > class-validator rejects the payload', () => {
    const dto = plainToInstance(ActivationRequestDto, {
      merchantId: 'merchant-shopee',
      source: 'line',
    });
    const errors = validateSync(dto);
    expect(
      errors.some((e) => e.property === 'source' && e.constraints?.isIn),
    ).toBe(true);
  });

  it('given source: gototrack > class-validator accepts the payload', () => {
    const dto = plainToInstance(ActivationRequestDto, {
      merchantId: 'merchant-shopee',
      source: 'gototrack',
    });
    const errors = validateSync(dto);
    expect(errors.some((e) => e.property === 'source')).toBe(false);
  });
});
