import {
  Body,
  Controller,
  Get,
  Patch,
  Req,
  UseGuards,
  ValidationPipe,
} from '@nestjs/common';
import { ApiBearerAuth, ApiSecurity, ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';

import { requireAdminActor } from '../admin/activity/admin-activity.actor';
import {
  ADMIN_NATIVE_WRITE_CAPABILITIES,
  AdminNativeWriteCapability,
} from '../admin/admin-native-write-capability';
import { AuthAdminGuard } from '../admin/jwt-auth-admin.guard';
import { Roles } from '../admin/roles.decorator';
import { RolesGuard } from '../admin/roles.guard';
import { AppChromeService } from './app-chrome.service';
import { UpdateAppChromeDto } from './dto/update-app-chrome.dto';

@ApiTags('Admin App Chrome')
@Controller('admin/app-chrome')
@UseGuards(AuthAdminGuard, RolesGuard)
@ApiSecurity('access-token')
@ApiBearerAuth()
export class AdminAppChromeController {
  constructor(private readonly appChromeService: AppChromeService) {}

  /** Resolved chrome plus recorded rows. Reveals no secret, so read tier. */
  @Get()
  @Roles('viewer')
  read() {
    return this.appChromeService.getView();
  }

  /**
   * Change one market's features, 4th tab, default phone-bar density, and/or
   * customer app shell (legacy or v2).
   *
   * `superadmin` because this decides which destination a released binary
   * leads with. It is not a money path, but it is the same blast radius as
   * the login matrix: a wrong value on a live listing is a store-build to
   * undo. The DTO refuses an unknown destination with 400 regardless of
   * role — the rail is not a permission, so no role can spend it.
   *
   * The capability declaration names this route as a candidate for the
   * native admin app and opens nothing on its own; the approvals artifact
   * is empty, so a native session is still refused.
   */
  @Patch()
  @Roles('superadmin')
  @AdminNativeWriteCapability(ADMIN_NATIVE_WRITE_CAPABILITIES.APP_CHROME_WRITE)
  update(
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
    return this.appChromeService.applyPatch(dto, requireAdminActor(req));
  }
}
