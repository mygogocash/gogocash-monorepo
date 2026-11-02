import { Body, Controller, Put, Req, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiSecurity, ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';
import { AuthAdminGuard } from '../jwt-auth-admin.guard';
import { RequirePermission } from '../permissions.decorator';
import { Roles } from '../roles.decorator';
import { RolesGuard } from '../roles.guard';
import { AdminScopeService } from '../scope/admin-scope.service';
import { optionalAdminActor } from '../activity/admin-activity.actor';
import { CategoryOrderService } from './category-order.service';
import { SaveCategoryOrderDto } from './dto/category-order.dto';

/**
 * #4216 — the category display order members see (page 33).
 * Isolated from AdminController so #3982 brand-activity work on that file
 * does not collide with this slice.
 */
@ApiTags('Admin Category Order')
@Controller('admin')
@UseGuards(AuthAdminGuard, RolesGuard)
@ApiSecurity('access-token')
@ApiBearerAuth()
export class CategoryOrderController {
  constructor(
    private readonly categoryOrder: CategoryOrderService,
    private readonly adminScope: AdminScopeService,
  ) {}

  @Put('category-order')
  @Roles('support')
  @RequirePermission('brands:manage')
  saveOrder(@Body() dto: SaveCategoryOrderDto, @Req() req: Request) {
    const actor = optionalAdminActor(req);
    return this.adminScope
      .resolveFromRequest(req)
      .then((access) =>
        this.categoryOrder.saveCategoryOrder(dto.order, access, actor),
      );
  }
}
