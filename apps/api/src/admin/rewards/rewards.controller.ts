import {
  Controller,
  Get,
  Optional,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { Request } from 'express';
import { ApiBearerAuth, ApiSecurity, ApiTags } from '@nestjs/swagger';
import { Allow, IsOptional, IsString, MaxLength } from 'class-validator';
import { ApiPropertyOptional } from '@nestjs/swagger';
import { ADMIN_V2_REWARD_HISTORY_STATUSES } from '@gogocash/contracts';

import { AuthAdminGuard } from '../jwt-auth-admin.guard';
import { RolesGuard } from '../roles.guard';
import { Roles } from '../roles.decorator';
import { AdminScopeService } from '../scope/admin-scope.service';
import { requireAdminAccess } from '../scope/require-admin-access';
import { RewardsService } from './rewards.service';

/** Query of `GET /admin/rewards`. The service validates every value. */
export class RewardHistoryQueryDto {
  @ApiPropertyOptional({ default: '1' })
  @IsOptional()
  @IsString()
  @MaxLength(6)
  page?: string;

  @ApiPropertyOptional({ default: '20', description: 'At most 100' })
  @IsOptional()
  @IsString()
  @MaxLength(4)
  limit?: string;

  @ApiPropertyOptional({ description: '24-character member ID' })
  @IsOptional()
  @IsString()
  @MaxLength(24)
  user?: string;

  @ApiPropertyOptional({
    description:
      '24-character ID of the admin who gave it, from GET /admin/rewards/givers',
  })
  @IsOptional()
  @IsString()
  @MaxLength(24)
  given_by?: string;

  @ApiPropertyOptional({
    description:
      'Part of a username, member ID, reason or reference; case-insensitive',
    maxLength: 100,
  })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  q?: string;

  @ApiPropertyOptional({ enum: ['giveaway', 'prize', 'compensation'] })
  @IsOptional()
  @IsString()
  @MaxLength(20)
  kind?: string;

  @ApiPropertyOptional({ description: 'ISO date, inclusive' })
  @IsOptional()
  @IsString()
  @MaxLength(40)
  from?: string;

  @ApiPropertyOptional({ description: 'ISO date, inclusive' })
  @IsOptional()
  @IsString()
  @MaxLength(40)
  to?: string;

  /**
   * #3504 S2b: allowed as sent and read by the service, so any value that is
   * not one of the contract's words answers its one 400 message.
   */
  @ApiPropertyOptional({
    enum: [...ADMIN_V2_REWARD_HISTORY_STATUSES],
    default: 'given',
    description:
      'given (the default: the rewards given), the later payouts scheduled, cancelled, not_given or failed, or all',
  })
  @Allow()
  status?: unknown;
}

/**
 * #3483: Rewards and compensation history, from the server, for every admin.
 * Read only; `viewer` with the same geo scope as the wallet routes.
 */
@ApiTags('Admin Rewards')
@Controller('admin/rewards')
@UseGuards(AuthAdminGuard, RolesGuard)
@ApiSecurity('access-token')
@ApiBearerAuth()
export class RewardsController {
  constructor(
    private readonly rewardsService: RewardsService,
    @Optional() private readonly adminScope?: AdminScopeService,
  ) {}

  /**
   * #4177: the totals above the list: this Bangkok month and year, per
   * currency and reward type. Same rows, `viewer` floor and geo scope as the
   * list; it takes no filters.
   */
  @Roles('viewer')
  @Get('summary')
  async summary(@Req() req?: Request) {
    // #5862 R-L7: no scope service is a 403, never head office.
    const access = await requireAdminAccess(this.adminScope, req ?? {});
    return this.rewardsService.summary(access);
  }

  @Roles('viewer')
  @Get()
  async listHistory(
    @Query() query: RewardHistoryQueryDto,
    @Req() req?: Request,
  ) {
    // #5862 R-L7: no scope service is a 403, never head office.
    const access = await requireAdminAccess(this.adminScope, req ?? {});
    return this.rewardsService.listHistory(query ?? {}, access);
  }

  /**
   * #4178: the admins who gave a reward this admin can see, for the Given by
   * filter. IDs and usernames only, never an email. Same role and geo scope as
   * the history.
   */
  @Roles('viewer')
  @Get('givers')
  async listGivers(@Req() req?: Request) {
    // #5862 R-L7: no scope service is a 403, never head office.
    const access = await requireAdminAccess(this.adminScope, req ?? {});
    return this.rewardsService.listGivers(access);
  }
}
