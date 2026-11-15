import {
  BadRequestException,
  Controller,
  ForbiddenException,
  Get,
  Post,
  Put,
  Body,
  Patch,
  Param,
  Delete,
  UseGuards,
  Query,
  Req,
  UseInterceptors,
  UploadedFile,
  UploadedFiles,
  ValidationPipe,
  Res,
  Optional,
} from '@nestjs/common';
import { coerceOptionalDayCount } from 'src/offer/tracking-period.util';
import { Request, Response } from 'express';
import { coerceOptionalPolicyCategoryId } from './policy-category-id';
import { AdminService } from './admin.service';
import {
  CreateAdminDto,
  LoginAdminDto,
  RegisterAdminDto,
} from './dto/create-admin.dto';
import {
  ApproveOfferDto,
  CreateCategoryDto,
  GetConversionInWithdrawDto,
  RejectOfferDto,
  SaveTopBrandsDto,
  SaveLandingRailsDto,
  UpdateAdminDto,
  UpdateBannerHomeBodyDto,
  UpdateBannerHomeDto,
  UpdateSpecificPageBannerBodyDto,
  UpdateSpecificPageBannerDto,
  UpdateCategoryBodyDto,
  UpdateFeeRateDto,
  UpdateOfferAdminDto,
  UpdateOfferUpsizeDto,
  UpdateRequestWithdrawDto,
  UpdateUserDto,
  ListMyCashbackUsersDto,
} from './dto/update-admin.dto';
import { CreateAdminRoleDto, UpdateAdminRoleDto } from './dto/admin-role.dto';
import { PatchOfferCountryMembershipDto } from './dto/patch-offer-country-membership.dto';
import { FeeRateHistoryQueryDto } from './dto/fee-rate-history-query.dto';
import { PatchOfferTrackingDto } from './dto/patch-offer-tracking.dto';
import { AcceptPartnerCurrencyDto } from './dto/accept-partner-currency.dto';
import { AdminMcpRead, AdminMcpWrite } from './admin-mcp-write';
import { UserAdminService } from './user-admin/user-admin-service';
import { AdminLoginLockedException } from './user-admin/admin-login-lockout';
import { AdminInviteService } from './admin-invite.service';
import { AdminScopeService } from './scope/admin-scope.service';
import { HQ_ACCESS } from './scope/admin-geo-scope';
import { requireGlobalSettingWrite } from './scope/global-setting-write';
import { AdminRoleService } from './roles/admin-role.service';
import {
  permissionsForAdminRole,
  presentBuiltInAdminRoles,
} from './roles/built-in-admin-roles';
import { ClosedBetaInviteService } from './closed-beta-invite.service';
import {
  AcceptInviteDto,
  AdminForgotPasswordDto,
  AdminResetPasswordDto,
  ChangeAdminPasswordDto,
  ClosedBetaInviteDto,
  InviteAdminUserDto,
  PatchAdminProfileDto,
} from './dto/admin-auth.dto';
import {
  AdminMyCashbackClaimRequestDto,
  AdminMyCashbackClaimVerifyDto,
} from './dto/admin-mycashback-claim.dto';
import { AdminMyCashbackClaimService } from './mycashback-claim/admin-mycashback-claim.service';
import {
  ApiBearerAuth,
  ApiBody,
  ApiProduces,
  ApiSecurity,
} from '@nestjs/swagger';
import { parseOfferDisplayTagsField } from 'src/offer/offer-display-tags.util';
import { parseCompetitorRatesField } from 'src/offer/competitor-rates';
import {
  requireProductTypeRowsField,
  resolveProductTypeUpdate,
} from 'src/offer/product-type.util';
import { AdminReadOperation, AuthAdminGuard } from './jwt-auth-admin.guard';
import {
  ADMIN_WEB_SESSION_CHANNEL,
  AdminSessionService,
} from './session/admin-session.service';
import { buildAdminRefreshCookie } from './session/admin-session-cookie';
import { RolesGuard } from './roles.guard';
import { Roles } from './roles.decorator';
import { RequirePermission } from './permissions.decorator';
import { MoneyApproval, assertMoneyApprover } from './money-approval';
import {
  WITHDRAW_RETURNED,
  canonicalWithdrawStatus,
  isSettledWithdrawStatus,
} from 'src/withdraw/withdraw-status';
import {
  optionalAdminActor,
  requireAdminActor,
  requireMoneyApprovalActor,
} from './activity/admin-activity.actor';
import { AdminActivityService } from './activity/admin-activity.service';
import {
  classifyAdminSearch,
  recordAdminRead,
} from './activity/admin-activity-read';
import { ConversionExportQueryDto } from './dto/conversion-export-query.dto';
import { ReleaseQuarantinedConversionDto } from './dto/release-quarantined-conversion.dto';
import {
  addConversionFrozen,
  addConversionRefusedActivity,
} from './add-conversion-frozen';
import { Public } from './public.decorator';
import { AdminForwarderGuard } from 'src/auth/admin-forwarder.guard';
import { RateLimitGuard, rateLimitClientKey } from 'src/auth/rate-limit.guard';
import { WebMcpBudgetGuard } from 'src/auth/webmcp-budget.guard';
import { RateLimit } from 'src/auth/rate-limit.decorator';
import {
  FileFieldsInterceptor,
  FileInterceptor,
  NoFilesInterceptor,
} from '@nestjs/platform-express';
import { multerLimits } from 'src/common/multer-limits';
import { resolveMaxUploadBytes } from 'src/media/media-folders.config';

const ADMIN_UPLOAD_LIMITS = {
  limits: multerLimits({ fileSize: resolveMaxUploadBytes() }),
};

// Strip unknown fields + coerce types (no global ValidationPipe in this app).
// Shared by unauthenticated admin-auth bodies and validated admin list bodies.
const adminAuthValidation = new ValidationPipe({
  transform: true,
  whitelist: true,
});

function coerceOptionalBoolean(value: unknown): boolean | undefined {
  if (typeof value === 'boolean') return value;
  if (typeof value === 'string') {
    const normalized = value.trim().toLowerCase();
    if (normalized === 'true' || normalized === '1') return true;
    if (normalized === 'false' || normalized === '0') return false;
  }
  return undefined;
}

function coerceOptionalNumber(value: unknown): number | undefined {
  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : undefined;
  }
  if (typeof value === 'string') {
    const normalized = value.trim();
    if (!normalized || normalized === 'undefined') return undefined;
    const parsed = Number(normalized);
    return Number.isFinite(parsed) ? parsed : undefined;
  }
  return undefined;
}

/**
 * Multipart optional text: absent or the "undefined" sentinel stays undefined
 * (partial saves must not touch the field). An empty string passes through —
 * it is an explicit clear from the admin form.
 */
function coerceOptionalText(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  if (value.trim() === 'undefined') return undefined;
  return value;
}

/**
 * Multipart nullable string: absent/"undefined" = no change; "" = clear to null.
 */
function coerceOptionalNullableString(
  value: unknown,
): string | null | undefined {
  if (value === undefined) return undefined;
  if (value === null) return null;
  if (typeof value !== 'string') return undefined;
  if (value.trim() === 'undefined') return undefined;
  const trimmed = value.trim();
  return trimmed === '' ? null : trimmed;
}

/**
 * Multipart nullable number: absent = no change; "" = clear to null.
 */
function coerceOptionalNullableNumber(
  value: unknown,
): number | null | undefined {
  if (value === undefined) return undefined;
  if (value === null) return null;
  if (typeof value === 'string' && value.trim() === '') return null;
  return coerceOptionalNumber(value);
}

type BannerUploadFiles = {
  image_1?: Express.Multer.File[];
  image_2?: Express.Multer.File[];
  image_3?: Express.Multer.File[];
  image_4?: Express.Multer.File[];
  image_5?: Express.Multer.File[];
};

type SpecificPageBannerUploadFiles = Pick<
  BannerUploadFiles,
  'image_1' | 'image_2' | 'image_3'
>;

function buildBannerUpdateDto(
  files: BannerUploadFiles,
  body: UpdateBannerHomeBodyDto,
): UpdateBannerHomeDto {
  return {
    image_1: files?.image_1?.[0] ?? null,
    image_2: files?.image_2?.[0] ?? null,
    image_3: files?.image_3?.[0] ?? null,
    image_4: files?.image_4?.[0] ?? null,
    image_5: files?.image_5?.[0] ?? null,
    link_1: body.link_1 ?? null,
    link_2: body.link_2 ?? null,
    link_3: body.link_3 ?? null,
    link_4: body.link_4 ?? null,
    link_5: body.link_5 ?? null,
    /*
     * #1412 follow-up — carry the destination discriminator through.
     *
     * This mapper enumerates the DTO field by field, and `link_kind_N` was
     * simply never listed: the body was validated with it and then it was
     * dropped on the floor before the service ever saw it. An admin's in-app
     * destination could not survive a save no matter what the client sent.
     */
    link_kind_1: body.link_kind_1,
    link_kind_2: body.link_kind_2,
    link_kind_3: body.link_kind_3,
    link_kind_4: body.link_kind_4,
    link_kind_5: body.link_kind_5,
    enabled_1: coerceOptionalBoolean(body.enabled_1),
    enabled_2: coerceOptionalBoolean(body.enabled_2),
    enabled_3: coerceOptionalBoolean(body.enabled_3),
    enabled_4: coerceOptionalBoolean(body.enabled_4),
    enabled_5: coerceOptionalBoolean(body.enabled_5),
    start_date_1: body.start_date_1,
    start_date_2: body.start_date_2,
    start_date_3: body.start_date_3,
    start_date_4: body.start_date_4,
    start_date_5: body.start_date_5,
    end_date_1: body.end_date_1,
    end_date_2: body.end_date_2,
    end_date_3: body.end_date_3,
    end_date_4: body.end_date_4,
    end_date_5: body.end_date_5,
    clear_image_1: coerceOptionalBoolean(body.clear_image_1),
    clear_image_2: coerceOptionalBoolean(body.clear_image_2),
    clear_image_3: coerceOptionalBoolean(body.clear_image_3),
    clear_image_4: coerceOptionalBoolean(body.clear_image_4),
    clear_image_5: coerceOptionalBoolean(body.clear_image_5),
  };
}

