import { IsOptional, IsString, IsNumberString } from 'class-validator';
import { ApiPropertyOptional } from '@nestjs/swagger';

export class ReferralQueryDto {
  @ApiPropertyOptional({ description: 'Page number', default: '1' })
  @IsOptional()
  @IsNumberString()
  page?: string;

  @ApiPropertyOptional({ description: 'Items per page', default: '20' })
  @IsOptional()
  @IsNumberString()
  limit?: string;

  @ApiPropertyOptional({ description: 'Search by email or username' })
  @IsOptional()
  @IsString()
  search?: string;

  /*
   * Narrows the list to the friends one member invited — what the Referrals
   * tab on a user's own page reads. Same rows, same joins, same market clause;
   * only the inviter changes, so the two screens cannot report different
   * figures for one friend.
   */
  @ApiPropertyOptional({ description: 'Only friends invited by this user id' })
  @IsOptional()
  @IsString()
  inviter_id?: string;
}

/**
 * The payout ledger's query. One search box takes either an order number or a
 * user id, because support is handed one or the other and should not have to
 * know which field it belongs in.
 */
export class ReferralPayoutQueryDto {
  @ApiPropertyOptional({ description: 'Page number', default: '1' })
  @IsOptional()
  @IsNumberString()
  page?: string;

  @ApiPropertyOptional({ description: 'Items per page (max 1000)' })
  @IsOptional()
  @IsNumberString()
  limit?: string;

  @ApiPropertyOptional({ description: 'A conversion id or a user id' })
  @IsOptional()
  @IsString()
  search?: string;

  @ApiPropertyOptional({ description: 'Paid on or after, YYYY-MM-DD' })
  @IsOptional()
  @IsString()
  from?: string;

  @ApiPropertyOptional({ description: 'Paid on or before, YYYY-MM-DD' })
  @IsOptional()
  @IsString()
  to?: string;
}
