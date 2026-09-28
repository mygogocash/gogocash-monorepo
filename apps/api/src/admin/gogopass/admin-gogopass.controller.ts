import {
  Controller,
  ForbiddenException,
  Get,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import type { Request } from 'express';
import { ApiBearerAuth, ApiSecurity, ApiTags } from '@nestjs/swagger';

import {
  recordAdminRead,
  type AdminReadAction,
} from '../activity/admin-activity-read';
import { AdminActivityService } from '../activity/admin-activity.service';
import { AuthAdminGuard } from '../jwt-auth-admin.guard';
import { RequirePermission } from '../permissions.decorator';
import { Roles } from '../roles.decorator';
import { RolesGuard } from '../roles.guard';
import { isHqCountrySet } from '../scope/admin-geo-scope';
import { AdminScopeService } from '../scope/admin-scope.service';
import type {
  AdminGoGoPassInboxFailureRow,
  AdminGoGoPassLedgerRow,
  AdminGoGoPassMemberRow,
  AdminGoGoPassPage,
  AdminGoGoPassRedemptionRow,
  AdminGoGoPassSummary,
} from './admin-gogopass.contract';
import { AdminGoGoPassService } from './admin-gogopass.service';
import {
  AdminGoGoPassInboxQueryDto,
  AdminGoGoPassLedgerQueryDto,
  AdminGoGoPassMembersQueryDto,
  AdminGoGoPassPageQueryDto,
  AdminGoGoPassRedemptionsQueryDto,
} from './dto/admin-gogopass-query.dto';

export const ADMIN_GOGOPASS_HQ_ONLY =
  'The GoGoPass billing console is for HQ admins. Ask an administrator if you need access.';

/**
 * Read-only GoGoPass admin console (brief slice C1, §7).
 *
 * Every route is a GET and nothing here can write: RevenueCat-sourced rows are
 * changed only by the provider (the membership admin already refuses them),
 * and the ledger is immutable. Access is the users:view tier every built-in
 * role has, narrowed to HQ scope because GoGoPass billing is one programme,
 * not a per-market dataset. Every list read is written to the admin access
 * log (counts, query kind and subject ids only), and the read fails if that
 * record cannot be written. The counts-only summary carries no personal data
 * and is not logged.
 */
@ApiTags('Admin GoGoPass')
@Controller('admin/gogopass')
@UseGuards(AuthAdminGuard, RolesGuard)
@Roles('viewer')
@RequirePermission('users:view')
@ApiSecurity('access-token')
@ApiBearerAuth()
export class AdminGoGoPassController {
  constructor(
    private readonly gogopass: AdminGoGoPassService,
    private readonly adminActivity: AdminActivityService,
    private readonly adminScope: AdminScopeService,
  ) {}

  @Get('summary')
  async getSummary(@Req() req: Request): Promise<AdminGoGoPassSummary> {
    await this.requireHq(req);
    return this.gogopass.getSummary();
  }

  @Get('members')
  async listMembers(
    @Query() query: AdminGoGoPassMembersQueryDto,
    @Req() req: Request,
  ): Promise<AdminGoGoPassPage<AdminGoGoPassMemberRow>> {
    await this.requireHq(req);
    const result = await this.gogopass.listMembers(query);
    await this.audit(req, result, {
      action: 'gogopass.members_viewed',
      entity_type: 'gogopass_membership',
      summary: 'Viewed GoGoPass members',
      search: query.search,
    });
    return result;
  }

  @Get('stale-verification')
  async listStaleVerification(
    @Query() query: AdminGoGoPassPageQueryDto,
    @Req() req: Request,
  ): Promise<AdminGoGoPassPage<AdminGoGoPassMemberRow>> {
    await this.requireHq(req);
    const result = await this.gogopass.listStaleVerification(query);
    await this.audit(req, result, {
      action: 'gogopass.stale_verification_viewed',
      entity_type: 'gogopass_membership',
      summary: 'Viewed GoGoPass members with stale verification',
    });
    return result;
  }

  @Get('ledger')
  async listLedger(
    @Query() query: AdminGoGoPassLedgerQueryDto,
    @Req() req: Request,
  ): Promise<AdminGoGoPassPage<AdminGoGoPassLedgerRow>> {
    await this.requireHq(req);
    const result = await this.gogopass.listLedger(query);
    await this.audit(req, result, {
      action: 'gogopass.ledger_viewed',
      entity_type: 'gogopass_billing_event',
      summary: 'Viewed the GoGoPass billing ledger',
    });
    return result;
  }

  @Get('inbox-failures')
  async listInboxFailures(
    @Query() query: AdminGoGoPassInboxQueryDto,
    @Req() req: Request,
  ): Promise<AdminGoGoPassPage<AdminGoGoPassInboxFailureRow>> {
    await this.requireHq(req);
    const result = await this.gogopass.listInboxFailures(query);
    await this.audit(req, result, {
      action: 'gogopass.inbox_failures_viewed',
      entity_type: 'revenuecat_webhook_event',
      summary: 'Viewed GoGoPass webhook inbox failures',
    });
    return result;
  }

  @Get('redemptions')
  async listRedemptions(
    @Query() query: AdminGoGoPassRedemptionsQueryDto,
    @Req() req: Request,
  ): Promise<AdminGoGoPassPage<AdminGoGoPassRedemptionRow>> {
    await this.requireHq(req);
    const result = await this.gogopass.listRedemptions(query);
    await this.audit(req, result, {
      action: 'gogopass.redemptions_viewed',
      entity_type: 'gogopass_benefit_redemption',
      summary: 'Viewed GoGoPass waiver redemptions',
    });
    return result;
  }

  private async requireHq(req: Request): Promise<void> {
    const access = await this.adminScope.resolveFromRequest(
      req as unknown as Parameters<AdminScopeService['resolveFromRequest']>[0],
    );
    if (!isHqCountrySet(access.countrySet)) {
      throw new ForbiddenException(ADMIN_GOGOPASS_HQ_ONLY);
    }
  }

  private async audit(
    req: Request,
    result: AdminGoGoPassPage<object>,
    details: {
      action: AdminReadAction;
      entity_type: string;
      summary: string;
      search?: string;
    },
  ): Promise<void> {
    await recordAdminRead(this.adminActivity, req, {
      ...details,
      // Only the account ids reach the access log; rows with no linked
      // account (an unmatched ledger event, an inbox row) name no subject.
      result: {
        data: result.data.map((row) => ({
          user_id: 'userId' in row ? row.userId : null,
        })),
        pagination: {
          page: result.page,
          limit: result.limit,
          total: result.total,
        },
      },
      subjectField: 'user_id',
    });
  }
}
