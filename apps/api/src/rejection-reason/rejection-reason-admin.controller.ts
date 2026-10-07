import {
  BadRequestException,
  Body,
  Controller,
  ForbiddenException,
  Get,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiSecurity, ApiTags } from '@nestjs/swagger';
import { Request } from 'express';

import { AuthAdminGuard } from 'src/admin/jwt-auth-admin.guard';
import { Roles } from 'src/admin/roles.decorator';
import { RolesGuard } from 'src/admin/roles.guard';
import { isHqCountrySet } from 'src/admin/scope/admin-geo-scope';
import { AdminScopeService } from 'src/admin/scope/admin-scope.service';

import { MapRejectionReasonDto } from './dto/map-rejection-reason.dto';
import { RejectionReasonService } from './rejection-reason.service';
import {
  isRejectionReasonType,
  type RejectionReasonType,
} from './rejection-reason.types';

const REJECTION_REASONS_HQ_ONLY =
  'Rejection reason maps are visible to head-office admins only.';

/**
 * #3131 — HQ-only API for unmapped partner rejection notes. No admin screen
 * yet (owner still designing).
 */
@ApiTags('admin')
@Controller('admin/rejection-reasons')
@UseGuards(AuthAdminGuard, RolesGuard)
@Roles('viewer')
@ApiSecurity('access-token')
@ApiBearerAuth()
export class RejectionReasonAdminController {
  constructor(
    private readonly rejectionReasons: RejectionReasonService,
    private readonly adminScope: AdminScopeService,
  ) {}

  @Get('unmapped')
  async listUnmapped(
    @Req() request: Request,
    @Query('limit') limitRaw?: string,
  ) {
    await this.requireHq(request);
    const limit = Number(limitRaw);
    const items = await this.rejectionReasons.listUnmapped(
      Number.isFinite(limit) ? limit : 100,
    );
    return { items };
  }

  @Post('map')
  @Roles('approver')
  async mapNote(
    @Req() request: Request,
    @Body() body: MapRejectionReasonDto,
  ) {
    await this.requireHq(request);
    const note = typeof body?.note === 'string' ? body.note : '';
    const reasonType = body?.reason_type;
    if (!note.trim()) {
      throw new BadRequestException('note is required');
    }
    if (!isRejectionReasonType(reasonType)) {
      throw new BadRequestException(
        'reason_type must be one of the six rejection reason types',
      );
    }
    const mappedBy =
      typeof (request as { user?: { email?: string } }).user?.email === 'string'
        ? (request as { user?: { email?: string } }).user?.email
        : undefined;
    try {
      return await this.rejectionReasons.mapNote({
        note,
        reasonType: reasonType as RejectionReasonType,
        mappedBy,
      });
    } catch (error) {
      if (error instanceof Error && error.message === 'empty_note') {
        throw new BadRequestException('note is required');
      }
      throw error;
    }
  }

  private async requireHq(request: Request): Promise<void> {
    const access = await this.adminScope.resolveFromRequest(request);
    if (!isHqCountrySet(access.countrySet)) {
      throw new ForbiddenException(REJECTION_REASONS_HQ_ONLY);
    }
  }
}
