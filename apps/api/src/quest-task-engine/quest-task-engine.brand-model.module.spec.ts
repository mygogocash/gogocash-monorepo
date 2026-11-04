jest.mock('src/auth/firebase-admin.provider', () => ({
  getAdminAuth: jest.fn(),
}));

import { MODULE_METADATA } from '@nestjs/common/constants';
import { getModelToken } from '@nestjs/mongoose';
import { Brand } from 'src/brand/schemas/brand.schema';

import { QuestTaskEngineModule } from './quest-task-engine.module';

/*
 * #2839 (#2872): QuestTaskProgressService injects the Brand model @Optional()
 * to name a task's shop after its linked Brand on the customer progress read.
 * Optional means a missing registration fails SILENTLY (the partner name shows
 * again), so the registration is asserted.
 */
describe('QuestTaskEngineModule brand model wiring (#2839)', () => {
  it('registers the Brand model for the customer progress read', () => {
    const imports = Reflect.getMetadata(
      MODULE_METADATA.IMPORTS,
      QuestTaskEngineModule,
    ) as Array<{ providers?: Array<{ provide?: unknown }> }>;

    const tokens = imports.flatMap((entry) =>
      (entry?.providers ?? []).map((provider) => provider?.provide),
    );

    expect(tokens).toContain(getModelToken(Brand.name));
  });
});
