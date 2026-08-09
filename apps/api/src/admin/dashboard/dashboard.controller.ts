import { Controller, Get, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiSecurity, ApiTags } from '@nestjs/swagger';
import { AuthAdminGuard } from '../jwt-auth-admin.guard';
import { RolesGuard } from '../roles.guard';
import { Roles } from '../roles.decorator';
import { DashboardService } from './dashboard.service';
import { DashboardInsightsQueryDto } from './dto/dashboard-query.dto';

@ApiTags('Dashboard')
@Controller('admin/dashboard')
@UseGuards(AuthAdminGuard, RolesGuard)
@ApiSecurity('access-token')
@ApiBearerAuth()
export class DashboardController {
  constructor(private readonly dashboardService: DashboardService) {}

  @Roles('viewer')
  @Get('stats')
  getStats() {
    return this.dashboardService.getStats();
  }

  @Roles('viewer')
  @Get('summary')
  getSummary() {
    return this.dashboardService.getSummary();
  }

  @Roles('viewer')
  @Get('insights')
  getInsights(@Query() query: DashboardInsightsQueryDto) {
    return this.dashboardService.getInsights(query.range);
  }
}
