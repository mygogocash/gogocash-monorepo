import {
  Controller,
  NotImplementedException,
  Post,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiSecurity } from '@nestjs/swagger';

import { MoneyApproval } from 'src/admin/money-approval';
import { AuthAdminGuard } from 'src/admin/jwt-auth-admin.guard';
import { Roles } from 'src/admin/roles.decorator';
import { RolesGuard } from 'src/admin/roles.guard';

import { AdminPointGrantScheduleGuard } from './admin-point-grant-schedule.guard';

/**
 * #4970 S2 (BE-13): the two routes for giving points later or after approval,
 * behind `ADMIN_POINT_GRANT_SCHEDULE_ENABLED`. This slice only stands up the
 * refusal: while the switch is off the guard answers 503 and no handler runs.
 * With the switch on, a handler still gives nothing and answers 501 until
 * the slice that stores the grant and credits the points (S3+). The switch
 * stays off on every lane until then.
 */
@Controller('point')
export class AdminPointGrantController {
  @UseGuards(AuthAdminGuard, RolesGuard, AdminPointGrantScheduleGuard)
  @ApiSecurity('access-token')
  @ApiBearerAuth()
  @Roles('superadmin')
  @MoneyApproval()
  @Post('admin-point-grants')
  create(): never {
    throw new NotImplementedException();
  }

  @UseGuards(AuthAdminGuard, RolesGuard, AdminPointGrantScheduleGuard)
  @ApiSecurity('access-token')
  @ApiBearerAuth()
  @Roles('superadmin')
  @MoneyApproval()
  @Post('admin-point-grants/:id/approve')
  approve(): never {
    throw new NotImplementedException();
  }
}
