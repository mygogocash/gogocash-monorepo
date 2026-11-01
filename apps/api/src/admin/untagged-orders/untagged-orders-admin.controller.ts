import {
  Body,
  Controller,
  ForbiddenException,
  Get,
  Patch,
  Req,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiSecurity, ApiTags } from '@nestjs/swagger';
import {
  IsBoolean,
  IsInt,
  IsOptional,
  Max,
  Min,
  ValidateIf,
} from 'class-validator';
import { Request } from 'express';

import { UntaggedOrderAlertSettingsService } from 'src/ops-alert/untagged-order-alert-settings.service';
import { UntaggedOrdersWeeklyService } from 'src/ops-alert/untagged-orders-weekly.service';
import { requireAdminActor } from '../activity/admin-activity.actor';
import { AdminActivityService } from '../activity/admin-activity.service';
import { AuthAdminGuard } from '../jwt-auth-admin.guard';
import { RequirePermission } from '../permissions.decorator';
import { Roles } from '../roles.decorator';
import { RolesGuard } from '../roles.guard';
import { isHqCountrySet } from '../scope/admin-geo-scope';
import { AdminScopeService } from '../scope/admin-scope.service';

export const UNTAGGED_ORDERS_HQ_ONLY =
  'Untagged orders are visible to head-office admins only.';

export class PatchUntaggedOrdersSettingsDto {
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(1000)
  weekly_threshold?: number;

  @IsOptional()
  @IsBoolean()
  alert_enabled?: boolean;

  /** At least one field must be present — enforced in the service too. */
  @ValidateIf((o: PatchUntaggedOrdersSettingsDto) => false)
  _requireOne?: never;
}

/**
 * #3130 slice C / #4955 — Conversion management → Untagged orders.
 *
 * Weekly counts: orders with no member tag, per shop per Bangkok ISO week.
 * Settings: HQ can change the alert level and email on/off (#4955); env is
 * the fallback until a document is saved.
 *
 * `viewer` for reads like held-conversions (#2889), HQ-only. Writes are
 * `approver` + conversion:manage.
 */
@ApiTags('admin')
@ApiBearerAuth()
@ApiSecurity('access-token')
@Controller('admin/untagged-orders')
@UseGuards(AuthAdminGuard, RolesGuard)
export class UntaggedOrdersAdminController {
  constructor(
    private readonly untagged: UntaggedOrdersWeeklyService,
    private readonly alertSettings: UntaggedOrderAlertSettingsService,
    private readonly adminScope: AdminScopeService,
    private readonly adminActivity: AdminActivityService,
  ) {}

  @Roles('viewer')
  @Get('weekly')
  async weekly(@Req() request: Request) {
    await this.requireHq(request);
    return this.untagged.weeklyReport();
  }

  /** #4955 — alert level and on/off (stored, else env fallback). */
  @Roles('viewer')
  @Get('settings')
  async getSettings(@Req() request: Request) {
    await this.requireHq(request);
    return this.alertSettings.read();
  }

  @Roles('approver')
  @RequirePermission('conversion:manage')
  @Patch('settings')
  async patchSettings(
    @Body() body: PatchUntaggedOrdersSettingsDto,
    @Req() request: Request,
  ) {
    await this.requireHq(request);
    const actor = requireAdminActor(request);
    const before = await this.alertSettings.read();
    const after = await this.alertSettings.update(
      {
        weekly_threshold: body.weekly_threshold,
        alert_enabled: body.alert_enabled,
      },
      actor.id,
    );
    await this.adminActivity.append({
      actor_type: 'admin',
      actor_id: actor.id,
      actor_label: actor.label,
      action: 'untagged_orders.settings_updated',
      entity_type: 'untagged_order_alert_settings',
      entity_id: 'singleton',
      summary: 'Updated untagged-order alert settings',
      metadata: {
        before: {
          weekly_threshold: before.weekly_threshold,
          alert_enabled: before.alert_enabled,
          source: before.source,
        },
        after: {
          weekly_threshold: after.weekly_threshold,
          alert_enabled: after.alert_enabled,
          source: after.source,
        },
      },
    });
    return after;
  }

  private async requireHq(request: Request): Promise<void> {
    const access = await this.adminScope.resolveFromRequest(request);
    if (!isHqCountrySet(access.countrySet)) {
      throw new ForbiddenException(UNTAGGED_ORDERS_HQ_ONLY);
    }
  }
}
