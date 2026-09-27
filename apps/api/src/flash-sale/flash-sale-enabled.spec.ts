import {
  FLASH_SALE_ENABLED_ENV,
  isFlashSaleEnabled,
} from './flash-sale-enabled';

describe('isFlashSaleEnabled', () => {
  it('names the documented kill switch', () => {
    expect(FLASH_SALE_ENABLED_ENV).toBe('FLASH_SALE_ENABLED');
  });

  it('is off when the variable is unset', () => {
    expect(isFlashSaleEnabled({})).toBe(false);
  });

  it.each(['0', '', 'true', 'TRUE', 'yes', 'on', ' 1', '1 ', '01', '2'])(
    'is off for %j (only the exact string "1" turns it on)',
    (value) => {
      expect(isFlashSaleEnabled({ FLASH_SALE_ENABLED: value })).toBe(false);
    },
  );

  it('is on only for the exact string "1"', () => {
    expect(isFlashSaleEnabled({ FLASH_SALE_ENABLED: '1' })).toBe(true);
  });

  it('reads process.env per call, so flipping the env needs no restart', () => {
    const previous = process.env.FLASH_SALE_ENABLED;
    try {
      delete process.env.FLASH_SALE_ENABLED;
      expect(isFlashSaleEnabled()).toBe(false);
      process.env.FLASH_SALE_ENABLED = '1';
      expect(isFlashSaleEnabled()).toBe(true);
    } finally {
      if (previous === undefined) delete process.env.FLASH_SALE_ENABLED;
      else process.env.FLASH_SALE_ENABLED = previous;
    }
  });
});
