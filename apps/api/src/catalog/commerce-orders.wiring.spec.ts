import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import {
  MODULE_METADATA,
  OPTIONAL_DEPS_METADATA,
  PARAMTYPES_METADATA,
  SELF_DECLARED_DEPS_METADATA,
} from '@nestjs/common/constants';
import { getConnectionToken, getModelToken } from '@nestjs/mongoose';

import { AdminActivityService } from 'src/admin/activity/admin-activity.service';
import { User } from 'src/user/schemas/user.schema';
import { UserReadPort } from 'src/user/user-read.port';

import { CatalogProductsPort } from './catalog-products.port';
import { CatalogModule } from './catalog.module';
import { CommerceCartPort } from './commerce-cart.port';
import {
  COMMERCE_ORDERS_PORT_PROVIDER,
  MongoCommerceOrdersAdapter,
} from './commerce-orders.mongo.adapter';
import { CommerceOrdersPort } from './commerce-orders.port';
import { CommerceService } from './commerce.service';
import { InventoryReservation } from './schemas/inventory-reservation.schema';
import { CommerceOrder } from './schemas/order.schema';
import { PaymentAttempt } from './schemas/payment-attempt.schema';

function declaredDependencies(
  target: object,
): Array<{ index: number; param: unknown }> {
  return [
    ...((Reflect.getMetadata(SELF_DECLARED_DEPS_METADATA, target) ??
      []) as Array<{ index: number; param: unknown }>),
  ].sort((left, right) => left.index - right.index);
}

describe('CommerceOrdersPort wiring (Stage 1)', () => {
  it('registers CommerceOrdersPort and CommerceService in CatalogModule and removes model/connection injections from CommerceService', () => {
    const providers =
      (Reflect.getMetadata(MODULE_METADATA.PROVIDERS, CatalogModule) as
        unknown[] | undefined) ?? [];
    expect(providers).toContain(CommerceService);
    expect(providers).toContain(COMMERCE_ORDERS_PORT_PROVIDER);
    expect(COMMERCE_ORDERS_PORT_PROVIDER).toMatchObject({
      provide: CommerceOrdersPort,
      useFactory: expect.any(Function),
    });

    const params = (Reflect.getMetadata(PARAMTYPES_METADATA, CommerceService) ??
      []) as unknown[];
    const optional = (Reflect.getMetadata(
      OPTIONAL_DEPS_METADATA,
      CommerceService,
    ) ?? []) as number[];
    expect(params).toContain(CommerceCartPort);
    expect(params).toContain(CatalogProductsPort);
    expect(params).toContain(CommerceOrdersPort);
    expect(params).toContain(UserReadPort);
    expect(params).toContain(AdminActivityService);
    expect(optional).not.toContain(params.indexOf(CommerceOrdersPort));

    const serviceTokens = declaredDependencies(CommerceService).map(
      ({ param }) => param,
    );
    expect(serviceTokens).not.toContain(getConnectionToken());
    expect(serviceTokens).not.toContain(getModelToken(CommerceOrder.name));
    expect(serviceTokens).not.toContain(
      getModelToken(InventoryReservation.name),
    );
    expect(serviceTokens).not.toContain(getModelToken(PaymentAttempt.name));
    expect(serviceTokens).not.toContain(getModelToken(User.name));

    const adapterDeclared = declaredDependencies(MongoCommerceOrdersAdapter);
    expect(adapterDeclared.map(({ param }) => param)).toEqual([
      getModelToken(CommerceOrder.name),
      getModelToken(InventoryReservation.name),
      getModelToken(PaymentAttempt.name),
      getModelToken(User.name),
      getConnectionToken(),
    ]);
    const adapterOptional = (Reflect.getMetadata(
      OPTIONAL_DEPS_METADATA,
      MongoCommerceOrdersAdapter,
    ) ?? []) as number[];
    expect(adapterOptional).toEqual(expect.arrayContaining([3, 4]));

    const lint = readFileSync(
      join(__dirname, '../../../../scripts/lint-model-injection.mjs'),
      'utf8',
    );
    const list =
      /MODULES_BEHIND_THE_LAYER\s*=\s*Object\.freeze\(\[([^\]]*)\]/.exec(
        lint,
      )?.[1] ?? '';
    const entries = [
      ...list.replace(/\/\/.*$/gm, '').matchAll(/'([^']+)'/g),
    ].map((match) => match[1]);
    expect(entries).toContain('catalog');
  });
});
