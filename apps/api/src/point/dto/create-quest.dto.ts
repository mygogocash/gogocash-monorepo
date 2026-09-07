import { ApiProperty, PickType } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  IsArray,
  IsBoolean,
  IsDate,
  IsIn,
  IsInt,
  IsMongoId,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  MinLength,
  Min,
  ValidateNested,
} from 'class-validator';
export { UpdateQuestTasksDto } from './quest-task.dto';

export class CreateQuestDto {
  @ApiProperty({ example: '', required: false })
  @IsOptional()
  @IsString()
  _id?: string;

  /**
   * What KIND of campaign this is — see `quest-type.ts`.
   *
   * Read only when CREATING. The kind is fixed at creation, because
   * relabelling a live GGQ as a sponsor quest would exempt it from the window
   * rule and let two monthly campaigns run at once. An edit that sends this
   * is ignored rather than refused: older admin builds do not send it at all,
   * and a refusal would break them.
   */
  @ApiProperty({ enum: ['ggq', 'sponsor'], required: false })
  @IsOptional()
  @IsIn(['ggq', 'sponsor'])
  quest_type?: 'ggq' | 'sponsor';

  /**
   * One line for the customer's quest card, per language. Absent leaves what
   * is stored alone; an empty string is the operator clearing the box.
   */
  @ApiProperty({ required: false, maxLength: 160 })
  @IsOptional()
  @IsString()
  @MaxLength(160)
  description_en?: string;

  @ApiProperty({ required: false, maxLength: 160 })
  @IsOptional()
  @IsString()
  @MaxLength(160)
  description_th?: string;

  @ApiProperty({ example: 'quest-media:8c296a30-53c0-4de6-87df-b99d984d791a' })
  @IsString()
  @Matches(/^[A-Za-z0-9][A-Za-z0-9:._/-]{7,255}$/)
  request_key: string;

  @ApiProperty({ example: 0 })
  @Type(() => Number)
  @IsInt()
  @Min(0)
  campaign_revision: number;

  @ApiProperty({ example: 0 })
  @Type(() => Number)
  @IsInt()
  @Min(0)
  expected_config_revision: number;

  @ApiProperty({
    example: 'quest-media-qa:2026-07-17-unique-marker',
    required: false,
  })
  @IsOptional()
  @IsString()
  @Matches(/^quest-media-qa:[A-Za-z0-9._:-]{8,180}$/)
  qa_marker?: string;

  @ApiProperty({ required: false, writeOnly: true })
  @IsOptional()
  @IsString()
  @MinLength(32)
  @MaxLength(256)
  qa_cleanup_nonce?: string;

  @ApiProperty({ example: 'GGQ August 2026', required: false })
  @IsOptional()
  @IsString()
  @MaxLength(120)
  name?: string;

  @ApiProperty({ example: '2024-01-01' })
  @Type(() => Date)
  @IsDate()
  start_date: Date;

  @ApiProperty({ example: '2024-01-31' })
  @Type(() => Date)
  @IsDate()
  end_date: Date;

  /*
    The three social links are OPTIONAL. The Quest schema stores all of them
    as `required: false`, the admin form marks none of them with an asterisk,
    and a quest saves perfectly well without any of them.

    `@IsString()` alone did not say that: it demands the FIELD BE PRESENT and
    only tolerates an empty string. That is why all three appeared in the wall
    of "must be a string" errors on 31 August — the multipart body had arrived
    unparsed, so they were absent rather than empty, and the operator was told
    three optional fields were required.

    Absent and empty stay DIFFERENT downstream: an omitted field leaves the
    stored link untouched, an empty string is the operator clearing it.
  */
  @ApiProperty({ example: '', required: false })
  @IsOptional()
  @IsString()
  facebook_post?: string;

  @ApiProperty({ example: '', required: false })
  @IsOptional()
  @IsString()
  facebook_page?: string;

  @ApiProperty({ example: '', required: false })
  @IsOptional()
  @IsString()
  line?: string;
}

/**
 * Existing quest campaign edits take their identity from the URL and expose
 * only operator-editable campaign fields. `_id` is deliberately excluded from
 * this multipart body contract. The optional QA marker/nonce pair is accepted
 * only so the staging-only acceptance harness can exercise this exact PATCH
 * route; PointService rejects it unless the guarded QA mode is enabled.
 */
export class UpdateQuestCampaignDto extends PickType(CreateQuestDto, [
  'request_key',
  'campaign_revision',
  'expected_config_revision',
  'qa_marker',
  'qa_cleanup_nonce',
  // The admin form sends `name` whenever the quest has one, and PointService
  // reads it on this route. Omitting it here meant forbidNonWhitelisted
  // rejected every edit of a NAMED quest with "property name should not
  // exist", so a campaign could be created but never edited again.
  'name',
  // Same trap as `name`, twice over. The admin form sends `quest_type` for a
  // sponsor quest and the card lines whenever those boxes have content, and
  // the global pipe runs forbidNonWhitelisted — so omitting either here
  // refuses every edit of a sponsor quest and every edit of the card copy.
  //
  // `quest_type` is accepted and then IGNORED on an edit: the kind is fixed at
  // creation (see PointService). Tolerating the field beats refusing it — an
  // admin build that sends what it was given must still be able to save.
  'quest_type',
  'description_en',
  'description_th',
  'start_date',
  'end_date',
  'facebook_post',
  'facebook_page',
  'line',
] as const) {}

