import {
  Body,
  Controller,
  Get,
  Optional,
  Patch,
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
import { AdminScopeService } from '../admin/scope/admin-scope.service';
import {
  HQ_ACCESS,
  clampRequestedMarket,
  isEmptyCountryAssignment,
  isHqCountrySet,
} from '../admin/scope/admin-geo-scope';
import { AuthProviderAvailabilityService } from './auth-provider-availability.service';
import { UpdateAuthProviderAvailabilityDto } from './dto/update-auth-provider-availability.dto';

@ApiTags('Admin Auth Provider Availability')
@Controller('admin/auth-provider-availability')
@UseGuards(AuthAdminGuard, RolesGuard)
@ApiSecurity('access-token')
@ApiBearerAuth()
export class AdminAuthProviderAvailabilityController {
  constructor(
    private readonly availabilityService: AuthProviderAvailabilityService,
    @Optional() private readonly adminScope?: AdminScopeService,
  ) {}

  /** The full recorded matrix. Reveals no secret, so it sits at the read tier. */
  @Get()
  @Roles('viewer')
  async read(@Query('market') market?: string, @Req() req?: Request) {
    const access = this.adminScope
      ? await this.adminScope.resolveFromRequest(req ?? {})
      : HQ_ACCESS;
    if (isEmptyCountryAssignment(access.countrySet)) {
      return {};
    }
    const requested = market?.trim();
    if (!requested && !isHqCountrySet(access.countrySet)) {
      return this.availabilityService.getMatrix(access.countrySet[0]);
    }
    const clamped = clampRequestedMarket(requested, access.countrySet);
    if (clamped.kind === 'empty') {
      return {};
    }
    // ?market shows that market's RESOLVED matrix (base ⊕ overlay, M2).
    return this.availabilityService.getMatrix(
      clamped.kind === 'value' ? clamped.value : requested,
    );
  }

  /**
   * Change the matrix.
   *
   * `superadmin` because this decides which login buttons a released binary
   * shows, and a wrong iOS value is a Guideline 4.8 exposure on a live listing.
   * The service refuses an illegal iOS result with 409 regardless of role — the
   * rail is not a permission, so no role can spend it.
   *
   * The capability declaration names this route as a candidate for the native
   * admin app and opens nothing on its own; the approvals artifact is empty, so
   * a native session is still refused.
   */
  @Patch()
  @Roles('superadmin')
  @AdminNativeWriteCapability(
    ADMIN_NATIVE_WRITE_CAPABILITIES.AUTH_PROVIDER_AVAILABILITY_WRITE,
  )
  update(
    @Body(
      new ValidationPipe({
        transform: true,
        whitelist: true,
        forbidNonWhitelisted: true,
      }),
    )
    dto: UpdateAuthProviderAvailabilityDto,
    @Req() req: Request,
    @Query('market') market?: string,
  ) {
    // ?market writes that market's overlay rows (M2); absent edits the base
    // matrix. The iOS 4.8 rail is enforced on every market's RESOLVED result.
    return this.availabilityService.applyPatch(
      dto,
      requireAdminActor(req),
      market,
    );
  }
}
