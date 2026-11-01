import {
  Controller,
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
import { optionalAdminActor, requireAdminActor } from '../activity/admin-activity.actor';
import { MembershipService } from './membership.service';
import { AdminScopeService } from '../scope/admin-scope.service';
import { HQ_ACCESS } from '../scope/admin-geo-scope';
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
    @Optional() private readonly adminScope?: AdminScopeService,
  ) {}

  private resolveAccess(req?: Request) {
    return this.adminScope
      ? this.adminScope.resolveFromRequest(req ?? {})
      : Promise.resolve(HQ_ACCESS);
  }

  @Get('stats')
  getStats() {
    return this.membershipService.getStats();
  }

  @Get('tiers')
  getTiers() {
    return this.membershipService.getTiers();
  }

  @Post('tiers')
  createTier(@Body() dto: CreateMembershipTierDto, @Req() req: Request) {
    return this.membershipService.createTier(
      dto,
      optionalAdminActor(req),
    );
  }

  @Put('tiers/:id')
  updateTier(
    @Param('id') id: string,
    @Body() dto: UpdateMembershipTierDto,
    @Req() req: Request,
  ) {
    return this.membershipService.updateTier(
      id,
      dto,
      optionalAdminActor(req),
    );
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

  @Put('users/:userId/tier')
  changeTier(@Param('userId') userId: string, @Body() dto: ChangeTierDto) {
    return this.membershipService.changeTier(userId, dto.tierId);
  }

  @Put('users/:userId/cancel')
  cancelMembership(
    @Param('userId') userId: string,
    @Body() dto: CancelMembershipDto,
  ) {
    return this.membershipService.cancelMembership(userId, dto.reason);
  }
}
