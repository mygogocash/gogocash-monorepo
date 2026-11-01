import { MODULE_METADATA } from '@nestjs/common/constants';

import { TasksService } from 'src/withdraw/tasksService';
import { WithdrawModule } from 'src/withdraw/withdraw.module';
import { InvolveModule } from 'src/involve/involve.module';
import { ImpactController } from './impact.controller';
import { ImpactModule } from './impact.module';
import { ImpactService } from './impact.service';

const importsOf = (mod: unknown): unknown[] =>
  (Reflect.getMetadata(MODULE_METADATA.IMPORTS, mod) as unknown[]) ?? [];

const providersOf = (mod: unknown): unknown[] =>
  (Reflect.getMetadata(MODULE_METADATA.PROVIDERS, mod) as unknown[]) ?? [];

const exportsOf = (mod: unknown): unknown[] =>
  (Reflect.getMetadata(MODULE_METADATA.EXPORTS, mod) as unknown[]) ?? [];

const controllersOf = (mod: unknown): unknown[] =>
  (Reflect.getMetadata(MODULE_METADATA.CONTROLLERS, mod) as unknown[]) ?? [];

describe('ImpactModule wiring (#3111)', () => {
  it('the module that runs the nightly re-read imports ImpactModule', () => {
    // Guard the guard: TasksService is the provider the re-read runs from.
    expect(providersOf(WithdrawModule)).toContain(TasksService);
    expect(importsOf(WithdrawModule)).toContain(ImpactModule);
  });

  it('ImpactModule provides and exports ImpactService', () => {
    expect(providersOf(ImpactModule)).toContain(ImpactService);
    expect(exportsOf(ImpactModule)).toContain(ImpactService);
  });

  it('declares the notice route and imports InvolveModule for the ingest (#3111 slice 2)', () => {
    expect(controllersOf(ImpactModule)).toContain(ImpactController);
    expect(importsOf(ImpactModule)).toContain(InvolveModule);
  });
});
