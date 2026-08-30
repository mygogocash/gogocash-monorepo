import { PUSH_TRANSPORTS, type PushTransport } from '@gogocash/contracts';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsIn, IsOptional, IsString, MaxLength } from 'class-validator';

/**
 * Body of the unregister call, sent on sign-out.
 *
 * Which identifier is required depends on `transport`, so — like the register
 * DTO — the pairing is enforced in `PushDeviceService` rather than here.
 *
 * Unregistering at sign-out is not housekeeping: a shared phone that keeps a
 * registration alive after the member signs out delivers the NEXT person's
 * balance and withdrawal notifications to the previous account's device.
 */
export class UnregisterPushDeviceDto {
  @ApiProperty({ enum: PUSH_TRANSPORTS })
  @IsIn(PUSH_TRANSPORTS)
  transport: PushTransport;

  @ApiPropertyOptional({ description: 'The expo push token to drop.' })
  @IsOptional()
  @IsString()
  @MaxLength(512)
  token?: string;

  @ApiPropertyOptional({
    description: 'The web subscription endpoint to drop.',
  })
  @IsOptional()
  @IsString()
  @MaxLength(2048)
  endpoint?: string;
}
