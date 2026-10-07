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
import { IsIn, IsString, MinLength } from 'class-validator';
import { Request } from 'express';

import {
  CONVERSION_REJECTION_REASON_TYPES,
  isConversionRejectionReasonType,
  type ConversionRejectionReasonType,
} from 'src/common/conversion-rejection-reason';
import { RejectionReasonService } from 'src/involve/rejection-reason.service';
import { requireAdminActor } from '../activity/admin-activity.actor';
import { AuthAdminGuard } from '../jwt-auth-admin.guard';
import { Roles } from '../roles.decorator';
import { RolesGuard } from '../roles.guard';
import { isHqCountrySet } from '../scope/admin-geo-scope';
import { AdminScopeService } from '../scope/admin-scope.service';

export const REJECTION_REASONS_HQ_ONLY =
  'Unmapped rejection notes are visible to head-office admins only.';

class MapRejectionNoteDto {
  @IsString()
  @MinLength(1)
  note!: string;

  @IsString()
  @IsIn([...CONVERSION_REJECTION_REASON_TYPES])
  type!: ConversionRejectionReasonType;
}

/**
 * #3131 / D4 — team list of partner notes we could not sort into a reason type.
 *
 * API only: screens are still being designed with the owner. `viewer` for the
 * list (like untagged-orders / held-conversions); `approver` to assign a type.
 */
@ApiTags('admin')
@Controller('admin/rejection-reasons')
@UseGuards(AuthAdminGuard, RolesGuard)
@ApiSecurity('access-token')
@ApiBearerAuth()
export class RejectionReasonsAdminController {
  constructor(
    private readonly rejectionReasons: RejectionReasonService,
    private readonly adminScope: AdminScopeService,
  ) {}

  @Roles('viewer')
  @Get('unmapped')
  async listUnmapped(
    @Req() request: Request,
    @Query('limit') limitRaw?: string,
  ) {
    const access = await this.adminScope.resolveFromRequest(request);
    if (!isHqCountrySet(access.countrySet)) {
      throw new ForbiddenException(REJECTION_REASONS_HQ_ONLY);
    }
    const limit = Number.parseInt(String(limitRaw ?? '100'), 10);
    return {
      items: await this.rejectionReasons.listOpen(
        Number.isFinite(limit) ? limit : 100,
      ),
    };
  }

  @Roles('approver')
  @Post('map')
  async mapNote(@Body() body: MapRejectionNoteDto, @Req() request: Request) {
    const access = await this.adminScope.resolveFromRequest(request);
    if (!isHqCountrySet(access.countrySet)) {
      throw new ForbiddenException(REJECTION_REASONS_HQ_ONLY);
    }
    if (!isConversionRejectionReasonType(body.type)) {
      throw new BadRequestException({ message: 'Invalid reason type.' });
    }
    const actor = requireAdminActor(request);
    try {
      return await this.rejectionReasons.mapNote({
        note: body.note,
        type: body.type,
        actorId: actor.id,
      });
    } catch (error) {
      const code = error instanceof Error ? error.message : 'map_failed';
      if (code === 'note_required' || code === 'type_invalid') {
        throw new BadRequestException({ message: 'Invalid note or type.' });
      }
      throw error;
    }
  }
}
