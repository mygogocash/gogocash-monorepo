import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsBoolean, IsOptional } from 'class-validator';

/** Body for POST /admin/sponsors/missions/:id/live (#2464). */
export class SponsorMissionLiveDto {
  @ApiPropertyOptional({
    description:
      'Superadmin-only unpaid-slot live exception. When true, audit is written.',
  })
  @IsOptional()
  @IsBoolean()
  exception?: boolean;
}