function buildSpecificPageBannerUpdateDto(
  files: SpecificPageBannerUploadFiles,
  body: UpdateSpecificPageBannerBodyDto,
): UpdateSpecificPageBannerDto {
  return {
    image_1: files?.image_1?.[0] ?? null,
    image_2: files?.image_2?.[0] ?? null,
    image_3: files?.image_3?.[0] ?? null,
    link_1: body.link_1 ?? null,
    link_2: body.link_2 ?? null,
    link_3: body.link_3 ?? null,
    link_kind_1: body.link_kind_1,
    link_kind_2: body.link_kind_2,
    link_kind_3: body.link_kind_3,
    enabled_1: coerceOptionalBoolean(body.enabled_1),
    enabled_2: coerceOptionalBoolean(body.enabled_2),
    enabled_3: coerceOptionalBoolean(body.enabled_3),
    start_date_1: body.start_date_1,
    start_date_2: body.start_date_2,
    start_date_3: body.start_date_3,
    end_date_1: body.end_date_1,
    end_date_2: body.end_date_2,
    end_date_3: body.end_date_3,
    clear_image_1: coerceOptionalBoolean(body.clear_image_1),
    clear_image_2: coerceOptionalBoolean(body.clear_image_2),
    clear_image_3: coerceOptionalBoolean(body.clear_image_3),
  };
}

/**
 * The upsize event fields of a multipart offer save, coerced (#471). Shared by
 * `update-offer` and the upsize-only save (#6498) so both read them alike.
 */
function upsizeUpdateFromDto(dto: UpdateOfferUpsizeDto) {
  return {
    upsize_start_date: coerceOptionalNullableString(dto.upsize_start_date),
    upsize_end_date: coerceOptionalNullableString(dto.upsize_end_date),
    upsize_start_time: coerceOptionalNullableString(dto.upsize_start_time),
    upsize_end_time: coerceOptionalNullableString(dto.upsize_end_time),
    upsize_special_commission: coerceOptionalNullableNumber(
      dto.upsize_special_commission,
    ),
    upsize_max_cap: coerceOptionalNullableNumber(dto.upsize_max_cap),
    // #4365: checked by the service against the cap, never stored.
    upsize_max_cap_currency: coerceOptionalNullableString(
      dto.upsize_max_cap_currency,
    ),
    upsize_all_product_types: coerceOptionalBoolean(
      dto.upsize_all_product_types,
    ),
    upsize_product_types:
      dto.upsize_product_types !== undefined
        ? requireProductTypeRowsField(
            dto.upsize_product_types,
            'upsize_product_types',
          )
        : undefined,
  };
}

// Admin auth is enforced at the CLASS level so every route fails closed by
// default; genuinely public routes opt out explicitly with @Public(). This is
// the structural fix for routes that were silently exposed by a missing guard.
@UseGuards(AuthAdminGuard, RolesGuard)
@Controller('admin')
export class AdminController {
  constructor(
    private readonly adminService: AdminService,
    private readonly userAdminService: UserAdminService,
    private readonly adminInviteService: AdminInviteService,
    private readonly closedBetaInviteService: ClosedBetaInviteService,
    private readonly adminSessions: AdminSessionService,
    private readonly adminScope: AdminScopeService,
    private readonly adminMyCashbackClaim: AdminMyCashbackClaimService,
    private readonly adminActivity: AdminActivityService,
    @Optional() private readonly adminRoles?: AdminRoleService,
  ) {}

  private async withPermissions<T>(value: T): Promise<T> {
    if (!value || typeof value !== 'object') return value;
    const record = value as { role?: unknown; permissions?: unknown };
    if (Array.isArray(record.permissions)) return value;
    const permissions = this.adminRoles
      ? await this.adminRoles.permissionsForRole(
          typeof record.role === 'string' ? record.role : undefined,
        )
      : permissionsForAdminRole(
          typeof record.role === 'string' ? record.role : undefined,
        );
    record.permissions = permissions;
    return value;
  }

  /**
   * ADDITIVE ONLY. The response body is unchanged — same long-lived `token` the
   * current Next.js admin stores server-side through NextAuth. Shortening it
   * here would sign every operator out mid-session, because that client knows
   * nothing about /admin/session/refresh.
   *
   * What is new is a Set-Cookie carrying an httpOnly refresh token, ignored by
   * the existing client and consumed by the static SPA that replaces it. The
   * body token gets shortened in Phase 1, once the SPA is the only caller.
   */
  // Decision 05: AdminForwarderGuard runs first on the four pre-auth routes, so
  // a refused call never reaches the Mongo-backed RateLimitGuard budget.
  @Public()
  @UseGuards(AdminForwarderGuard, RateLimitGuard)
  // FE-1: budget each (client, normalized email) pair so one client's flood
  // cannot spend another client's attempts; 20/min caps spraying from one
  // client. The backoff lives in UserAdminService.login (AdminLoginLockout).
  @RateLimit({
    windowMs: 60_000,
    max: 5,
    bodySubject: { field: 'email', maxPerClient: 20 },
  })
  @ApiBody({ type: LoginAdminDto })
  @Post('login')
  async login(
    @Body() createAdminDto: LoginAdminDto,
    @Res({ passthrough: true }) response: Response,
    @Req() req?: Request,
  ) {
    let result: Awaited<ReturnType<UserAdminService['login']>>;
    try {
      // Same client identity the guard just budgeted, so the backoff is per
      // (account, client) and one client cannot lock out another.
      result = await this.userAdminService.login(
        createAdminDto,
        rateLimitClientKey(req as Parameters<typeof rateLimitClientKey>[0]),
      );
    } catch (error) {
      if (error instanceof AdminLoginLockedException) {
        response.setHeader('Retry-After', error.retryAfterSeconds);
      }
      throw error;
    }

    const { refreshToken } = await this.adminSessions.startSession(
      result as unknown as {
        _id: unknown;
        email?: string;
        username?: string;
        role?: string;
        session_version?: number;
      },
      {
        rememberMe: createAdminDto.rememberMe,
        channel: ADMIN_WEB_SESSION_CHANNEL,
      },
    );
    const cookie = buildAdminRefreshCookie(refreshToken, {
      // Server configuration only — never a request header, which the caller
      // controls and could use to downgrade the cookie to plaintext.
      secure: process.env.NODE_ENV === 'production',
    });
    response.cookie(cookie.name, cookie.value, cookie.options);

    return this.withPermissions(result);
  }

  // ─── Admin invite + password reset (Resend-backed) ───

  // Approvers and above may invite (geo RBAC lets region leads add staff);
  // AdminInviteService caps the invited role at the inviter's own, so no one
  // can mint a role above theirs, and only a Super Admin can give the Super
  // Admin or Accountant role (#3113). RolesGuard runs after AuthAdminGuard so
  // req.user.role is populated; it normalises UI/API role vocabularies.
  @UseGuards(RateLimitGuard, AuthAdminGuard, RolesGuard)
  @RateLimit({ windowMs: 60_000, max: 10 })
  @Roles('approver')
  @ApiSecurity('access-token')
  @ApiBearerAuth()
  @ApiBody({ type: InviteAdminUserDto })
  @Post('invite')
  async invite(
    @Body(adminAuthValidation) body: InviteAdminUserDto,
    @Req() req: Request,
  ) {
    const access = this.adminScope
      ? await this.adminScope.resolveFromRequest(req)
      : HQ_ACCESS;
    return this.adminInviteService.invite(
      body.email,
      body.role,
      requireAdminActor(req),
      body.scope,
      access,
    );
  }

  // GH #1157 / GGC-202 — closed-beta Play invite (EN/TH). Template already
  // exists on EmailService; this is the superadmin batch send seam.
  @UseGuards(RateLimitGuard, AuthAdminGuard, RolesGuard)
  @RateLimit({ windowMs: 60_000, max: 5 })
  @Roles('superadmin')
  @ApiSecurity('access-token')
  @ApiBearerAuth()
  @ApiBody({ type: ClosedBetaInviteDto })
  @Post('closed-beta/invite')
  inviteClosedBeta(@Body(adminAuthValidation) body: ClosedBetaInviteDto) {
    return this.closedBetaInviteService.sendInvites(body);
  }

  @Public()
  @UseGuards(AdminForwarderGuard, RateLimitGuard)
  @RateLimit({ windowMs: 60_000, max: 5 })
  @ApiBody({ type: AcceptInviteDto })
  @Post('accept-invite')
  acceptInvite(@Body(adminAuthValidation) body: AcceptInviteDto) {
    return this.adminInviteService.acceptInvite(body);
  }

  @Public()
  @UseGuards(AdminForwarderGuard, RateLimitGuard)
  @RateLimit({ windowMs: 60_000, max: 5 })
  @ApiBody({ type: AdminForgotPasswordDto })
  @Post('forgot-password')
  forgotPassword(@Body(adminAuthValidation) body: AdminForgotPasswordDto) {
    return this.adminInviteService.forgotPassword(body.email);
  }

