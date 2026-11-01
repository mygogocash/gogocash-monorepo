import {
  Controller,
  Get,
  Optional,
  Put,
  Param,
  Query,
  Body,
  Req,
  UseGuards,
} from '@nestjs/common';
import { Request } from 'express';
import { ApiBearerAuth, ApiSecurity, ApiTags } from '@nestjs/swagger';
import { AuthAdminGuard } from '../jwt-auth-admin.guard';
import { RolesGuard } from '../roles.guard';
import { Roles } from '../roles.decorator';
import { AdminScopeService } from '../scope/admin-scope.service';
import { HQ_ACCESS } from '../scope/admin-geo-scope';
import { CreditScoresService } from './credit-scores.service';
import {
  CreditScoreHistoryQueryDto,
  CreditScoreQueryDto,
  UpdateCreditScoreConfigDto,
  OverrideCreditScoreDto,
} from './dto/credit-score.dto';
import { requireAdminActor } from '../activity/admin-activity.actor';

@ApiTags('Admin Credit Scores')
@Controller('admin/credit-scores')
@UseGuards(AuthAdminGuard, RolesGuard)
@ApiSecurity('access-token')
@ApiBearerAuth()
export class CreditScoresController {
  constructor(
    private readonly creditScoresService: CreditScoresService,
    @Optional() private readonly adminScope?: AdminScopeService,
  ) {}

  private resolveAccess(req?: Request) {
    return this.adminScope
      ? this.adminScope.resolveFromRequest(req ?? {})
      : Promise.resolve(HQ_ACCESS);
  }

  @Roles('viewer')
  @Get()
  async findAll(@Query() query: CreditScoreQueryDto, @Req() req?: Request) {
    return this.creditScoresService.findAll(
      query,
      await this.resolveAccess(req),
    );
  }

  /**
   * #4361 (BE-02, page 25): members per credit tier for the list's own
   * query (paging ignored, `tier` left to the frames), with the list's tier
   * and market scope. Declared above `:userId`, which would otherwise take
   * `summary` as a member id.
   */
  @Roles('viewer')
  @Get('summary')
  async summary(@Query() query: CreditScoreQueryDto, @Req() req?: Request) {
    return this.creditScoresService.summary(
      query,
      await this.resolveAccess(req),
    );
  }

  @Roles('viewer')
  @Get('config')
  getConfig() {
    return this.creditScoresService.getConfig();
  }

  @Roles('superadmin')
  @Put('config')
  updateConfig(@Body() dto: UpdateCreditScoreConfigDto, @Req() req: Request) {
    return this.creditScoresService.updateConfig(dto, requireAdminActor(req));
  }

  @Roles('viewer')
  @Get(':userId')
  async getUserDetail(@Param('userId') userId: string, @Req() req?: Request) {
    return this.creditScoresService.getUserDetail(
      userId,
      await this.resolveAccess(req),
    );
  }

  @Roles('viewer')
  @Get(':userId/audit')
  async getAudit(@Param('userId') userId: string, @Req() req?: Request) {
    return this.creditScoresService.getAudit(
      userId,
      await this.resolveAccess(req),
    );
  }

  /**
   * #3480 (BE-25, board 3A): the member's credit score by Bangkok month, for
   * the Score history range filter. The audit route's guards, lookup and
   * market scope. Read only.
   */
  @Roles('viewer')
  @Get(':userId/history')
  async getScoreHistory(
    @Param('userId') userId: string,
    @Query() query: CreditScoreHistoryQueryDto,
    @Req() req?: Request,
  ) {
    return this.creditScoresService.getScoreHistory(
      userId,
      query,
      await this.resolveAccess(req),
    );
  }

  @Roles('approver')
  @Put(':userId/override')
  async override(
    @Param('userId') userId: string,
    @Body() dto: OverrideCreditScoreDto,
    @Req() req: Request,
  ) {
    return this.creditScoresService.override(
      userId,
      dto.newScore,
      dto.reason,
      requireAdminActor(req),
      await this.resolveAccess(req),
    );
  }
}
