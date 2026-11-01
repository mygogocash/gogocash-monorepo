import { ApiProperty } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayNotEmpty,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';

import {
  IsPayoutAccountName,
  IsPayoutAccountNumber,
  IsPayoutBankName,
} from './payout.validators';
import type { ManualWithdrawCurrency } from '@gogocash/contracts';

/**
 * Body for POST /withdraw (on-chain) and /withdraw/bank-transfer. Every field is
 * optional (different methods populate different subsets), but when present the
 * money fields are now validated (V-1) so the global ValidationPipe rejects
 * negative/garbage amounts and unsupported currencies. The real payout ceiling
 * is still enforced server-side by the balance gate (V-2) — Max here is only a
 * coarse overflow guard, not the spendable limit.
 */
export class CreateWithdrawDto {
  @ApiProperty({ required: false })
  @IsOptional()
  @IsString()
  @Transform(({ value }) =>
    typeof value === 'string' ? value.trim().toLowerCase() : value,
  )
  @Matches(/^0x[0-9a-fA-F]{64}$/, {
    message: 'tx_hash must be a 0x-prefixed 64-char hex string',
  })
  tx_hash?: string;

  @ApiProperty({ required: false })
  @IsOptional()
  @IsString()
  @Matches(/^0x[0-9a-fA-F]{40}$/, {
    message: 'address must be a valid EVM address',
  })
  address?: string;

  // Bank-transfer payout fields. These stay @IsOptional() because this DTO is
  // shared by rails that populate different subsets (crypto/on-chain sends
  // none of them); the payout validators only run on values that ARE supplied.
  // Shadow-logged until WITHDRAW_PAYOUT_VALIDATION=enforce.
  @ApiProperty({ required: false })
  @IsOptional()
  @IsString()
  @IsPayoutAccountName()
  account_name?: string;

  @ApiProperty({ required: false })
  @IsOptional()
  @IsString()
  @IsPayoutBankName()
  bank_name?: string;

  @ApiProperty({ required: false })
  @IsOptional()
  @IsString()
  @IsPayoutAccountNumber('bank_name')
  account_number?: string;

  @ApiProperty({ required: false, type: [Number] })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(10_000)
  @IsInt({ each: true })
  @Min(0, { each: true })
  @Max(Number.MAX_SAFE_INTEGER, { each: true })
  conversion_ids?: number[];

  @ApiProperty({ required: false })
  @IsOptional()
  @IsNumber()
  @Min(0)
  percent_fee?: number;

  @ApiProperty({ required: false })
  @IsOptional()
  @IsNumber()
  @Min(0)
  @Max(100_000_000)
  amount_total?: number;

  @ApiProperty({ required: false })
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 6 })
  @Min(0)
  @Max(100_000_000)
  amount_net?: number;

  @ApiProperty({ required: false })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  method?: string;

  @ApiProperty({ required: false, enum: ['THB', 'USD', 'USDT', 'USDC'] })
  @IsOptional()
  @IsIn(['THB', 'USD', 'USDT', 'USDC'])
  currency?: string;

  @ApiProperty({ required: false })
  @IsOptional()
  @IsInt()
  @Min(1)
  chain?: number;

  // `mycashback_id` was accepted here and is gone (#810 follow-up). It was
  // dead — its only consumer was commented out in `createBankTransfer` — and it
  // shared its exact name with `withdraws.mycashback_id`, the column that
  // authorises a MyCashback deduction. That column is server-owned:
  // `buildAutoMyCashbackWithdrawFields` writes an explicit literal whose
  // `mycashback_id` comes from `resolveAutoMyCashbackWithdrawIds(snapshot)`,
  // never from the request. Keeping a client-writable field of the same name one
  // spread away from that literal is a standing invitation to let a caller name
  // the accounts it deducts from. Do not add it back; the account set is derived
  // from `User.mycashback_linked_ids` and nothing else.
  @ApiProperty({ required: false })
  @IsOptional()
  @IsNumber()
  @Min(0)
  rate?: number;

  /** Optional marketing withdraw-fee coupon code (bank transfer MVP). */
  @ApiProperty({ required: false })
  @IsOptional()
  @IsString()
  @Matches(/^[A-Za-z0-9]+$/, {
    message: 'coupon_code must be alphanumeric',
  })
  coupon_code?: string;

  /**
   * #1159 — opt-in MyCashback companion withdraw. Default/omitted = false so
   * MCB is never deducted unless the client explicitly requests it (and the UI
   * shows the line item). Server still owns account ids.
   */
  @ApiProperty({ required: false, default: false })
  @IsOptional()
  @IsBoolean()
  include_mycashback?: boolean;
}

