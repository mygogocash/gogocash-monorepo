import { Type } from 'class-transformer';
import {
  CONSENT_PURPOSES,
  LEGACY_PURPOSE_CODE_MAP,
} from '@gogocash/analytics-schema';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';

/** Canonical ConsentPurpose values plus legacy banner/API codes. */
const ACCEPTED_PURPOSE_CODES = [
  ...CONSENT_PURPOSES,
  ...Object.keys(LEGACY_PURPOSE_CODE_MAP),
];

export class ConsentPurposeDto {
  @IsString()
  @MaxLength(120)
  @IsIn(ACCEPTED_PURPOSE_CODES)
  purposeCode: string;

  @IsBoolean()
  granted: boolean;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  consentText?: string;
}

export class RecordConsentDto {
  // Stable per-install consent id (anonymous cookie/tracking consent).
  @IsString()
  @MaxLength(200)
  consentId: string;

  @IsString()
  @MaxLength(120)
  method: string;

  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(50)
  @ValidateNested({ each: true })
  @Type(() => ConsentPurposeDto)
  purposes: ConsentPurposeDto[];

  @IsOptional()
  @IsIn(['en', 'th'])
  locale?: 'en' | 'th';

  /**
   * #2230 — the consent-notice version the client showed
   * (`CONSENT_POLICY_VERSION`). Optional: builds predating the field simply
   * do not send it, and their rows stay version-unknown rather than defaulted.
   */
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(10_000)
  policyVersion?: number;
}
