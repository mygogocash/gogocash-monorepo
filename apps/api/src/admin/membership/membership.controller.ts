import {
  Controller,
  ForbiddenException,
  Get,
  Optional,
  Post,
  Put,
  Delete,
  Param,
  Query,
  Body,
  Req,
  UseGuards,
} from '@nestjs/common';
import type { Request } from 'express';
import { ApiBearerAuth, ApiSecurity, ApiTags } from '@nestjs/swagger';
import { AuthAdminGuard } from '../jwt-auth-admin.guard';
import { RolesGuard } from '../roles.guard';
import { Roles } from '../roles.decorator';
import { requireAdminActor } from '../activity/admin-activity.actor';
import { MembershipService } from './membership.service';
import { MembershipSummaryService } from './membership-summary.service';
import { AdminScopeService } from '../scope/admin-scope.service';
import {
  ADMIN_GEO_OUT_OF_SCOPE,
  HQ_ACCESS,
  type AdminGeoAccess,
} from '../scope/admin-geo-scope';
import {
  MembershipQueryDto,
  CreateMembershipTierDto,
  UpdateMembershipTierDto,
  ChangeTierDto,
  CancelMembershipDto,
} from './dto/membership.dto';

@ApiTags('Admin Membership')
@Controller('admin/membership')
@UseGuards(AuthAdminGuard, RolesGuard)
@Roles('superadmin') // membership tier / pricing config
@ApiSecurity('access-token')
@ApiBearerAuth()
export class MembershipController {
  constructor(
    private readonly membershipService: MembershipService,
    private readonly summaryService: MembershipSummaryService,
    @Optional() private readonly adminScope?: AdminScopeService,
  ) {}

  /*
   * #4361: the scope of the membership counts (the summary, and the stats
   * since #5633). A session with no admin identity is refused first (401).
   * Without the scope service, or when the scope cannot be read, the call
   * fails: nothing is counted as head office (the list itself falls back to
   * head office, `resolveAccess` below).
   */
  private async requireMembershipSummaryAccess(
    req: Request,
  ): Promise<AdminGeoAccess> {
    requireAdminActor(req);
    if (!this.adminScope) {
      throw new ForbiddenException(
        'The membership counts are unavailable right now.',
      );
    }
    return this.adminScope.resolveFromRequest(req);
  }

  /*
   * #5633: the scope of a member write (change tier, cancel). A session with
   * no admin identity is refused first (401). Without the scope service the
   * call is refused with the out-of-scope 403: nothing is changed as head
   * office, as the subscription actions do (#5570).
   */
  private async requireMemberWriteAccess(
    req: Request,
  ): Promise<AdminGeoAccess> {
    requireAdminActor(req);
    if (!this.adminScope) {
      throw new ForbiddenException(ADMIN_GEO_OUT_OF_SCOPE);
    }
    return this.adminScope.resolveFromRequest(req);
  }

  private resolveAccess(req?: Request) {
    return this.adminScope
      ? this.adminScope.resolveFromRequest(req ?? {})
      : Promise.resolve(HQ_ACCESS);
  }

  /** Held to the admin's markets, as the list is (#5633). */
  @Get('stats')
  async getStats(@Req() req: Request) {
    return this.membershipService.getStats(
      await this.requireMembershipSummaryAccess(req),
    );
  }

  @Get('tiers')
  getTiers() {
    return this.membershipService.getTiers();
  }

  @Post('tiers')
  createTier(@Body() dto: CreateMembershipTierDto, @Req() req: Request) {
    return this.membershipService.createTier(dto, requireAdminActor(req));
  }

  @Put('tiers/:id')
  updateTier(
    @Param('id') id: string,
    @Body() dto: UpdateMembershipTierDto,
    @Req() req: Request,
  ) {
    return this.membershipService.updateTier(id, dto, requireAdminActor(req));
  }

  @Delete('tiers/:id')
  deleteTier(@Param('id') id: string, @Req() req: Request) {
    return this.membershipService.deleteTier(id, requireAdminActor(req));
  }

  @Get('users')
  async getMembers(@Query() query: MembershipQueryDto, @Req() req?: Request) {
    return this.membershipService.getMembers(
      query,
      await this.resolveAccess(req),
    );
  }

  /**
   * #4361 (BE-02, page 26): the Membership page's two frames for the list's
   * own query, paging ignored (`MembershipSummaryService.summary`): who left
   * this Bangkok month, and who was charged this month (null while the
   * GoGoPass billing record is not recording). The list's guards exactly:
   * the class's `superadmin`, no permission, no rate limit, not
   * MCP-readable, no read row. Declared above the `users/:userId` routes.
   */
  @Get('users/summary')
  async getMembersSummary(
    @Query() query: MembershipQueryDto,
    @Req() req: Request,
  ) {
    const access = await this.requireMembershipSummaryAccess(req);
    return this.summaryService.summary(query, access, new Date());
  }

  /** Held to the admin's markets, as the list is (#5633). */
  @Put('users/:userId/tier')
  async changeTier(
    @Param('userId') userId: string,
    @Body() dto: ChangeTierDto,
    @Req() req: Request,
  ) {
    return this.membershipService.changeTier(
      userId,
      dto.tierId,
      await this.requireMemberWriteAccess(req),
    );
  }

  /** Held to the admin's markets, as the list is (#5633). */
  @Put('users/:userId/cancel')
  async cancelMembership(
    @Param('userId') userId: string,
    @Body() dto: CancelMembershipDto,
    @Req() req: Request,
  ) {
    return this.membershipService.cancelMembership(
      userId,
      dto.reason,
      await this.requireMemberWriteAccess(req),
    );
  }
}
