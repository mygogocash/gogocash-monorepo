/**
 * DTOs for the /admin/partners endpoints.
 *
 * Deliberately loose — the class-validator layer here only checks that the
 * top-level fields the controller reaches for exist as primitives. The
 * real, fail-closed validation is `canonicalizePartnerApp` in
 * partner-program.contract.ts, which the service runs on every write.
 * Duplicating the contract's rules with class-validator decorators here
 * would drift, and drift on this seam is a money-path bug.
 */
import { Type } from 'class-transformer';
import {
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Min,
  ValidateNested,
} from 'class-validator';

import {
  PARTNER_STATUSES,
  type PartnerStatus,
} from '../partner-program.contract';

export class PartnerActionInputDto {
  @IsString()
  action_key!: string;

  @IsString()
  verification_mode!: string;

  @IsOptional()
  @IsBoolean()
  rank_bearing?: boolean;

  @IsString()
  value_kind!: string;

  @IsInt()
  @Min(0)
  settlement_hold_hours!: number;

  @IsOptional()
  per_user_cap?: number | null;

  @IsOptional()
  @IsBoolean()
  enabled?: boolean;
}

export class PartnerIdentityInputDto {
  @IsString()
  primary!: string;
}

export class PartnerChainConfigInputDto {
  @IsInt()
  @Min(0)
  chain_id!: number;

  @IsOptional()
  @IsInt()
  @Min(0)
  confirmations?: number;

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  token_allowlist?: string[];
}

export class PartnerIngestLimitsInputDto {
  @IsOptional()
  @IsInt()
  @Min(1)
  max_batch?: number;

  @IsOptional()
  @IsInt()
  @Min(1)
  max_body_bytes?: number;

  @IsOptional()
  @IsInt()
  @Min(0)
  replay_window_hours?: number;
}

export class CreatePartnerAppDto {
  @IsString()
  partner_key!: string;

  @IsString()
  display_name!: string;

  @IsOptional()
  @IsIn([...PARTNER_STATUSES])
  status?: PartnerStatus;

  @ValidateNested()
  @Type(() => PartnerIdentityInputDto)
  identity!: PartnerIdentityInputDto;

  @IsOptional()
  @IsString()
  auth_mode?: string;

  @IsString()
  deeplink_key!: string;

  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => PartnerActionInputDto)
  actions?: PartnerActionInputDto[];

  @IsOptional()
  @ValidateNested()
  @Type(() => PartnerChainConfigInputDto)
  chain_config?: PartnerChainConfigInputDto | null;

  @IsOptional()
  @ValidateNested()
  @Type(() => PartnerIngestLimitsInputDto)
  ingest_limits?: PartnerIngestLimitsInputDto;

  @IsOptional()
  daily_point_cap?: number | null;
}

export class UpdatePartnerAppDto {
  @IsOptional()
  @IsString()
  display_name?: string;

  @IsOptional()
  @IsIn([...PARTNER_STATUSES])
  status?: PartnerStatus;

  @IsOptional()
  @ValidateNested()
  @Type(() => PartnerIdentityInputDto)
  identity?: PartnerIdentityInputDto;

  @IsOptional()
  @IsString()
  auth_mode?: string;

  @IsOptional()
  @IsString()
  deeplink_key?: string;

  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => PartnerActionInputDto)
  actions?: PartnerActionInputDto[];

  @IsOptional()
  @ValidateNested()
  @Type(() => PartnerChainConfigInputDto)
  chain_config?: PartnerChainConfigInputDto | null;

  @IsOptional()
  @ValidateNested()
  @Type(() => PartnerIngestLimitsInputDto)
  ingest_limits?: PartnerIngestLimitsInputDto;

  @IsOptional()
  daily_point_cap?: number | null;
}

export class IssuePartnerCredentialDto {
  @IsIn(['sandbox', 'live'])
  env!: 'sandbox' | 'live';
}
