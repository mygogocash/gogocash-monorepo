import { ApiProperty } from '@nestjs/swagger';
import {
  IsIn,
  IsMongoId,
  IsNotEmpty,
  IsString,
  Matches,
  MaxLength,
} from 'class-validator';

export const ADMIN_MYCASHBACK_CLAIM_CHANNELS = ['email', 'phone'] as const;
export type AdminMyCashbackClaimChannel =
  (typeof ADMIN_MYCASHBACK_CLAIM_CHANNELS)[number];

export class AdminMyCashbackClaimRequestDto {
  @ApiProperty()
  @IsMongoId()
  userId: string;

  @ApiProperty({ enum: ADMIN_MYCASHBACK_CLAIM_CHANNELS })
  @IsIn(ADMIN_MYCASHBACK_CLAIM_CHANNELS as unknown as string[])
  channel: AdminMyCashbackClaimChannel;

  @ApiProperty({
    description:
      'MyCashback email or phone. The code is sent to the MyCashback contact, not the GoGoCash profile field.',
  })
  @IsString()
  @IsNotEmpty()
  @MaxLength(320)
  target: string;
}

export class AdminMyCashbackClaimVerifyDto {
  @ApiProperty()
  @IsMongoId()
  userId: string;

  @ApiProperty({ enum: ADMIN_MYCASHBACK_CLAIM_CHANNELS })
  @IsIn(ADMIN_MYCASHBACK_CLAIM_CHANNELS as unknown as string[])
  channel: AdminMyCashbackClaimChannel;

  @ApiProperty()
  @IsString()
  @IsNotEmpty()
  @MaxLength(320)
  target: string;

  @ApiProperty({ description: '6-digit OTP' })
  @IsString()
  @Matches(/^\d{6}$/)
  code: string;
}
