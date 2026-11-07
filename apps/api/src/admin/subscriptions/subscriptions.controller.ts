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
import {
  requireAdminActor,
  type AdminActor,
} from '../activity/admin-activity.actor';
import { SubscriptionsService } from './subscriptions.service';
import { AdminScopeService } from '../scope/admin-scope.service';
import {
  ADMIN_GEO_OUT_OF_SCOPE,
  HQ_ACCESS,
  assertCanMutateThbList,
  requireAdminGeoAccess,
  type AdminGeoAccess,
} from '../scope/admin-geo-scope';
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

  /*
   * #5570: the scope for the routes that read or change one member's
   * subscription. A session with no admin identity is refused first (401),
   * as a plan save is. Without the scope service the call is refused with
   * the out-of-scope 403: nothing is read or changed as head office, as the
   * membership counts do (#4361). The list, stats and plans keep
   * `resolveAccess` above.
   */
  private async requireSubscriptionAccess(
    req: Request,
  ): Promise<AdminGeoAccess> {
    requireAdminActor(req);
    if (!this.adminScope) {
      throw new ForbiddenException(ADMIN_GEO_OUT_OF_SCOPE);
    }
    return this.adminScope.resolveFromRequest(req);
  }

  /*
   * #5633: a plan stores no market; one plan list serves every market,
   * priced in THB unless a plan names another currency. #5287 (founder,
   * 6 Nov 2026): like the membership tiers, the plans are Thailand's, so
   * their create, edit and delete are for an admin whose markets include
   * Thailand (`assertCanMutateThbList`): head office, a region that includes
   * TH and a country team that includes TH. Refused before the service is
   * called, so nothing is read or written. A session with no admin identity
   * is refused first (401); no scope service, or a malformed scope, is
   * refused as `requireSubscriptionAccess` does, never run as head office.
   * Answers the signed-in admin, for the save's Platform activity event.
   */
  private async requireThbPlanWrite(req: Request): Promise<AdminActor> {
    const actor = requireAdminActor(req);
    const access = await this.requireSubscriptionAccess(req);
    requireAdminGeoAccess(access);
    assertCanMutateThbList(
      access,
      'Only admins whose markets include Thailand can change the subscription plans.',
    );
    return actor;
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

  /** Only an admin whose markets include TH: one THB plan list (#5287). */
  @Post('plans')
  async createPlan(
    @Body() dto: CreateSubscriptionPlanDto,
    @Req() req: Request,
  ) {
    return this.subscriptionsService.createPlan(
      dto,
      await this.requireThbPlanWrite(req),
    );
  }

  /** Only an admin whose markets include TH: one THB plan list (#5287). */
  @Put('plans/:id')
  async updatePlan(
    @Param('id') id: string,
    @Body() dto: UpdateSubscriptionPlanDto,
    @Req() req: Request,
  ) {
    return this.subscriptionsService.updatePlan(
      id,
      dto,
      await this.requireThbPlanWrite(req),
    );
  }

  /** Only an admin whose markets include TH: one THB plan list (#5287). */
  @Delete('plans/:id')
  async deletePlan(@Param('id') id: string, @Req() req: Request) {
    return this.subscriptionsService.deletePlan(
      id,
      await this.requireThbPlanWrite(req),
    );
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
  async getDetail(@Param('id') id: string, @Req() req: Request) {
    return this.subscriptionsService.getDetail(
      id,
      await this.requireSubscriptionAccess(req),
    );
  }

  /** Held to the admin's markets, as the list and the detail are (#5570). */
  @Put('subscriptions/:id/:action')
  async performAction(
    @Param('id') id: string,
    @Param('action') action: string,
    @Body() dto: SubscriptionActionDto,
    @Req() req: Request,
  ) {
    return this.subscriptionsService.performAction(
      id,
      action,
      await this.requireSubscriptionAccess(req),
      dto.days,
    );
  }
}