  @Public()
  @UseGuards(AdminForwarderGuard, RateLimitGuard)
  @RateLimit({ windowMs: 60_000, max: 5 })
  @ApiBody({ type: AdminResetPasswordDto })
  @Post('reset-password')
  resetPassword(@Body(adminAuthValidation) body: AdminResetPasswordDto) {
    return this.adminInviteService.resetPassword(body);
  }

  @UseGuards(AuthAdminGuard, RolesGuard, WebMcpBudgetGuard)
  @ApiSecurity('access-token')
  @ApiBearerAuth()
  @Roles('viewer')
  @AdminMcpRead()
  @Get('profile')
  async getProfile(@Req() req: Request) {
    const actor = requireAdminActor(req);
    const profile = await this.userAdminService.findById(actor.id);
    const presented = await this.adminScope.presentUser(profile);
    return this.withPermissions(presented);
  }

  /**
   * Self-service display name. Must be declared before `PATCH :id` so Nest
   * does not treat `profile` as an admin-user id (that route is superadmin-only).
   */
  @UseGuards(RateLimitGuard, AuthAdminGuard, RolesGuard)
  @RateLimit({ windowMs: 60_000, max: 10 })
  @ApiSecurity('access-token')
  @ApiBearerAuth()
  @ApiBody({ type: PatchAdminProfileDto })
  @Roles('viewer')
  @Patch('profile')
  async updateOwnProfile(
    @Req() req: Request,
    @Body(adminAuthValidation) body: PatchAdminProfileDto,
  ) {
    const actor = requireAdminActor(req);
    const updated = await this.userAdminService.updateOwnProfile(
      actor.id,
      body.username,
      actor,
    );
    const presented = await this.adminScope.presentUser(updated);
    return this.withPermissions(presented);
  }

  @UseGuards(RateLimitGuard, AuthAdminGuard, RolesGuard)
  @RateLimit({ windowMs: 60_000, max: 5 })
  @ApiSecurity('access-token')
  @ApiBearerAuth()
  @ApiBody({ type: ChangeAdminPasswordDto })
  @Roles('viewer')
  @Post('change-password')
  changeOwnPassword(
    @Req() req: Request,
    @Body(adminAuthValidation) body: ChangeAdminPasswordDto,
  ) {
    const actor = requireAdminActor(req);
    return this.userAdminService.changeOwnPassword(
      actor.id,
      body.currentPassword,
      body.password,
      actor,
    );
  }

  /**
   * Admin-only MyCashback link via OTP. Must stay a literal path so Nest does
   * not treat `mycashback-claim` as an admin-user id.
   */
  @UseGuards(AuthAdminGuard, RateLimitGuard, RolesGuard)
  @RateLimit({
    windowMs: 60_000,
    max: 5,
    key: 'admin:mycashback-claim:request',
    authenticatedPrincipal: { maxPerClient: 20 },
  })
  @ApiSecurity('access-token')
  @ApiBearerAuth()
  @ApiBody({ type: AdminMyCashbackClaimRequestDto })
  @Roles('approver')
  @RequirePermission('withdraw:approve')
  @Post('mycashback-claim/request')
  async requestMyCashbackClaim(
    @Req() req: Request,
    @Body(adminAuthValidation) body: AdminMyCashbackClaimRequestDto,
  ) {
    return this.adminMyCashbackClaim.requestClaim(
      requireAdminActor(req),
      body,
      await this.adminScope.resolveFromRequest(req),
    );
  }

  @UseGuards(AuthAdminGuard, RateLimitGuard, RolesGuard)
  @RateLimit({
    windowMs: 60_000,
    max: 10,
    key: 'admin:mycashback-claim:verify',
    authenticatedPrincipal: { maxPerClient: 40 },
  })
  @ApiSecurity('access-token')
  @ApiBearerAuth()
  @ApiBody({ type: AdminMyCashbackClaimVerifyDto })
  @Roles('approver')
  @RequirePermission('withdraw:approve')
  @Post('mycashback-claim/verify')
  async verifyMyCashbackClaim(
    @Req() req: Request,
    @Body(adminAuthValidation) body: AdminMyCashbackClaimVerifyDto,
  ) {
    return this.adminMyCashbackClaim.verifyClaim(
      requireAdminActor(req),
      body,
      await this.adminScope.resolveFromRequest(req),
    );
  }

  @UseGuards(AuthAdminGuard, RolesGuard)
  @ApiSecurity('access-token')
  @ApiBearerAuth()
  @Roles('viewer')
  @Get('regions')
  listAdminRegions() {
    return this.adminScope.listRegions();
  }

  @UseGuards(AuthAdminGuard, RolesGuard)
  @ApiSecurity('access-token')
  @ApiBearerAuth()
  @Roles('viewer')
  @Get('roles')
  async getRoles() {
    if (this.adminRoles) {
      return { data: await this.adminRoles.list() };
    }
    // Specs that omit AdminRoleService still get built-ins with adminCount 0.
    return {
      data: presentBuiltInAdminRoles().map((role) => ({
        ...role,
        adminCount: 0,
      })),
    };
  }

  /**
   * #5862 R-M2: a custom role's permissions hold for admins in every country,
   * so the catalog is head office's, like the other settings that apply to
   * every country: a country-scoped Super Admin or a region lead gets 403
   * GLOBAL_SETTING_COUNTRY_SCOPED before anything is read or written. The
   * change and its activity row are one transaction (`appendRequired`), so a
   * lost row leaves the catalog as it was. The read above is unchanged.
   */
  private async requireRoleCatalogWrite(req: Request) {
    const actor = requireAdminActor(req);
    await requireGlobalSettingWrite(this.adminScope, req);
    if (!this.adminRoles) {
      throw new BadRequestException('Role catalog is not available.');
    }
    return { actor, roles: this.adminRoles };
  }

  /** #4262 / BE-11: create a custom role. Head office only (#5862 R-M2). */
  @UseGuards(AuthAdminGuard, RolesGuard)
  @ApiSecurity('access-token')
  @ApiBearerAuth()
  @Roles('superadmin')
  @RequirePermission('adminUsers:manage')
  @Post('roles')
  async createRole(
    @Body(adminAuthValidation) body: CreateAdminRoleDto,
    @Req() req: Request,
  ) {
    const { actor, roles } = await this.requireRoleCatalogWrite(req);
    return roles.create(body, (role, session) =>
      this.adminActivity.appendRequired(
        {
          actor_type: 'admin',
          actor_id: actor.id,
          actor_label: actor.label || actor.id,
          action: 'admin_role.created',
          entity_type: 'admin_role',
          entity_id: role.id,
          summary: `Created admin role ${role.label}`,
          metadata: {
            role_id: role.id,
            label: role.label,
            permission_count: role.permissions.length,
          },
        },
        session,
      ),
    );
  }

  /** #4262 / BE-11: update a custom role. Head office only (#5862 R-M2). */
  @UseGuards(AuthAdminGuard, RolesGuard)
  @ApiSecurity('access-token')
  @ApiBearerAuth()
  @Roles('superadmin')
  @RequirePermission('adminUsers:manage')
  @Put('roles/:id')
  async updateRole(
    @Param('id') id: string,
    @Body(adminAuthValidation) body: UpdateAdminRoleDto,
    @Req() req: Request,
  ) {
    const { actor, roles } = await this.requireRoleCatalogWrite(req);
    return roles.update(id, body, (role, session) =>
      this.adminActivity.appendRequired(
        {
          actor_type: 'admin',
          actor_id: actor.id,
          actor_label: actor.label || actor.id,
          action: 'admin_role.updated',
          entity_type: 'admin_role',
          entity_id: role.id,
          summary: `Updated admin role ${role.label}`,
          metadata: {
            role_id: role.id,
            label: role.label,
            permission_count: role.permissions.length,
          },
        },
        session,
      ),
    );
  }

  /**
   * #4262 / BE-11: delete a custom role (refused while held). Head office
   * only (#5862 R-M2).
   */
  @UseGuards(AuthAdminGuard, RolesGuard)
  @ApiSecurity('access-token')
  @ApiBearerAuth()
  @Roles('superadmin')
  @RequirePermission('adminUsers:manage')
  @Delete('roles/:id')
  async deleteRole(@Param('id') id: string, @Req() req: Request) {
    const { actor, roles } = await this.requireRoleCatalogWrite(req);
    return roles.remove(id, (role, session) =>
      this.adminActivity.appendRequired(
        {
          actor_type: 'admin',
          actor_id: actor.id,
          actor_label: actor.label || actor.id,
          action: 'admin_role.deleted',
          entity_type: 'admin_role',
          entity_id: role.id,
          summary: `Deleted admin role ${role.id}`,
          metadata: { role_id: role.id },
        },
        session,
      ),
    );
  }

  @UseGuards(AuthAdminGuard, RolesGuard)
  @ApiSecurity('access-token')
  @ApiBearerAuth()
  @Roles('viewer')
  @Get('created-conversions')
  async getCreatedConversions(
    @Query('limit') limit?: number,
    @Query('page') page?: number,
    @Req() req?: Request,
  ) {
    const access = this.adminScope
      ? await this.adminScope.resolveFromRequest(req ?? {})
      : HQ_ACCESS;
    return this.adminService.getCreatedConversions(
      Number(limit) || 10,
      Number(page) || 1,
      access,
    );
  }

