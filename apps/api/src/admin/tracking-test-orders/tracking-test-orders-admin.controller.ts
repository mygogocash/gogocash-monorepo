import {
  Body,
  Controller,
  ForbiddenException,
  Get,
  Param,
  Patch,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiSecurity, ApiTags } from '@nestjs/swagger';
import { Request } from 'express';

import { requireAdminActor } from '../activity/admin-activity.actor';
import { AdminActivityService } from '../activity/admin-activity.service';
import { AuthAdminGuard } from '../jwt-auth-admin.guard';
import { Roles } from '../roles.decorator';
import { RolesGuard } from '../roles.guard';
import { isHqCountrySet } from '../scope/admin-geo-scope';
import { AdminScopeService } from '../scope/admin-scope.service';
import {
  CreateTrackingTestOrderDto,
  UpdateTrackingTestOrderResultDto,
} from './dto/tracking-test-order.dto';
import type { TrackingTestOrderResult } from './schemas/tracking-test-order.schema';
import { TrackingTestOrdersService } from './tracking-test-orders.service';

const TRACKING_TEST_ORDERS_HQ_ONLY =
  'The test-order log is for head-office admins only.';

/** The labels the admin shows, so the activity log reads the same words. */
const RESULT_LABEL: Record<TrackingTestOrderResult, string> = {
  waiting: 'Waiting',
  tracked: 'Tracked',
  not_tracked: 'Not tracked',
};

/**
 * #3133 B4: the admin test-order log. HQ only, because the test purchases are
 * planned centrally for the top shops.
 * - list: `viewer`.
 * - record and set a result: `support` (Editor) and up. Who is the signed-in
 *   admin, from the token. Every write is in the admin activity log.
 */
@ApiTags('admin')
@ApiBearerAuth()
@ApiSecurity('access-token')
@Controller('admin/tracking-test-orders')
@UseGuards(AuthAdminGuard, RolesGuard)
export class TrackingTestOrdersAdminController {
  constructor(
    private readonly testOrders: TrackingTestOrdersService,
    private readonly adminScope: AdminScopeService,
    private readonly adminActivity: AdminActivityService,
  ) {}

  @Roles('viewer')
  @Get()
  async list(@Req() request: Request, @Query('limit') limitRaw?: string) {
    await this.requireHq(request);
    const limit = Number.parseInt(String(limitRaw ?? ''), 10);
    return {
      items: await this.testOrders.list(
        Number.isFinite(limit) ? limit : undefined,
      ),
    };
  }

  @Roles('support')
  @Post()
  async record(
    @Body() body: CreateTrackingTestOrderDto,
    @Req() request: Request,
  ) {
    await this.requireHq(request);
    const actor = requireAdminActor(request);
    const created = await this.testOrders.record(body, actor);
    await this.adminActivity.append({
      actor_type: 'admin',
      actor_id: actor.id,
      actor_label: actor.label,
      action: 'tracking_test_order.recorded',
      entity_type: 'tracking_test_order',
      entity_id: created.id,
      summary: `Recorded ${created.platform === 'ios' ? 'an iPhone' : 'an Android'} test order at ${created.shop_name}`,
      metadata: {
        platform: created.platform,
        app_version: created.app_version,
        result: created.result,
      },
    });
    return created;
  }

  @Roles('support')
  @Patch(':id/result')
  async updateResult(
    @Param('id') id: string,
    @Body() body: UpdateTrackingTestOrderResultDto,
    @Req() request: Request,
  ) {
    await this.requireHq(request);
    const actor = requireAdminActor(request);
    const updated = await this.testOrders.updateResult(id, body, actor);
    await this.adminActivity.append({
      actor_type: 'admin',
      actor_id: actor.id,
      actor_label: actor.label,
      action: 'tracking_test_order.result_updated',
      entity_type: 'tracking_test_order',
      entity_id: updated.id,
      summary: `Set the test order at ${updated.shop_name} to ${RESULT_LABEL[updated.result]}`,
      metadata: {
        result: updated.result,
        // Logged only when the body had the key: the link, or null once cleared.
        ...(body.conversion_id === undefined
          ? {}
          : { conversion_id: updated.conversion_id ?? null }),
      },
    });
    return updated;
  }

  private async requireHq(request: Request): Promise<void> {
    const access = await this.adminScope.resolveFromRequest(request);
    if (!isHqCountrySet(access.countrySet)) {
      throw new ForbiddenException(TRACKING_TEST_ORDERS_HQ_ONLY);
    }
  }
}
