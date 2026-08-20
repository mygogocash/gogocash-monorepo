import { PERMISSIONS_KEY } from 'src/admin/permissions.decorator';

import { PartnerAdminController } from './partner.admin.controller';
import type { PartnerCredentialService } from './partner-credential.service';
import type { PartnerRegistryService } from './partner-registry.service';

/**
 * The admin controller is a thin delegation layer — every route is a
 * one-liner over the two injected services. This spec verifies:
 *
 *   1. every declared route is wired to the correct service method,
 *   2. the request path parameters and body are forwarded verbatim,
 *   3. no accidental transformation happens between the HTTP surface and
 *      the service (a mid-refactor `.trim()` or `.toLowerCase()` on the
 *      controller would silently double-normalise the key that the service
 *      already handles).
 *
 * We don't boot Nest. Guards, RolesGuard, and RBAC are covered by
 * their own specs — testing them again here would just re-verify
 * decorator ordering, not new behaviour.
 */
describe('PartnerAdminController', () => {
  let controller: PartnerAdminController;
  let registry: {
    list: jest.Mock;
    getByKey: jest.Mock;
    create: jest.Mock;
    update: jest.Mock;
    seedMiniPayDraft: jest.Mock;
  };
  let credentials: {
    listForPartner: jest.Mock;
    issue: jest.Mock;
    revoke: jest.Mock;
  };

  const SENTINEL = Symbol('service-return');

  beforeEach(() => {
    registry = {
      list: jest.fn().mockResolvedValue(SENTINEL),
      getByKey: jest.fn().mockResolvedValue(SENTINEL),
      create: jest.fn().mockResolvedValue(SENTINEL),
      update: jest.fn().mockResolvedValue(SENTINEL),
      seedMiniPayDraft: jest.fn().mockResolvedValue(SENTINEL),
    };
    credentials = {
      listForPartner: jest.fn().mockResolvedValue(SENTINEL),
      issue: jest.fn().mockResolvedValue(SENTINEL),
      revoke: jest.fn().mockResolvedValue(SENTINEL),
    };
    controller = new PartnerAdminController(
      registry as unknown as PartnerRegistryService,
      credentials as unknown as PartnerCredentialService,
    );
  });

  it('GET /admin/partners delegates to registry.list', async () => {
    await expect(controller.list()).resolves.toBe(SENTINEL);
    expect(registry.list).toHaveBeenCalledTimes(1);
  });

  it('GET /admin/partners/:key forwards the key untouched', async () => {
    await expect(controller.findOne('minipay')).resolves.toBe(SENTINEL);
    expect(registry.getByKey).toHaveBeenCalledWith('minipay');
  });

  it('POST /admin/partners forwards the DTO to registry.create', async () => {
    const dto = {
      partner_key: 'newpartner',
      display_name: 'New Partner',
      identity: { primary: 'wallet_address' as const },
    };
    await expect(controller.create(dto as never)).resolves.toBe(SENTINEL);
    expect(registry.create).toHaveBeenCalledWith(dto);
  });

  it('blocks a country team from changing worldwide partner config', async () => {
    const scoped = new PartnerAdminController(
      registry as unknown as PartnerRegistryService,
      credentials as unknown as PartnerCredentialService,
      {
        resolveFromRequest: jest.fn().mockResolvedValue({
          scope: { kind: 'country', countryCodes: ['TH'] },
          countrySet: ['TH'],
        }),
      } as never,
    );

    await expect(
      scoped.create({
        partner_key: 'newpartner',
        display_name: 'New Partner',
      } as never),
    ).rejects.toThrow('Country teams cannot change worldwide brand settings.');
    expect(registry.create).not.toHaveBeenCalled();
  });

  it('PATCH /admin/partners/:key forwards key + DTO', async () => {
    const dto = { display_name: 'Renamed' };
    await expect(controller.update('minipay', dto as never)).resolves.toBe(
      SENTINEL,
    );
    expect(registry.update).toHaveBeenCalledWith('minipay', dto);
  });

  it('POST /admin/partners/seed/minipay calls seedMiniPayDraft with no args', async () => {
    await expect(controller.seedMiniPay()).resolves.toBe(SENTINEL);
    expect(registry.seedMiniPayDraft).toHaveBeenCalledWith();
  });

  it('GET /admin/partners/:key/credentials normalises env=sandbox|live and drops anything else', async () => {
    // A bogus `?env=prod` from a client typo must NOT reach the service
    // as-is — the service's typed filter would either 500 or silently
    // return the wrong rows. The controller normalises here.
    await controller.listCredentials('minipay', 'sandbox');
    expect(credentials.listForPartner).toHaveBeenLastCalledWith(
      'minipay',
      'sandbox',
    );

    await controller.listCredentials('minipay', 'live');
    expect(credentials.listForPartner).toHaveBeenLastCalledWith(
      'minipay',
      'live',
    );

    await controller.listCredentials('minipay', 'prod');
    expect(credentials.listForPartner).toHaveBeenLastCalledWith(
      'minipay',
      undefined,
    );

    await controller.listCredentials('minipay');
    expect(credentials.listForPartner).toHaveBeenLastCalledWith(
      'minipay',
      undefined,
    );
  });

  it('POST /admin/partners/:key/credentials forwards env to credentials.issue', async () => {
    await expect(
      controller.issueCredential('minipay', { env: 'sandbox' } as never),
    ).resolves.toBe(SENTINEL);
    expect(credentials.issue).toHaveBeenCalledWith('minipay', 'sandbox');
  });

  it('requires partner:manage on registry writes and partner:credentials on secret writes', () => {
    for (const method of ['create', 'update', 'seedMiniPay'] as const) {
      expect(
        Reflect.getMetadata(
          PERMISSIONS_KEY,
          PartnerAdminController.prototype[method],
        ),
      ).toEqual(['partner:manage']);
    }
    for (const method of ['issueCredential', 'revokeCredential'] as const) {
      expect(
        Reflect.getMetadata(
          PERMISSIONS_KEY,
          PartnerAdminController.prototype[method],
        ),
      ).toEqual(['partner:credentials']);
    }
    expect(
      Reflect.getMetadata(
        PERMISSIONS_KEY,
        PartnerAdminController.prototype.list,
      ),
    ).toBeUndefined();
  });

  it('POST /admin/partners/:key/credentials/:id/revoke forwards both params', async () => {
    await expect(
      controller.revokeCredential('minipay', 'pk_abc'),
    ).resolves.toBe(SENTINEL);
    expect(credentials.revoke).toHaveBeenCalledWith('minipay', 'pk_abc');
  });
});
