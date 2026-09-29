import {
  MODULE_METADATA,
  PARAMTYPES_METADATA,
  SELF_DECLARED_DEPS_METADATA,
} from '@nestjs/common/constants';
import { getModelToken } from '@nestjs/mongoose';

import { Brand } from 'src/brand/schemas/brand.schema';
import { OpsAlertModule } from 'src/ops-alert/ops-alert.module';
import { PointModule } from './point.module';
import { PointController } from './point.controller';
import { QuestAdminService } from './quest-admin.service';
import { QuestAutoCloseCron } from './quest-auto-close.cron';
import { QuestLeaderboardService } from './quest-leaderboard.service';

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
   * #2839 — PointService and QuestTaskCatalogService inject the Brand model
   * @Optional() to name quest shops after their linked Brand. A dropped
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
   * Review F19 split quest admin CRUD and the quest leaderboards out of
   * PointService. Each new provider must be registered, every model it
   * injects must be registered by this module, and every class-typed
   * dependency must be a provider here or come from an imported module —
   * otherwise Nest fails bootstrap (a failed deploy health check), which no
   * unit spec that news the services up by hand would notice.
   */
  describe('quest admin / leaderboard split (F19)', () => {
    const metadata = (key: string) =>
      (Reflect.getMetadata(key, PointModule) as unknown[] | undefined) ?? [];

    const featureModelTokens = (): unknown[] =>
      (
        importedModules() as Array<{ providers?: Array<{ provide?: unknown }> }>
      ).flatMap((entry) =>
        (entry?.providers ?? []).map((provider) => provider?.provide),
      );

    const injectedTokens = (target: unknown): unknown[] =>
      (
        (Reflect.getMetadata(SELF_DECLARED_DEPS_METADATA, target) as
          Array<{ param: unknown }> | undefined) ?? []
      ).map((dep) => dep.param);

    it('registers QuestAdminService and QuestLeaderboardService', () => {
      expect(metadata(MODULE_METADATA.PROVIDERS)).toEqual(
        expect.arrayContaining([QuestAdminService, QuestLeaderboardService]),
      );
    });

    it('exports QuestLeaderboardService for the withdraw quest-winner payout', () => {
      expect(metadata(MODULE_METADATA.EXPORTS)).toContain(
        QuestLeaderboardService,
      );
    });

    it.each([QuestAdminService, QuestLeaderboardService])(
      'registers every model %p injects',
      (service) => {
        const models = injectedTokens(service).filter(
          (token): token is string =>
            typeof token === 'string' && token.endsWith('Model'),
        );
        expect(models.length).toBeGreaterThan(0);
        for (const token of models) {
          expect(featureModelTokens()).toContain(token);
        }
      },
    );

    it('provides every class dependency of QuestAdminService in this module', () => {
      const declared = new Set(
        (
          (Reflect.getMetadata(
            SELF_DECLARED_DEPS_METADATA,
            QuestAdminService,
          ) as Array<{ index: number }> | undefined) ?? []
        ).map((dep) => dep.index),
      );
      const classDeps = (
        (Reflect.getMetadata(PARAMTYPES_METADATA, QuestAdminService) as
          unknown[] | undefined) ?? []
      ).filter(
        (type, index) =>
          !declared.has(index) &&
          typeof type === 'function' &&
          type !== Object &&
          type.name !== 'QuestProvisionalScoreReadService',
      );
      expect(classDeps.length).toBeGreaterThan(0);
      for (const dependency of classDeps) {
        const local = metadata(MODULE_METADATA.PROVIDERS).includes(dependency);
        const fromImport = importedModules().some((imported) =>
          (
            (Reflect.getMetadata(
              MODULE_METADATA.EXPORTS,
              imported as object,
            ) as unknown[] | undefined) ?? []
          ).includes(dependency),
        );
        expect({ dependency, resolvable: local || fromImport }).toEqual({
          dependency,
          resolvable: true,
        });
      }
    });

    it('injects the split services where their callers live', () => {
      const paramTypes = (target: unknown) =>
        (Reflect.getMetadata(PARAMTYPES_METADATA, target) as unknown[]) ?? [];
      expect(paramTypes(PointController)).toEqual(
        expect.arrayContaining([QuestAdminService, QuestLeaderboardService]),
      );
      expect(paramTypes(QuestAutoCloseCron)).toContain(QuestAdminService);
    });
  });
});
