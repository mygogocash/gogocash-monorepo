import { Type } from 'class-transformer';
import {
  IsBoolean,
  IsIn,
  IsInt,
  IsISO8601,
  IsNotEmpty,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import {
  LEGAL_DOCUMENT_MAX_SLUG_LENGTH,
  LEGAL_DOCUMENT_MAX_MARKDOWN_BYTES,
  LEGAL_DOCUMENT_SLUG_PATTERN,
  LEGAL_DOCUMENT_TYPES,
} from '../legal-document.contract';

const VERSION_PATTERN = /^\d+\.\d+(?:\.\d+)?$/;
const SHA256_PATTERN = /^[a-f0-9]{64}$/;

export class LegalNavigationDto {
  @IsBoolean() profile!: boolean;
  @IsBoolean() footer!: boolean;
  @IsString() @IsNotEmpty() @MaxLength(120) labelEn!: string;
  @IsString() @IsNotEmpty() @MaxLength(120) labelTh!: string;
  @IsInt() @Min(0) @Max(10000) order!: number;
}

export class CreateLegalDocumentDto {
  @IsString()
  @MaxLength(LEGAL_DOCUMENT_MAX_SLUG_LENGTH)
  @Matches(LEGAL_DOCUMENT_SLUG_PATTERN)
  slug!: string;

  @IsIn(LEGAL_DOCUMENT_TYPES) type!: (typeof LEGAL_DOCUMENT_TYPES)[number];
  @IsString() @IsNotEmpty() @MaxLength(200) title!: string;
  @IsString() @MaxLength(32) @Matches(VERSION_PATTERN) version!: string;
  @IsISO8601({ strict: true }) effectiveAt!: string;
  @IsString()
  @IsNotEmpty()
  @MaxLength(LEGAL_DOCUMENT_MAX_MARKDOWN_BYTES)
  markdown!: string;
  @ValidateNested()
  @Type(() => LegalNavigationDto)
  navigation!: LegalNavigationDto;
}

export class CreateNextLegalDraftDto {
  @IsString() @MaxLength(32) @Matches(VERSION_PATTERN) version!: string;
  @IsISO8601({ strict: true }) effectiveAt!: string;
}

export class UpdateLegalDraftDto {
  @IsInt() @Min(0) expectedRevision!: number;
  @IsOptional() @IsString() @IsNotEmpty() @MaxLength(200) title?: string;
  @IsOptional()
  @IsString()
  @MaxLength(32)
  @Matches(VERSION_PATTERN)
  version?: string;
  @IsOptional() @IsISO8601({ strict: true }) effectiveAt?: string;
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(LEGAL_DOCUMENT_MAX_MARKDOWN_BYTES)
  markdown?: string;
  @IsOptional()
  @ValidateNested()
  @Type(() => LegalNavigationDto)
  navigation?: LegalNavigationDto;
}

export class PublishLegalDraftDto {
  @IsInt() @Min(0) expectedRevision!: number;
  @IsString() @IsNotEmpty() @MaxLength(128) requestKey!: string;
}

export class CancelLegalVersionDto {
  @IsInt() @Min(0) expectedRevision!: number;
  @IsString() @IsNotEmpty() @MaxLength(500) reason!: string;
}

export class ArchiveLegalDocumentDto {
  @IsInt() @Min(0) expectedRevision!: number;
  @IsString() @IsNotEmpty() @MaxLength(500) reason!: string;
}

export class AcceptTermsDto {
  @IsString() @Matches(VERSION_PATTERN) version!: string;
  @IsString() @Matches(SHA256_PATTERN) contentSha256!: string;
}

export class DeclineTermsDto {
  @IsString() @Matches(VERSION_PATTERN) version!: string;
  @IsString() @Matches(SHA256_PATTERN) contentSha256!: string;
}
