import {
  Controller,
  Get,
  Post,
  Put,
  Delete,
  Param,
  Body,
  Req,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiSecurity, ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';
import { AuthAdminGuard } from '../jwt-auth-admin.guard';
import { RolesGuard } from '../roles.guard';
import { Roles } from '../roles.decorator';
import { RequirePermission } from '../permissions.decorator';
import { AdminScopeService } from '../scope/admin-scope.service';
import { optionalAdminActor } from '../activity/admin-activity.actor';
import { SearchService } from './search.service';
import {
  CreateFeaturedTermDto,
  UpdateFeaturedTermDto,
  ReorderTermsDto,
  CreateBoostRuleDto,
  UpdateBoostRuleDto,
  CreateBlacklistDto,
  BulkImportBlacklistDto,
  CreateSearchRuleDto,
  UpdateSearchRuleDto,
  SearchRuleClashCheckDto,
} from './dto/search.dto';

@ApiTags('Search Config')
@Controller('admin/search')
@UseGuards(AuthAdminGuard, RolesGuard)
// Reads are open to any authenticated admin (RolesGuard is a no-op without
// @Roles metadata); writes control user-facing search results, so every
// mutation handler below stays support-gated via a per-route @Roles('support').
@ApiSecurity('access-token')
@ApiBearerAuth()
export class SearchController {
  constructor(
    private readonly searchService: SearchService,
    private readonly adminScope: AdminScopeService,
  ) {}

  private resolveAccess(req?: Request) {
    return this.adminScope.resolveFromRequest(req ?? {});
  }

  // ── Persistent, offer-targeted rules ──
  @Roles('viewer')
  @Get('rules')
  getRules(@Req() req: Request) {
    return this.resolveAccess(req).then((access) =>
      this.searchService.getRules(access),
    );
  }

  @Post('rules/clash-check')
  @Roles('support')
  @RequirePermission('brands:manage')
  clashCheck(@Body() dto: SearchRuleClashCheckDto, @Req() req: Request) {
    return this.resolveAccess(req).then((access) =>
      this.searchService.checkRuleClash(dto, access),
    );
  }

  @Post('rules')
  @Roles('support')
  @RequirePermission('brands:manage')
  createRule(@Body() dto: CreateSearchRuleDto, @Req() req: Request) {
    const actor = optionalAdminActor(req);
    return this.resolveAccess(req).then((access) =>
      this.searchService.createRule(dto, access, actor),
    );
  }

  @Put('rules/:id')
  @Roles('support')
  @RequirePermission('brands:manage')
  updateRule(
    @Param('id') id: string,
    @Body() dto: UpdateSearchRuleDto,
    @Req() req: Request,
  ) {
    return this.resolveAccess(req).then((access) =>
      this.searchService.updateRule(id, dto, access, optionalAdminActor(req)),
    );
  }

  @Delete('rules/:id')
  @Roles('support')
  @RequirePermission('brands:manage')
  deleteRule(@Param('id') id: string, @Req() req: Request) {
    return this.resolveAccess(req).then((access) =>
      this.searchService.deleteRule(id, access, optionalAdminActor(req)),
    );
  }

  // ── Featured Terms ──
  @Roles('viewer')
  @Get('featured-terms')
  getFeaturedTerms() {
    return this.searchService.getFeaturedTerms();
  }

  @Post('featured-terms')
  @Roles('support')
  @RequirePermission('brands:manage')
  createFeaturedTerm(@Body() dto: CreateFeaturedTermDto, @Req() req: Request) {
    return this.resolveAccess(req).then((access) =>
      this.searchService.createFeaturedTerm(
        dto,
        access,
        optionalAdminActor(req),
      ),
    );
  }

  @Put('featured-terms/reorder')
  @Roles('support')
  @RequirePermission('brands:manage')
  reorderFeaturedTerms(@Body() dto: ReorderTermsDto, @Req() req: Request) {
    return this.resolveAccess(req).then((access) =>
      this.searchService.reorderFeaturedTerms(
        dto.order,
        access,
        optionalAdminActor(req),
      ),
    );
  }

  @Put('featured-terms/:id')
  @Roles('support')
  @RequirePermission('brands:manage')
  updateFeaturedTerm(
    @Param('id') id: string,
    @Body() dto: UpdateFeaturedTermDto,
    @Req() req: Request,
  ) {
    return this.resolveAccess(req).then((access) =>
      this.searchService.updateFeaturedTerm(
        id,
        dto,
        access,
        optionalAdminActor(req),
      ),
    );
  }

  @Delete('featured-terms/:id')
  @Roles('support')
  @RequirePermission('brands:manage')
  deleteFeaturedTerm(@Param('id') id: string, @Req() req: Request) {
    return this.resolveAccess(req).then((access) =>
      this.searchService.deleteFeaturedTerm(
        id,
        access,
        optionalAdminActor(req),
      ),
    );
  }

  // ── Boost Rules ──
  @Roles('viewer')
  @Get('boost-rules')
  getBoostRules(@Req() req: Request) {
    return this.resolveAccess(req).then((access) =>
      this.searchService.getBoostRules(access),
    );
  }

  @Post('boost-rules')
  @Roles('support')
  @RequirePermission('brands:manage')
  createBoostRule(@Body() dto: CreateBoostRuleDto, @Req() req: Request) {
    return this.resolveAccess(req).then((access) =>
      this.searchService.createBoostRule(dto, access),
    );
  }

  @Put('boost-rules/:id')
  @Roles('support')
  @RequirePermission('brands:manage')
  updateBoostRule(
    @Param('id') id: string,
    @Body() dto: UpdateBoostRuleDto,
    @Req() req: Request,
  ) {
    return this.resolveAccess(req).then((access) =>
      this.searchService.updateBoostRule(id, dto, access),
    );
  }

  @Delete('boost-rules/:id')
  @Roles('support')
  @RequirePermission('brands:manage')
  deleteBoostRule(@Param('id') id: string, @Req() req: Request) {
    return this.resolveAccess(req).then((access) =>
      this.searchService.deleteBoostRule(id, access),
    );
  }

  // ── Blacklist ──
  @Roles('viewer')
  @Get('blacklist')
  getBlacklist() {
    return this.searchService.getBlacklist();
  }

  @Post('blacklist')
  @Roles('support')
  @RequirePermission('brands:manage')
  createBlacklistEntry(@Body() dto: CreateBlacklistDto, @Req() req: Request) {
    return this.resolveAccess(req).then((access) =>
      this.searchService.createBlacklistEntry(
        dto,
        access,
        optionalAdminActor(req),
      ),
    );
  }

  @Delete('blacklist/:id')
  @Roles('support')
  @RequirePermission('brands:manage')
  deleteBlacklistEntry(@Param('id') id: string, @Req() req: Request) {
    return this.resolveAccess(req).then((access) =>
      this.searchService.deleteBlacklistEntry(
        id,
        access,
        optionalAdminActor(req),
      ),
    );
  }

  @Post('blacklist/import')
  @Roles('support')
  @RequirePermission('brands:manage')
  bulkImportBlacklist(
    @Body() dto: BulkImportBlacklistDto,
    @Req() req: Request,
  ) {
    return this.resolveAccess(req).then((access) =>
      this.searchService.bulkImportBlacklist(
        dto.keywords,
        access,
        optionalAdminActor(req),
      ),
    );
  }
}
