import {
  MODULE_METADATA,
  OPTIONAL_DEPS_METADATA,
  PARAMTYPES_METADATA,
  SELF_DECLARED_DEPS_METADATA,
} from '@nestjs/common/constants';
import { getModelToken } from '@nestjs/mongoose';
import { User } from 'src/user/schemas/user.schema';
import { Conversion } from 'src/withdraw/schemas/conversion.schema';

import { PointModule } from './point.module';
import {
  MongoPointLedgerReadAdapter,
  POINT_LEDGER_READ_PORT_PROVIDER,
} from './point-ledger-read.mongo.adapter';
import { PointLedgerReadPort } from './point-ledger-read.port';
import { PointService } from './point.service';
import { Point } from './schemas/point.schema';
import { Quest } from './schemas/quest.schema';
import { ReferralPayout } from './schemas/referral-payout.schema';

/**
 * #6403 Part 11c-1: PointService reads the Point ledger (balance, net points,
 * the other-credit check, the referral list and the monthly sums) through
 * `PointLedgerReadPort`. The service requires the port, so a dropped provider
 * fails at boot; these fail first, in CI. Only the slice's own wiring is
 * pinned here: the service still injects its other models until Part 11c-2.
 */
describe('PointLedgerReadPort wiring', () => {
  it('provides the ledger read port on MongoDB beside PointService', () => {
    const providers =
      (Reflect.getMetadata(MODULE_METADATA.PROVIDERS, PointModule) as
        unknown[] | undefined) ?? [];
    expect(providers).toContain(POINT_LEDGER_READ_PORT_PROVIDER);
    expect(providers).toContain(PointService);
    expect(POINT_LEDGER_READ_PORT_PROVIDER).toMatchObject({
      provide: PointLedgerReadPort,
      useFactory: expect.any(Function),
    });
  });

  it('injects the port into PointService as a required argument', () => {
    const params = (Reflect.getMetadata(PARAMTYPES_METADATA, PointService) ??
      []) as unknown[];
    const optional = (Reflect.getMetadata(
      OPTIONAL_DEPS_METADATA,
      PointService,
    ) ?? []) as number[];
    const at = params.indexOf(PointLedgerReadPort);
    expect([at >= 0, optional.includes(at)]).toEqual([true, false]);
  });

  it('no longer injects the referral payout model into PointService', () => {
    const declared = (Reflect.getMetadata(
      SELF_DECLARED_DEPS_METADATA,
      PointService,
    ) ?? []) as Array<{ param?: unknown }>;
    expect(declared.map((entry) => entry.param)).not.toContain(
      getModelToken(ReferralPayout.name),
    );
  });

  it("injects each of the adapter's models by its own token", () => {
    const declared = (Reflect.getMetadata(
      SELF_DECLARED_DEPS_METADATA,
      MongoPointLedgerReadAdapter,
    ) ?? []) as Array<{ index: number; param: unknown }>;
    const byIndex = [...declared]
      .sort((left, right) => left.index - right.index)
      .map((entry) => [entry.index, entry.param]);
    expect(byIndex).toEqual([
      [0, getModelToken(User.name)],
      [1, getModelToken(Point.name)],
      [2, getModelToken(Conversion.name)],
      [3, getModelToken(ReferralPayout.name)],
      [4, getModelToken(Quest.name)],
    ]);
  });
});
