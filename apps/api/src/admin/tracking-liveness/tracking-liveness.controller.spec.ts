import 'reflect-metadata';

import { PERMISSIONS_KEY } from '../permissions.decorator';
import { ROLES_KEY } from '../roles.decorator';
import { RolesGuard } from '../roles.guard';
import { AuthAdminGuard } from '../jwt-auth-admin.guard';
import { RateLimitGuard } from 'src/auth/rate-limit.guard';
import { ADMIN_NATIVE_WRITE_CAPABILITY_KEY } from '../admin-native-write-capability';
import { TrackingLivenessController } from './tracking-liveness.controller';

const GUARDS = '__guards__';

const proto = TrackingLivenessController.prototype as unknown as Record<
  string,
  unknown
>;

describe('TrackingLivenessController RBAC', () => {
  it('attaches AuthAdminGuard, RolesGuard, and RateLimitGuard at class level', () => {
    const guards =
      (Reflect.getMetadata(GUARDS, TrackingLivenessController) as unknown[]) ??
      [];
    expect(guards).toEqual(
      expect.arrayContaining([AuthAdminGuard, RolesGuard, RateLimitGuard]),
    );
  });

  it('keeps GET routes at viewer', () => {
    for (const method of ['list', 'getOne', 'getRun']) {
      expect(Reflect.getMetadata(ROLES_KEY, proto[method] as object)).toEqual([
        'viewer',
      ]);
    }
  });

  it('requires approver + brands:manage on probe/relink/unhide', () => {
    for (const method of [
      'probe',
      'catalogProbe',
      'relink',
      'relinkScan',
      'unhide',
    ]) {
      expect(Reflect.getMetadata(ROLES_KEY, proto[method] as object)).toEqual([
        'approver',
      ]);
      expect(
        Reflect.getMetadata(PERMISSIONS_KEY, proto[method] as object),
      ).toEqual(['brands:manage']);
    }
  });

  it('requires superadmin on catalog-sync and clear-override', () => {
    expect(Reflect.getMetadata(ROLES_KEY, proto.catalogSync as object)).toEqual(
      ['superadmin'],
    );
    expect(
      Reflect.getMetadata(ROLES_KEY, proto.clearOverride as object),
    ).toEqual(['superadmin']);
  });

  it('declares tracking.liveness on every mutation and does not declare it on GET', () => {
    for (const method of [
      'probe',
      'catalogProbe',
      'relink',
      'relinkScan',
      'unhide',
      'clearOverride',
      'catalogSync',
    ]) {
      expect(
        Reflect.getMetadata(
          ADMIN_NATIVE_WRITE_CAPABILITY_KEY,
          proto[method] as object,
        ),
      ).toBe('tracking.liveness');
    }
    expect(
      Reflect.getMetadata(
        ADMIN_NATIVE_WRITE_CAPABILITY_KEY,
        proto.list as object,
      ),
    ).toBeUndefined();
  });
});
