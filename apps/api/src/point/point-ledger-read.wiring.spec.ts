import {
  MODULE_METADATA,
  OPTIONAL_DEPS_METADATA,
  PARAMTYPES_METADATA,
  SELF_DECLARED_DEPS_METADATA,
} from '@nestjs/common/constants';
import { getModelToken } from '@nestjs/mongoose';

import { PointModule } from './point.module';
import {
  MongoPointLedgerReadAdapter,
  POINT_LEDGER_READ_PORT_PROVIDER,
} from './point-ledger-read.mongo.adapter';
import { PointLedgerReadPort } from './point-ledger-read.port';
import { PointService } from './point.service';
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
    expect(POINT_LEDGER_READ_PORT_PROVIDER).toEqual({
      provide: PointLedgerReadPort,
      useClass: MongoPointLedgerReadAdapter,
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
});
