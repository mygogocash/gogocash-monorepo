import {
  ADMIN_V2_CAMPAIGN_SEND_BACK_NOTE_MAX_LENGTH,
  ADMIN_V2_CAMPAIGN_SEND_BACK_NOTE_REQUIRED_MESSAGE,
  CAMPAIGN_CATEGORIES,
  CAMPAIGN_CTA_LABEL_MAX,
  CAMPAIGN_RETRACT_REASON_MAX,
  MAX_NOTIFICATION_CAMPAIGN_AUDIENCE_VALUES,
  MAX_NOTIFICATION_CAMPAIGN_BODY_LENGTH,
  MAX_NOTIFICATION_CAMPAIGN_NAME_LENGTH,
  MAX_NOTIFICATION_CAMPAIGN_TITLE_LENGTH,
  NOTIFICATION_CAMPAIGN_CHANNELS,
  type AdminV2CampaignSendBackRequest,
} from '@gogocash/contracts';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsDefined,
  IsIn,
  IsISO8601,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  Min,
  MinLength,
  ValidateIf,
  ValidateNested,
} from 'class-validator';

/**
 * In-app deep-link path. Relative and single-slash-rooted on purpose: an
 * absolute URL in a notification is an open redirect out of the app, and `//`
 * is a protocol-relative URL that browsers treat as absolute.
 */
const IN_APP_PATH = /^\/(?!\/)[A-Za-z0-9\-._~/?=&]*$/;

/** Title and body for ONE locale. Both required, both non-blank. */
export class NotificationCampaignCopyDto {
  @ApiProperty({ example: 'Songkran cashback is live' })
  @IsString()
  @MinLength(1)
  @MaxLength(MAX_NOTIFICATION_CAMPAIGN_TITLE_LENGTH)
  title!: string;

  @ApiProperty({ example: 'Shop 120+ brands and earn up to 12% back.' })
  @IsString()
  @MinLength(1)
  @MaxLength(MAX_NOTIFICATION_CAMPAIGN_BODY_LENGTH)
  body!: string;

  /**
   * Button label on the in-app update card. Needs `path`; with the `inbox`
   * channel every written locale needs one (checked by the service so the
   * error carries a stable code).
   */
  @ApiPropertyOptional({
    example: 'Shop now',
    maxLength: CAMPAIGN_CTA_LABEL_MAX,
  })
  @IsOptional()
  @IsString()
  @MaxLength(CAMPAIGN_CTA_LABEL_MAX)
  cta_label?: string;
}

/**
 * Per-locale copy.
 *
 * `en` is REQUIRED and `th`/`vi` are optional, matching the transactional copy
 * catalog: English is the floor every fallback lands on, so a campaign without
 * it could render an empty notification. An operator writing English only is a
 * perfectly valid campaign; a required record over all three would force fake
 * translations onto a member's lock screen.
 */
export class NotificationCampaignCopyByLocaleDto {
  @ApiProperty({ type: NotificationCampaignCopyDto })
  @ValidateNested()
  @Type(() => NotificationCampaignCopyDto)
  en!: NotificationCampaignCopyDto;

