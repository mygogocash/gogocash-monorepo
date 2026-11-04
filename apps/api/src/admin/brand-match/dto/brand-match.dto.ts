import { Transform } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsIn,
  IsNotEmpty,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  ValidateIf,
} from 'class-validator';
import {
  ADMIN_V2_BRAND_MATCH_BAD_CAMPAIGN_ID_MESSAGE,
  ADMIN_V2_BRAND_MATCH_CAMPAIGN_ID_MAX_LENGTH,
  ADMIN_V2_BRAND_MATCH_NAME_MAX_LENGTH,
  ADMIN_V2_BRAND_MATCH_PARTNERS,
  ADMIN_V2_BRAND_MATCH_WEBSITE_MAX_LENGTH,
  ADMIN_V2_BRAND_MATCH_WEBSITES_MAX,
  type AdminV2BrandMatchPartner,
} from '@gogocash/contracts';

const CAMPAIGN_ID = new RegExp(
  `^[0-9]{1,${ADMIN_V2_BRAND_MATCH_CAMPAIGN_ID_MAX_LENGTH}}$`,
);

/** `POST /admin/brand-match` (#5486 slice B). Any other key is 400. */
export class BrandMatchDto {
  @IsIn([...ADMIN_V2_BRAND_MATCH_PARTNERS])
  partner: AdminV2BrandMatchPartner;

  /**
   * Find's `campaign_id`: the partner's numeric offer id. `@Matches` refuses
   * a value that is not a string, so the message comes once.
   */
  @Matches(CAMPAIGN_ID, {
    message: ADMIN_V2_BRAND_MATCH_BAD_CAMPAIGN_ID_MESSAGE,
  })
  campaign_id: string;

  /** Create new (4E, 4F): the typed brand name, trimmed. */
  @IsOptional()
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @IsNotEmpty()
  @MaxLength(ADMIN_V2_BRAND_MATCH_NAME_MAX_LENGTH)
  name?: string;

  /**
   * Create new: the typed shop website names; checked as hosts by the
   * service. Only absence skips the checks: null is 400, not "no websites"
   * (send [] for that).
   */
  @ValidateIf((dto: BrandMatchDto) => dto.websites !== undefined)
  @IsArray()
  @ArrayMaxSize(ADMIN_V2_BRAND_MATCH_WEBSITES_MAX)
  @IsString({ each: true })
  @MaxLength(ADMIN_V2_BRAND_MATCH_WEBSITE_MAX_LENGTH, { each: true })
  websites?: string[];
}
