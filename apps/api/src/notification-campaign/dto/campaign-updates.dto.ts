import { CAMPAIGN_UPDATES_PAGE_MAX, USER_LOCALES } from '@gogocash/contracts';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsIn,
  IsInt,
  IsISO8601,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
} from 'class-validator';

/**
 * Query for `GET /notifications/updates/summary` and `/:campaignId`.
 *
 * Every field is decorated because the global pipe runs
 * `forbidNonWhitelisted`. Omitting `locale` falls back to `User.locale`.
 */
export class CampaignUpdatesLocaleQueryDto {
  @ApiPropertyOptional({ enum: USER_LOCALES })
  @IsOptional()
  @IsIn([...USER_LOCALES])
  locale?: string;
}

/** Query for `GET /notifications/updates`. */
export class ListCampaignUpdatesQueryDto extends CampaignUpdatesLocaleQueryDto {
  /**
   * Opaque `next_cursor` from the previous page. Shape is checked by the
   * service so a bad value gets the stable `INVALID_CURSOR` code.
   */
  @ApiPropertyOptional({ maxLength: 64 })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  cursor?: string;

  @ApiPropertyOptional({
    default: 20,
    minimum: 1,
    maximum: CAMPAIGN_UPDATES_PAGE_MAX,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(CAMPAIGN_UPDATES_PAGE_MAX)
  limit?: number;
}

/** Body of `POST /notifications/updates/read`. */
export class MarkCampaignUpdatesReadDto {
  @ApiProperty({
    description: 'The newest sent_at the member has seen (ISO-8601).',
    example: '2026-09-27T03:00:00.000Z',
  })
  @IsString()
  @MaxLength(40)
  @IsISO8601({ strict: true })
  through_sent_at!: string;
}
