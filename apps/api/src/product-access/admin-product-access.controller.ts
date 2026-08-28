import {
  Body,
  Controller,
  Delete,
  Get,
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
import {
  ADMIN_NATIVE_WRITE_CAPABILITIES,
  AdminNativeWriteCapability,
} from '../admin/admin-native-write-capability';
import { AuthAdminGuard } from '../admin/jwt-auth-admin.guard';
import { Roles } from '../admin/roles.decorator';
import { RolesGuard } from '../admin/roles.guard';

import {
  AddProductAccessGrantDto,
  UpdateProductAccessModeDto,
} from './dto/update-product-access.dto';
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
  constructor(private readonly productAccess: ProductAccessService) {}

  @Get()
  @Roles('viewer')
  list() {
    return this.productAccess.getAdminView();
  }

  @Get(':product/grants')
  @Roles('viewer')
  grants(@Param('product') product: string, @Query('q') q?: string) {
    return this.productAccess.listGrants(product, q ?? '');
  }

  @Patch(':product')
  @Roles('superadmin')
  @AdminNativeWriteCapability(
    ADMIN_NATIVE_WRITE_CAPABILITIES.PRODUCT_ACCESS_WRITE,
  )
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
  @AdminNativeWriteCapability(
    ADMIN_NATIVE_WRITE_CAPABILITIES.PRODUCT_ACCESS_WRITE,
  )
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
  @AdminNativeWriteCapability(
    ADMIN_NATIVE_WRITE_CAPABILITIES.PRODUCT_ACCESS_WRITE,
  )
  async removeGrant(
    @Param('product') product: string,
    @Param('userId') userId: string,
  ) {
    await this.productAccess.removeGrant(product, userId);
    return { ok: true };
  }
}
