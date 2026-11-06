import { BadRequestException } from '@nestjs/common';

import {
  capCurrencySaveDecision,
  capCurrencySavePatch,
} from './program-cap-currency-save';

/**
 * #5438 slice 2 (review round 2, N1 and N2): the caps currency rule the
 * program save and the brand integration PATCH share.
 */
const moved = {
  _id: 'p1',
  currency: 'USD',
  cap_currency: 'THB',
  max_cap: 500,
  upsize_max_cap: 300,
};
const REFUSAL =
  'This program is now in USD, but its caps were typed in THB. Clear both caps and save, then type them again in USD.';

describe('capCurrencySaveDecision', () => {
  it('refuses a new cap only while the guard is 1', () => {
    expect(capCurrencySaveDecision(moved, { max_cap: 15 }, 'on')).toEqual({
      refuse: REFUSAL,
    });
    for (const mode of ['off', 'dry-run'] as const) {
      expect(capCurrencySaveDecision(moved, { max_cap: 15 }, mode)).toEqual({
        refuse: null,
        patch: { cap_currency: null },
      });
    }
  });

  it.each(['off', 'dry-run', 'on'] as const)(
    '%s: a save that leaves no cap clears the record, whatever it holds',
    (mode) => {
      for (const stored of [moved, { ...moved, currency: 'THB' }]) {
        expect(
          capCurrencySaveDecision(
            stored,
            { max_cap: 0, upsize_max_cap: null },
            mode,
          ),
        ).toEqual({ refuse: null, patch: { cap_currency: null } });
      }
    },
  );

  it.each(['off', 'dry-run', 'on'] as const)(
    '%s: no record, a record equal to the currency, no cap sent or the stored caps sent back: nothing changes',
    (mode) => {
      const none = { refuse: null, patch: {} };
      expect(
        capCurrencySaveDecision(
          { ...moved, cap_currency: undefined },
          { max_cap: 15 },
          mode,
        ),
      ).toEqual(none);
      expect(
        capCurrencySaveDecision(
          { ...moved, cap_currency: 'USD' },
          { max_cap: 15 },
          mode,
        ),
      ).toEqual(none);
      expect(capCurrencySaveDecision(moved, {}, mode)).toEqual(none);
      expect(
        capCurrencySaveDecision(
          moved,
          { max_cap: 500, upsize_max_cap: 300 },
          mode,
        ),
      ).toEqual(none);
      expect(capCurrencySaveDecision(null, { max_cap: 15 }, mode)).toEqual(
        none,
      );
    },
  );

  it('ignores a recorded value that is not THB or USD', () => {
    expect(
      capCurrencySaveDecision(
        { ...moved, cap_currency: 'VND' },
        { max_cap: 15 },
        'on',
      ),
    ).toEqual({ refuse: null, patch: {} });
  });
});

describe('capCurrencySavePatch', () => {
  it('throws the 400 for a refusal and returns the patch otherwise', () => {
    expect(() => capCurrencySavePatch(moved, { max_cap: 15 }, 'on')).toThrow(
      BadRequestException,
    );
    expect(capCurrencySavePatch(moved, { max_cap: 15 }, 'off')).toEqual({
      cap_currency: null,
    });
  });
});
