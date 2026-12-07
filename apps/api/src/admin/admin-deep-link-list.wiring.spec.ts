import 'reflect-metadata';
import {
  MODULE_METADATA,
  OPTIONAL_DEPS_METADATA,
  SELF_DECLARED_DEPS_METADATA,
} from '@nestjs/common/constants';
import { getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';

import { Deeplink } from 'src/involve/schemas/deeplink.schema';

import {
  ADMIN_DEEP_LINK_LIST_PORT_PROVIDER,
  MongoAdminDeepLinkListAdapter,
} from './admin-deep-link-list.mongo.adapter';
import { AdminDeepLinkListPort } from './admin-deep-link-list.port';
import { AdminModule } from './admin.module';
import { AdminService } from './admin.service';
import { AdminOfferRoutesRecordedModule } from './testing/offer-routes-recording';

/**
 * #6402 Part 31: the deep-link list port is wired as production wires it.
 * `AdminModule` (and the recorded offer routes' module, which the deep-link
 * list recordings boot) lists the provider; `AdminService` takes the port in
 * the Deeplink model's place (index 13), so no positional argument moves and
 * the service keeps its 39 arguments, and not as `@Optional()`, so a module
 * without the provider fails to boot; the service no longer injects the
 * Deeplink model. The adapter gets the Deeplink model by its own token.
 */
const declaredOf = (target: object) =>
  (
    (Reflect.getMetadata(SELF_DECLARED_DEPS_METADATA, target) ?? []) as Array<{
      index: number;
      param: unknown;
    }>
  )
    .slice()
    .sort((a, b) => a.index - b.index);

describe("the admin deep-link list port's wiring (#6402 Part 31)", () => {
  it('lists the service and the port provider in AdminModule and in the recorded offer routes module', () => {
    for (const module of [AdminModule, AdminOfferRoutesRecordedModule]) {
      const providers = Reflect.getMetadata(
        MODULE_METADATA.PROVIDERS,
        module,
      ) as unknown[];
      expect(providers).toContain(AdminService);
      expect(providers).toContain(ADMIN_DEEP_LINK_LIST_PORT_PROVIDER);
    }
  });

  it('gives AdminService the port at index 13, once, of 37 arguments, and not as optional', () => {
    const params = Reflect.getMetadata(
      'design:paramtypes',
      AdminService,
    ) as unknown[];
    expect(params.indexOf(AdminDeepLinkListPort)).toBe(13);
    expect(params.length).toBe(37);
    expect(
      params.filter((param) => param === AdminDeepLinkListPort),
    ).toHaveLength(1);
    const optional = (Reflect.getMetadata(
      OPTIONAL_DEPS_METADATA,
      AdminService,
    ) ?? []) as number[];
    expect(optional).not.toContain(13);
  });

  it('no longer injects the Deeplink model into AdminService, and keeps the port free of a model token', () => {
    const declared = declaredOf(AdminService);
    expect(
      declared.find((d) => d.param === getModelToken(Deeplink.name)),
    ).toBeUndefined();
    expect(declared.find((d) => d.index === 13)).toBeUndefined();
  });

  it('refuses to build AdminService in a module without the port provider, naming the port', async () => {
    await expect(
      Test.createTestingModule({ providers: [AdminService] })
        .useMocker((token) =>
          token === AdminDeepLinkListPort ? undefined : {},
        )
        .compile(),
    ).rejects.toThrow(/AdminDeepLinkListPort/);
  });

  it("injects the adapter's one model by its own token, not as optional", () => {
    expect(
      declaredOf(MongoAdminDeepLinkListAdapter).map((d) => d.param),
    ).toEqual([getModelToken(Deeplink.name)]);
    expect(
      Reflect.getMetadata(
        OPTIONAL_DEPS_METADATA,
        MongoAdminDeepLinkListAdapter,
      ),
    ).toBeUndefined();
  });

  it('provides the port by its MongoDB adapter, on the Deeplink model', async () => {
    const aggregate = jest.fn(() => Promise.resolve([]));
    const moduleRef = await Test.createTestingModule({
      providers: [
        ADMIN_DEEP_LINK_LIST_PORT_PROVIDER,
        { provide: getModelToken(Deeplink.name), useValue: { aggregate } },
      ],
    }).compile();
    const port = moduleRef.get(AdminDeepLinkListPort);
    expect(port).toBeInstanceOf(MongoAdminDeepLinkListAdapter);
    expect(await port.listDeepLinks('all')).toEqual([]);
    expect(aggregate).toHaveBeenCalledTimes(1);
  });
});
