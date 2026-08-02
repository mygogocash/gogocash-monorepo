import {
  MANUAL_WITHDRAW_CURRENCIES,
  normalizeManualWithdrawCurrency,
} from '../../../../packages/contracts/src/index';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';

import { CreateManualWithdrawRequestDto } from './dto/create-withdraw.dto';

const ADDRESS = `0x${'a'.repeat(40)}`;

describe('manual-withdraw shared contract parity', () => {
  it.each(MANUAL_WITHDRAW_CURRENCIES)(
    'accepts the shared %s wire currency in the API DTO',
    async (currency) => {
      const dto = plainToInstance(CreateManualWithdrawRequestDto, {
        address: ADDRESS,
        amount: 50,
        currency,
      });

      await expect(validate(dto)).resolves.toHaveLength(0);
    },
  );

  it('normalizes persisted CUSD back to the canonical cUSD display value', () => {
    expect(normalizeManualWithdrawCurrency('CUSD')).toBe('cUSD');
    expect(normalizeManualWithdrawCurrency('USDT')).toBe('USDT');
    expect(normalizeManualWithdrawCurrency('THB')).toBeNull();
  });
});
