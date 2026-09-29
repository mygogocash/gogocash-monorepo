import { MODULE_METADATA } from '@nestjs/common/constants';
import { getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import { AdminModule } from 'src/admin/admin.module';
import { AnalyticsService } from 'src/analytics/analytics.service';
import { CountriesService } from 'src/countries/countries.service';
import { NotificationService } from 'src/notification/notification.service';
import { OpsAlertService } from 'src/ops-alert/ops-alert.service';
import { TasksModule } from 'src/tasks/tasks.module';
import { User } from 'src/user/schemas/user.schema';
import { WithdrawMethod } from './schemas/withdrawMethod.schema';
import { WithdrawController } from './withdraw.controller';
import { WithdrawMethodService } from './withdraw-method.service';
import { WithdrawModule } from './withdraw.module';
import { WithdrawService } from './withdraw.service';
import { WithdrawTelemetryService } from './withdraw-telemetry.service';

const providersOf = (mod: unknown): unknown[] =>
  (Reflect.getMetadata(MODULE_METADATA.PROVIDERS, mod) as unknown[]) ?? [];

const paramTypesOf = (cls: unknown): unknown[] =>
  (Reflect.getMetadata('design:paramtypes', cls as object) as unknown[]) ?? [];

/**
 * DI wiring for the services split out of WithdrawService (review item F16).
 * A provider missing from a module that needs it is an
 * UnknownDependenciesException at boot, i.e. a failed Railway health check,
 * so the wiring is pinned here rather than discovered on deploy.
 */
describe('WithdrawModule provider wiring (F16 split)', () => {
  it('registers WithdrawTelemetryService and WithdrawMethodService', () => {
    const providers = providersOf(WithdrawModule);
    expect(providers).toEqual(
      expect.arrayContaining([
        WithdrawService,
        WithdrawTelemetryService,
        WithdrawMethodService,
      ]),
    );
  });

  it('injects the telemetry seam into WithdrawService and the method service into the controller', () => {
    expect(paramTypesOf(WithdrawService)).toContain(WithdrawTelemetryService);
    expect(paramTypesOf(WithdrawController)).toContain(WithdrawMethodService);
  });

  it('keeps the extracted services free of any WithdrawService dependency (no DI cycle)', () => {
    expect(paramTypesOf(WithdrawTelemetryService)).not.toContain(
      WithdrawService,
    );
    expect(paramTypesOf(WithdrawMethodService)).not.toContain(WithdrawService);
  });

  it('every module re-providing WithdrawService also provides WithdrawTelemetryService', () => {
    const candidates: ReadonlyArray<readonly [string, unknown]> = [
      ['AdminModule', AdminModule],
      ['WithdrawModule', WithdrawModule],
      ['TasksModule', TasksModule],
    ];
    const providing = candidates.filter(([, mod]) =>
      providersOf(mod).includes(WithdrawService),
    );
    // Guard the guard: a refactor that stops providing WithdrawService anywhere
    // must not let the assertion below pass vacuously.
    expect(providing.length).toBeGreaterThan(0);

    const offenders = providing
      .filter(([, mod]) => !providersOf(mod).includes(WithdrawTelemetryService))
      .map(([name]) => name);
    expect(offenders).toEqual([]);
  });

  it('resolves both extracted services through Nest DI with their real dependency tokens', async () => {
    const moduleRef = await Test.createTestingModule({
      providers: [
        WithdrawTelemetryService,
        WithdrawMethodService,
        { provide: NotificationService, useValue: { dispatch: jest.fn() } },
        { provide: OpsAlertService, useValue: { dispatch: jest.fn() } },
        { provide: AnalyticsService, useValue: { capture: jest.fn() } },
        { provide: CountriesService, useValue: { list: jest.fn() } },
        { provide: getModelToken(User.name), useValue: {} },
        { provide: getModelToken(WithdrawMethod.name), useValue: {} },
      ],
    }).compile();

    expect(moduleRef.get(WithdrawTelemetryService)).toBeInstanceOf(
      WithdrawTelemetryService,
    );
    expect(moduleRef.get(WithdrawMethodService)).toBeInstanceOf(
      WithdrawMethodService,
    );
  });
});