export class LookupWithdrawFeeCouponDto {
  @ApiProperty({ example: 'FREEWD12' })
  @IsString()
  @Matches(/^[A-Za-z0-9]+$/, {
    message: 'coupon_code must be alphanumeric',
  })
  code!: string;
}

export class PreviewWithdrawFeeDto {
  @ApiProperty()
  @IsNumber({ maxDecimalPlaces: 6 })
  @Min(0)
  @Max(100_000_000)
  amount!: number;

  @ApiProperty({ required: false, enum: ['THB', 'USD', 'USDT', 'USDC'] })
  @IsOptional()
  @IsIn(['THB', 'USD', 'USDT', 'USDC'])
  currency?: string;

  @ApiProperty({ required: false })
  @IsOptional()
  @IsString()
  method?: string;

  @ApiProperty({ required: false })
  @IsOptional()
  @IsString()
  @Matches(/^[A-Za-z0-9]+$/, {
    message: 'coupon_code must be alphanumeric',
  })
  coupon_code?: string;
}

/**
 * MiniPay manual-withdraw request. The user picks USDT or USDC on Celo; an
 * admin reviews + sends the payout externally and flips the record to paid
 * via `PATCH /admin/withdraw/:id/mark-paid`. Chain is locked to Celo
 * server-side — we don't accept a chain param from the client.
 */
export class CreateManualWithdrawRequestDto {
  @ApiProperty({ description: 'User wallet address the payout should go to' })
  @IsString()
  @IsNotEmpty()
  @Matches(/^0x[0-9a-fA-F]{40}$/, {
    message: 'address must be a 0x-prefixed 40-char hex string',
  })
  address: string;

  @ApiProperty({ enum: ['USDT', 'USDC', 'cUSD'] })
  @IsString()
  @IsIn(['USDT', 'USDC', 'cUSD'])
  currency: ManualWithdrawCurrency;

  /**
   * Payout chain (M1). Optional — absent means CELO, the lane's historical
   * default. The service re-validates against the runtime registry
   * (allowlisted AND env-configured AND asset available on that chain), so
   * this enum is a wire-shape check only.
   */
  @ApiProperty({ required: false, enum: ['CELO', 'POLYGON', 'BNB'] })
  @IsString()
  @IsOptional()
  @IsIn(['CELO', 'POLYGON', 'BNB'])
  chain?: string;

  /**
   * Cap at 1_000_000 USD-equiv to avoid obviously nonsensical requests. The
   * balance check in the service enforces the real ceiling; this guards
   * against float overflow / input garbage short-circuiting validation.
   */
  @ApiProperty({
    description: 'Requested amount in the chosen token',
    minimum: 0.01,
    maximum: 1_000_000,
  })
  @IsNumber({ maxDecimalPlaces: 6 })
  @Min(0.01)
  @Max(1_000_000)
  amount: number;

  /**
   * #4661: the `payout_wallet` proof from POST /auth/reauth/add-sign-in.
   * Read only to be paid to a wallet other than the account's MiniPay sign-in
   * wallet, and only while ADD_SIGN_IN_STEP_UP_ENABLED=1. Spent once.
   */
  @ApiProperty({
    required: false,
    description:
      'Proof from POST /auth/reauth/add-sign-in (purpose payout_wallet), only for a wallet other than the MiniPay sign-in wallet',
  })
  @IsString()
  @IsOptional()
  @MaxLength(128)
  reauth_proof?: string;
}

