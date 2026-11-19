import {
  MODULE_METADATA,
  OPTIONAL_DEPS_METADATA,
  PARAMTYPES_METADATA,
  SELF_DECLARED_DEPS_METADATA,
} from '@nestjs/common/constants';
import { getModelToken } from '@nestjs/mongoose';

import { Brand } from 'src/brand/schemas/brand.schema';
import { LEASE_PORT_PROVIDER } from 'src/data-access/lease.mongo.adapter';
import { LeasePort } from 'src/data-access/lease.port';
import { QuestProvisionalScoreLease } from 'src/quest-provisional-score/schemas/quest-provisional-score-lease.schema';
import { OpsAlertModule } from 'src/ops-alert/ops-alert.module';
import { WalletAdjustment } from 'src/admin/wallets/schemas/wallet-adjustment.schema';
import { Conversion } from 'src/withdraw/schemas/conversion.schema';
import { DAILY_POINTS_PORT_PROVIDER } from './daily-points.mongo.adapter';
import { DailyPointsPort } from './daily-points.port';
import { PointModule } from './point.module';
import { Point } from './schemas/point.schema';
import { ReferralPayout } from './schemas/referral-payout.schema';
import { TasksService } from './tasksService';

describe('PointModule wiring', () => {
  const importedModules = (): unknown[] =>
    (Reflect.getMetadata(MODULE_METADATA.IMPORTS, PointModule) as
      unknown[] | undefined) ?? [];

  /**
   * `ScheduledFlowHealthService` is injected @Optional() into the point
   * TasksService, so a dropped import fails SILENTLY: the nightly job still
   * runs, nothing is recorded, and the daily operations note reports a flow
   * that has "never run" — an outage that is really a bookkeeping gap. This
   * assertion is the loud failure the injection style gives up.
   */
  it('imports OpsAlertModule so the nightly points job can record its outcome', () => {
    expect(importedModules()).toContain(OpsAlertModule);
  });

  /**
   * #2839 (#2872): PointService and QuestTaskCatalogService inject the Brand
   * model @Optional() to name quest shops after their linked Brand. A dropped
   * registration would silently show partner names again.
   */
  it('registers the Brand model for the customer quest reads', () => {
    const tokens = (
      importedModules() as Array<{ providers?: Array<{ provide?: unknown }> }>
    ).flatMap((entry) =>
      (entry?.providers ?? []).map((provider) => provider?.provide),
    );
    expect(tokens).toContain(getModelToken(Brand.name));
  });

  /**
   * 18B (#4812): the nightly clawback writes through the WalletAdjustment
   * model, injected @Optional() and last into TasksService. A dropped
   * registration or a dropped @InjectModel would only log "not wired".
   */
  it('registers the WalletAdjustment model for the referral bonus clawback', () => {
    const tokens = (
      importedModules() as Array<{ providers?: Array<{ provide?: unknown }> }>
    ).flatMap((entry) =>
      (entry?.providers ?? []).map((provider) => provider?.provide),
    );
    expect(tokens).toContain(getModelToken(WalletAdjustment.name));
  });

  /**
   * #6403: the daily points fence. TasksService takes the lease port
   * @Optional() and last, so a dropped provider or model would only leave the
   * port undefined: with DAILY_POINTS_FENCE_ENABLED=1 every run is then
   * refused. These fail first.
   */
  it('provides the lease port and registers its model for the daily points fence', () => {
    const providers =
      (Reflect.getMetadata(MODULE_METADATA.PROVIDERS, PointModule) as
        unknown[] | undefined) ?? [];
    const tokens = (
      importedModules() as Array<{ providers?: Array<{ provide?: unknown }> }>
    ).flatMap((entry) =>
      (entry?.providers ?? []).map((provider) => provider?.provide),
    );
    expect(providers).toContain(LEASE_PORT_PROVIDER);
    expect(tokens).toContain(getModelToken(QuestProvisionalScoreLease.name));
  });

  it('injects the lease port into TasksService as its last, optional argument', () => {
    const params = (Reflect.getMetadata(PARAMTYPES_METADATA, TasksService) ??
      []) as unknown[];
    const optional = (Reflect.getMetadata(
      OPTIONAL_DEPS_METADATA,
      TasksService,
    ) ?? []) as number[];
    expect([
      params[params.length - 1],
      optional.includes(params.length - 1),
    ]).toEqual([LeasePort, true]);
  });

  it('injects the WalletAdjustment model into TasksService', () => {
    const declared = (Reflect.getMetadata(
      SELF_DECLARED_DEPS_METADATA,
      TasksService,
    ) ?? []) as Array<{ param?: unknown }>;
    expect(declared.map((entry) => entry.param)).toContain(
      getModelToken(WalletAdjustment.name),
    );
  });

  /**
   * #6403 Part 2b-1: the points half of the daily points run reads and writes
   * through the daily points port. TasksService requires it, so a dropped
   * provider fails at boot; these fail first, in CI.
   */
  it('provides the daily points port on MongoDB beside TasksService', () => {
    const providers =
      (Reflect.getMetadata(MODULE_METADATA.PROVIDERS, PointModule) as
        unknown[] | undefined) ?? [];
    expect(providers).toContain(DAILY_POINTS_PORT_PROVIDER);
    expect(providers).toContain(TasksService);
  });

  it('injects the daily points port into TasksService as a required argument', () => {
    const params = (Reflect.getMetadata(PARAMTYPES_METADATA, TasksService) ??
      []) as unknown[];
    const optional = (Reflect.getMetadata(
      OPTIONAL_DEPS_METADATA,
      TasksService,
    ) ?? []) as number[];
    const at = params.indexOf(DailyPointsPort);
    expect([at >= 0, optional.includes(at)]).toEqual([true, false]);
  });

  it('injects into TasksService only the models its steps not yet behind the port use', () => {
    const declared = (Reflect.getMetadata(
      SELF_DECLARED_DEPS_METADATA,
      TasksService,
    ) ?? []) as Array<{ param?: unknown }>;
    expect(declared.map((entry) => entry.param).sort()).toEqual(
      [
        getModelToken(Conversion.name),
        getModelToken(Point.name),
        getModelToken(ReferralPayout.name),
        getModelToken(WalletAdjustment.name),
      ].sort(),
    );
  });
});
