import {
  Body,
  Controller,
  Get,
  Optional,
  Param,
  Patch,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import type { Request } from 'express';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiSecurity,
  ApiTags,
} from '@nestjs/swagger';

import { AuthAdminGuard } from 'src/admin/jwt-auth-admin.guard';
import { Roles } from 'src/admin/roles.decorator';
import { RequirePermission } from 'src/admin/permissions.decorator';
import { RolesGuard } from 'src/admin/roles.guard';
import { AdminScopeService } from 'src/admin/scope/admin-scope.service';
import {
  HQ_ACCESS,
  assertCanMutateGlobal,
} from 'src/admin/scope/admin-geo-scope';

import {
  CreatePartnerAppDto,
  IssuePartnerCredentialDto,
  UpdatePartnerAppDto,
} from './dto/partner-app.dto';
import {
  PartnerCredentialService,
  type IssuedPartnerCredential,
  type PartnerCredentialMetadata,
} from './partner-credential.service';
import {
  PartnerRegistryService,
  type PartnerAppSummary,
} from './partner-registry.service';

/**
 * Admin surface for the partner registry.
 *
 * Every route is behind AuthAdminGuard + RolesGuard. Read endpoints require
 * `support` (viewer-tier admins cannot browse partner metadata — actions on
 * this table are a money-path lever). Write endpoints require `approver` or
 * higher, matching the withdraw-approval baseline, because a bad partner
 * config here CAN mint rank-bearing points.
 *
 * ## Permission mapping to the admin UI
 *
 * The admin UI's RBAC layer (permissionCatalog.ts) exposes:
 *
 * - `partner:view`         — GET /admin/partners, GET /admin/partners/:key
 * - `partner:manage`       — POST/PATCH, seed/minipay
 * - `partner:credentials`  — POST /admin/partners/:key/credentials, revoke
 *
 * `@Roles` is still the built-in rank floor. `@RequirePermission` lets a
 * custom role pass when its catalog includes the matching string.
 */
@ApiTags('Partner (admin)')
@Controller('admin/partners')
@UseGuards(AuthAdminGuard, RolesGuard)
@ApiSecurity('access-token')
@ApiBearerAuth()
export class PartnerAdminController {
  constructor(
    private readonly registry: PartnerRegistryService,
    private readonly credentials: PartnerCredentialService,
    @Optional() private readonly adminScope?: AdminScopeService,
  ) {}

  private async requireGlobalWrite(req?: Request): Promise<void> {
    const access = this.adminScope
      ? await this.adminScope.resolveFromRequest(req ?? {})
      : HQ_ACCESS;
    assertCanMutateGlobal(access);
  }

  @Get()
  @Roles('support')
  @ApiOperation({ summary: 'List every registered partner.' })
  list(): Promise<PartnerAppSummary[]> {
    return this.registry.list();
  }

  /**
   * Idempotent MiniPay draft seed. Kept above `/:key` so the path segment
   * `seed` cannot collide with a partner named "seed" — the router prefers
   * the more specific literal route, but leaving it above makes the intent
   * unambiguous to a reader.
   */
  @Post('seed/minipay')
  @Roles('approver')
  @RequirePermission('partner:manage')
  @ApiOperation({
    summary:
      'Create or refresh the canonical MiniPay draft partner. Idempotent.',
  })
  async seedMiniPay(@Req() req?: Request): Promise<{
    partner: PartnerAppSummary;
    created: boolean;
  }> {
    await this.requireGlobalWrite(req);
    return this.registry.seedMiniPayDraft();
  }

  @Get(':key')
  @Roles('support')
  findOne(@Param('key') key: string): Promise<PartnerAppSummary> {
    return this.registry.getByKey(key);
  }

  @Post()
  @Roles('approver')
  @RequirePermission('partner:manage')
  @ApiOperation({ summary: 'Register a new partner app in draft state.' })
  async create(
    @Body() dto: CreatePartnerAppDto,
    @Req() req?: Request,
  ): Promise<PartnerAppSummary> {
    await this.requireGlobalWrite(req);
    return this.registry.create(dto);
  }

  @Patch(':key')
  @Roles('approver')
  @RequirePermission('partner:manage')
  @ApiOperation({
    summary:
      'Update a partner. Whole config is re-canonicalized on every save.',
  })
  async update(
    @Param('key') key: string,
    @Body() dto: UpdatePartnerAppDto,
    @Req() req?: Request,
  ): Promise<PartnerAppSummary> {
    await this.requireGlobalWrite(req);
    return this.registry.update(key, dto);
  }

  @Get(':key/credentials')
  @Roles('support')
  @ApiOperation({
    summary:
      'List credential metadata (no secrets ever leave the server here).',
  })
  listCredentials(
    @Param('key') key: string,
    @Query('env') env?: string,
  ): Promise<PartnerCredentialMetadata[]> {
    const normalized = env === 'sandbox' || env === 'live' ? env : undefined;
    return this.credentials.listForPartner(key, normalized);
  }

  @Post(':key/credentials')
  @Roles('approver')
  @RequirePermission('partner:credentials')
  @ApiOperation({
    summary:
      'Issue a fresh credential. The plaintext secret is returned ONCE and never again.',
  })
  async issueCredential(
    @Param('key') key: string,
    @Body() dto: IssuePartnerCredentialDto,
    @Req() req?: Request,
  ): Promise<IssuedPartnerCredential> {
    await this.requireGlobalWrite(req);
    return this.credentials.issue(key, dto.env);
  }

  @Post(':key/credentials/:id/revoke')
  @Roles('approver')
  @RequirePermission('partner:credentials')
  @ApiOperation({
    summary: 'Revoke a credential immediately. Idempotent.',
  })
  async revokeCredential(
    @Param('key') key: string,
    @Param('id') credentialId: string,
    @Req() req?: Request,
  ): Promise<PartnerCredentialMetadata> {
    await this.requireGlobalWrite(req);
    return this.credentials.revoke(key, credentialId);
  }
}
