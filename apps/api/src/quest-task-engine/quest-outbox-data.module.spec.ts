jest.mock('src/auth/firebase-admin.provider', () => ({
  getAdminAuth: jest.fn(),
}));

import { MODULE_METADATA } from '@nestjs/common/constants';

import { PartnerModule } from 'src/partner/partner.module';
import { UserModule } from 'src/user/user.module';

import { QuestOutboxDataModule } from './quest-outbox-data.module';
import { QUEST_OUTBOX_PORT_PROVIDER } from './quest-outbox.mongo.adapter';
import { QuestOutboxPort } from './quest-outbox.port';
import { QuestTaskEngineModule } from './quest-task-engine.module';

/**
 * #6403 Part 1 — PartnerIngestService and PartnerIdentityReattributionService
 * inject QuestOutboxPort @Optional(), so a missing import in PartnerModule
 * would fail silently rather than at Nest DI boot. Pin that all three caller
 * modules import QuestOutboxDataModule, and that the data module provides
 * QUEST_OUTBOX_PORT_PROVIDER and exports QuestOutboxPort.
 */
describe('QuestOutboxDataModule wiring (#6403)', () => {
  const imports = (mod: unknown): unknown[] =>
    (Reflect.getMetadata(MODULE_METADATA.IMPORTS, mod as object) as
      unknown[] | undefined) ?? [];

  it.each([
    ['PartnerModule', PartnerModule],
    ['UserModule', UserModule],
    ['QuestTaskEngineModule', QuestTaskEngineModule],
  ])('%s imports QuestOutboxDataModule', (_name, mod) => {
    expect(imports(mod)).toContain(QuestOutboxDataModule);
  });

  it('provides QUEST_OUTBOX_PORT_PROVIDER and exports QuestOutboxPort', () => {
    const providers =
      (Reflect.getMetadata(MODULE_METADATA.PROVIDERS, QuestOutboxDataModule) as
        unknown[] | undefined) ?? [];
    const exportsList =
      (Reflect.getMetadata(MODULE_METADATA.EXPORTS, QuestOutboxDataModule) as
        unknown[] | undefined) ?? [];

    expect(providers).toContain(QUEST_OUTBOX_PORT_PROVIDER);
    expect(exportsList).toContain(QuestOutboxPort);
  });
});
