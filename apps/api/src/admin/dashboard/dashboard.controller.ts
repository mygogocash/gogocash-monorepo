import {
  Controller,
  Get,
  Optional,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiSecurity, ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';
import { AuthAdminGuard } from '../jwt-auth-admin.guard';
import { RolesGuard } from '../roles.guard';
import { Roles } from '../roles.decorator';
import { HQ_ACCESS } from '../scope/admin-geo-scope';
import { AdminScopeService } from '../scope/admin-scope.service';
import { DashboardService } from './dashboard.service';
import { DashboardInsightsQueryDto } from './dto/dashboard-query.dto';

@ApiTags('Dashboard')
@Controller('admin/dashboard')
@UseGuards(AuthAdminGuard, RolesGuard)
@ApiSecurity('access-token')
@ApiBearerAuth()
export class DashboardController {
  constructor(
    private readonly dashboardService: DashboardService,
    @Optional() private readonly adminScope?: AdminScopeService,
  ) {}

  private resolveAccess(req?: Request) {
    return this.adminScope
      ? this.adminScope.resolveFromRequest(req ?? {})
      : Promise.resolve(undefined);
  }

  @Roles('viewer')
  @Get('stats')
  getStats(@Req() req?: Request) {
    return this.resolveAccess(req).then((access) =>
      access
        ? this.dashboardService.getStats(access)
        : this.dashboardService.getStats(),
    );
  }

  @Roles('viewer')
  @Get('summary')
  getSummary(@Req() req?: Request) {
    return this.resolveAccess(req).then((access) =>
      access
        ? this.dashboardService.getSummary(access)
        : this.dashboardService.getSummary(),
    );
  }

  @Roles('viewer')
  @Get('insights')
  getInsights(@Query() query: DashboardInsightsQueryDto, @Req() req?: Request) {
    return this.resolveAccess(req).then((access) =>
      this.dashboardService.getInsights(
        query.range,
        access ?? HQ_ACCESS,
        query.market,
        // #4366: GoGoCash's share only when the request asks for it.
        { share: query.include === 'share' },
      ),
    );
  }
}
