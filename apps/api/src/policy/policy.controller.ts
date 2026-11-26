import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  Optional,
  Param,
  Post,
  Put,
  Req,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import type { Request } from 'express';
import { FileInterceptor } from '@nestjs/platform-express';
import { multerLimits } from 'src/common/multer-limits';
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
import { RateLimit } from 'src/auth/rate-limit.decorator';
import { RateLimitGuard } from 'src/auth/rate-limit.guard';
import { AggregatePolicyCommandDto } from './dto/aggregate-policy.dto';
import { PolicyAggregateService } from './policy-aggregate.service';
import { PolicyTransactionCapabilityGuard } from './policy-transaction-capability.guard';
import { PolicyService } from './policy.service';
import { UpsertPolicyDto } from './dto/upsert-policy.dto';
import { CategoryLifecycleCommandDto } from './dto/category-lifecycle-command.dto';
import { CategoryIntegrityService } from './category-integrity.service';
import { CategoryIntegrityReadinessGuard } from './category-integrity-readiness.guard';

/**
 * Multi-language category policy endpoints.
 *
 * - GET routes are PUBLIC — customer web reads them to render banner +
 *   terms below the offer list. Rate-limited per IP to deter scraping.
 * - PUT/DELETE require admin token.
 *
 * Schema and validation rules: see policy.schema.ts and policy.service.ts.
 */
@ApiTags('Policy')
@Controller('policy')
export class PolicyController {
  constructor(
    private readonly policy: PolicyService,
    private readonly aggregatePolicy: PolicyAggregateService,
    private readonly categoryIntegrity: CategoryIntegrityService,
    @Optional() private readonly adminScope?: AdminScopeService,
  ) {}

  private async requireGlobalWrite(req?: Request): Promise<void> {
    const access = this.adminScope
      ? await this.adminScope.resolveFromRequest(req ?? {})
      : HQ_ACCESS;
    assertCanMutateGlobal(access);
  }

  @Get('category/:id')
  @UseGuards(RateLimitGuard)
  @RateLimit({ windowMs: 60_000, max: 60 })
  @ApiOperation({
    summary:
      'Public — fetch the policy document for a category (banner + terms, all locales).',
  })
  findByCategory(@Param('id') id: string) {
    return this.policy.findByCategory(id);
  }

  @Get('category-list')
  @UseGuards(RateLimitGuard)
  @RateLimit({ windowMs: 60_000, max: 60 })
  @ApiOperation({
    summary: 'Public — list every category that has a policy authored.',
  })
  list() {
    return this.policy.list();
  }

  @Get('aggregate-capability')
  @UseGuards(AuthAdminGuard, RolesGuard)
  @Roles('viewer')
  @ApiSecurity('access-token')
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Admin — report whether MongoDB can run aggregate transactions.',
  })
  aggregateCapability() {
    return this.aggregatePolicy.getTransactionCapability(true);
  }

  @Put('aggregate')
  @UseGuards(
    AuthAdminGuard,
    RolesGuard,
    PolicyTransactionCapabilityGuard,
    CategoryIntegrityReadinessGuard,
  )
  @Roles('support')
  @RequirePermission('brands:manage')
  @UseInterceptors(
    FileInterceptor('default_banner', {
      limits: multerLimits({ fileSize: 10 * 1024 * 1024 }),
    }),
  )
  @ApiSecurity('access-token')
  @ApiBearerAuth()
  @ApiOperation({
    summary:
      'Admin — atomically create/update category metadata and its localized policy.',
  })
  async aggregate(
    @Body() dto: AggregatePolicyCommandDto,
    @UploadedFile() defaultBanner?: Express.Multer.File,
    @Req() req?: Request,
  ) {
    if (defaultBanner && !defaultBanner.mimetype?.startsWith('image/')) {
      throw new BadRequestException('Default banner must be an image file');
    }
    await this.requireGlobalWrite(req);
    return this.aggregatePolicy.execute(dto, defaultBanner);
  }

  @Put()
  @UseGuards(AuthAdminGuard, RolesGuard)
  @Roles('support')
  @RequirePermission('brands:manage')
  @ApiSecurity('access-token')
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Admin — upsert (create or replace) a category policy.',
  })
  async upsert(@Body() dto: UpsertPolicyDto, @Req() req?: Request) {
    await this.requireGlobalWrite(req);
    return this.categoryIntegrity.withNormalWrite({
      legacy: () => this.policy.upsert(dto, null),
      enforced: () =>
        this.categoryIntegrity.withPolicyContentMutationWithTx(
          dto.category_id,
          (tx) => this.policy.upsert(dto, tx),
        ),
    });
  }

  @Post('category/:id/delete-content')
  @UseGuards(AuthAdminGuard, RolesGuard, CategoryIntegrityReadinessGuard)
  // Approver+: hard-deletes every locale's policy content with no revision
  // history (#377), matching the offer-delete tier.
  @Roles('approver')
  @RequirePermission('brands:manage')
  @ApiSecurity('access-token')
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Admin — delete policy content/media while keeping the category.',
  })
  async deleteContent(
    @Param('id') id: string,
    @Body() dto: CategoryLifecycleCommandDto,
    @Req() req?: Request,
  ) {
    await this.requireGlobalWrite(req);
    return this.categoryIntegrity.deleteContent(id, dto);
  }

  @Post('category/:id/retire')
  @UseGuards(AuthAdminGuard, RolesGuard, CategoryIntegrityReadinessGuard)
  @Roles('support')
  @RequirePermission('brands:manage')
  @ApiSecurity('access-token')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Admin — retire an unused policy category.' })
  async retire(
    @Param('id') id: string,
    @Body() dto: CategoryLifecycleCommandDto,
    @Req() req?: Request,
  ) {
    await this.requireGlobalWrite(req);
    return this.categoryIntegrity.retire(id, dto);
  }

  @Post('category/:id/purge')
  @UseGuards(AuthAdminGuard, RolesGuard, CategoryIntegrityReadinessGuard)
  @Roles('superadmin')
  @ApiSecurity('access-token')
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Superadmin — purge a retired category after retention.',
  })
  async purge(
    @Param('id') id: string,
    @Body() dto: CategoryLifecycleCommandDto,
    @Req() req?: Request,
  ) {
    await this.requireGlobalWrite(req);
    return this.categoryIntegrity.purge(id, dto);
  }

  @Delete('category/:id')
  @UseGuards(AuthAdminGuard, RolesGuard)
  // Same content deletion as delete-content, so the tier moves in lockstep
  // (#377).
  @Roles('approver')
  @RequirePermission('brands:manage')
  @ApiSecurity('access-token')
  @ApiBearerAuth()
  @ApiOperation({
    summary:
      'Admin compatibility — delete policy content while keeping the category.',
  })
  async remove(@Param('id') id: string, @Req() req?: Request) {
    await this.requireGlobalWrite(req);
    return this.categoryIntegrity.withNormalWrite({
      legacy: () => this.policy.remove(id),
      enforced: async () => {
        const result = await this.categoryIntegrity.deleteContentLegacy(id);
        return { deleted: result.policy_deleted === true };
      },
    });
  }
}