export class QuestMediaQaCleanupDto {
  @ApiProperty({ example: '66a8a48f2c8de0e641e17424' })
  @IsMongoId()
  quest_id: string;

  @ApiProperty({ example: 'quest-media:qa:2026-07-17-command' })
  @IsString()
  @Matches(/^quest-media:qa:[A-Za-z0-9._:-]{8,180}$/)
  request_key: string;

  @ApiProperty({ example: 'quest-media-qa:2026-07-17-unique-marker' })
  @IsString()
  @Matches(/^quest-media-qa:[A-Za-z0-9._:-]{8,180}$/)
  qa_marker: string;

  @ApiProperty({ writeOnly: true })
  @IsString()
  @MinLength(32)
  @MaxLength(256)
  cleanup_nonce: string;
}

export class CloseQuestDto {
  @ApiProperty({ example: '66a8a48f2c8de0e641e17424' })
  @IsMongoId()
  quest_id: string;

  @ApiProperty({ example: 0 })
  @Type(() => Number)
  @IsInt()
  @Min(0)
  expected_campaign_revision: number;

  @ApiProperty({ example: 'close', enum: ['close'] })
  @IsString()
  @IsNotEmpty()
  @IsIn(['close'])
  status: 'close';
}

export class QuestRewardDto {
  @ApiProperty({ example: 1 })
  @IsInt()
  @Min(1)
  @Max(1000)
  rank: number;

  @ApiProperty({ example: 1200 })
  @IsNumber()
  @Min(0)
  @Max(1000000)
  reward: number;

  @ApiProperty({ example: 'THB', required: false })
  @IsOptional()
  @IsString()
  @MaxLength(12)
  currency?: string;
}

export class UpdateQuestRewardsDto {
  @ApiProperty({ example: 0 })
  @Type(() => Number)
  @IsInt()
  @Min(0)
  expected_config_revision: number;

  @ApiProperty({ type: [QuestRewardDto] })
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => QuestRewardDto)
  rewards: QuestRewardDto[];

  @ApiProperty({
    example: 'after_days',
    required: false,
    enum: ['manual', 'campaign_end', 'after_days'],
  })
  @IsOptional()
  @IsIn(['manual', 'campaign_end', 'after_days'])
  reward_distribution_mode?: 'manual' | 'campaign_end' | 'after_days';

  @ApiProperty({ example: 7, required: false })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(365)
  @Type(() => Number)
  reward_distribution_delay_days?: number;

  /**
   * Required only when the campaign is already running. `expected_config_revision`
   * stops a lost update; this stops an unconsidered one — entrants are already
   * competing for these amounts, and the banner artwork still shows the old ones.
   */
  @ApiProperty({
    example: true,
    required: false,
    description:
      'Acknowledge that changing reward tiers mid-campaign changes what entrants are competing for.',
  })
  @IsOptional()
  @IsBoolean()
  acknowledge_live_reward_change?: boolean;
}

export class CreateQuestRevisionDto {
  @ApiProperty({ example: 'quest-revision:2026-08-launch' })
  @IsString()
  @Matches(/^[A-Za-z0-9][A-Za-z0-9:._/-]{7,255}$/)
  request_key: string;

  @ApiProperty({ example: 0 })
  @Type(() => Number)
  @IsInt()
  @Min(0)
  expected_campaign_revision: number;

  @ApiProperty({ example: 0 })
  @Type(() => Number)
  @IsInt()
  @Min(0)
  expected_config_revision: number;

  @ApiProperty({ example: '2026-08-01T00:00:00.000+07:00' })
  @Type(() => Date)
  @IsDate()
  start_date: Date;

  @ApiProperty({ example: '2026-08-31T23:59:59.999+07:00' })
  @Type(() => Date)
  @IsDate()
  end_date: Date;

  @ApiProperty({ example: 'Prepare the next monthly campaign.' })
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @MinLength(4)
  @MaxLength(500)
  reason: string;
}

export class PublishQuestRevisionDto {
  @ApiProperty({ example: 'quest-publish:2026-08-launch' })
  @IsString()
  @Matches(/^[A-Za-z0-9][A-Za-z0-9:._/-]{7,255}$/)
  request_key: string;

  @ApiProperty({ example: 0 })
  @Type(() => Number)
  @IsInt()
  @Min(0)
  expected_campaign_revision: number;

  @ApiProperty({ example: 0 })
  @Type(() => Number)
  @IsInt()
  @Min(0)
  expected_config_revision: number;
}