  @ApiPropertyOptional({ type: NotificationCampaignCopyDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => NotificationCampaignCopyDto)
  th?: NotificationCampaignCopyDto;

  @ApiPropertyOptional({ type: NotificationCampaignCopyDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => NotificationCampaignCopyDto)
  vi?: NotificationCampaignCopyDto;
}

/**
 * Audience. Every dimension is optional; an empty dimension means "no
 * constraint", so an entirely empty audience is every member of the scoped
 * market — which is why the composer must show a resolved count and require an
 * explicit confirmation.
 *
 * `markets` is validated by the service against the `?market=` CMS scope rather
 * than here: it cannot widen the send, only restate the scope.
 */
export class NotificationCampaignAudienceDto {
  @ApiPropertyOptional({ type: [String], example: ['TH'] })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(MAX_NOTIFICATION_CAMPAIGN_AUDIENCE_VALUES)
  @IsString({ each: true })
  @MaxLength(8, { each: true })
  markets?: string[];

  @ApiPropertyOptional({ type: [String], example: ['TH'] })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(MAX_NOTIFICATION_CAMPAIGN_AUDIENCE_VALUES)
  @IsString({ each: true })
  @MaxLength(8, { each: true })
  countries?: string[];

  @ApiPropertyOptional({ type: [String], example: ['gogopass'] })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(MAX_NOTIFICATION_CAMPAIGN_AUDIENCE_VALUES)
  @IsString({ each: true })
  @MaxLength(64, { each: true })
  membership_tiers?: string[];
}

/**
 * Body of `POST /admin/notification-campaigns` and
 * `PUT /admin/notification-campaigns/:id`.
 *
 * Status is deliberately ABSENT. Saving may only ever produce `draft` or
 * `scheduled`; sending is a separate, explicitly-authorised action, so a save
 * body must not be able to say "and send this".
 */
export class SaveNotificationCampaignDto {
  @ApiProperty({ example: 'Songkran 2026 launch' })
  @IsString()
  @MinLength(1)
  @MaxLength(MAX_NOTIFICATION_CAMPAIGN_NAME_LENGTH)
  name!: string;

  @ApiProperty({ type: NotificationCampaignCopyByLocaleDto })
  @ValidateNested()
  @Type(() => NotificationCampaignCopyByLocaleDto)
  copy!: NotificationCampaignCopyByLocaleDto;

  @ApiProperty({ type: NotificationCampaignAudienceDto })
  @ValidateNested()
  @Type(() => NotificationCampaignAudienceDto)
  audience!: NotificationCampaignAudienceDto;

  @ApiPropertyOptional({
    type: [String],
    enum: NOTIFICATION_CAMPAIGN_CHANNELS,
    example: ['push', 'email'],
  })
  @IsOptional()
  @IsArray()
  @IsIn([...NOTIFICATION_CAMPAIGN_CHANNELS], { each: true })
  channels?: string[];

  @ApiPropertyOptional({
    description: 'Relative in-app path, e.g. /wallet. Never an absolute URL.',
    example: '/wallet',
  })
  @IsOptional()
  @IsString()
  @MaxLength(512)
  @Matches(IN_APP_PATH, {
    message:
      'path must be a relative in-app path starting with a single "/", not an absolute URL',
  })
  path?: string;

  @ApiPropertyOptional({
    enum: CAMPAIGN_CATEGORIES,
    description:
      'Required with the inbox channel. Promotional needs expires_at, a second-admin approval, and PROMO_UPDATES_ENABLED.',
  })
  @IsOptional()
  @IsIn([...CAMPAIGN_CATEGORIES])
  category?: string;

  @ApiPropertyOptional({
    description:
      'ISO-8601 UTC end of an in-app update. Required for promotional; after the send starts and at most 90 days later.',
    example: '2026-10-15T17:00:00.000Z',
    nullable: true,
  })
  @IsOptional()
  @ValidateIf((_object, value) => value !== null)
  @IsISO8601()
  expires_at?: string | null;

  @ApiPropertyOptional({
    description: 'ISO-8601 UTC. Null or omitted leaves the campaign a draft.',
    example: '2026-04-13T02:00:00.000Z',
    nullable: true,
  })
  @IsOptional()
  @ValidateIf((_object, value) => value !== null)
  @IsISO8601()
  scheduled_at?: string | null;

  @ApiPropertyOptional({
    description:
      'Required with scheduled_at: the audience preview count explicitly approved by the operator.',
    example: 1420,
  })
  @ValidateIf((object: SaveNotificationCampaignDto) =>
    Boolean(object.scheduled_at),
  )
  @IsDefined()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  expected_recipient_count?: number;
}

/**
 * Body of `POST /admin/notification-campaigns/preview`.
 *
 * A dry run needs only the audience — no copy, no name — so an operator can
 * check a recipient count before writing a word of it.
 */
export class PreviewNotificationCampaignAudienceDto {
  @ApiProperty({ type: NotificationCampaignAudienceDto })
  @ValidateNested()
  @Type(() => NotificationCampaignAudienceDto)
  audience!: NotificationCampaignAudienceDto;

  @ApiPropertyOptional({
    description: 'When true, include a page of deliverable member emails.',
  })
  @IsOptional()
  @IsBoolean()
  list_emails?: boolean;

  @ApiPropertyOptional({
    description: 'Exclusive ObjectId cursor for the email page.',
  })
  @IsOptional()
  @IsString()
  emails_cursor?: string;

  @ApiPropertyOptional({
    enum: CAMPAIGN_CATEGORIES,
    description:
      'When promotional, inbox_reachable_count follows the promotional consent mode.',
  })
  @IsOptional()
  @IsIn([...CAMPAIGN_CATEGORIES])
  category?: string;
}

/**
 * Body of `POST /admin/notification-campaigns/:id/send`.
 *
 * `expected_recipient_count` is the number the operator was shown in the
 * confirmation dialog. The service refuses the send when the audience no longer
 * resolves to it, so a composer tab left open for an hour cannot blast an
 * audience nobody reviewed.
 *
 * `expected_updated_at` is the `updated_at` of the campaign version the sender
 * was shown (#5265). When it no longer matches the stored campaign the send is
 * refused with 409 `CAMPAIGN_CHANGED`, as on approve, so a save made after the
 * sender's screen loaded, and approved since, is never sent unseen. Optional
 * so an admin build that posts the count alone keeps today's behaviour.
 */
export class SendNotificationCampaignDto {
  @ApiProperty({
    description:
      'The recipient count shown in the confirmation. The send is refused if the audience no longer resolves to it.',
    example: 1420,
  })
  @Type(() => Number)
  @IsInt()
  @Min(0)
  expected_recipient_count!: number;

  @ApiPropertyOptional({
    description:
      'The updated_at of the campaign version the sender was shown. The send is refused (409 CAMPAIGN_CHANGED) if the campaign has changed since.',
    example: '2026-09-27T02:00:00.000Z',
  })
  @IsOptional()
  @IsISO8601({ strict: true })
  expected_updated_at?: string;
}

/**
 * Body of `POST /admin/notification-campaigns/:id/approve`.
 *
 * `expected_updated_at` is the `updated_at` of the campaign copy the approver
 * reviewed. When it no longer matches the stored campaign the approval is
 * refused with 409 `CAMPAIGN_CHANGED`, so an approver's stale screen cannot
 * approve copy the author saved after it loaded. Optional so an older admin
 * build that posts `{}` keeps today's behaviour.
 */
export class ApproveNotificationCampaignDto {
  @ApiPropertyOptional({
    description:
      'The updated_at of the campaign version the approver reviewed. The approval is refused (409 CAMPAIGN_CHANGED) if the campaign has changed since.',
    example: '2026-09-27T02:00:00.000Z',
  })
  @IsOptional()
  @IsISO8601({ strict: true })
  expected_updated_at?: string;
}

/**
 * Body of `POST /admin/notification-campaigns/:id/send-back` (#4232 BE-18).
 *
 * The note is trimmed first. A missing, blank or non-string note answers the
 * contract's one sentence (the `''` default keeps a missing key from also
 * failing the length check); a longer one, the pipe's 200-character words.
 * `expected_updated_at` pins the version the reviewer saw, as on approve.
 */
export class SendBackNotificationCampaignDto implements AdminV2CampaignSendBackRequest {
  @ApiProperty({
    description:
      'Why the campaign goes back to its writer. Staff only; the writer reads it on the draft.',
    example: 'Say which shops the offer covers.',
    maxLength: ADMIN_V2_CAMPAIGN_SEND_BACK_NOTE_MAX_LENGTH,
  })
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : '',
  )
  @IsNotEmpty({ message: ADMIN_V2_CAMPAIGN_SEND_BACK_NOTE_REQUIRED_MESSAGE })
  @MaxLength(ADMIN_V2_CAMPAIGN_SEND_BACK_NOTE_MAX_LENGTH)
  note: string = '';

  @ApiPropertyOptional({
    description:
      'The updated_at of the campaign version the reviewer saw. Refused (409 CAMPAIGN_CHANGED) if the campaign changed since.',
    example: '2026-10-30T09:00:00.000Z',
  })
  @IsOptional()
  @IsISO8601({ strict: true })
  expected_updated_at?: string;
}

/** Body of `POST /admin/notification-campaigns/:id/retract`. */
export class RetractNotificationCampaignDto {
  @ApiProperty({
    description: 'Why the update is being taken down. Staff-only.',
    example: 'Shop list was wrong',
    maxLength: CAMPAIGN_RETRACT_REASON_MAX,
  })
  @IsString()
  @MinLength(1)
  @MaxLength(CAMPAIGN_RETRACT_REASON_MAX)
  reason!: string;
}
