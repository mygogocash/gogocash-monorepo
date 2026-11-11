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
import { InjectModel } from '@nestjs/mongoose';
import { ApiBearerAuth, ApiSecurity, ApiTags } from '@nestjs/swagger';
import { IsIn, IsString, MaxLength, MinLength } from 'class-validator';
import { Request } from 'express';
import mongoose, { Model, Types } from 'mongoose';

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
import { UserAdmin } from '../user-admin/schemas/user-admin.schema';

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
 * #3131 / #3127 D4 / #4201 — partner rejection notes the rules could not sort,
 * the saved note→type list, and the action that sorts or changes one.
 *
 * HQ-only, because the notes come from every market's partner feed.
 * - unmapped / mapped lists: `viewer`, like the held-conversion list.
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
    @InjectModel(UserAdmin.name)
    private readonly userAdminModel: Model<UserAdmin>,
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

  /** #4201 / BE-15 — saved notes with a type, newest save first. */
  @Roles('viewer')
  @Get('mapped')
  async listMapped(@Req() request: Request, @Query('limit') limitRaw?: string) {
    await this.requireHq(request);
    const limit = Number.parseInt(String(limitRaw ?? ''), 10);
    const rows = await this.rejectionReasons.listMapped(
      Number.isFinite(limit) ? limit : undefined,
    );
    const labels = await this.adminLabels(
      rows.map((row) => row.mapped_by).filter(Boolean),
    );
    return {
      items: rows.map((row) => ({
        note_key: row.note_key,
        sample_note: row.sample_note,
        source: row.source,
        type: row.type,
        mapped_by: row.mapped_by,
        mapped_by_label: labels.get(row.mapped_by) ?? null,
        mapped_at:
          row.mapped_at instanceof Date
            ? row.mapped_at.toISOString()
            : String(row.mapped_at),
        sightings: row.sightings,
      })),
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

  /**
   * Platform-activity style admin label: email preferred, else username.
   * Missing admins stay null so the page can still show the saved type.
   */
  private async adminLabels(ids: string[]): Promise<Map<string, string>> {
    const unique = [...new Set(ids.map((id) => id.trim()).filter(Boolean))];
    const labels = new Map<string, string>();
    if (unique.length === 0) return labels;

    const objectIds = unique
      .filter((id) => Types.ObjectId.isValid(id))
      .map((id) => new Types.ObjectId(id));
    const rows = await this.userAdminModel
      .find(
        objectIds.length > 0
          ? {
              $or: [
                { _id: mongoose.trusted({ $in: objectIds }) },
                { email: mongoose.trusted({ $in: unique }) },
                { username: mongoose.trusted({ $in: unique }) },
              ],
            }
          : {
              $or: [
                { email: mongoose.trusted({ $in: unique }) },
                { username: mongoose.trusted({ $in: unique }) },
              ],
            },
        { email: 1, username: 1 },
      )
      .lean()
      .exec();

    for (const row of rows) {
      const label =
        (typeof row.email === 'string' && row.email.trim()) ||
        (typeof row.username === 'string' && row.username.trim()) ||
        null;
      if (!label) continue;
      const id = String(row._id);
      labels.set(id, label);
      if (typeof row.email === 'string' && row.email.trim()) {
        labels.set(row.email.trim(), label);
      }
      if (typeof row.username === 'string' && row.username.trim()) {
        labels.set(row.username.trim(), label);
      }
    }
    return labels;
  }
}
