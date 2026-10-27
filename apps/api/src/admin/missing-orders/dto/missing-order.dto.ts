import {
  IsDateString,
  IsIn,
  IsMongoId,
  IsNumberString,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
} from 'class-validator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

/** One status, or a comma list of them, with no blanks or other values. */
const MISSING_ORDER_STATUS_LIST_PATTERN =
  /^(pending|under_review|approved|rejected)(,(pending|under_review|approved|rejected))*$/;

export class MissingOrderQueryDto {
  @ApiPropertyOptional({ description: 'Page number', default: '1' })
  @IsOptional()
  @IsNumberString()
  page?: string;

  @ApiPropertyOptional({ description: 'Items per page', default: '20' })
  @IsOptional()
  @IsNumberString()
  limit?: string;

  @ApiPropertyOptional({
    description:
      'Filter by status: one of pending, under_review, approved, rejected, or a comma list of them (#3481), e.g. pending,under_review. under_review also matches a legacy stored investigating claim.',
  })
  @IsOptional()
  @Matches(MISSING_ORDER_STATUS_LIST_PATTERN, {
    message:
      'status must be pending, under_review, approved or rejected, or a comma list of them',
  })
  status?: string;

  @ApiPropertyOptional({
    description:
      "Only this member's claims (#3481). A member outside the admin's markets gives an empty page.",
  })
  @IsOptional()
  @IsMongoId()
  userId?: string;

  @ApiPropertyOptional({ description: 'Search claim, customer, or merchant' })
  @IsOptional()
  @IsString()
  @MaxLength(120)
  search?: string;

  @ApiPropertyOptional({ description: 'Submitted at or after this ISO date' })
  @IsOptional()
  @IsDateString()
  from?: string;

  @ApiPropertyOptional({ description: 'Submitted at or before this ISO date' })
  @IsOptional()
  @IsDateString()
  to?: string;

  @ApiPropertyOptional({ description: 'Filter by offer / brand Mongo id' })
  @IsOptional()
  @IsString()
  offerId?: string;

  @ApiPropertyOptional({
    description:
      'Filter by partner network (#3502): involve, optimise, manual, accesstrade or impact.',
  })
  @IsOptional()
  @IsIn(['involve', 'optimise', 'manual', 'accesstrade', 'impact'])
  partner?: string;

  @ApiPropertyOptional({
    description:
      'Frame (#3502): to_send, submitted, approved (not paid), paid, or rejected. Paid and approved both read stored approved claims, then the partner conversion decides. no_answer (#3115): sent to the partner 30 or more days ago with no partner record yet, oldest send first.',
  })
  @IsOptional()
  @IsIn(['to_send', 'submitted', 'approved', 'paid', 'rejected', 'no_answer'])
  stage?: string;
}

export class AddNoteDto {
  @ApiProperty({ description: 'Note text' })
  @IsString()
  text: string;
}
