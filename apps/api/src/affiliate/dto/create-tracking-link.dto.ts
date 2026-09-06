import { ApiProperty } from '@nestjs/swagger';
import { IsEnum, IsInt, IsString, MaxLength, Min } from 'class-validator';

import type { NetworkSource } from '../affiliate-provider.interface';

const NETWORK_SOURCES: readonly NetworkSource[] = [
  'involve',
  'optimise',
  'accesstrade',
  'impact',
] as const;


export class CreateTrackingLinkDto {
  @IsEnum(NETWORK_SOURCES)
  @ApiProperty({ enum: NETWORK_SOURCES })
  source: NetworkSource;

  @IsInt()
  @Min(1)
  offer_id: number;

  @IsInt()
  @Min(1)
  merchant_id: number;

  @IsString()
  @MaxLength(2048)
  deeplink: string;
}
