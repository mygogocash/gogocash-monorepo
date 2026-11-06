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
import { requireAdminActor } from '../activity/admin-activity.actor';
import { SubscriptionsService } from './subscriptions.service';
import { AdminScopeService } from '../scope/admin-scope.service';
import { HQ_ACCESS } from '../scope/admin-geo-scope';
import {
  SubscriptionQueryDto,
  CreateSubscriptionPlanDto,
  UpdateSubscriptionPlanDto,
  SubscriptionActionDto,
} from './dto/subscription.dto';

@ApiTags('Admin Subscriptions')
@Controller('admin/subscription')
@UseGuards(AuthAdminGuard, RolesGuard)
@Roles('superadmin') // pricing/plan config + grant subscription days
@ApiSecurity('access-token')
@ApiBearerAuth()
export class SubscriptionsController {
  constructor(
    private readonly subscriptionsService: SubscriptionsService,
    @Optional() private readonly adminScope?: AdminScopeService,
  ) {}

  private resolveAccess(req?: Request) {
    return this.adminScope
      ? this.adminScope.resolveFromRequest(req ?? {})
      : Promise.resolve(HQ_ACCESS);
  }

  /** Held to the admin's markets, as the list is (#5286). */
  @Get('stats')
  async getStats(@Req() req?: Request) {
    return this.subscriptionsService.getStats(await this.resolveAccess(req));
  }

  /** Each plan's `subscriber_count` counts the admin's markets only (#5286). */
  @Get('plans')
  async getPlans(@Req() req?: Request) {
    return this.subscriptionsService.getPlans(await this.resolveAccess(req));
  }

  @Post('plans')
  createPlan(@Body() dto: CreateSubscriptionPlanDto, @Req() req: Request) {
    return this.subscriptionsService.createPlan(dto, requireAdminActor(req));
  }

  @Put('plans/:id')
  updatePlan(
    @Param('id') id: string,
    @Body() dto: UpdateSubscriptionPlanDto,
    @Req() req: Request,
  ) {
    return this.subscriptionsService.updatePlan(
      id,
      dto,
      requireAdminActor(req),
    );
  }

  @Delete('plans/:id')
  deletePlan(@Param('id') id: string, @Req() req: Request) {
    return this.subscriptionsService.deletePlan(id, requireAdminActor(req));
  }

  @Get('subscriptions')
  async getSubscriptions(
    @Query() query: SubscriptionQueryDto,
    @Req() req?: Request,
  ) {
    return this.subscriptionsService.getSubscriptions(
      query,
      await this.resolveAccess(req),
    );
  }

  @Get('subscriptions/:id')
  async getDetail(@Param('id') id: string, @Req() req?: Request) {
    return this.subscriptionsService.getDetail(
      id,
      await this.resolveAccess(req),
    );
  }

  /** Held to the admin's markets, as the list and the detail are (#5570). */
  @Put('subscriptions/:id/:action')
  async performAction(
    @Param('id') id: string,
    @Param('action') action: string,
    @Body() dto: SubscriptionActionDto,
    @Req() req?: Request,
  ) {
    return this.subscriptionsService.performAction(
      id,
      action,
      await this.resolveAccess(req),
      dto.days,
    );
  }
}
