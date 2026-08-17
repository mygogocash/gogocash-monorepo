import { Logger } from '@nestjs/common';
import { ApiProperty } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsBoolean, IsString, Matches } from 'class-validator';

import { normalizePayoutDigits } from '@gogocash/contracts';

import {
  IsPayoutAccountName,
  IsPayoutAccountNumber,
  IsPayoutBankCode,
  IsPayoutBankName,
} from './payout.validators';

const compatibilityLogger = new Logger('WithdrawMethodCompatibility');

function normalizeAccountNumber(value: unknown): unknown {
  if (typeof value === 'string') {
    const digits = normalizePayoutDigits(value);
    if (digits !== value) {
      compatibilityLogger.log({
        count: 1,
        event: 'withdraw_method_legacy_account_number',
      });
    }
    return digits;
  }

  if (typeof value !== 'number') return value;
  if (!Number.isFinite(value) || !Number.isSafeInteger(value) || value < 0) {
    return value;
  }

  compatibilityLogger.log({
    count: 1,
    event: 'withdraw_method_legacy_account_number',
  });
  return String(value);
}

export class CreateWithdrawMethod {
  // `@Matches(/^[0-9]+$/)` bounded the charset but NOT the length, and the
  // service writes these straight to Mongo with no requireTrimmedString — so
  // an unbounded account_no/bank_name was persistable on the record an admin
  // reads when sending real money. The payout validators add shape + length,
  // branching on bank_name for PromptPay. Shadow-logged until
  // WITHDRAW_PAYOUT_VALIDATION=enforce.
  @Transform(({ value }) => normalizeAccountNumber(value))
  @IsString()
  @Matches(/^[0-9]+$/)
  @IsPayoutAccountNumber('bank_name')
  @ApiProperty({ type: String, example: '0012345678' })
  account_no: string;

  @IsString()
  @IsPayoutAccountName()
  @ApiProperty()
  account_name: string;

  @IsString()
  @IsPayoutBankName()
  @ApiProperty()
  bank_name: string;

  @IsString()
  @IsPayoutBankCode()
  @ApiProperty()
  bank_code: string;

  @IsBoolean()
  @ApiProperty()
  is_default: boolean;
}
