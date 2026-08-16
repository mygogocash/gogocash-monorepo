import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';

import { CreateWithdrawDto } from './create-withdraw.dto';
import { CreateWithdrawMethod } from './update-withdraw.dto';
import {
  describePayoutValidationMode,
  isPayoutValidationEnforced,
} from './payout.validators';

async function errorsFor(
  cls: new () => object,
  payload: Record<string, unknown>,
): Promise<string[]> {
  const instance = plainToInstance(cls, payload);
  const errors = await validate(instance as object);
  return errors.map((error) => error.property);
}

async function withMode<T>(
  mode: string | undefined,
  run: () => Promise<T>,
): Promise<T> {
  const prior = process.env.WITHDRAW_PAYOUT_VALIDATION;
  if (mode === undefined) delete process.env.WITHDRAW_PAYOUT_VALIDATION;
  else process.env.WITHDRAW_PAYOUT_VALIDATION = mode;
  try {
    return await run();
  } finally {
    if (prior === undefined) delete process.env.WITHDRAW_PAYOUT_VALIDATION;
    else process.env.WITHDRAW_PAYOUT_VALIDATION = prior;
  }
}

const VALID_METHOD = {
  account_no: '1234567890',
  account_name: 'Somchai Jaidee',
  bank_name: 'Kasikorn Bank',
  bank_code: '004',
  is_default: false,
};

describe('payout identifier validation gate', () => {
  describe('isPayoutValidationEnforced', () => {
    // Opt-IN, inverted from the CRON_ENABLED-style kill switches: the worse
    // failure here is silently REJECTING a real withdrawal, so anything other
    // than the literal 'enforce' stays in shadow.
    it.each([
      ['enforce', true],
      ['ENFORCE', true],
      [' enforce ', true],
      ['true', false],
      ['1', false],
      ['', false],
      [undefined, false],
    ])('given %s > then enforced=%s', (raw, expected) => {
      expect(isPayoutValidationEnforced(raw as string | undefined)).toBe(
        expected,
      );
    });
  });

  describe('describePayoutValidationMode', () => {
    it.each([
      [{}, 'payout-validation mode=shadow config=unset'],
      [
        { WITHDRAW_PAYOUT_VALIDATION: 'enforce' },
        'payout-validation mode=enforce config=known',
      ],
      [
        { WITHDRAW_PAYOUT_VALIDATION: ' ENFORCE ' },
        'payout-validation mode=enforce config=known',
      ],
      [
        { WITHDRAW_PAYOUT_VALIDATION: 'shadow' },
        'payout-validation mode=shadow config=known',
      ],
      // A reference variable that fails to resolve yields empty, not absent.
      [
        { WITHDRAW_PAYOUT_VALIDATION: '' },
        'payout-validation mode=shadow config=empty',
      ],
      // The case this line exists for: a typo reads as shadow, and without
      // config=unrecognized nothing tells the operator they did not enforce.
      [
        { WITHDRAW_PAYOUT_VALIDATION: 'enfroce' },
        'payout-validation mode=shadow config=unrecognized',
      ],
      [
        { WITHDRAW_PAYOUT_VALIDATION: 'true' },
        'payout-validation mode=shadow config=unrecognized',
      ],
    ])('given %j > then logs %s', (env, expected) => {
      expect(describePayoutValidationMode(env as NodeJS.ProcessEnv)).toBe(
        expected,
      );
    });

    // Default parameters fire on undefined, so a bare `raw` pass-through would
    // re-read ambient process.env and report a mode the caller never set.
    it('given an injected env without the key > then ambient process.env does not leak in', async () => {
      await withMode('enforce', async () => {
        expect(describePayoutValidationMode({})).toBe(
          'payout-validation mode=shadow config=unset',
        );
      });
    });
  });

  describe('CreateWithdrawMethod (POST/PATCH /withdraw/methods)', () => {
    it('accepts a valid bank destination in both modes', async () => {
      await withMode(undefined, async () => {
        expect(await errorsFor(CreateWithdrawMethod, VALID_METHOD)).toEqual([]);
      });
      await withMode('enforce', async () => {
        expect(await errorsFor(CreateWithdrawMethod, VALID_METHOD)).toEqual([]);
      });
    });

    it('accepts a valid PromptPay destination (bank_name is the discriminator)', async () => {
      await withMode('enforce', async () => {
        expect(
          await errorsFor(CreateWithdrawMethod, {
            ...VALID_METHOD,
            account_no: '0812345678',
            bank_name: 'PromptPay (Phone)',
            bank_code: 'PP',
          }),
        ).toEqual([]);
      });
    });

    // The gap this work closes: bank_name/account_name/bank_code had no length
    // bound at all and the service writes them straight to Mongo.
    it('given an unbounded bank_name > then shadow passes but enforce rejects', async () => {
      const payload = { ...VALID_METHOD, bank_name: 'X'.repeat(5000) };

      await withMode(undefined, async () => {
        expect(await errorsFor(CreateWithdrawMethod, payload)).toEqual([]);
      });
      await withMode('enforce', async () => {
        expect(await errorsFor(CreateWithdrawMethod, payload)).toEqual([
          'bank_name',
        ]);
      });
    });

    it('given a 25-digit PromptPay id > then enforce rejects it (the old client rule allowed it)', async () => {
      await withMode('enforce', async () => {
        expect(
          await errorsFor(CreateWithdrawMethod, {
            ...VALID_METHOD,
            account_no: '1'.repeat(25),
            bank_name: 'PromptPay (Phone)',
          }),
        ).toEqual(['account_no']);
      });
    });

    it('given a newline-injected account_name > then enforce rejects', async () => {
      await withMode('enforce', async () => {
        expect(
          await errorsFor(CreateWithdrawMethod, {
            ...VALID_METHOD,
            account_name: `Somchai${String.fromCharCode(10)}injected`,
          }),
        ).toEqual(['account_name']);
      });
    });

    it('still accepts the real production bank codes — never an allowlist', async () => {
      await withMode('enforce', async () => {
        for (const bank_code of ['000', '002', '004', 'PP']) {
          expect(
            await errorsFor(CreateWithdrawMethod, {
              ...VALID_METHOD,
              bank_code,
            }),
          ).toEqual([]);
        }
      });
    });
  });

  describe('CreateWithdrawDto (POST /withdraw, /withdraw/bank-transfer)', () => {
    it('accepts a payload that omits every bank field (crypto/on-chain rail)', async () => {
      await withMode('enforce', async () => {
        expect(
          await errorsFor(CreateWithdrawDto, {
            address: `0x${'a'.repeat(40)}`,
            currency: 'USDT',
          }),
        ).toEqual([]);
      });
    });

    it('accepts a valid bank-transfer payload', async () => {
      await withMode('enforce', async () => {
        expect(
          await errorsFor(CreateWithdrawDto, {
            account_name: 'Somchai Jaidee',
            bank_name: 'Kasikorn Bank',
            account_number: '1234567890',
          }),
        ).toEqual([]);
      });
    });

    it('given a too-short bank account number > then shadow passes but enforce rejects', async () => {
      const payload = {
        account_name: 'Somchai Jaidee',
        bank_name: 'Kasikorn Bank',
        account_number: '12',
      };

      await withMode(undefined, async () => {
        expect(await errorsFor(CreateWithdrawDto, payload)).toEqual([]);
      });
      await withMode('enforce', async () => {
        expect(await errorsFor(CreateWithdrawDto, payload)).toEqual([
          'account_number',
        ]);
      });
    });
  });
});
