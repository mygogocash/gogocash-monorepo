import {
  Body,
  Controller,
  Get,
  Param,
  Post,
  Put,
  Query,
  Req,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import {
  ApiBearerAuth,
  ApiBody,
  ApiConsumes,
  ApiOperation,
  ApiSecurity,
  ApiTags,
} from '@nestjs/swagger';
import type { Request } from 'express';
import type {
  FloatingWidgetMediaUploadResponse,
  FloatingWidgetSetResponse,
} from '@gogocash/contracts';

import { requireAdminActor } from 'src/admin/activity/admin-activity.actor';
import { AuthAdminGuard } from 'src/admin/jwt-auth-admin.guard';
import { RequirePermission } from 'src/admin/permissions.decorator';
import { Roles } from 'src/admin/roles.decorator';
import { RolesGuard } from 'src/admin/roles.guard';
import { AdminScopeService } from 'src/admin/scope/admin-scope.service';
import { multerLimits } from 'src/common/multer-limits';
import { resolveMaxUploadBytes } from 'src/media/media-folders.config';

import {
  FloatingWidgetMediaQueryDto,
  ReplaceFloatingWidgetSetDto,
} from './dto/floating-widget.dto';
import { FloatingWidgetService } from './floating-widget.service';

/**
 * Admin surface for the v2 Home floating widget. Replace-set per market (at
 * most three widgets), like the app-open popup: the form edits the whole set
 * and saves it as a unit. Reads need `banner:view`, writes `banner:manage`;
 * no new permission keys. Writes are market-scoped and audited.
 */
@ApiTags('Floating Widget (admin)')
@Controller('admin/floating-widget')
@UseGuards(AuthAdminGuard, RolesGuard)
@ApiSecurity('access-token')
@ApiBearerAuth()
export class FloatingWidgetAdminController {
  constructor(
    private readonly service: FloatingWidgetService,
    private readonly adminScope: AdminScopeService,
  ) {}

  @Post('media')
  @Roles('support')
  @RequirePermission('banner:manage')
  @UseInterceptors(
    FileInterceptor('file', {
      limits: multerLimits({ fileSize: resolveMaxUploadBytes(), files: 1 }),
    }),
  )
  @ApiConsumes('multipart/form-data')
  @ApiOperation({
    summary:
      'Upload one widget image (still PNG/WebP, or animated GIF/WebP up to 300 KB); returns its media-host URL.',
  })
  @ApiBody({
    schema: {
      type: 'object',
      properties: { file: { type: 'string', format: 'binary' } },
    },
  })
  uploadMedia(
    @UploadedFile() file: Express.Multer.File | undefined,
    @Query() query: FloatingWidgetMediaQueryDto,
    @Req() req: Request,
  ): Promise<FloatingWidgetMediaUploadResponse> {
    const actor = requireAdminActor(req);
    return this.service.uploadMedia(file, query.kind, actor);
  }

  @Get(':market')
  @Roles('viewer')
  @RequirePermission('banner:view')
  @ApiOperation({
    summary:
      "The market's whole widget set, including disabled and expired widgets.",
  })
  async getSet(
    @Param('market') market: string,
    @Req() req: Request,
  ): Promise<FloatingWidgetSetResponse> {
    const access = await this.adminScope.resolveFromRequest(req);
    return this.service.getSet(market, access);
  }

  @Put(':market')
  @Roles('support')
  @RequirePermission('banner:manage')
  @ApiOperation({
    summary:
      "Replace the market's widget set (at most 3). Send { widgets: [] } to clear.",
  })
  @ApiBody({ type: ReplaceFloatingWidgetSetDto })
  async replaceSet(
    @Param('market') market: string,
    @Body() dto: ReplaceFloatingWidgetSetDto,
    @Req() req: Request,
  ): Promise<FloatingWidgetSetResponse> {
    const actor = requireAdminActor(req);
    const access = await this.adminScope.resolveFromRequest(req);
    return this.service.replaceSet(market, dto, actor, access);
  }
}
