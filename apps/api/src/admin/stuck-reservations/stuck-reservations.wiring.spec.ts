import 'reflect-metadata';
import {
  MODULE_METADATA,
  OPTIONAL_DEPS_METADATA,
  SELF_DECLARED_DEPS_METADATA,
} from '@nestjs/common/constants';
import { getModelToken } from '@nestjs/mongoose';

import { AdminActivityService } from 'src/admin/activity/admin-activity.service';
import { AdminModule } from 'src/admin/admin.module';
import { TRANSACTION_PORT_PROVIDER } from 'src/data-access/transaction.mongo.adapter';
import { TransactionPort } from 'src/data-access/transaction.port';
import { Deeplink } from 'src/involve/schemas/deeplink.schema';

import { StuckReservationAdminService } from './stuck-reservation-admin.service';
import {
  MongoStuckReservationsAdapter,
  STUCK_RESERVATIONS_PORT_PROVIDER,
} from './stuck-reservations.mongo.adapter';
import { StuckReservationsPort } from './stuck-reservations.port';

/**
 * #6402 Part 32: the stuck-reservations port is wired as production wires
 * it. `AdminModule` lists the service, the port provider and the transaction
 * port; the service takes `(port, adminActivity, transactions)`, none of them
 * optional, so a module without a provider fails to boot, and it no longer
 * injects the Deeplink model. The adapter gets the Deeplink model by its own
 * token.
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

describe("the stuck-reservations port's wiring (#6402 Part 32)", () => {
  it('lists the service, the port provider and the transaction port in AdminModule', () => {
    const providers = Reflect.getMetadata(
      MODULE_METADATA.PROVIDERS,
      AdminModule,
    ) as unknown[];
    expect(providers).toContain(StuckReservationAdminService);
    expect(providers).toContain(STUCK_RESERVATIONS_PORT_PROVIDER);
    expect(providers).toContain(TRANSACTION_PORT_PROVIDER);
    expect(STUCK_RESERVATIONS_PORT_PROVIDER).toEqual({
      provide: StuckReservationsPort,
      useClass: MongoStuckReservationsAdapter,
    });
  });

  it('gives the service the port, the activity service and the transaction port, none optional, and no model', () => {
    expect(
      Reflect.getMetadata('design:paramtypes', StuckReservationAdminService),
    ).toEqual([StuckReservationsPort, AdminActivityService, TransactionPort]);
    expect(
      Reflect.getMetadata(OPTIONAL_DEPS_METADATA, StuckReservationAdminService),
    ).toBeUndefined();
    expect(declaredOf(StuckReservationAdminService)).toEqual([]);
  });

  it('injects the Deeplink model into the adapter by its own token', () => {
    expect(declaredOf(MongoStuckReservationsAdapter)).toEqual([
      { index: 0, param: getModelToken(Deeplink.name) },
    ]);
  });
});
