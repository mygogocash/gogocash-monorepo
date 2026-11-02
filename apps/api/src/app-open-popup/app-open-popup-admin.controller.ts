import {
  Body,
  Controller,
  Get,
  Post,
  Put,
  Query,
  Optional,
  Req,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import type { Request } from 'express';
import { FileInterceptor } from '@nestjs/platform-express';
import { multerLimits } from 'src/common/multer-limits';
import {
  ApiBearerAuth,
  ApiBody,
  ApiConsumes,
  ApiOperation,
  ApiSecurity,
  ApiTags,
} from '@nestjs/swagger';

import { AuthAdminGuard } from 'src/admin/jwt-auth-admin.guard';
import { AdminScopeService } from 'src/admin/scope/admin-scope.service';
import { Roles } from 'src/admin/roles.decorator';
import { RequirePermission } from 'src/admin/permissions.decorator';
import { RolesGuard } from 'src/admin/roles.guard';
import { resolveMaxUploadBytes } from 'src/media/media-folders.config';

import { optionalAdminActor } from 'src/admin/activity/admin-activity.actor';
import { AppOpenPopupService } from './app-open-popup.service';
import type {
  AppOpenPopupMediaUploadResponse,
  AppOpenPopupSetResponse,
} from './app-open-popup.contract';
import { ReplaceAppOpenPopupsDto } from './dto/app-open-popup.dto';

/**
 * Admin surface for the app-open modal popup.
 *
 * Replace-set rather than per-item CRUD: the admin form edits the whole
 * ordered list of <=3 in one screen and saves it as a unit, so a PUT of the
 * full list is the operation that actually happens. Per-item CRUD would invent
 * intermediate states (a half-saved set) that the UI never produces.
 */
@ApiTags('App Open Popup (admin)')
@Controller('admin/app-open-popups')
@UseGuards(AuthAdminGuard, RolesGuard)
@ApiSecurity('access-token')
@ApiBearerAuth()
export class AppOpenPopupAdminController {
  constructor(
    private readonly service: AppOpenPopupService,
    @Optional() private readonly adminScope?: AdminScopeService,
  ) {}

  private resolveAccess(req?: Request) {
    return this.adminScope
      ? this.adminScope.resolveFromRequest(req ?? {})
      : Promise.resolve(undefined);
  }

  @Get()
  @Roles('viewer')
  @ApiOperation({
    summary:
      'The whole popup set, including disabled and expired entries, ordered.',
  })
  list(@Query('market') market?: string): Promise<AppOpenPopupSetResponse> {
    return this.service.getAll(market);
  }

  @Put()
  @Roles('support')
  @RequirePermission('banner:manage')
  @ApiOperation({
    summary:
      'Replace the whole ordered popup set (<=3). Send { popups: [] } to clear.',
  })
  @ApiBody({ type: ReplaceAppOpenPopupsDto })
  replace(
    @Body() dto: ReplaceAppOpenPopupsDto,
    @Query('market') market?: string,
    @Req() req?: Request,
  ): Promise<AppOpenPopupSetResponse> {
    return this.resolveAccess(req).then((access) =>
      access
        ? this.service.replaceAll(
            dto,
            access,
            market,
            optionalAdminActor(req ?? {}),
          )
        : this.service.replaceAll(dto, undefined, market),
    );
  }

  @Post('media')
  @Roles('support')
  @RequirePermission('banner:manage')
  @UseInterceptors(
    FileInterceptor('file', {
      limits: multerLimits({ fileSize: resolveMaxUploadBytes() }),
    }),
  )
  @ApiConsumes('multipart/form-data')
  @ApiOperation({
    summary:
      'Upload one popup image; returns the public URL to put in imageDesktop/imageMobile.',
  })
  @ApiBody({
    schema: {
      type: 'object',
      properties: { file: { type: 'string', format: 'binary' } },
    },
  })
  uploadArtwork(
    @UploadedFile() file: Express.Multer.File,
    @Req() req?: Request,
  ): Promise<AppOpenPopupMediaUploadResponse> {
    return this.resolveAccess(req).then((access) =>
      access
        ? this.service.uploadArtwork(file, access)
        : this.service.uploadArtwork(file),
    );
  }
}