  @UseGuards(AuthAdminGuard, RolesGuard)
  @ApiSecurity('access-token')
  @ApiBearerAuth()
  @Roles('viewer')
  @Get('top-brands')
  async getTopBrands(@Query('market') market?: string, @Req() req?: Request) {
    const access = this.adminScope
      ? await this.adminScope.resolveFromRequest(req ?? {})
      : HQ_ACCESS;
    return this.adminService.getTopBrands(market, access);
  }

  @UseGuards(AuthAdminGuard)
  @ApiSecurity('access-token')
  @ApiBearerAuth()
  // Homepage merchandising config (writes the banner config doc) — a mutation,
  // so it must not be reachable by a read-only viewer.
  @Roles('approver')
  @RequirePermission('brands:manage')
  @AdminMcpWrite()
  @Put('top-brands')
  async saveTopBrands(
    @Body() body: SaveTopBrandsDto,
    @Query('market') market?: string,
    @Req() req?: Request,
  ) {
    const access = this.adminScope
      ? await this.adminScope.resolveFromRequest(req ?? {})
      : HQ_ACCESS;
    return this.adminService.saveTopBrands(
      body,
      market,
      access,
      req ? requireAdminActor(req) : undefined,
    );
  }

  @UseGuards(AuthAdminGuard, RolesGuard)
  @ApiSecurity('access-token')
  @ApiBearerAuth()
  @Roles('viewer')
  @Get('landing-rails')
  async getLandingRails(
    @Query('market') market?: string,
    @Req() req?: Request,
  ) {
    const access = this.adminScope
      ? await this.adminScope.resolveFromRequest(req ?? {})
      : HQ_ACCESS;
    return this.adminService.getLandingRails(market, access);
  }

  @UseGuards(AuthAdminGuard)
  @ApiSecurity('access-token')
  @ApiBearerAuth()
  // Homepage curated rails — a mutation, so it must not be reachable by a
  // read-only viewer (mirrors the Top brands write gate).
  @Roles('approver')
  @RequirePermission('brands:manage')
  @Put('landing-rails')
  async saveLandingRails(
    @Body() body: SaveLandingRailsDto,
    @Query('market') market?: string,
    @Req() req?: Request,
  ) {
    const access = this.adminScope
      ? await this.adminScope.resolveFromRequest(req ?? {})
      : HQ_ACCESS;
    return this.adminService.saveLandingRails(
      body,
      market,
      access,
      req ? requireAdminActor(req) : undefined,
    );
  }

  // Creating an admin account is a superadmin action (parallels the gated
  // invite flow); without this gate any authenticated admin could mint a
  // superadmin via a mass-assigned role.
  @UseGuards(AuthAdminGuard, RolesGuard)
  @Roles('superadmin')
  @ApiSecurity('access-token') // Apply the security scheme defined globally
  @ApiBearerAuth()
  @ApiBody({ type: RegisterAdminDto })
  @Post('register')
  async register(
    @Body() createAdminDto: RegisterAdminDto,
    @Req() req: Request,
  ) {
    const access = this.adminScope
      ? await this.adminScope.resolveFromRequest(req)
      : HQ_ACCESS;
    return this.userAdminService.register(
      createAdminDto,
      requireAdminActor(req),
      access,
    );
  }

  @UseGuards(AuthAdminGuard)
  @ApiSecurity('access-token') // Apply the security scheme defined globally
  @ApiBearerAuth() // This directly applies Bearer authentication
  // @ApiHeader({
  //   name: 'Authorization',
  //   description: 'Bearer token',
  //   required: true,
  //   schema: {
  //     type: 'string',
  //     example: 'Bearer eyJhb',
  //   },
  // })
  // Dead stub today (returns a string, no DB write). Guarded at superadmin so
  // it can never be implemented open by a later edit without a deliberate review.
  @Roles('superadmin')
  @Post()
  create(@Body() createAdminDto: CreateAdminDto) {
    return this.adminService.create(createAdminDto);
  }

  @UseGuards(AuthAdminGuard, RolesGuard, WebMcpBudgetGuard, RateLimitGuard)
  @RateLimit({ windowMs: 60_000, max: 60 })
  @ApiSecurity('access-token') // Apply the security scheme defined globally
  @ApiBearerAuth() // This directly applies Bearer authentication
  @Roles('viewer')
  @AdminMcpRead()
  @Get('withdraw-all')
  async withdrawAll(
    @Query('limit') limit?: number,
    @Query('page') page?: number,
    @Query('search') search?: string,
    @Query('status') status?: string,
    @Query('method') method?: string,
    // #1890 — optional launch-market scope (TH/VN/PH/LA). Unsupported values
    // are ignored downstream rather than 400'd: per-param handlers have no DTO
    // metatype, so the global ValidationPipe's forbidNonWhitelisted cannot see
    // this param at all.
    @Query('market') market?: string,
    // Statuses to leave out (comma-separated) — the withdraw screen's "already
    // handled" table asks for everything except `pending`, which the standalone
    // queue above it already owns. Unbound here it is silently dropped and that
    // table repeats the pending rows.
    @Query('excludeStatus') excludeStatus?: string,
    @Req() req?: Request,
    @Query('sort') sort?: string,
  ) {
    const access = this.adminScope
      ? await this.adminScope.resolveFromRequest(req ?? {})
      : HQ_ACCESS;
    const rawSort = (req?.query as Record<string, unknown> | undefined)?.sort;
    const effectiveSort =
      sort ?? (typeof rawSort === 'string' ? rawSort : undefined);
    const result =
      effectiveSort !== undefined
        ? await this.adminService.getWithdrawAll(
            page,
            limit,
            search,
            status,
            method,
            market,
            excludeStatus,
            access,
            effectiveSort,
          )
        : await this.adminService.getWithdrawAll(
            page,
            limit,
            search,
            status,
            method,
            market,
            excludeStatus,
            access,
          );
    await recordAdminRead(this.adminActivity, req, {
      action: 'withdraw.list_viewed',
      entity_type: 'withdraw',
      summary: 'Viewed withdrawal queue',
      search,
      result,
      subjectField: 'user_id',
      market,
    });
    return result;
  }

  @UseGuards(AuthAdminGuard, RolesGuard, RateLimitGuard)
  @RateLimit({ windowMs: 60_000, max: 60 })
  @ApiSecurity('access-token')
  @ApiBearerAuth()
  @Roles('viewer')
  @AdminMcpRead()
  @Get('withdraw-summary')
  async withdrawSummary(
    @Query('market') market?: string,
    @Req() req?: Request,
  ) {
    const access = this.adminScope
      ? await this.adminScope.resolveFromRequest(req ?? {})
      : HQ_ACCESS;
    return this.adminService.getWithdrawSummary(market, access);
  }

  @UseGuards(AuthAdminGuard, RolesGuard, WebMcpBudgetGuard)
  @ApiSecurity('access-token') // Apply the security scheme defined globally
  @ApiBearerAuth() // This directly applies Bearer authentication
  @Roles('viewer')
  @AdminMcpRead()
  @Get('conversion-all')
  async getConversionAll(
    @Query('page') page?: string,
    @Query('limit') limit?: string,
    @Query('search') search?: string,
    @Query('status') status?: string,
    @Query('key') key?: string,
    /** #1890 — optional launch-market scope; see `withdrawAll`. */
    @Query('market') market?: string,
    @Req() req?: Request,
  ) {
    const access = this.adminScope
      ? await this.adminScope.resolveFromRequest(req ?? {})
      : HQ_ACCESS;
    return this.adminService.getConversionAll(
      // Number(undefined) is NaN, so these fallbacks pick the defaults when a
      // request names no page or size. AdminService.getConversionAll clamps
      // both as well (adminListPaging, #5041): a NaN, a fraction, a negative
      // or a huge value is held to a real page before the aggregation.
      Number(page) || 1,
      Number(limit) || 10,
      search,
      key,
      status,
      market,
      access,
    );
  }

  /**
   * #4361 (BE-02, page 20): the Pending, Approved and Rejected counts above
   * the conversion list, for the list's search, search field and market. Its
   * `status`, page and size are not read: each frame sets its own status, so
   * picking one never zeroes the others. The list's guards exactly: `viewer`
   * and readable through the admin MCP, with no permission, no rate limit
   * and no read row, as the list has none. Counts only. Stricter than the
   * list in two ways: a session with no admin identity is refused first, and
   * without the scope service nothing is counted as head office.
   */
  @UseGuards(AuthAdminGuard, RolesGuard, WebMcpBudgetGuard)
  @ApiSecurity('access-token')
  @ApiBearerAuth()
  @Roles('viewer')
  @AdminMcpRead()
  @Get('conversion-all/summary')
  async getConversionAllSummary(
    @Query('search') search?: string,
    @Query('key') key?: string,
    @Query('market') market?: string,
    @Req() req?: Request,
  ) {
    requireAdminActor(req);
    if (!this.adminScope) {
      throw new ForbiddenException(
        'The conversion counts are unavailable right now.',
      );
    }
    const access = await this.adminScope.resolveFromRequest(req ?? {});
    return this.adminService.conversionListSummary(
      { search, key, market },
      access,
    );
  }

