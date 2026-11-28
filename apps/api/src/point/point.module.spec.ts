import { readFileSync } from 'node:fs';
import path from 'node:path';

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
import {
  DAILY_POINTS_PORT_PROVIDER,
  MongoDailyPointsAdapter,
} from './daily-points.mongo.adapter';
import { DailyPointsPort } from './daily-points.port';
import { AdminPointGrantController } from './admin-point-grant.controller';
import { AdminPointGrantScheduleCron } from './admin-point-grant-schedule.cron';
import { PointModule } from './point.module';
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
   * model, injected @Optional() into the daily points adapter (#6403 Part
   * 2b-2; into TasksService before). A dropped registration or a dropped
   * @InjectModel would only log "not wired".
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
   * #4970 S2: the point-grant routes and the cron are registered here, off
   * (503 and no writes) until ADMIN_POINT_GRANT_SCHEDULE_ENABLED is `1`. A
   * dropped entry would leave the routes at the router's 404 and the cron
   * unscheduled, with no red anywhere else.
   */
  it('registers the point-grant controller and the schedule cron (#4970 S2)', () => {
    const controllers =
      (Reflect.getMetadata(MODULE_METADATA.CONTROLLERS, PointModule) as
        unknown[] | undefined) ?? [];
    const providers =
      (Reflect.getMetadata(MODULE_METADATA.PROVIDERS, PointModule) as
        unknown[] | undefined) ?? [];
    expect(controllers).toContain(AdminPointGrantController);
    expect(providers).toContain(AdminPointGrantScheduleCron);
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

  // #6403 Part 2b-2: the clawback's model moved with the clawback, from
  // TasksService into the daily points adapter, still optional.
  it('injects the WalletAdjustment model into the daily points adapter, as an optional argument', () => {
    const declared = (Reflect.getMetadata(
      SELF_DECLARED_DEPS_METADATA,
      MongoDailyPointsAdapter,
    ) ?? []) as Array<{ index: number; param?: unknown }>;
    const optional = (Reflect.getMetadata(
      OPTIONAL_DEPS_METADATA,
      MongoDailyPointsAdapter,
    ) ?? []) as number[];
    const wallet = declared.find(
      (entry) => entry.param === getModelToken(WalletAdjustment.name),
    );
    expect(wallet).toBeDefined();
    expect(optional).toContain(wallet!.index);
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

  /**
   * #6403 Part 2b-2: the file is on the data-access layer's lint list alone,
   * so a model injected into TasksService again fails `lint:ci`. Read as the
   * stage-1 audit reads the list (`audit/stage-1-modules.ts`).
   */
  it("lists TasksService's file alone on the data-access layer's lint list", () => {
    const lint = readFileSync(
      path.join(__dirname, '../../../../scripts/lint-model-injection.mjs'),
      'utf8',
    );
    const list =
      /MODULES_BEHIND_THE_LAYER\s*=\s*Object\.freeze\(\[([^\]]*)\]/.exec(
        lint,
      )?.[1] ?? '';
    const entries = [
      ...list.replace(/\/\/.*$/gm, '').matchAll(/'([^']+)'/g),
    ].map((match) => match[1]);
    expect(entries).toContain('point/tasksService.ts');
    expect(entries).not.toContain('point');
  });

  // #6403 Part 2b-2: the cash half moved too, so no step is left on a model.
  it('injects no model into TasksService: every step reads and writes through the port', () => {
    const declared = (Reflect.getMetadata(
      SELF_DECLARED_DEPS_METADATA,
      TasksService,
    ) ?? []) as Array<{ param?: unknown }>;
    expect(declared.map((entry) => entry.param)).toEqual([]);
  });
});
