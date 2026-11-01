import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import {
  FLOATING_WIDGET_LABEL_MAX_LENGTH,
  FLOATING_WIDGET_MOTIONS,
  FLOATING_WIDGET_PRIORITY_MAX,
  FLOATING_WIDGET_URL_MAX_LENGTH,
  MAX_FLOATING_WIDGETS,
  type FloatingWidgetInput,
  type FloatingWidgetAppearance,
  type FloatingWidgetLink,
  type FloatingWidgetMotion,
} from '@gogocash/contracts';
import { IsEngagementAppearance } from 'src/common/engagement-appearance.validator';
import { IsNotPartnerTrackingUrl } from 'src/affiliate/partner-tracking-url';

import {
  FLOATING_WIDGET_UPLOAD_KINDS,
  type FloatingWidgetUploadKind,
} from '../floating-widget-media';
import {
  IsFloatingWidgetLinkShape,
  IsIsoInstantWithOffset,
} from './floating-widget.validators';

/** The plan's public-query bound for `country`. */
const COUNTRY_QUERY_MAX_LENGTH = 60;
const ISO_INSTANT_MAX_LENGTH = 40;

/**
 * `GET /floating-widget` query. The global pipe runs `whitelist` +
 * `forbidNonWhitelisted`, so any other key is a 400 (the allowlist).
 */
export class FloatingWidgetQueryDto {
  @ApiPropertyOptional({
    description: 'ISO-2 market. Omitted or blank = TH (legacy clients).',
    example: 'TH',
  })
  @IsOptional()
  @IsString()
  @MaxLength(COUNTRY_QUERY_MAX_LENGTH)
  country?: string;
}

/** `POST /admin/floating-widget/media` query. */
export class FloatingWidgetMediaQueryDto {
  @ApiPropertyOptional({
    enum: FLOATING_WIDGET_UPLOAD_KINDS,
    description:
      'Which slot the file fills. Omitted = inferred from the bytes (GIF or animated WebP → animated).',
  })
  @IsOptional()
  @IsIn([...FLOATING_WIDGET_UPLOAD_KINDS], {
    message: `kind must be one of: ${FLOATING_WIDGET_UPLOAD_KINDS.join(', ')}`,
  })
  kind?: FloatingWidgetUploadKind;
}

/** One widget as the admin form sends it (`FloatingWidgetInput`). */
class FloatingWidgetInputDto implements FloatingWidgetInput {
  @ApiPropertyOptional({
    type: Object,
    nullable: true,
    description:
      'Omit to preserve by widgetId; null resets size, shape and corner.',
  })
  @IsEngagementAppearance('widget')
  appearance?: FloatingWidgetAppearance | null;

  @ApiPropertyOptional({
    description:
      'Stable id. Omit to have the server mint one; keep it to preserve the app-side saved position.',
    example: 'fw-songkran',
  })
  @IsOptional()
  @IsString()
  @Matches(/^[A-Za-z0-9_-]{1,64}$/, {
    message:
      'widgetId must be 1-64 characters of A-Z, a-z, 0-9, hyphen or underscore',
  })
  widgetId?: string;

  @ApiProperty()
  @IsBoolean()
  enabled!: boolean;

  @ApiProperty({
    minimum: 0,
    maximum: FLOATING_WIDGET_PRIORITY_MAX,
    description: 'Higher wins when several widgets are live.',
  })
  @IsInt()
  @Min(0)
  @Max(FLOATING_WIDGET_PRIORITY_MAX)
  priority!: number;

  @ApiProperty({
    maxLength: FLOATING_WIDGET_LABEL_MAX_LENGTH,
    description: 'Also the bubble accessibility label.',
  })
  @IsString()
  @MaxLength(FLOATING_WIDGET_LABEL_MAX_LENGTH)
  @Matches(/\S/, { message: 'label must not be blank' })
  label!: string;

  @ApiProperty({
    description: 'Still PNG/WebP URL from POST /admin/floating-widget/media.',
  })
  @IsString()
  @MaxLength(FLOATING_WIDGET_URL_MAX_LENGTH)
  imageStaticUrl!: string;

  @ApiPropertyOptional({
    nullable: true,
    description:
      'Optional animated GIF/WebP URL from POST /admin/floating-widget/media.',
  })
  @IsOptional()
  @IsString()
  @MaxLength(FLOATING_WIDGET_URL_MAX_LENGTH)
  imageAnimatedUrl!: string | null;

  @ApiProperty({ enum: FLOATING_WIDGET_MOTIONS })
  @IsIn([...FLOATING_WIDGET_MOTIONS], {
    message: `motion must be one of: ${FLOATING_WIDGET_MOTIONS.join(', ')}`,
  })
  motion!: FloatingWidgetMotion;

  @ApiProperty({
    description:
      '{ kind: "app", destination: <banner destination key> } or { kind: "external", url: <https URL> }.',
    example: { kind: 'app', destination: 'quest' },
  })
  @IsFloatingWidgetLinkShape()
  @IsNotPartnerTrackingUrl()
  link!: FloatingWidgetLink;

  @ApiProperty({ example: '2026-10-01T00:00:00+07:00' })
  @IsString()
  @MaxLength(ISO_INSTANT_MAX_LENGTH)
  @IsIsoInstantWithOffset()
  startsAt!: string;

  @ApiProperty({ example: '2026-10-08T00:00:00+07:00' })
  @IsString()
  @MaxLength(ISO_INSTANT_MAX_LENGTH)
  @IsIsoInstantWithOffset()
  endsAt!: string;
}

/** Body of `PUT /admin/floating-widget/:market`: replace-set, not a patch. */
export class ReplaceFloatingWidgetSetDto {
  @ApiProperty({
    type: [FloatingWidgetInputDto],
    description: `The whole set. Send [] to clear the market. At most ${MAX_FLOATING_WIDGETS}.`,
  })
  @IsArray()
  @ArrayMaxSize(MAX_FLOATING_WIDGETS, {
    message: `widgets must contain at most ${MAX_FLOATING_WIDGETS} entries`,
  })
  @ValidateNested({ each: true })
  @Type(() => FloatingWidgetInputDto)
  widgets!: FloatingWidgetInputDto[];
}
