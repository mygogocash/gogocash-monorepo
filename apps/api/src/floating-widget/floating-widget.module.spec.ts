import { MODULE_METADATA } from '@nestjs/common/constants';

import { AdminActivityModule } from 'src/admin/activity/admin-activity.module';
import { AuthAdminGuard } from 'src/admin/jwt-auth-admin.guard';
import { RolesGuard } from 'src/admin/roles.guard';
import { AdminRoleModule } from 'src/admin/roles/admin-role.module';
import { AdminScopeModule } from 'src/admin/scope/admin-scope.module';
import { RateLimitGuard } from 'src/auth/rate-limit.guard';
import { CountriesModule } from 'src/countries/countries.module';
import { MediaModule } from 'src/media/media.module';

import { FloatingWidgetAdminController } from './floating-widget-admin.controller';
import { FloatingWidgetController } from './floating-widget.controller';
import { FloatingWidgetModule } from './floating-widget.module';
import { FloatingWidgetService } from './floating-widget.service';
import {
  FLOATING_WIDGET_SET_COLLECTION,
  FloatingWidgetSetSchema,
} from './schemas/floating-widget-set.schema';

/**
 * Registration on the root AppModule belongs to the I-api integrator slice;
 * this spec proves the module is self-contained so that one import line is
 * all it takes.
 */
describe('FloatingWidgetModule', () => {
  const metadata = (key: string): unknown[] =>
    (Reflect.getMetadata(key, FloatingWidgetModule) as unknown[]) ?? [];

  it('exposes the public and the admin controller', () => {
    expect(metadata(MODULE_METADATA.CONTROLLERS)).toEqual(
      expect.arrayContaining([
        FloatingWidgetController,
        FloatingWidgetAdminController,
      ]),
    );
  });

  it('provides every guard its controllers declare', () => {
    expect(metadata(MODULE_METADATA.PROVIDERS)).toEqual(
      expect.arrayContaining([
        FloatingWidgetService,
        AuthAdminGuard,
        RolesGuard,
        RateLimitGuard,
      ]),
    );
  });

  it('imports audit, RBAC, geo-scope, countries and media', () => {
    expect(metadata(MODULE_METADATA.IMPORTS)).toEqual(
      expect.arrayContaining([
        AdminActivityModule,
        AdminRoleModule,
        AdminScopeModule,
        CountriesModule,
        MediaModule,
      ]),
    );
  });

  it('stores sets in floating_widget_sets with a unique key and a unique sparse market', () => {
    expect(FLOATING_WIDGET_SET_COLLECTION).toBe('floating_widget_sets');
    expect(FloatingWidgetSetSchema.get('collection')).toBe(
      'floating_widget_sets',
    );
    const indexes = FloatingWidgetSetSchema.indexes();
    expect(indexes).toEqual(
      expect.arrayContaining([
        [
          { market: 1 },
          expect.objectContaining({ unique: true, sparse: true }),
        ],
      ]),
    );
    expect(FloatingWidgetSetSchema.path('key').options).toMatchObject({
      required: true,
      unique: true,
    });
  });
});