  /**
   * The conversion list as a CSV file (#4364, BE-23), page 20's "Export
   * (CSV)". `support` and up, like the transactions and Platform activity
   * exports: a bulk file of member-linked rows is not a read-only viewer's
   * list. MCP is not allowlisted. Rate limited to 10 a minute. The list's
   * filters and country scope, with no head-office fallback: without the
   * scope service the export is refused. The read is access-logged as
   * `conversion.list_exported` (the row count and the kind of search, never
   * the search) before the file is sent, so a failed log sends nothing.
   */
  @ApiSecurity('access-token')
  @ApiBearerAuth()
  @Roles('support')
  @UseGuards(RateLimitGuard)
  @RateLimit({ windowMs: 60_000, max: 10 })
  @ApiProduces('text/csv')
  @Get('conversion-all/export')
  async exportConversionList(
    @Query(
      new ValidationPipe({
        transform: true,
        whitelist: true,
        forbidNonWhitelisted: true,
      }),
    )
    query: ConversionExportQueryDto,
    @Req() req: Request,
    @Res() res: Response,
  ): Promise<void> {
    const actor = requireAdminActor(req);
    if (!this.adminScope) {
      throw new ForbiddenException(
        'The conversion export is unavailable right now.',
      );
    }
    const access = await this.adminScope.resolveFromRequest(req);
    const { csv, rowCount } = await this.adminService.exportConversionList(
      query,
      access,
    );
    await this.adminActivity.appendRead({
      actor_id: actor.id,
      actor_label: actor.label,
      action: 'conversion.list_exported',
      entity_type: 'conversion',
      summary: 'Exported the conversion list',
      metadata: {
        result_count: rowCount,
        // The list searches only in a picked field, so a term sent without
        // one filtered nothing and is not logged as a search.
        ...classifyAdminSearch(query.key ? query.search : undefined),
      },
    });
    const exportDay = new Date().toISOString().slice(0, 10);
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="conversions-${exportDay}.csv"`,
    );
    res.setHeader('Cache-Control', 'no-store');
    res.send(csv);
  }

  // POST that only reads. The class carries RolesGuard but no class-level
  // @Roles, so a route without its own tier is one RolesGuard fails open on.
  @UseGuards(AuthAdminGuard, RolesGuard)
  @Roles('viewer')
  @ApiSecurity('access-token') // Apply the security scheme defined globally
  @ApiBearerAuth() // This directly applies Bearer authentication
  @Post('getConversionInWithdraw')
  async getConversionInWithdraw(
    @Body() body: GetConversionInWithdrawDto,
    @Req() req?: Request,
  ) {
    const access = this.adminScope
      ? await this.adminScope.resolveFromRequest(req ?? {})
      : HQ_ACCESS;
    return this.adminService.getConversionInWithdraw(body.data, access);
  }

  @UseGuards(AuthAdminGuard, RolesGuard, WebMcpBudgetGuard)
  @ApiSecurity('access-token') // Apply the security scheme defined globally
  @ApiBearerAuth() // This directly applies Bearer authentication
  @Roles('viewer')
  @AdminMcpRead()
  @Get('get-fee-rate')
  getFeeRate() {
    return this.adminService.getFeeRate();
  }

  // Public: the customer app reads only the referral bonus % (not the rest of
  // the admin-guarded fee singleton) to render the dynamic Share & Earn copy.
  @Public()
  @Get('referral-bonus-percent')
  getReferralBonusPercent() {
    return this.adminService.getReferralBonusPercent();
  }

  @UseGuards(AuthAdminGuard)
  @ApiBody({ type: UpdateFeeRateDto })
  @ApiSecurity('access-token') // Apply the security scheme defined globally
  @ApiBearerAuth() // This directly applies Bearer authentication
  @Roles('superadmin')
  @RequirePermission('fee:manage')
  @Patch('update-fee-rate/:id')
  async updateFeeRate(
    @Param('id') id: string,
    @Body() updateAdminDto: UpdateFeeRateDto,
    @Req() req?: Request,
  ) {
    // #3962: every fee change is recorded with who made it, so a save with
    // no identity is refused before anything is read or written.
    const actor = requireAdminActor(req);
    const access = this.adminScope
      ? await this.adminScope.resolveFromRequest(req ?? {})
      : HQ_ACCESS;
    return this.adminService.updateFeeRate(updateAdminDto, id, access, actor);
  }

  // #3962: the fee change history, newest first. Same gate as get-fee-rate:
  // whoever can read the fees can read who changed them.
  @UseGuards(AuthAdminGuard, RolesGuard)
  @ApiSecurity('access-token')
  @ApiBearerAuth()
  @Roles('viewer')
  @Get('fee-rate-history')
  getFeeRateHistory(
    @Query(
      new ValidationPipe({
        transform: true,
        whitelist: true,
        forbidNonWhitelisted: true,
      }),
    )
    query: FeeRateHistoryQueryDto,
  ) {
    return this.adminService.getFeeRateHistory(query);
  }
  // @Get(':id')
  // findOne(@Param('id') id: string) {
  //   return this.adminService.findOne(id);
  // }
  @UseInterceptors(FileInterceptor('file', ADMIN_UPLOAD_LIMITS))
  @UseGuards(AuthAdminGuard)
  @ApiSecurity('access-token') // Apply the security scheme defined globally
  @ApiBearerAuth() // This directly applies Bearer authentication
  @Roles('approver')
  @RequirePermission('withdraw:manage')
  // #3113: the multipart body (and so the status) is parsed after guards run,
  // so the Accountant-only check happens below, before the service writes
  // anything. It covers approved/paid (money leaves) and returned (money that
  // already left goes back to the member's Available balance). Other
  // statuses keep today's rules.
  @MoneyApproval('handler')
  @Patch('update-request-withdraw')
  async updateRequestWithdraw(
    @UploadedFile() file: Express.Multer.File,
    @Body() updateAdminDto: UpdateRequestWithdrawDto,
    @Req() req: Request,
  ) {
    const status = updateAdminDto?.status;
    if (
      isSettledWithdrawStatus(status) ||
      canonicalWithdrawStatus(status) === WITHDRAW_RETURNED
    ) {
      assertMoneyApprover(req);
    }
    const access = this.adminScope
      ? await this.adminScope.resolveFromRequest(req ?? {})
      : HQ_ACCESS;
    return this.adminService.updateRequestWithdraw(
      updateAdminDto,
      file,
      // Carries the admin's email for the two-person rule (#3113).
      requireMoneyApprovalActor(req),
      access,
    );
  }

  // Admin-account management (change role / delete). Superadmin-only: these
  // catch-all :id routes previously had NO guard at all, allowing anonymous
  // mass-assignment of role:'superadmin' onto any admin record.
  @UseGuards(AuthAdminGuard, RolesGuard)
  @Roles('superadmin')
  @ApiSecurity('access-token')
  @ApiBearerAuth()
  @Patch(':id')
  async update(
    @Param('id') id: string,
    @Body() updateAdminDto: UpdateAdminDto,
    @Req() req: Request,
  ) {
    const access = this.adminScope
      ? await this.adminScope.resolveFromRequest(req)
      : HQ_ACCESS;
    return this.adminService.update(
      id,
      updateAdminDto,
      requireAdminActor(req),
      access,
    );
  }

  @UseGuards(AuthAdminGuard, RolesGuard)
  @Roles('superadmin')
  @ApiSecurity('access-token')
  @ApiBearerAuth()
  @Delete(':id')
  async remove(@Param('id') id: string, @Req() req: Request) {
    const access = this.adminScope
      ? await this.adminScope.resolveFromRequest(req)
      : HQ_ACCESS;
    return this.adminService.remove(id, requireAdminActor(req), access);
  }

  @UseGuards(AuthAdminGuard, RolesGuard)
  @ApiSecurity('access-token') // Apply the security scheme defined globally
  @ApiBearerAuth() // This directly applies Bearer authentication
  @Roles('viewer')
  @Get()
  async findAll(
    @Query('limit') limit?: number,
    @Query('page') page?: number,
    @Query('search') search?: string,
    @Req() req?: Request,
  ) {
    const access = this.adminScope
      ? await this.adminScope.resolveFromRequest(req ?? {})
      : HQ_ACCESS;
    return this.adminService.findAll(page, limit, search, access);
  }

  // @UseInterceptors(
  //   FileInterceptor('logo_desktop'),
  //   // FileInterceptor('logo_mobile'),
  // )
  @UseInterceptors(
    FileFieldsInterceptor(
      [
        { name: 'logo_desktop', maxCount: 1 },
        { name: 'logo_mobile', maxCount: 1 },
        { name: 'banner', maxCount: 1 },
        { name: 'logo_circle', maxCount: 1 },
        { name: 'banner_mobile', maxCount: 1 },
      ],
      ADMIN_UPLOAD_LIMITS,
    ),
  )
  @UseGuards(AuthAdminGuard)
  @ApiSecurity('access-token')
  @ApiBearerAuth()
  // Edits commission_store / max_cap (cashback economics, fee-like) alongside
  // offer content — raised from approver to superadmin per the Phase-2 review.
  @Roles('superadmin')
  @Patch('update-offer/:id')
  async updateOffer(
    @Param('id') id: string,
    @Body() updateAdminDto: UpdateOfferAdminDto,
    @UploadedFiles()
    files: {
      banner_mobile?: Express.Multer.File[];
      logo_desktop?: Express.Multer.File[];
      logo_mobile?: Express.Multer.File[];
      banner?: Express.Multer.File[];
      logo_circle?: Express.Multer.File[];
    },
    @Req() req?: Request,
  ) {
    const updateData = {
      logo_desktop: files?.logo_desktop ? files?.logo_desktop?.[0] : null,
      logo_mobile: files?.logo_mobile ? files?.logo_mobile?.[0] : null,
      banner: files?.banner ? files?.banner?.[0] : null,
      banner_mobile: files?.banner_mobile ? files?.banner_mobile?.[0] : null,
      logo_circle: files?.logo_circle ? files?.logo_circle?.[0] : null,
      offer_name_display: updateAdminDto.offer_name_display,
      lookup_value: updateAdminDto.lookup_value,
      offer_display_tags: parseOfferDisplayTagsField(
        updateAdminDto.offer_display_tags,
      ),
      disabled: coerceOptionalBoolean(updateAdminDto?.disabled),
      // #3112: "Partner allows cashback"; only a clear yes/no is forwarded.
      cashback_allowed: coerceOptionalBoolean(updateAdminDto.cashback_allowed),
      commission_store: coerceOptionalNumber(updateAdminDto.commission_store),
      // #4969: the GoGoCash fee mode; the DTO takes only auto or manual. A
      // save that sends none forwards no key (review round 1, finding 1).
      ...(updateAdminDto.fee_mode !== undefined
        ? { fee_mode: updateAdminDto.fee_mode }
        : {}),
      competitor_rates: parseCompetitorRatesField(
        updateAdminDto.competitor_rates,
      ),
      max_cap: coerceOptionalNumber(updateAdminDto.max_cap),
      extra_store: coerceOptionalBoolean(updateAdminDto.extra_store),
      is_platform: coerceOptionalBoolean(updateAdminDto.is_platform),
      tracking_link:
        updateAdminDto.tracking_link &&
        updateAdminDto.tracking_link.toString() !== 'undefined'
          ? updateAdminDto.tracking_link
          : undefined,
      merchant_domains:
        updateAdminDto.merchant_domains !== undefined
          ? updateAdminDto.merchant_domains
              .split(/[,\n]/)
              .map((value) => value.trim())
              .filter(Boolean)
          : undefined,
      // #3054: absent leaves the Shop now page alone; "" clears it.
      shop_now_url: coerceOptionalNullableString(updateAdminDto.shop_now_url),
      // #1203 — Info from partner always posts these; dropping them here made
      // Affiliate brand name / network saves look green while Mongo stayed stale.
      affiliate_network_id:
        updateAdminDto.affiliate_network_id !== undefined &&
        updateAdminDto.affiliate_network_id.toString() !== 'undefined'
          ? String(updateAdminDto.affiliate_network_id).trim()
          : undefined,
      deeplink_store_id:
        updateAdminDto.deeplink_store_id !== undefined &&
        updateAdminDto.deeplink_store_id.toString() !== 'undefined'
          ? String(updateAdminDto.deeplink_store_id).trim()
          : undefined,
      product_type: resolveProductTypeUpdate({
        product_types: updateAdminDto.product_types,
        product_type: updateAdminDto.product_type,
      }),
      all_product_types: coerceOptionalBoolean(
        updateAdminDto.all_product_types,
      ),
      ...upsizeUpdateFromDto(updateAdminDto),
      tracking_period_mode: updateAdminDto.tracking_period_mode,
      tracking_mode: updateAdminDto.tracking_mode,
      confirm_mode: updateAdminDto.confirm_mode,
      tracking_days: coerceOptionalDayCount(
        updateAdminDto.tracking_days,
        'tracking_days',
      ),
      confirm_days: coerceOptionalDayCount(
        updateAdminDto.confirm_days,
        'confirm_days',
      ),
      flow_type: updateAdminDto.flow_type,
      tracking_subtitle: coerceOptionalText(updateAdminDto.tracking_subtitle),
      confirm_subtitle: coerceOptionalText(updateAdminDto.confirm_subtitle),
      policy_category_id: coerceOptionalPolicyCategoryId(
        updateAdminDto.policy_category_id,
      ),
      custom_terms: coerceOptionalText(updateAdminDto.custom_terms),
      note_to_user: coerceOptionalText(updateAdminDto.note_to_user),
      ...(updateAdminDto.brand_color !== undefined
        ? { brand_color: updateAdminDto.brand_color.trim().toUpperCase() }
        : {}),
    };
    const access = this.adminScope
      ? await this.adminScope.resolveFromRequest(req ?? {})
      : HQ_ACCESS;
    // #3112: a "Partner allows cashback" answer is audited with who saved it,
    // and so is a member rate above partner x 70% (S4), so a save that sends
    // either needs the admin's identity. So does a GoGoCash fee mode (#4969
    // review round 1, finding 5): its change is written to the brand change
    // history, which records only a save that names its admin. Any other save
    // passes the admin when the session names one, so a brand-terms version
    // (#3106) and programme field history (#3982) still record who saved when
    // the session names one.
    const actor =
      updateData.cashback_allowed !== undefined ||
      updateData.commission_store !== undefined ||
      updateData.product_type !== undefined ||
      updateData.fee_mode !== undefined
        ? requireAdminActor(req ?? {})
        : optionalAdminActor(req ?? {});
    return this.adminService.updateOffer(id, updateData, access, actor);
  }

  // #6498: the brand page's Upsize event save. Any admin who manages brands
  // (Admin, Editor, or a custom role with brands:manage) sets up, changes and
  // removes an upsize. The body takes upsize fields only (anything else is
  // refused), so the base commission, max cap and tracking link stay on
  // update-offer's superadmin bar. It runs the same service save, so the same
  // checks apply: the admin's markets, the upsize cap currency (#4365) and the
  // member-rate ceiling (#4939).
  @UseInterceptors(NoFilesInterceptor())
  @UseGuards(AuthAdminGuard, RolesGuard)
  @ApiSecurity('access-token')
  @ApiBearerAuth()
  @Roles('support')
  @RequirePermission('brands:manage')
  @Patch('offer/:id/upsize')
  async updateOfferUpsize(
    @Param('id') id: string,
    @Body(
      new ValidationPipe({
        transform: true,
        whitelist: true,
        forbidNonWhitelisted: true,
      }),
    )
    body: UpdateOfferUpsizeDto,
    @Req() req?: Request,
  ) {
    const access = this.adminScope
      ? await this.adminScope.resolveFromRequest(req ?? {})
      : HQ_ACCESS;
    return this.adminService.updateOffer(
      id,
      upsizeUpdateFromDto(body),
      access,
      optionalAdminActor(req ?? {}),
    );
  }

  @UseGuards(AuthAdminGuard)
  @ApiSecurity('access-token')
  @ApiBearerAuth()
  @Roles('superadmin')
  @RequirePermission('brands:manage')
  @AdminMcpWrite()
  @Patch('offer/:id/country-membership')
  async patchOfferCountryMembership(
    @Param('id') id: string,
    @Body(
      new ValidationPipe({
        transform: true,
        whitelist: true,
        forbidNonWhitelisted: true,
      }),
    )
    body: PatchOfferCountryMembershipDto,
    @Req() req?: Request,
  ) {
    const access = this.adminScope
      ? await this.adminScope.resolveFromRequest(req ?? {})
      : HQ_ACCESS;
    return this.adminService.patchOfferCountryMembership(id, body, access);
  }

  // #5438 slice 3: the program page's one-step accept of a partner currency
  // a sync kept a capped program out of. It saves the currency and the caps
  // typed again, so it takes the program save's own tier (superadmin, as
  // `update-offer/:id`), scoped to the admin's markets. No MCP twin.
  @UseGuards(AuthAdminGuard)
  @ApiSecurity('access-token')
  @ApiBearerAuth()
  @Roles('superadmin')
  @Patch('offer/:id/partner-currency')
  async acceptOfferPartnerCurrency(
    @Param('id') id: string,
    @Body(
      new ValidationPipe({
        transform: true,
        whitelist: true,
        forbidNonWhitelisted: true,
      }),
    )
    body: AcceptPartnerCurrencyDto,
    @Req() req: Request,
  ) {
    const actor = requireAdminActor(req);
    const access = await this.adminScope.resolveFromRequest(req);
    return this.adminService.acceptOfferPartnerCurrency(
      id,
      body,
      access,
      actor,
    );
  }

  @UseGuards(AuthAdminGuard)
  @ApiSecurity('access-token')
  @ApiBearerAuth()
  @Roles('approver')
  @RequirePermission('brands:manage')
  @AdminMcpWrite()
  @Patch('offer/:id/tracking')
  async patchOfferTracking(
    @Param('id') id: string,
    @Body(
      new ValidationPipe({
        transform: true,
        whitelist: true,
        forbidNonWhitelisted: true,
      }),
    )
    body: PatchOfferTrackingDto,
    @Req() req?: Request,
  ) {
    if (
      body.tracking_link === undefined &&
      body.merchant_domains === undefined
    ) {
      throw new BadRequestException(
        'Provide tracking_link and/or merchant_domains',
      );
    }
    const access = this.adminScope
      ? await this.adminScope.resolveFromRequest(req ?? {})
      : HQ_ACCESS;
    return this.adminService.updateOffer(
      id,
      {
        tracking_link: body.tracking_link,
        merchant_domains: body.merchant_domains,
      },
      access,
    );
  }

  @UseGuards(AuthAdminGuard)
  @ApiSecurity('access-token')
  @ApiBearerAuth()
  @ApiBody({ type: ApproveOfferDto })
  @Roles('approver')
  @RequirePermission('brands:manage')
  @AdminMcpWrite()
  @Post('offer/:id/approve')
  async approveOffer(
    @Param('id') id: string,
    @Body() body: ApproveOfferDto,
    @Req() req: Request,
  ) {
    const user = req['user'] as { sub?: string } | undefined;
    const adminId = user?.sub ?? 'unknown';
    const access = this.adminScope
      ? await this.adminScope.resolveFromRequest(req)
      : HQ_ACCESS;
    // #3112: the review page sends "Partner allows cashback" with approval.
    return this.adminService.approveOffer(id, adminId, access, {
      cashbackAllowed: body?.cashback_allowed,
    });
  }

  /**
   * #3112 S4: the member-rate rule for one programme, read only: partner x
   * (1 - Fee Structure fee), cut to 2 decimals, whether it has a member rate,
   * and each member value above that ceiling. The brand page shows it as a
   * warning; nothing is written.
   */
  @UseGuards(AuthAdminGuard, RolesGuard)
  @ApiSecurity('access-token')
  @ApiBearerAuth()
  @Roles('viewer')
  @RequirePermission('brands:view')
  @Get('offer/:id/member-rate-check')
  async getOfferMemberRateCheck(@Param('id') id: string, @Req() req: Request) {
    const access = this.adminScope
      ? await this.adminScope.resolveFromRequest(req)
      : HQ_ACCESS;
    return this.adminService.getOfferMemberRateCheck(id, access);
  }

  /**
   * #3106: one brand's terms history for the brand page, read only: every
   * save that moved its Max cap or member rate, newest first, with when it
   * took effect and who saved it. Same gate as the member-rate check above.
   */
  @UseGuards(AuthAdminGuard, RolesGuard)
  @ApiSecurity('access-token')
  @ApiBearerAuth()
  @Roles('viewer')
  @RequirePermission('brands:view')
  @Get('offer/:id/terms-history')
  async getOfferTermsHistory(@Param('id') id: string, @Req() req: Request) {
    const access = this.adminScope
      ? await this.adminScope.resolveFromRequest(req)
      : HQ_ACCESS;
    return this.adminService.getOfferTermsHistory(id, access);
  }

  @UseGuards(AuthAdminGuard)
  @ApiSecurity('access-token')
  @ApiBearerAuth()
  @ApiBody({ type: RejectOfferDto })
  @Roles('approver')
  @RequirePermission('brands:manage')
  @AdminMcpWrite()
  @Post('offer/:id/reject')
  async rejectOffer(
    @Param('id') id: string,
    @Body() body: RejectOfferDto,
    @Req() req: Request,
  ) {
    const user = req['user'] as { sub?: string } | undefined;
    const adminId = user?.sub ?? 'unknown';
    const access = this.adminScope
      ? await this.adminScope.resolveFromRequest(req)
      : HQ_ACCESS;
    return this.adminService.rejectOffer(id, adminId, body.reason, access);
  }

  @UseGuards(AuthAdminGuard)
  @ApiSecurity('access-token')
  @ApiBearerAuth()
  @ApiBody({ type: CreateCategoryDto })
  @Roles('support')
  @RequirePermission('brands:manage')
  @Post('create-category')
  async createCategory(@Body() body: CreateCategoryDto, @Req() req?: Request) {
    // fetcherPost's tuple quirk sends `{ data: { name } }`; accept flat too.
    const rawName = body?.data?.name ?? body?.name;
    const name = typeof rawName === 'string' ? rawName.trim() : '';
    if (!name) {
      throw new BadRequestException('name is required');
    }
    const access = this.adminScope
      ? await this.adminScope.resolveFromRequest(req)
      : HQ_ACCESS;
    return this.adminService.createCategory(
      name,
      req ? requireAdminActor(req) : undefined,
      access,
    );
  }

  @UseInterceptors(
    FileFieldsInterceptor(
      [
        { name: 'image', maxCount: 1 },
        { name: 'banner', maxCount: 1 },
      ],
      ADMIN_UPLOAD_LIMITS,
    ),
  )
  @UseGuards(AuthAdminGuard)
  @ApiSecurity('access-token')
  @ApiBearerAuth()
  @ApiBody({ type: UpdateCategoryBodyDto })
  @Roles('support')
  @RequirePermission('brands:manage')
  @Patch('update-category/:id')
  async updateCategory(
    @Param('id') id: string,
    @Body() body: UpdateCategoryBodyDto,
    @UploadedFiles()
    files: {
      image?: Express.Multer.File[];
      banner?: Express.Multer.File[];
    },
    @Req() req?: Request,
  ) {
    // Optional rename; works for both the JSON PATCH the UI sends and
    // multipart. Absent/blank/"undefined" sentinel = keep the current name.
    const name = coerceOptionalText(body?.name)?.trim() || undefined;
    const access = this.adminScope
      ? await this.adminScope.resolveFromRequest(req ?? {})
      : HQ_ACCESS;
    return this.adminService.updateCategory(
      id,
      {
        name,
        image: files?.image ? files?.image?.[0] : null,
        banner: files?.banner ? files?.banner?.[0] : null,
      },
      access,
      optionalAdminActor(req ?? {}),
    );
  }

  @UseGuards(AuthAdminGuard)
  @ApiSecurity('access-token') // Apply the security scheme defined globally
  @ApiBearerAuth() // This directly applies Bearer authentication
  @ApiBody({ type: UpdateUserDto })
  @Roles('superadmin')
  @Post('update-user/:id')
  async updateUser(
    @Param('id') id: string,
    @Body() updateUserDto: UpdateUserDto,
    @Req() req: Request,
  ) {
    const access = this.adminScope
      ? await this.adminScope.resolveFromRequest(req)
      : HQ_ACCESS;
    return this.adminService.updateUser(
      id,
      updateUserDto?.mobile,
      access,
      // The admin's email, so nobody edits their own member account (#3113).
      requireMoneyApprovalActor(req),
    );
  }

  @UseGuards(AuthAdminGuard, RolesGuard)
  @ApiSecurity('access-token') // Apply the security scheme defined globally
  @ApiBearerAuth() // This directly applies Bearer authentication
  @ApiBody({ type: UpdateUserDto })
  @Roles('viewer')
  @Get('get-mycashback-user/:id')
  async viewMyCahsback(@Param('id') id: string, @Req() req?: Request) {
    const access = this.adminScope
      ? await this.adminScope.resolveFromRequest(req ?? {})
      : HQ_ACCESS;
    const result = await this.adminService.getMyCashBackUser(id, access);
    await recordAdminRead(this.adminActivity, req, {
      action: 'usermycashback.detail_viewed',
      entity_type: 'usermycashback',
      entity_id: id,
      summary: 'Viewed MyCashback profile',
      result,
    });
    return result;
  }

  // Admin MyCashBack users table (apps/admin MyCashbackUsersTable).
  // Class-level AuthAdminGuard + RolesGuard already apply; no @Roles so any
  // authenticated admin (including viewer) may read — matches RBAC contract.
  // POST kept for the current UI client; GET is the preferred list shape.
  @Roles('viewer')
  @ApiSecurity('access-token')
  @ApiBearerAuth()
  @ApiBody({ type: ListMyCashbackUsersDto })
  @UseGuards(RateLimitGuard)
  @RateLimit({ windowMs: 60_000, max: 60 })
  @AdminReadOperation()
  @Post('list-mycashback-users')
  async listMyCashbackUsers(
    @Body(adminAuthValidation) body: ListMyCashbackUsersDto,
    @Req() req?: Request,
  ) {
    const access = this.adminScope
      ? await this.adminScope.resolveFromRequest(req ?? {})
      : HQ_ACCESS;
    const result = await this.adminService.listMyCashbackUsers(
      body ?? {},
      access,
    );
    await recordAdminRead(this.adminActivity, req, {
      action: 'usermycashback.list_viewed',
      entity_type: 'usermycashback',
      summary: 'Viewed MyCashback user list',
      search: body?.search,
      result,
    });
    return result;
  }

  @ApiSecurity('access-token')
  @ApiBearerAuth()
  @Roles('viewer')
  @UseGuards(RateLimitGuard)
  @RateLimit({ windowMs: 60_000, max: 60 })
  @Get('list-mycashback-users')
  async listMyCashbackUsersGet(
    @Query(adminAuthValidation) query: ListMyCashbackUsersDto,
    @Req() req?: Request,
  ) {
    const access = this.adminScope
      ? await this.adminScope.resolveFromRequest(req ?? {})
      : HQ_ACCESS;
    const result = await this.adminService.listMyCashbackUsers(
      query ?? {},
      access,
    );
    await recordAdminRead(this.adminActivity, req, {
      action: 'usermycashback.list_viewed',
      entity_type: 'usermycashback',
      summary: 'Viewed MyCashback user list',
      search: query?.search,
      result,
    });
    return result;
  }

  /**
   * #4361 (BE-02, page 24): the Linked, Not linked and Banned counts above
   * the list, for the list's own query (paging and sort ignored, `status` set
   * by each frame). The list's guards and rate limit; head office only, like
   * the list. A search makes a count an existence check over email, phone,
   * buyer ID and name, so every view writes a read row like the list's: the
   * kind and length of the search, the accounts counted and, for a search,
   * the accounts it matched (owner call, 31 Oct 2026), never the search text
   * (an account id that matched is named, as on the list).
   * The scope service is required here, so a wiring mistake fails closed.
   */
  @ApiSecurity('access-token')
  @ApiBearerAuth()
  @Roles('viewer')
  @UseGuards(RateLimitGuard)
  @RateLimit({ windowMs: 60_000, max: 60 })
  @Get('list-mycashback-users/summary')
  async listMyCashbackUsersSummary(
    @Query(adminAuthValidation) query: ListMyCashbackUsersDto,
    @Req() req: Request,
  ) {
    requireAdminActor(req);
    const access = await this.adminScope.resolveFromRequest(req);
    // Either read failing fails the view, so no row is written short.
    const [result, matchedIds] = await Promise.all([
      this.adminService.myCashbackUsersSummary(query ?? {}, access),
      this.adminService.myCashbackUsersMatchedIds(query ?? {}, access),
    ]);
    const { linked, unlinked } = result.summary.counts;
    await recordAdminRead(this.adminActivity, req, {
      action: 'usermycashback.summary_viewed',
      entity_type: 'usermycashback',
      summary: 'Viewed MyCashback user counts',
      search: query?.search,
      // As the list's row: the accounts the search matched (at most the
      // list's largest page) and every account counted (Linked and Not
      // linked split them), so a searched row naming fewer than it counted
      // is capped.
      result: {
        data: matchedIds.map((_id) => ({ _id })),
        pagination: { total: linked + unlinked },
      },
    });
    return result;
  }

  @UseInterceptors(
    FileFieldsInterceptor(
      [
        { name: 'image_1', maxCount: 1 },
        { name: 'image_2', maxCount: 1 },
        { name: 'image_3', maxCount: 1 },
        { name: 'image_4', maxCount: 1 },
        { name: 'image_5', maxCount: 1 },
      ],
      ADMIN_UPLOAD_LIMITS,
    ),
  )
  @UseGuards(AuthAdminGuard)
  @ApiSecurity('access-token') // Apply the security scheme defined globally
  @ApiBearerAuth() // This directly applies Bearer authentication
  @ApiBody({ type: UpdateBannerHomeBodyDto })
  @Roles('support')
  @RequirePermission('banner:manage')
  @Post('banner-home')
  updateBannerHome(
    @UploadedFiles()
    files: BannerUploadFiles,
    @Body() body: UpdateBannerHomeBodyDto,
    @Query('market') market?: string,
    @Req() req?: Request,
  ) {
    return this.adminScope
      .resolveFromRequest(req ?? {})
      .then((access) =>
        this.adminService.updateBannerHome(
          buildBannerUpdateDto(files, body),
          access,
          market,
          optionalAdminActor(req ?? {}),
        ),
      );
  }

  @UseGuards(AuthAdminGuard, RolesGuard, WebMcpBudgetGuard)
  @ApiSecurity('access-token') // Apply the security scheme defined globally
  @ApiBearerAuth()
  @Roles('viewer')
  @AdminMcpRead()
  @Get('banner-home')
  getBannerHome(@Query('market') market?: string) {
    return this.adminService.getBannerHome(market);
  }

  @UseInterceptors(
    FileFieldsInterceptor(
      [
        { name: 'image_1', maxCount: 1 },
        { name: 'image_2', maxCount: 1 },
        { name: 'image_3', maxCount: 1 },
      ],
      ADMIN_UPLOAD_LIMITS,
    ),
  )
  @UseGuards(AuthAdminGuard)
  @ApiSecurity('access-token')
  @ApiBearerAuth()
  @ApiBody({ type: UpdateSpecificPageBannerBodyDto })
  @Roles('support')
  @RequirePermission('banner:manage')
  @Post('banner-specific-page/:target')
  updateSpecificPageBanner(
    @Param('target') target: string,
    @UploadedFiles() files: SpecificPageBannerUploadFiles,
    @Body() body: UpdateSpecificPageBannerBodyDto,
    @Query('market') market?: string,
    @Req() req?: Request,
  ) {
    return this.adminScope
      .resolveFromRequest(req ?? {})
      .then((access) =>
        this.adminService.updateSpecificPageBanner(
          target,
          buildSpecificPageBannerUpdateDto(files, body),
          access,
          market,
          optionalAdminActor(req ?? {}),
        ),
      );
  }

  @UseGuards(AuthAdminGuard, RolesGuard)
  @ApiSecurity('access-token')
  @ApiBearerAuth()
  @Roles('viewer')
  @Get('banner-specific-page/:target')
  getSpecificPageBanner(
    @Param('target') target: string,
    @Query('market') market?: string,
  ) {
    return this.adminService.getSpecificPageBanner(target, market);
  }

  @UseInterceptors(
    FileFieldsInterceptor(
      [
        { name: 'image_1', maxCount: 1 },
        { name: 'image_2', maxCount: 1 },
        { name: 'image_3', maxCount: 1 },
        { name: 'image_4', maxCount: 1 },
        { name: 'image_5', maxCount: 1 },
      ],
      ADMIN_UPLOAD_LIMITS,
    ),
  )
  @UseGuards(AuthAdminGuard)
  @ApiSecurity('access-token')
  @ApiBearerAuth()
  @ApiBody({ type: UpdateBannerHomeBodyDto })
  @Roles('support')
  @RequirePermission('banner:manage')
  @Post('banner-all-brand-page')
  updateAllBrandBanner(
    @UploadedFiles() files: BannerUploadFiles,
    @Body() body: UpdateBannerHomeBodyDto,
    @Req() req?: Request,
  ) {
    return this.adminScope
      .resolveFromRequest(req ?? {})
      .then((access) =>
        this.adminService.updateAllBrandBanner(
          buildBannerUpdateDto(files, body),
          access,
          optionalAdminActor(req ?? {}),
        ),
      );
  }

  @UseGuards(AuthAdminGuard, RolesGuard)
  @ApiSecurity('access-token')
  @ApiBearerAuth()
  @Roles('viewer')
  @Get('banner-all-brand-page')
  getAllBrandBanner() {
    return this.adminService.getAllBrandBanner();
  }

  @UseGuards(AuthAdminGuard, RolesGuard)
  @ApiSecurity('access-token')
  @ApiBearerAuth()
  @Roles('viewer')
  @Get('stored-media/stream')
  async streamStoredMedia(@Query('ref') ref: string, @Res() res: Response) {
    const { stream, contentType } =
      await this.adminService.streamStoredMedia(ref);
    res.setHeader('Content-Type', contentType);
    stream.pipe(res);
  }

  /**
   * The single-ID re-read (#5211, founder 4 Nov 2026): limited to the admin's
   * own markets, so the service gets the caller's scope. There is no
   * head-office fallback: without the scope service nothing is read again.
   */
  @UseGuards(AuthAdminGuard)
  @ApiSecurity('access-token') // Apply the security scheme defined globally
  @ApiBearerAuth()
  @Roles('approver')
  @RequirePermission('conversion:manage')
  @Patch('update-conversion/:id')
  async updateConversionDataByConversionId(
    @Param('id') id: string,
    @Req() req: Request,
  ) {
    return this.adminService.updateConversionDataByConversionId(
      id,
      await this.adminScope.resolveFromRequest(req),
    );
  }

  @UseGuards(AuthAdminGuard, RolesGuard)
  @ApiSecurity('access-token') // Apply the security scheme defined globally
  @ApiBearerAuth()
  @Roles('viewer')
  @Get('get-deep-link-list')
  async getDeepLinkList(@Req() req: Request) {
    const access = this.adminScope
      ? await this.adminScope.resolveFromRequest(req)
      : HQ_ACCESS;
    const result = await this.adminService.getDeepLinkList(access);
    await recordAdminRead(this.adminActivity, req, {
      action: 'tracking_link.list_viewed',
      entity_type: 'tracking_link',
      summary: 'Viewed member deep links',
      result,
      subjectField: 'user_id',
    });
    return result;
  }

  /**
   * Release one reviewable quarantine after review (#1874, SEC-9).
   *
   * `@Roles('approver')`, not 'superadmin', following the reasoning the
   * add-conversion route states above: minting value from nothing is a
   * strictly larger authority than moving an existing row between states.
   * This moves an existing row, exactly like withdrawal approval — also
   * `approver`.
   *
   * A refusal returns 200 with `released: false` and a `reason`, because each
   * refusal is a legitimate answer about that row rather than a fault. An
   * operator working the backlog needs to know WHICH refusal applies —
   * `original_status_not_releasable` in particular means the network had
   * already rejected the conversion, and releasing it would resurrect a
   * rejected row into a payable state.
   */
  @Roles('approver')
  @RequirePermission('conversion:manage')
  @Post('release-quarantined-conversion')
  async releaseQuarantinedConversion(
    @Body() body: ReleaseQuarantinedConversionDto,
    @Req() request: Request,
  ) {
    const actor = requireAdminActor(request);
    const access = this.adminScope
      ? await this.adminScope.resolveFromRequest(request)
      : HQ_ACCESS;
    return this.adminService.releaseQuarantinedConversion(body, actor, access);
  }

  /**
   * Record a manual conversion — FROZEN (#3114 S1, owner decision
   * 2 Oct 2026, epic #3127). Orders come only from partner records, so this
   * answers 410 ADD_CONVERSION_FROZEN for every body and never calls
   * `AdminService.addManualConversion`. It takes no @Body() on purpose: the
   * refusal must not depend on whether the old form's DTO would have passed.
   *
   * Every refused attempt is written to admin activity
   * (`conversion.create_refused`) before the 410, so a stale client or a
   * script still calling this route is visible. If that write fails, the
   * request fails with it; nothing is created either way.
   *
   * @Roles('superadmin') stays, so the freeze opens nothing to other roles:
   * it matched the other conversion-MINTING route
   * (POST /withdraw/create-conversion-reward, "Reward minting is
   * superadmin-only") rather than the 'approver' tier used for status edits —
   * creating value from nothing is a strictly larger authority than moving an
   * existing row between states.
   */
  @Roles('superadmin')
  @Post('add-conversion')
  async addConversion(@Req() request: Request): Promise<never> {
    const actor = requireAdminActor(request);
    await this.adminActivity.append(addConversionRefusedActivity(actor));
    throw addConversionFrozen();
  }
}
