import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  ArrayUnique,
  IsArray,
  IsIn,
  IsMongoId,
  Matches,
  ValidateNested,
} from 'class-validator';
import {
  ADMIN_V2_BRAND_JOIN_BAD_COUNTRY_MESSAGE,
  ADMIN_V2_BRAND_JOIN_BAD_REQUEST_ID_MESSAGE,
  ADMIN_V2_BRAND_JOIN_DUPLICATE_COUNTRY_MESSAGE,
  ADMIN_V2_BRAND_JOIN_PICKS_MAX,
  ADMIN_V2_BRAND_JOIN_REQUEST_ID_PATTERN,
  ADMIN_V2_BRAND_MATCH_BAD_CAMPAIGN_ID_MESSAGE,
  ADMIN_V2_BRAND_MATCH_CAMPAIGN_ID_MAX_LENGTH,
  ADMIN_V2_BRAND_MATCH_PARTNERS,
  type AdminV2BrandJoinPick,
  type AdminV2BrandJoinRequest,
  type AdminV2BrandMatchPartner,
} from '@gogocash/contracts';

const CAMPAIGN_ID = new RegExp(
  `^[0-9]{1,${ADMIN_V2_BRAND_MATCH_CAMPAIGN_ID_MAX_LENGTH}}$`,
);
const COUNTRY = /^[A-Z]{2}$/;
const REQUEST_ID = new RegExp(ADMIN_V2_BRAND_JOIN_REQUEST_ID_PATTERN);

/** One pick: the brand the link joins in one country. */
export class BrandJoinPickDto implements AdminV2BrandJoinPick {
  /** ISO-2, uppercase, as the brand match lists the campaign's countries. */
  @Matches(COUNTRY, { message: ADMIN_V2_BRAND_JOIN_BAD_COUNTRY_MESSAGE })
  country!: string;

  @IsMongoId()
  brand_id!: string;
}

/**
 * `POST /admin/brand-join` (#5486 slice C). Any other key, here or in a
 * pick, is 400. `@Matches` refuses a value that is not a string, so each
 * pattern's message comes once.
 */
export class BrandJoinDto implements AdminV2BrandJoinRequest {
  @IsIn([...ADMIN_V2_BRAND_MATCH_PARTNERS])
  partner!: AdminV2BrandMatchPartner;

  /** Find's `campaign_id`: the partner's numeric offer id. */
  @Matches(CAMPAIGN_ID, {
    message: ADMIN_V2_BRAND_MATCH_BAD_CAMPAIGN_ID_MESSAGE,
  })
  campaign_id!: string;

  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(ADMIN_V2_BRAND_JOIN_PICKS_MAX)
  @ArrayUnique(
    (pick: unknown) =>
      typeof pick === 'object' && pick !== null
        ? (pick as { country?: unknown }).country
        : pick,
    { message: ADMIN_V2_BRAND_JOIN_DUPLICATE_COUNTRY_MESSAGE },
  )
  @ValidateNested({ each: true })
  @Type(() => BrandJoinPickDto)
  picks!: BrandJoinPickDto[];

  @Matches(REQUEST_ID, { message: ADMIN_V2_BRAND_JOIN_BAD_REQUEST_ID_MESSAGE })
  request_id!: string;
}
