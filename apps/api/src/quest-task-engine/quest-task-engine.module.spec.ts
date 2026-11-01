jest.mock('src/auth/firebase-admin.provider', () => ({
  getAdminAuth: jest.fn(),
}));

import { MODULE_METADATA } from '@nestjs/common/constants';
import { JwtModule } from '@nestjs/jwt';
import { getModelToken } from '@nestjs/mongoose';
import { FirebaseAuthGuard } from 'src/auth/firebase-auth.guard';
import { OpsAlertModule } from 'src/ops-alert/ops-alert.module';
import { Conversion } from 'src/withdraw/schemas/conversion.schema';
import { FeeRate } from 'src/withdraw/schemas/feeRate.schema';

import { QuestTaskEngineModule } from './quest-task-engine.module';

describe('QuestTaskEngineModule auth wiring', () => {
  it('owns the Firebase guard and imports the customer JWT module', () => {
    const providers = Reflect.getMetadata(
      MODULE_METADATA.PROVIDERS,
      QuestTaskEngineModule,
    ) as unknown[];
    const imports = Reflect.getMetadata(
      MODULE_METADATA.IMPORTS,
      QuestTaskEngineModule,
    ) as Array<{ module?: unknown }>;

    expect(providers).toContain(FirebaseAuthGuard);
    expect(imports.some((entry) => entry?.module === JwtModule)).toBe(true);
  });

  /**
   * #3093 — QuestConversionLifecycleService injects OpsAlertService
   * @Optional() to alert when the merchant-order fence holds back an
   * approval. Optional means a missing import fails SILENTLY: the approval is
   * parked and nobody hears about it, which is the bug this alert closes.
   */
  it('imports the ops alert module for the merchant-order conflict alert', () => {
    const imports = Reflect.getMetadata(
      MODULE_METADATA.IMPORTS,
      QuestTaskEngineModule,
    ) as unknown[];

    expect(imports).toContain(OpsAlertModule);
  });

  /**
   * #3106 — QuestReconciliationService locks the cashback of an order a
   * verified resolution approves. It reads the order through the Conversion
   * model and an Off Max cap's live global limit through the FeeRate model,
   * so both must be registered here.
   */
  it('registers the Conversion and FeeRate models for the cashback lock after a verified resolution', () => {
    const imports = Reflect.getMetadata(
      MODULE_METADATA.IMPORTS,
      QuestTaskEngineModule,
    ) as Array<{ providers?: Array<{ provide?: unknown }> }>;
    const tokens = imports.flatMap((entry) =>
      (entry?.providers ?? []).map((provider) => provider?.provide),
    );

    expect(tokens).toEqual(
      expect.arrayContaining([
        getModelToken(Conversion.name),
        getModelToken(FeeRate.name),
      ]),
    );
  });
});
