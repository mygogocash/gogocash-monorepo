import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayNotEmpty,
  ArrayUnique,
  IsArray,
  IsBoolean,
  IsIn,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  ValidateNested,
} from 'class-validator';

import {
  APP_OPEN_POPUP_DURATIONS,
  APP_OPEN_POPUP_PLATFORMS,
  MAX_APP_OPEN_POPUPS,
  type AppOpenPopupDuration,
  type AppOpenPopupPlatform,
} from '../app-open-popup.contract';
import {
  HasUniquePopupIds,
  IsCalendarDayOrEmpty,
  IsEnabledRequiresArtwork,
  IsEndDateConsistent,
  IsHttpUrlOrEmpty,
} from './app-open-popup.validators';
import { IsNotPartnerTrackingUrl } from 'src/affiliate/partner-tracking-url';

/** Long enough for a signed R2/CDN URL, short enough to bound a Mongo doc. */
const MAX_URL_LENGTH = 2048;

/**
 * One popup as the admin form sends it.
 *
 * `order` is deliberately ABSENT: display sequence comes from this item's
 * position in `popups`. Because the global pipe runs `whitelist` +
 * `forbidNonWhitelisted`, sending `order` is a 400 rather than a silently
 * ignored second source of truth.
 */
export class AppOpenPopupItemDto {
  @ApiPropertyOptional({
    description:
      'Stable id. Omit to have the server mint one; reuse to keep "already seen" state on the client.',
    example: 'pop-2026-songkran',
  })
  @IsOptional()
  @IsString()
  @Matches(/^[A-Za-z0-9_-]{1,64}$/, {
    message:
      'id must be 1-64 characters of A-Z, a-z, 0-9, hyphen or underscore',
  })
  id?: string;

  @ApiProperty({
    description:
      'Absolute public URL from POST /admin/app-open-popups/media. "" = no desktop artwork.',
    example: 'https://cdn.gogocash.co/app-open-popups/songkran-desktop.webp',
  })
  @IsString()
  @MaxLength(MAX_URL_LENGTH)
  @IsHttpUrlOrEmpty()
  imageDesktop!: string;

  @ApiProperty({
    description:
      'Absolute public URL from POST /admin/app-open-popups/media. "" = no mobile artwork.',
    example: 'https://cdn.gogocash.co/app-open-popups/songkran-mobile.webp',
  })
  @IsString()
  @MaxLength(MAX_URL_LENGTH)
  @IsHttpUrlOrEmpty()
  imageMobile!: string;

  @ApiProperty({
    description:
      'Absolute http(s) destination. "" = the popup is not clickable.',
    example: 'https://app.gogocash.co/quest',
  })
  @IsString()
  @MaxLength(MAX_URL_LENGTH)
  @IsHttpUrlOrEmpty()
  @IsNotPartnerTrackingUrl()
  link!: string;

  @ApiProperty({ enum: APP_OPEN_POPUP_DURATIONS })
  @IsIn([...APP_OPEN_POPUP_DURATIONS], {
    message: `duration must be one of: ${APP_OPEN_POPUP_DURATIONS.join(', ')}`,
  })
  duration!: AppOpenPopupDuration;

  @ApiProperty({
    description:
      'Inclusive first calendar day in the country timezone. "" = no fixed start.',
    example: '2026-04-13',
  })
  @IsString()
  @IsCalendarDayOrEmpty()
  startDate!: string;

  @ApiProperty({ description: 'When true, endDate is ignored.' })
  @IsBoolean()
  endForever!: boolean;

  @ApiProperty({
    description:
      'Inclusive last calendar day in the country timezone. Required when !endForever.',
    example: '2026-04-15',
  })
  @IsString()
  @IsCalendarDayOrEmpty()
  @IsEndDateConsistent()
  endDate!: string;

  @ApiProperty()
  @IsBoolean()
  @IsEnabledRequiresArtwork()
  enabled!: boolean;

  /**
   * #5117 — required, not defaulted. The PUT replaces the whole set, so a
   * client that left the field out (an admin tab opened before this release)
   * would otherwise turn a web-only popup into an every-platform one.
   */
  @ApiProperty({
    enum: APP_OPEN_POPUP_PLATFORMS,
    isArray: true,
    description:
      'Where this popup may show: web (every browser, including the LINE mini-app), ios, android. At least one.',
    example: ['web'],
  })
  @IsArray()
  @ArrayNotEmpty({
    message: `platforms must list at least one of ${APP_OPEN_POPUP_PLATFORMS.join(', ')}`,
  })
  @ArrayUnique({ message: 'platforms must not repeat a platform' })
  @IsIn([...APP_OPEN_POPUP_PLATFORMS], {
    each: true,
    message: `platforms must contain only ${APP_OPEN_POPUP_PLATFORMS.join(', ')}`,
  })
  platforms!: AppOpenPopupPlatform[];
}

/** Body of `PUT /admin/app-open-popups` — replace-set, not a patch. */
export class ReplaceAppOpenPopupsDto {
  @ApiProperty({
    type: [AppOpenPopupItemDto],
    description: `The whole ordered list. Send [] to clear. At most ${MAX_APP_OPEN_POPUPS}.`,
  })
  @IsArray()
  @ArrayMaxSize(MAX_APP_OPEN_POPUPS, {
    message: `popups must contain at most ${MAX_APP_OPEN_POPUPS} entries`,
  })
  @HasUniquePopupIds()
  @ValidateNested({ each: true })
  @Type(() => AppOpenPopupItemDto)
  popups!: AppOpenPopupItemDto[];
}
