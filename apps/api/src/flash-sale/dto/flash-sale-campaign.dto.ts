import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsMongoId,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  ValidateNested,
} from 'class-validator';
import {
  FLASH_SALE_MAX_ITEMS,
  FLASH_SALE_MIN_ITEMS,
  FLASH_SALE_REF_KINDS,
  FLASH_SALE_SUBTITLE_MAX_LENGTH,
  FLASH_SALE_TITLE_MAX_LENGTH,
  type FlashSaleCampaignInput,
  type FlashSaleAppearance,
  type FlashSaleItemRef,
  type FlashSaleRefKind,
} from '@gogocash/contracts';
import { IsEngagementAppearance } from 'src/common/engagement-appearance.validator';

/** `2026-10-01T18:00:00.000+07:00` is 29 characters; leave slack, stay bounded. */
const MAX_INSTANT_LENGTH = 40;
const MAX_MARKET_LENGTH = 8;
/** No C0/C1 control characters (newlines, tabs, NUL): titles are one line. */
const NO_CONTROL_CHARACTERS = /^\P{Cc}*$/u;

/** One pick in the admin item list. Display order is its array position. */
export class FlashSaleItemRefDto implements FlashSaleItemRef {
  @ApiProperty({ enum: FLASH_SALE_REF_KINDS })
  @IsIn([...FLASH_SALE_REF_KINDS], {
    message: `kind must be one of: ${FLASH_SALE_REF_KINDS.join(', ')}`,
  })
  kind!: FlashSaleRefKind;

  @ApiProperty({
    description: 'The coupon `_id` or offer `_id` (24 hex characters).',
    example: '64b000000000000000000003',
  })
  @IsString()
  @IsMongoId({ message: 'refId must be a 24-character record id' })
  refId!: string;
}

/**
 * Body of `POST /admin/flash-sales` and `PUT /admin/flash-sales/:id`: the whole
 * campaign, replace semantics. Shape checks live here; the rules that need the
 * clock, the market registry or the database (window length, explicit offset,
 * brand links, overlap) live in `FlashSaleAdminService`, which answers each
 * with a message the admin form shows verbatim.
 */
export class FlashSaleCampaignDto implements FlashSaleCampaignInput {
  @ApiPropertyOptional({
    type: Object,
    nullable: true,
    description:
      'Omit to preserve; null resets. Presets or accessible light/dark custom palettes.',
  })
  @IsEngagementAppearance('flash-sale')
  appearance?: FlashSaleAppearance | null;

  @ApiProperty({
    description: 'ISO 3166-1 alpha-2, registered in Markets.',
    example: 'TH',
  })
  @IsString()
  @MaxLength(MAX_MARKET_LENGTH)
  market!: string;

  @ApiProperty({
    maxLength: FLASH_SALE_TITLE_MAX_LENGTH,
    example: '11.11 Flash Sale',
  })
  @IsString()
  @MaxLength(FLASH_SALE_TITLE_MAX_LENGTH)
  @Matches(NO_CONTROL_CHARACTERS, {
    message: 'title must be a single line of text',
  })
  title!: string;

  @ApiPropertyOptional({
    nullable: true,
    maxLength: FLASH_SALE_SUBTITLE_MAX_LENGTH,
    description:
      'One-line promise on the bar. Null or blank uses the app fallback.',
  })
  @IsOptional()
  @IsString()
  @MaxLength(FLASH_SALE_SUBTITLE_MAX_LENGTH)
  @Matches(NO_CONTROL_CHARACTERS, {
    message: 'subtitle must be a single line of text',
  })
  subtitle!: string | null;

  @ApiProperty({
    description: 'ISO-8601 instant with an explicit Z or ±hh:mm offset.',
    example: '2026-10-01T18:00:00+07:00',
  })
  @IsString()
  @MaxLength(MAX_INSTANT_LENGTH)
  startsAt!: string;

  @ApiProperty({
    description:
      'ISO-8601 instant with an explicit Z or ±hh:mm offset. 1-48 h after startsAt.',
    example: '2026-10-01T21:00:00+07:00',
  })
  @IsString()
  @MaxLength(MAX_INSTANT_LENGTH)
  endsAt!: string;

  @ApiProperty()
  @IsBoolean()
  enabled!: boolean;

  @ApiProperty({
    type: [FlashSaleItemRefDto],
    description: `${FLASH_SALE_MIN_ITEMS}-${FLASH_SALE_MAX_ITEMS} unique brand-linked picks, in display order.`,
  })
  @IsArray()
  @ArrayMinSize(FLASH_SALE_MIN_ITEMS, {
    message: `items must contain at least ${FLASH_SALE_MIN_ITEMS} entry`,
  })
  @ArrayMaxSize(FLASH_SALE_MAX_ITEMS, {
    message: `items must contain at most ${FLASH_SALE_MAX_ITEMS} entries`,
  })
  @ValidateNested({ each: true })
  @Type(() => FlashSaleItemRefDto)
  items!: FlashSaleItemRefDto[];
}

/** Query allowlist for `GET /admin/flash-sales`. */
export class ListFlashSalesQueryDto {
  @ApiPropertyOptional({
    description:
      'ISO 3166-1 alpha-2 filter. Omit for every market in your scope.',
    example: 'TH',
  })
  @IsOptional()
  @IsString()
  @MaxLength(MAX_MARKET_LENGTH)
  market?: string;
}
