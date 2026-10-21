import {
  Body,
  Controller,
  Get,
  Param,
  Post,
  Req,
  UseGuards,
  ValidationPipe,
} from '@nestjs/common';
import { ApiBearerAuth, ApiSecurity, ApiTags } from '@nestjs/swagger';
import {
  ArrayMaxSize,
  IsArray,
  IsIn,
  IsOptional,
  IsString,
  IsUrl,
  Matches,
  MaxLength,
} from 'class-validator';
import type { Request } from 'express';

import { requireAdminActor } from 'src/admin/activity/admin-activity.actor';
import { AuthAdminGuard } from 'src/admin/jwt-auth-admin.guard';
import { RequirePermission } from 'src/admin/permissions.decorator';
import { Roles } from 'src/admin/roles.decorator';
import { RolesGuard } from 'src/admin/roles.guard';
import { AdminScopeService } from 'src/admin/scope/admin-scope.service';

import { ProgrammeRulesService } from './programme-rules.service';
import {
  PROMOTION_METHOD_KEYS,
  type PromotionMethod,
} from './programme-rules.terms';

export class RecordProgrammeRulesDto {
  @IsArray()
  @ArrayMaxSize(PROMOTION_METHOD_KEYS.length)
  @IsIn([...PROMOTION_METHOD_KEYS], { each: true })
  allowed_methods!: PromotionMethod[];

  @IsArray()
  @ArrayMaxSize(PROMOTION_METHOD_KEYS.length)
  @IsIn([...PROMOTION_METHOD_KEYS], { each: true })
  prohibited_methods!: PromotionMethod[];

  /** No "unknown": an operator records what the partner's terms say. */
  @IsIn(['allowed', 'prohibited'])
  cashback!: 'allowed' | 'prohibited';

  @IsString()
  @MaxLength(500)
  @IsUrl({ protocols: ['https'], require_protocol: true })
  source_url!: string;

  @IsString()
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  checked_on!: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  note?: string;
}

/**
 * #3130 slice D: a partner programme's dated promotion rules.
 *
 * - Reads (`viewer` + brands:view) are country scoped: one programme by its
 *   offer row, and the read-only report of programmes live now.
 * - Recording rules is `superadmin`, the tier that saves "Partner allows
 *   cashback" (#3112), because the record decides whether the programme may
 *   go live. Every record is appended (never overwritten) and audited as
 *   `programme_rules.recorded`.
 */
@ApiTags('admin')
@ApiBearerAuth()
@ApiSecurity('access-token')
@Controller('admin/programme-rules')
@UseGuards(AuthAdminGuard, RolesGuard)
export class ProgrammeRulesController {
  constructor(
    private readonly programmeRules: ProgrammeRulesService,
    private readonly adminScope: AdminScopeService,
  ) {}

  @Roles('viewer')
  @RequirePermission('brands:view')
  @Get('report')
  async report(@Req() req: Request) {
    return this.programmeRules.report(
      await this.adminScope.resolveFromRequest(req),
    );
  }

  @Roles('viewer')
  @RequirePermission('brands:view')
  @Get('offer/:offerId')
  async viewForOffer(@Param('offerId') offerId: string, @Req() req: Request) {
    return this.programmeRules.viewForOffer(
      offerId,
      await this.adminScope.resolveFromRequest(req),
    );
  }

  @Roles('superadmin')
  @Post('offer/:offerId')
  async record(
    @Param('offerId') offerId: string,
    @Body(
      new ValidationPipe({
        transform: true,
        whitelist: true,
        forbidNonWhitelisted: true,
      }),
    )
    body: RecordProgrammeRulesDto,
    @Req() req: Request,
  ) {
    const actor = requireAdminActor(req);
    return this.programmeRules.recordOperatorRules(
      offerId,
      body,
      await this.adminScope.resolveFromRequest(req),
      actor,
    );
  }
}
