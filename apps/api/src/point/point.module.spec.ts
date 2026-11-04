import {
  MODULE_METADATA,
  SELF_DECLARED_DEPS_METADATA,
} from '@nestjs/common/constants';
import { getModelToken } from '@nestjs/mongoose';

import { Brand } from 'src/brand/schemas/brand.schema';
import { OpsAlertModule } from 'src/ops-alert/ops-alert.module';
import { WalletAdjustment } from 'src/admin/wallets/schemas/wallet-adjustment.schema';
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

  it('injects the WalletAdjustment model into TasksService', () => {
    const declared = (Reflect.getMetadata(
      SELF_DECLARED_DEPS_METADATA,
      TasksService,
    ) ?? []) as Array<{ param?: unknown }>;
    expect(declared.map((entry) => entry.param)).toContain(
      getModelToken(WalletAdjustment.name),
    );
  });
});