export class MarkWithdrawPaidDto {
  @ApiProperty({
    description: 'On-chain tx hash of the admin-initiated payout (0x + 64 hex)',
  })
  @IsString()
  @IsNotEmpty()
  @Transform(({ value }) =>
    typeof value === 'string' ? value.trim().toLowerCase() : value,
  )
  @Matches(/^0x[0-9a-fA-F]{64}$/, {
    message: 'tx_hash must be a 0x-prefixed 64-char hex string',
  })
  tx_hash: string;

  @ApiProperty({ enum: ['CELO'] })
  @IsString()
  @Transform(({ value }) =>
    typeof value === 'string' ? value.trim().toUpperCase() : value,
  )
  @IsIn(['CELO'])
  acknowledged_chain: 'CELO';

  @ApiProperty({ enum: ['USDT', 'USDC', 'cUSD'] })
  @IsString()
  @IsIn(['USDT', 'USDC', 'cUSD'])
  acknowledged_currency: ManualWithdrawCurrency;

  @ApiProperty({
    description: 'Exact net token amount shown in the payout tuple',
    minimum: 0.01,
  })
  @IsNumber({ maxDecimalPlaces: 6 })
  @Min(0.01)
  acknowledged_amount: number;

  @ApiProperty({ description: 'Exact recipient shown in the payout tuple' })
  @IsString()
  @Transform(({ value }) =>
    typeof value === 'string' ? value.trim().toLowerCase() : value,
  )
  @Matches(/^0x[0-9a-fA-F]{40}$/, {
    message: 'acknowledged_recipient must be a valid EVM address',
  })
  acknowledged_recipient: string;
}

export class GETSignDTO {
  @ApiProperty()
  @IsString()
  @IsNotEmpty()
  userid: string;

  @ApiProperty()
  @IsString()
  @IsNotEmpty()
  @Matches(/^0x[0-9a-fA-F]{40}$/, {
    message: 'userAddress must be a valid EVM address',
  })
  userAddress: string;

  @ApiProperty()
  @IsString()
  @IsNotEmpty()
  @Matches(/^\d+(?:\.\d{1,18})?$/, {
    message: 'totalCashbackAmount must be a positive decimal string',
  })
  totalCashbackAmount: string;

  @ApiProperty({ type: [String] })
  @IsArray()
  @ArrayNotEmpty()
  @ArrayMaxSize(10_000)
  @IsString({ each: true })
  @Matches(/^\d+$/, {
    each: true,
    message: 'conversionIdHashes must contain unsigned integer ids',
  })
  conversionIdHashes: string[];

  @ApiProperty()
  @IsString()
  @IsNotEmpty()
  @Matches(/^\d+$/, { message: 'expireAt must be a Unix timestamp' })
  expireAt: string;

  @ApiProperty()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  chain: number;
}

export class GetWithdrawTransactionsDTO {
  // Optional: the app's support picker calls GET /withdraw with no params, and
  // WithdrawService.findAll defaults page 1, limit 10.
  @ApiProperty({ required: false })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number;

  @ApiProperty({ required: false, maximum: 50 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(50)
  limit?: number;

  @ApiProperty({ required: false })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  search?: string;
}

export class DataCreateRewardList {
  @ApiProperty({ example: 1 })
  @Type(() => Number)
  @IsNumber()
  rank: number;

  @ApiProperty({ example: 1000 })
  @Type(() => Number)
  @IsNumber()
  reward: number;

  @ApiProperty({ example: 'THB' })
  @IsString()
  @IsNotEmpty()
  currency: string;
}
export class RequestCreateRewardList {
  @ApiProperty({ example: [{ rank: 1, reward: 1000, currency: 'THB' }] })
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => DataCreateRewardList)
  list: DataCreateRewardList[];
}
