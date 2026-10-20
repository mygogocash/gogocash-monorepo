import {
  Controller,
  Get,
  Optional,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import type { Request } from 'express';
import { ApiBearerAuth, ApiSecurity, ApiTags } from '@nestjs/swagger';
import { RateLimit } from 'src/auth/rate-limit.decorator';
import { RateLimitGuard } from 'src/auth/rate-limit.guard';
import { AdminActivityService } from '../activity/admin-activity.service';
import { recordAdminRead } from '../activity/admin-activity-read';
import { AuthAdminGuard } from '../jwt-auth-admin.guard';
import { Roles } from '../roles.decorator';
import { RolesGuard } from '../roles.guard';
import { AdminScopeService } from '../scope/admin-scope.service';
import { HQ_ACCESS } from '../scope/admin-geo-scope';
import { TrackingLinksQueryDto } from './dto/tracking-links-query.dto';
import { TrackingLinksService } from './tracking-links.service';

@ApiTags('Admin Tracking Links')
@Controller('admin/tracking-links')
// Same floor and rate limit as the withdraw queue, which already shows these
// members' emails to viewers; every read is written to the access log.
@UseGuards(AuthAdminGuard, RolesGuard, RateLimitGuard)
@RateLimit({ windowMs: 60_000, max: 60 })
@Roles('viewer')
@ApiSecurity('access-token')
@ApiBearerAuth()
export class TrackingLinksController {
  constructor(
    private readonly trackingLinks: TrackingLinksService,
    private readonly adminActivity: AdminActivityService,
    @Optional() private readonly adminScope?: AdminScopeService,
  ) {}

  @Get()
  async list(@Query() query: TrackingLinksQueryDto, @Req() req?: Request) {
    const access = this.adminScope
      ? await this.adminScope.resolveFromRequest(req ?? {})
      : HQ_ACCESS;
    const result = await this.trackingLinks.list(query, access);
    await recordAdminRead(this.adminActivity, req, {
      action: 'tracking_link.list_viewed',
      entity_type: 'tracking_link',
      summary: 'Viewed member tracking links',
      search: query.search,
      result,
      subjectField: 'user_id',
    });
    return result;
  }
}
