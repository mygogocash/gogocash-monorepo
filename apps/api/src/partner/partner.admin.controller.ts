import {
  Body,
  Controller,
  Get,
  Param,
  Patch,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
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
  ) {}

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
  seedMiniPay(): Promise<{
    partner: PartnerAppSummary;
    created: boolean;
  }> {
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
  create(@Body() dto: CreatePartnerAppDto): Promise<PartnerAppSummary> {
    return this.registry.create(dto);
  }

  @Patch(':key')
  @Roles('approver')
  @RequirePermission('partner:manage')
  @ApiOperation({
    summary:
      'Update a partner. Whole config is re-canonicalized on every save.',
  })
  update(
    @Param('key') key: string,
    @Body() dto: UpdatePartnerAppDto,
  ): Promise<PartnerAppSummary> {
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
  issueCredential(
    @Param('key') key: string,
    @Body() dto: IssuePartnerCredentialDto,
  ): Promise<IssuedPartnerCredential> {
    return this.credentials.issue(key, dto.env);
  }

  @Post(':key/credentials/:id/revoke')
  @Roles('approver')
  @RequirePermission('partner:credentials')
  @ApiOperation({
    summary: 'Revoke a credential immediately. Idempotent.',
  })
  revokeCredential(
    @Param('key') key: string,
    @Param('id') credentialId: string,
  ): Promise<PartnerCredentialMetadata> {
    return this.credentials.revoke(key, credentialId);
  }
}
