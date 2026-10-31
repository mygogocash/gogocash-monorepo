import {
  Body,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  Optional,
  Param,
  Patch,
  Post,
  Query,
  Req,
  UseGuards,
  ValidationPipe,
} from '@nestjs/common';
import { ApiBearerAuth, ApiSecurity, ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';

import { requireAdminActor } from '../admin/activity/admin-activity.actor';
import { AuthAdminGuard } from '../admin/jwt-auth-admin.guard';
import { Roles } from '../admin/roles.decorator';
import { RolesGuard } from '../admin/roles.guard';
import type { AdminGeoAccess } from '../admin/scope/admin-geo-scope';
import { AdminScopeService } from '../admin/scope/admin-scope.service';

import {
  AddProductAccessGrantDto,
  UpdateProductAccessModeDto,
} from './dto/update-product-access.dto';
import { ProductAccessSummaryService } from './product-access-summary.service';
import { ProductAccessService } from './product-access.service';

const writePipe = new ValidationPipe({
  transform: true,
  whitelist: true,
  forbidNonWhitelisted: true,
});

@ApiTags('Admin Product Access')
@Controller('admin/product-access')
@UseGuards(AuthAdminGuard, RolesGuard)
@ApiSecurity('access-token')
@ApiBearerAuth()
export class AdminProductAccessController {
  constructor(
    private readonly productAccess: ProductAccessService,
    private readonly summaryService: ProductAccessSummaryService,
    @Optional() private readonly adminScope?: AdminScopeService,
  ) {}

  /*
   * #4361: the scope of the product reach. A session with no admin identity
   * is refused first (401). Without the scope service, or when the scope
   * cannot be read, the call fails: nothing is counted as head office.
   */
  private async requireProductAccessSummaryAccess(
    req: Request,
  ): Promise<AdminGeoAccess> {
    requireAdminActor(req);
    if (!this.adminScope) {
      throw new ForbiddenException(
        'The product access counts are unavailable right now.',
      );
    }
    return this.adminScope.resolveFromRequest(req);
  }

  @Get()
  @Roles('viewer')
  list() {
    return this.productAccess.getAdminView();
  }

  /*
   * #4361 (BE-02, page 29): the reach for the Product access confirm, per
   * product (`ProductAccessSummaryService.summary`). The list's guards
   * exactly: `viewer`, with no permission, no rate limit, no admin MCP read
   * and no read row. Unlike the list, the figure goes only to an admin who
   * sees every country where either product is on; head office always. No
   * query is read, as the list reads none.
   */
  @Get('summary')
  @Roles('viewer')
  async summary(@Req() req: Request) {
    const access = await this.requireProductAccessSummaryAccess(req);
    return this.summaryService.summary(access, new Date());
  }

  @Get(':product/grants')
  @Roles('viewer')
  grants(@Param('product') product: string, @Query('q') q?: string) {
    return this.productAccess.listGrants(product, q ?? '');
  }

  @Patch(':product')
  @Roles('superadmin')
  setMode(
    @Param('product') product: string,
    @Body(writePipe) body: UpdateProductAccessModeDto,
    @Req() req: Request,
  ) {
    return this.productAccess.setMode(
      product,
      body.mode,
      requireAdminActor(req),
    );
  }

  @Post(':product/grants')
  @Roles('superadmin')
  addGrant(
    @Param('product') product: string,
    @Body(writePipe) body: AddProductAccessGrantDto,
    @Req() req: Request,
  ) {
    return this.productAccess.addGrant(
      product,
      body.user_id,
      requireAdminActor(req),
    );
  }

  @Delete(':product/grants/:userId')
  @Roles('superadmin')
  async removeGrant(
    @Param('product') product: string,
    @Param('userId') userId: string,
  ) {
    await this.productAccess.removeGrant(product, userId);
    return { ok: true };
  }
}
