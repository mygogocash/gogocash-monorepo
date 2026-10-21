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
import { IsIn, IsString, MaxLength, MinLength } from 'class-validator';
import { Request } from 'express';

import {
  CONVERSION_REJECTION_REASON_TYPES,
  MAX_PARTNER_NOTE_KEY_LENGTH,
  type ConversionRejectionReasonType,
} from 'src/common/conversion-rejection-reason';
import {
  RejectionNoteMapError,
  RejectionReasonService,
} from 'src/involve/rejection-reason.service';
import { requireAdminActor } from '../activity/admin-activity.actor';
import { AdminActivityService } from '../activity/admin-activity.service';
import { AuthAdminGuard } from '../jwt-auth-admin.guard';
import { RequirePermission } from '../permissions.decorator';
import { Roles } from '../roles.decorator';
import { RolesGuard } from '../roles.guard';
import { isHqCountrySet } from '../scope/admin-geo-scope';
import { AdminScopeService } from '../scope/admin-scope.service';

const REJECTION_REASONS_HQ_ONLY =
  'Unsorted rejection notes are for head-office admins only.';

export class MapRejectionNoteDto {
  @IsString()
  @MinLength(1)
  @MaxLength(MAX_PARTNER_NOTE_KEY_LENGTH * 2)
  note!: string;

  @IsString()
  @IsIn([...CONVERSION_REJECTION_REASON_TYPES])
  type!: ConversionRejectionReasonType;
}

/**
 * #3131 / #3127 D4 — the team list of partner notes on rejected orders that
 * the rules could not sort into a reason type, and the action that sorts one.
 *
 * API only for now: the admin screen is still being designed with the owner.
 * HQ-only, because the notes come from every market's partner feed.
 * - list: `viewer`, like the held-conversion list.
 * - map: `approver` + conversion:manage, the conversion-decision tier. It
 *   changes the type future rejected orders with that note are given, never a
 *   status, amount or payout, and it is written to the admin activity log.
 */
@ApiTags('admin')
@ApiBearerAuth()
@ApiSecurity('access-token')
@Controller('admin/rejection-reasons')
@UseGuards(AuthAdminGuard, RolesGuard)
export class RejectionReasonsAdminController {
  constructor(
    private readonly rejectionReasons: RejectionReasonService,
    private readonly adminScope: AdminScopeService,
    private readonly adminActivity: AdminActivityService,
  ) {}

  @Roles('viewer')
  @Get('unmapped')
  async listUnmapped(
    @Req() request: Request,
    @Query('limit') limitRaw?: string,
  ) {
    await this.requireHq(request);
    const limit = Number.parseInt(String(limitRaw ?? ''), 10);
    return {
      items: await this.rejectionReasons.listOpen(
        Number.isFinite(limit) ? limit : undefined,
      ),
    };
  }

  @Roles('approver')
  @RequirePermission('conversion:manage')
  @Post('map')
  async mapNote(@Body() body: MapRejectionNoteDto, @Req() request: Request) {
    await this.requireHq(request);
    const actor = requireAdminActor(request);
    let mapped: Awaited<ReturnType<RejectionReasonService['mapNote']>>;
    try {
      mapped = await this.rejectionReasons.mapNote({
        note: body.note,
        type: body.type,
        actorId: actor.id,
      });
    } catch (error) {
      if (error instanceof RejectionNoteMapError) {
        throw new BadRequestException({
          message: 'Enter the partner note and one of the reason types.',
        });
      }
      throw error;
    }
    await this.adminActivity.append({
      actor_type: 'admin',
      actor_id: actor.id,
      actor_label: actor.label,
      action: 'rejection_reason.note_mapped',
      entity_type: 'rejection_reason_note',
      entity_id: mapped.note_key,
      summary: `Set the rejection reason type for a partner note to ${mapped.type}`,
      metadata: {
        type: mapped.type,
        previous_type: mapped.previous_type,
      },
    });
    return mapped;
  }

  private async requireHq(request: Request): Promise<void> {
    const access = await this.adminScope.resolveFromRequest(request);
    if (!isHqCountrySet(access.countrySet)) {
      throw new ForbiddenException(REJECTION_REASONS_HQ_ONLY);
    }
  }
}
