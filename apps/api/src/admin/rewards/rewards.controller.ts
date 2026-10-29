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
import { IsOptional, IsString, MaxLength } from 'class-validator';
import { ApiPropertyOptional } from '@nestjs/swagger';

import { AuthAdminGuard } from '../jwt-auth-admin.guard';
import { RolesGuard } from '../roles.guard';
import { Roles } from '../roles.decorator';
import { AdminScopeService } from '../scope/admin-scope.service';
import { HQ_ACCESS } from '../scope/admin-geo-scope';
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
    const access = this.adminScope
      ? await this.adminScope.resolveFromRequest(req ?? {})
      : HQ_ACCESS;
    return this.rewardsService.summary(access);
  }

  @Roles('viewer')
  @Get()
  async listHistory(
    @Query() query: RewardHistoryQueryDto,
    @Req() req?: Request,
  ) {
    const access = this.adminScope
      ? await this.adminScope.resolveFromRequest(req ?? {})
      : HQ_ACCESS;
    return this.rewardsService.listHistory(query ?? {}, access);
  }
}
