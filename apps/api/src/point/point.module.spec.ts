import { MODULE_METADATA } from '@nestjs/common/constants';

import { OpsAlertModule } from 'src/ops-alert/ops-alert.module';
import { PointModule } from './point.module';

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
});
