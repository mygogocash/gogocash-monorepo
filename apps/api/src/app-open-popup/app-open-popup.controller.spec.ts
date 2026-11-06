import 'reflect-metadata';
import { BadRequestException } from '@nestjs/common';

import { AuthAdminGuard } from 'src/admin/jwt-auth-admin.guard';
import { PERMISSIONS_KEY } from 'src/admin/permissions.decorator';
import { ROLES_KEY } from 'src/admin/roles.decorator';
import { RolesGuard } from 'src/admin/roles.guard';

import { AppOpenPopupAdminController } from './app-open-popup-admin.controller';
import { AppOpenPopupController } from './app-open-popup.controller';
import type { AppOpenPopupService } from './app-open-popup.service';
import type { ReplaceAppOpenPopupsDto } from './dto/app-open-popup.dto';

const GUARDS_METADATA = '__guards__';
const PATH_METADATA = 'path';
const METHOD_METADATA = 'method';

function guardsOf(target: object): unknown[] {
  return (Reflect.getMetadata(GUARDS_METADATA, target) as unknown[]) ?? [];
}

function rolesOf(prototype: object, method: string): string[] {
  return (
    (Reflect.getMetadata(
      ROLES_KEY,
      (prototype as Record<string, unknown>)[method] as object,
    ) as string[]) ?? []
  );
}

function routeOf(prototype: object, method: string) {
  const handler = (prototype as Record<string, unknown>)[method] as object;
  return {
    path: Reflect.getMetadata(PATH_METADATA, handler) as string,
    // Nest's RequestMethod enum: 0 GET, 1 POST, 2 PUT.
    method: Reflect.getMetadata(METHOD_METADATA, handler) as number,
  };
}

describe('AppOpenPopupAdminController wiring', () => {
  it('is mounted at admin/app-open-popups', () => {
    expect(
      Reflect.getMetadata(PATH_METADATA, AppOpenPopupAdminController),
    ).toBe('admin/app-open-popups');
  });

  it('gates the whole controller behind admin auth and roles', () => {
    expect(guardsOf(AppOpenPopupAdminController)).toEqual(
      expect.arrayContaining([AuthAdminGuard, RolesGuard]),
    );
  });

  it('requires support-or-higher to write the popup set', () => {
    expect(rolesOf(AppOpenPopupAdminController.prototype, 'replace')).toEqual([
      'support',
    ]);
    expect(
      rolesOf(AppOpenPopupAdminController.prototype, 'uploadArtwork'),
    ).toEqual(['support']);
    expect(
      Reflect.getMetadata(
        PERMISSIONS_KEY,
        AppOpenPopupAdminController.prototype.replace,
      ),
    ).toEqual(['banner:manage']);
    expect(
      Reflect.getMetadata(
        PERMISSIONS_KEY,
        AppOpenPopupAdminController.prototype.uploadArtwork,
      ),
    ).toEqual(['banner:manage']);
  });

  it('leaves reads open to any authenticated admin', () => {
    // `viewer` is the lowest tier, so reads stay open to every authenticated
    // admin — but declared, not left to RolesGuard's fail-open.
    expect(rolesOf(AppOpenPopupAdminController.prototype, 'list')).toEqual([
      'viewer',
    ]);
  });

  it('exposes GET and PUT on the collection root', () => {
    expect(routeOf(AppOpenPopupAdminController.prototype, 'list')).toEqual({
      path: '/',
      method: 0,
    });
    expect(routeOf(AppOpenPopupAdminController.prototype, 'replace')).toEqual({
      path: '/',
      method: 2,
    });
    expect(
      routeOf(AppOpenPopupAdminController.prototype, 'uploadArtwork'),
    ).toEqual({ path: 'media', method: 1 });
  });

  it('delegates list and replace straight to the service', async () => {
    const getAll = jest.fn().mockResolvedValue({ popups: [] });
    const replaceAll = jest.fn().mockResolvedValue({ popups: [] });
    const upload = jest.fn().mockResolvedValue({ url: 'https://cdn/x.webp' });
    const controller = new AppOpenPopupAdminController({
      getAll,
      replaceAll,
      uploadArtwork: upload,
    } as unknown as AppOpenPopupService);

    await controller.list();
    expect(getAll).toHaveBeenCalledWith(undefined);

    const dto = { popups: [] } as ReplaceAppOpenPopupsDto;
    await controller.replace(dto);
    // omit-market writes the TH/untagged set: access is undefined when
    // AdminScopeService is not wired (this unit), market is undefined.
    expect(replaceAll).toHaveBeenCalledWith(dto, undefined, undefined);

    await controller.list('VN');
    expect(getAll).toHaveBeenCalledWith('VN');
    await controller.replace(dto, 'VN');
    expect(replaceAll).toHaveBeenCalledWith(dto, undefined, 'VN');

    const file = { originalname: 'x.png' } as Express.Multer.File;
    await expect(controller.uploadArtwork(file)).resolves.toEqual({
      url: 'https://cdn/x.webp',
    });
    expect(upload).toHaveBeenCalledWith(file);
  });
});

describe('AppOpenPopupController (public) wiring', () => {
  it('is mounted at app-open-popups', () => {
    expect(Reflect.getMetadata(PATH_METADATA, AppOpenPopupController)).toBe(
      'app-open-popups',
    );
  });

  it('carries NO guards — the customer app calls this unauthenticated', () => {
    // Load-bearing: adding an admin guard here would make the popup invisible
    // to every real customer while still passing every admin-side test.
    expect(guardsOf(AppOpenPopupController)).toEqual([]);
  });

  it('serves only the active set', async () => {
    const getActive = jest.fn().mockResolvedValue({ popups: [{ id: 'live' }] });
    const getAll = jest.fn();
    const controller = new AppOpenPopupController({
      getActive,
      getAll,
    } as unknown as AppOpenPopupService);

    await expect(controller.listActive()).resolves.toEqual({
      popups: [{ id: 'live' }],
    });
    expect(getActive).toHaveBeenCalledWith(undefined, undefined, undefined);
    await controller.listActive('VN');
    expect(getActive).toHaveBeenCalledWith(undefined, 'VN', undefined);
    await controller.listActive('VN', 'ios');
    expect(getActive).toHaveBeenCalledWith(undefined, 'VN', 'ios');
    // The public route must never reach the admin read, which includes
    // disabled and expired popups.
    expect(getAll).not.toHaveBeenCalled();
  });

  it('refuses an unknown platform before reading anything (#5117)', () => {
    const getActive = jest.fn();
    const controller = new AppOpenPopupController({
      getActive,
    } as unknown as AppOpenPopupService);

    expect(() => controller.listActive(undefined, 'desktop')).toThrow(
      BadRequestException,
    );
    expect(getActive).not.toHaveBeenCalled();
  });
});
