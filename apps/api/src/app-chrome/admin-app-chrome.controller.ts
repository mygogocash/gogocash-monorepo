import {
  Body,
  Controller,
  Get,
  Optional,
  Patch,
  Req,
  UseGuards,
  ValidationPipe,
} from '@nestjs/common';
import { ApiBearerAuth, ApiSecurity, ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';

import { requireAdminActor } from '../admin/activity/admin-activity.actor';
import { AuthAdminGuard } from '../admin/jwt-auth-admin.guard';
import { Roles } from '../admin/roles.decorator';
import { RolesGuard } from '../admin/roles.guard';
import { requireAdminAccess } from '../admin/scope/require-admin-access';
import { AdminScopeService } from '../admin/scope/admin-scope.service';
import { AppChromeService } from './app-chrome.service';
import { UpdateAppChromeDto } from './dto/update-app-chrome.dto';

@ApiTags('Admin App Chrome')
@Controller('admin/app-chrome')
@UseGuards(AuthAdminGuard, RolesGuard)
@ApiSecurity('access-token')
@ApiBearerAuth()
export class AdminAppChromeController {
  constructor(
    private readonly appChromeService: AppChromeService,
    @Optional() private readonly adminScope?: AdminScopeService,
  ) {}

  /** Resolved chrome plus recorded rows. Reveals no secret, so read tier. */
  @Get()
  @Roles('viewer')
  read() {
    return this.appChromeService.getView();
  }

  /**
   * Change one market's features, 4th tab, and/or default phone-bar density.
   *
   * `superadmin` because this decides which destination a released binary
   * leads with. It is not a money path, but it is the same blast radius as
   * the login matrix: a wrong value on a live listing is a store-build to
   * undo. The DTO refuses an unknown destination with 400 regardless of
   * role — the rail is not a permission, so no role can spend it.
   *
   * #5650: rank is not scope. A Super Admin assigned to some countries
   * changes only those; any other country is refused with 403
   * (`ADMIN_GEO_OUT_OF_SCOPE`) before anything is read, saved or logged. A
   * region lead changes the region's countries; head office every country.
   * The admin identity is checked first (401). Without the scope service, or
   * when the scope cannot be read, the change is refused: nothing is read as
   * head office.
   */
  @Patch()
  @Roles('superadmin')
  async update(
    @Body(
      new ValidationPipe({
        transform: true,
        whitelist: true,
        forbidNonWhitelisted: true,
      }),
    )
    dto: UpdateAppChromeDto,
    @Req() req: Request,
  ) {
    const actor = requireAdminActor(req);
    const access = await requireAdminAccess(this.adminScope, req);
    return this.appChromeService.applyPatch(dto, actor, access);
  }
}
