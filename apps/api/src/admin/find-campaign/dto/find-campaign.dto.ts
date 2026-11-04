import { IsIn, IsNotEmpty, IsString, MaxLength } from 'class-validator';
import {
  ADMIN_V2_FIND_CAMPAIGN_LINK_MAX_LENGTH,
  ADMIN_V2_FIND_CAMPAIGN_PARTNERS,
  type AdminV2FindCampaignPartner,
} from '@gogocash/contracts';

export class FindCampaignDto {
  @IsIn([...ADMIN_V2_FIND_CAMPAIGN_PARTNERS])
  partner: AdminV2FindCampaignPartner;

  @IsString()
  @IsNotEmpty()
  @MaxLength(ADMIN_V2_FIND_CAMPAIGN_LINK_MAX_LENGTH)
  link: string;
}
