import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsIn, IsOptional, IsString, Length, Matches } from 'class-validator';

import {
  PLAY_INTEGRITY_ACTIONS,
  type PlayIntegrityActionName,
} from '../play-integrity-actions';

export class PlayIntegrityChallengeDto {
  @ApiProperty({ enum: PLAY_INTEGRITY_ACTIONS })
  @IsString()
  @IsIn(PLAY_INTEGRITY_ACTIONS)
  action!: PlayIntegrityActionName;

  /**
   * The Idempotency-Key the guarded request will carry, when the client has
   * one already. The nonce is then refused on any other command. Same charset
   * as the withdraw service accepts for the header.
   */
  @ApiPropertyOptional({ minLength: 8, maxLength: 128 })
  @IsOptional()
  @IsString()
  @Length(8, 128)
  @Matches(/^[A-Za-z0-9._:-]+$/)
  idempotency_key?: string;
}
