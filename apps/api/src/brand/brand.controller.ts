import {
  Body,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  Headers,
  Param,
  Patch,
  Post,
  Put,
  Query,
  Req,
  UploadedFiles,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { ApiBearerAuth, ApiBody, ApiSecurity, ApiTags } from '@nestjs/swagger';
import { FileFieldsInterceptor } from '@nestjs/platform-express';
import { multerLimits } from 'src/common/multer-limits';
import { Request } from 'express';
import { BrandService, type BrandMutationActor } from './brand.service';
import { CreateBrandDto } from './dto/create-brand.dto';
import { UpdateBrandDto } from './dto/update-brand.dto';
import { ListBrandsDto } from './dto/list-brands.dto';
import { SwitchBrandDto } from './dto/switch-brand.dto';
import {
  BrandCountriesDto,
  BrandShopSlugCheckQueryDto,
} from './dto/brand-create-gaps.dto';
import { BrandCountriesService } from './brand-countries.service';
import { AuthAdminGuard } from '../admin/jwt-auth-admin.guard';
import { RolesGuard } from '../admin/roles.guard';
import { Roles } from '../admin/roles.decorator';
import { RequirePermission } from '../admin/permissions.decorator';
import {
  CreateAffiliateIntegrationDto,
  UpdateAffiliateIntegrationDto,
  UpsertBrandRouteDto,
} from './dto/affiliate-integration.dto';
import { BulkAttachTrackingDto } from './dto/bulk-attach-tracking.dto';
import {
  ReviewAffiliateProductImportDto,
  StageAffiliateProductImportDto,
} from './dto/affiliate-product-import.dto';
import { resolveMaxUploadBytes } from 'src/media/media-folders.config';
import { AdminScopeService } from '../admin/scope/admin-scope.service';
import { roleHasAccess } from '../admin/user-admin/schemas/user-admin.schema';

type AdminRequest = Request & {
  user?: { sub?: string; email?: string; username?: string; role?: string };
};

/** `?force=true` only; any other spelling is not a forced delete. */
function isForcedDelete(force: unknown): boolean {
  return typeof force === 'string' && force.trim().toLowerCase() === 'true';
}

function mutationActor(req: AdminRequest): BrandMutationActor {
  return {
    id: String(req.user?.sub ?? ''),
    label:
      String(req.user?.email ?? req.user?.username ?? req.user?.sub ?? '') ||
      'Unknown admin',
  };
}

const BRAND_MEDIA_INTERCEPTOR = FileFieldsInterceptor(
  [
    { name: 'logo', maxCount: 1 },
    { name: 'logo_circle', maxCount: 1 },
    { name: 'banner', maxCount: 1 },
  ],
  { limits: multerLimits({ fileSize: resolveMaxUploadBytes() }) },
);

@ApiTags('Brand')
@Controller('brand')
export class BrandController {
  constructor(
    private readonly brandService: BrandService,
    private readonly adminScope: AdminScopeService,
    // #4365: the country list and shop slug check routes.
    private readonly brandCountries: BrandCountriesService,
  ) {}

  /**
   * Customer-facing variant resolver.
   *
   * `GET /brand/resolve/:slug?country=Thailand` returns the brand plus the variant
   * selected for that country (exact-match → default_country). It fails closed
   * rather than choosing an arbitrary integration when no approved route exists.
   * Used by the customer app's `/open/brand/:slug` deep-link route so the right
   * tracking link is opened without a client-side join.
   */
  @Get('resolve/:slug')
  resolveVariant(
    @Param('slug') slug: string,
    @Query('country') country?: string,
  ) {
    return this.brandService.resolveVariant(slug, country ?? null);
  }

  // ─── Admin-only routes ─────────────────────────────────────────────────────

  @UseGuards(AuthAdminGuard, RolesGuard)
  @ApiBearerAuth()
  @ApiSecurity('access-token')
  @Roles('viewer')
  @Get()
  list(@Query() query: ListBrandsDto, @Req() req: AdminRequest) {
    return this.adminScope
      .resolveFromRequest(req)
      .then((access) => this.brandService.list(query, access));
  }

  /**
   * #4365 (BE-26): whether Create brand / the brand save would take this
   * shop slug, asked while the admin types. `viewer`, like the catalog's
   * shop slug check. Declared before `GET :id` so the path is not read as
   * a brand id. Reads one `_id`; no personal data.
   */
  @UseGuards(AuthAdminGuard, RolesGuard)
  @ApiBearerAuth()
  @ApiSecurity('access-token')
  @Roles('viewer')
  @Get('shop-slug-check')
  checkShopSlug(@Query() query: BrandShopSlugCheckQueryDto) {
    return this.brandCountries.checkShopSlug(query.slug, query.brand_id);
  }

  @UseGuards(AuthAdminGuard, RolesGuard)
  @ApiBearerAuth()
  @ApiSecurity('access-token')
  @Roles('superadmin')
  @Get('integration-candidates')
  listIntegrationCandidates(
    @Query('source') source?: string,
    @Query('search') search?: string,
  ) {
    return this.brandService.listIntegrationCandidates(source, search);
  }

  @UseGuards(AuthAdminGuard, RolesGuard)
  @ApiBearerAuth()
  @ApiSecurity('access-token')
  @ApiBody({ type: BulkAttachTrackingDto })
  @Roles('superadmin')
  @Post('bulk-attach-tracking/preview')
  previewBulkAttachTracking(@Body() dto: BulkAttachTrackingDto) {
    return this.brandService.previewBulkImpactAttach(dto);
  }

  @UseGuards(AuthAdminGuard, RolesGuard)
  @ApiBearerAuth()
  @ApiSecurity('access-token')
  @ApiBody({ type: BulkAttachTrackingDto })
  @Roles('superadmin')
  @Post('bulk-attach-tracking/commit')
  commitBulkAttachTracking(
    @Body() dto: BulkAttachTrackingDto,
    @Req() req: AdminRequest,
  ) {
    return this.brandService.commitBulkImpactAttach(dto, mutationActor(req));
  }

  @UseGuards(AuthAdminGuard, RolesGuard)
  @ApiBearerAuth()
  @ApiSecurity('access-token')
  @Roles('viewer')
  @Get(':id')
  findOne(@Param('id') id: string, @Req() req: AdminRequest) {
    return this.adminScope
      .resolveFromRequest(req)
      .then((access) => this.brandService.findOne(id, access));
  }

  @UseGuards(AuthAdminGuard, RolesGuard)
  @ApiBearerAuth()
  @ApiSecurity('access-token')
  @ApiBody({ type: CreateBrandDto })
  @Roles('support')
  @RequirePermission('brands:manage')
  @Post()
  @UseInterceptors(BRAND_MEDIA_INTERCEPTOR)
  create(
    @Body() dto: CreateBrandDto,
    @UploadedFiles()
    files: {
      logo?: Express.Multer.File[];
      logo_circle?: Express.Multer.File[];
      banner?: Express.Multer.File[];
    } = {},
    @Req() req: AdminRequest,
  ) {
    return this.adminScope
      .resolveFromRequest(req)
      .then((access) =>
        this.brandService.createWithMedia(
          dto,
          files,
          access,
          mutationActor(req),
        ),
      );
  }

  @UseGuards(AuthAdminGuard, RolesGuard)
  @ApiBearerAuth()
  @ApiSecurity('access-token')
  @ApiBody({ type: UpdateBrandDto })
  @Roles('support')
  @RequirePermission('brands:manage')
  @Patch(':id')
  update(
    @Param('id') id: string,
    @Body() dto: UpdateBrandDto,
    @Req() req: AdminRequest,
  ) {
    return this.adminScope
      .resolveFromRequest(req)
      .then((access) =>
        this.brandService.update(id, dto, access, mutationActor(req)),
      );
  }

  /**
   * #4365 (BE-26): replace the brand's country list (empty = worldwide).
   * Same bar as the brand save (`support` + brands:manage) and market-scoped
   * in the service; each change is one Platform activity event. A save whose
   * list changed since it was read is 409, unless the list is already the
   * one sent (a double click, a retry), which is 200.
   */
  @UseGuards(AuthAdminGuard, RolesGuard)
  @ApiBearerAuth()
  @ApiSecurity('access-token')
  @ApiBody({ type: BrandCountriesDto })
  @Roles('support')
  @RequirePermission('brands:manage')
  @Put(':id/countries')
  setCountries(
    @Param('id') id: string,
    @Body() dto: BrandCountriesDto,
    @Req() req: AdminRequest,
  ) {
    return this.adminScope
      .resolveFromRequest(req)
      .then((access) =>
        this.brandCountries.setCountries(
          id,
          dto.countries,
          access,
          mutationActor(req),
        ),
      );
  }

  @UseGuards(AuthAdminGuard, RolesGuard)
  @ApiBearerAuth()
  @ApiSecurity('access-token')
  @Roles('support')
  @RequirePermission('brands:manage')
  @Post(':id/media')
  @UseInterceptors(BRAND_MEDIA_INTERCEPTOR)
  updateMedia(
    @Param('id') id: string,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @UploadedFiles()
    files: {
      logo?: Express.Multer.File[];
      logo_circle?: Express.Multer.File[];
      banner?: Express.Multer.File[];
    } = {},
    @Req() req: AdminRequest,
  ) {
    return this.adminScope
      .resolveFromRequest(req)
      .then((access) =>
        this.brandService.updateMedia(
          id,
          files,
          idempotencyKey,
          access,
          mutationActor(req),
        ),
      );
  }

  @UseGuards(AuthAdminGuard, RolesGuard)
  @ApiBearerAuth()
  @ApiSecurity('access-token')
  @ApiBody({ type: CreateAffiliateIntegrationDto })
  @Roles('superadmin')
  @Post(':id/integrations')
  attachIntegration(
    @Param('id') id: string,
    @Body() dto: CreateAffiliateIntegrationDto,
    @Req() req: AdminRequest,
  ) {
    return this.brandService.attachIntegration(id, dto, mutationActor(req));
  }

  @UseGuards(AuthAdminGuard, RolesGuard)
  @ApiBearerAuth()
  @ApiSecurity('access-token')
  @ApiBody({ type: UpdateAffiliateIntegrationDto })
  @Roles('superadmin')
  @Patch(':id/integrations/:integrationId')
  updateIntegration(
    @Param('id') id: string,
    @Param('integrationId') integrationId: string,
    @Body() dto: UpdateAffiliateIntegrationDto,
    @Req() req: AdminRequest,
  ) {
    return this.brandService.updateIntegration(
      id,
      integrationId,
      dto,
      mutationActor(req),
    );
  }

  @UseGuards(AuthAdminGuard, RolesGuard)
  @ApiBearerAuth()
  @ApiSecurity('access-token')
  @Roles('superadmin')
  @Post(':id/integrations/:integrationId/sync')
  syncIntegration(
    @Param('id') id: string,
    @Param('integrationId') integrationId: string,
    @Req() req: AdminRequest,
  ) {
    return this.brandService.syncIntegration(
      id,
      integrationId,
      mutationActor(req),
    );
  }

  @UseGuards(AuthAdminGuard, RolesGuard)
  @ApiBearerAuth()
  @ApiSecurity('access-token')
  @ApiBody({ type: UpsertBrandRouteDto })
  @Roles('superadmin')
  @Put(':id/routes')
  upsertRoute(
    @Param('id') id: string,
    @Body() dto: UpsertBrandRouteDto,
    @Req() req: AdminRequest,
  ) {
    return this.brandService.upsertRoute(id, dto, mutationActor(req));
  }

  @UseGuards(AuthAdminGuard, RolesGuard)
  @ApiBearerAuth()
  @ApiSecurity('access-token')
  @Roles('viewer')
  @Get(':id/product-imports')
  listProductImports(
    @Param('id') id: string,
    @Query('status') status?: 'pending_review' | 'approved' | 'rejected',
  ) {
    return this.brandService.listProductImports(id, status);
  }

  @UseGuards(AuthAdminGuard, RolesGuard)
  @ApiBearerAuth()
  @ApiSecurity('access-token')
  @ApiBody({ type: StageAffiliateProductImportDto })
  @Roles('support')
  @RequirePermission('brands:manage')
  @Post(':id/product-imports')
  stageProductImport(
    @Param('id') id: string,
    @Body() dto: StageAffiliateProductImportDto,
  ) {
    return this.brandService.stageProductImport(id, dto);
  }

  @UseGuards(AuthAdminGuard, RolesGuard)
  @ApiBearerAuth()
  @ApiSecurity('access-token')
  @ApiBody({ type: ReviewAffiliateProductImportDto })
  @Roles('approver')
  @RequirePermission('brands:manage')
  @Post(':id/product-imports/:importId/review')
  reviewProductImport(
    @Param('id') id: string,
    @Param('importId') importId: string,
    @Body() dto: ReviewAffiliateProductImportDto,
    @Req() req: AdminRequest,
  ) {
    return this.brandService.reviewProductImport(
      id,
      importId,
      dto,
      mutationActor(req),
    );
  }

  /**
   * #2875 — what deleting this brand would cost without blocking it (an
   * applied grouping that moved links out of it can no longer put them
   * back). Same access as the delete; the admin shows it before confirming.
   */
  @UseGuards(AuthAdminGuard, RolesGuard)
  @ApiBearerAuth()
  @ApiSecurity('access-token')
  @Roles('support')
  @RequirePermission('brands:manage')
  @Get(':id/delete-warnings')
  deleteWarnings(@Param('id') id: string, @Req() req: AdminRequest) {
    return this.adminScope
      .resolveFromRequest(req)
      .then((access) => this.brandService.deleteWarnings(id, access));
  }

  /**
   * #3981 — switch a brand off with a recorded reason (its programs are kept
   * and the ones that were on are hidden), or back on (exactly those are
   * shown again). Same access and scope as the delete below, which is
   * unchanged; each switch is one admin activity event.
   */
  @UseGuards(AuthAdminGuard, RolesGuard)
  @ApiBearerAuth()
  @ApiSecurity('access-token')
  @ApiBody({ type: SwitchBrandDto })
  @Roles('support')
  @RequirePermission('brands:manage')
  @Patch(':id/switch')
  switchBrand(
    @Param('id') id: string,
    @Body() dto: SwitchBrandDto,
    @Req() req: AdminRequest,
  ) {
    return this.adminScope
      .resolveFromRequest(req)
      .then((access) =>
        this.brandService.switchBrand(id, dto, access, mutationActor(req)),
      );
  }

  @UseGuards(AuthAdminGuard, RolesGuard)
  @ApiBearerAuth()
  @ApiSecurity('access-token')
  @Roles('support')
  @RequirePermission('brands:manage')
  @Delete(':id')
  remove(
    @Param('id') id: string,
    @Req() req: AdminRequest,
    @Query('force') forceParam?: string,
  ) {
    // #2875 — a brand with links or an active grouping is refused with a 409
    // unless a superadmin forces it; the forced delete is audited.
    const force = isForcedDelete(forceParam);
    if (force && !roleHasAccess(req.user?.role, 'superadmin')) {
      throw new ForbiddenException(
        'Only a superadmin can force-delete a brand that still has links or an active grouping.',
      );
    }
    return this.adminScope.resolveFromRequest(req).then((access) =>
      this.brandService.softDelete(id, access, mutationActor(req), {
        force,
      }),
    );
  }
}
