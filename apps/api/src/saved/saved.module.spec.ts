import 'reflect-metadata';
import { Global, Module } from '@nestjs/common';
import { getConnectionToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';

import { LegalDocumentService } from 'src/legal-documents/legal-document.service';

import { SavedController } from './saved.controller';
import { SavedItemsDataModule } from './saved-items-data.module';
import { SavedItemsMemberDataService } from './saved-items-member-data.service';
import { SavedItemsService } from './saved-items.service';
import { SavedModule } from './saved.module';

/** A model stand-in: the graph must build without a live Mongo. */
function fakeConnection() {
  const models: Record<string, unknown> = {};
  return {
    models,
    model(name: string) {
      models[name] ??= { modelName: name };
      return models[name];
    },
  };
}

/**
 * The route inventory boots AppModule with `preview: true`, which never builds
 * a provider, so a missing provider in this module would only show at deploy.
 * This builds the real modules over stand-ins for exactly what the real boot
 * supplies globally: the Mongo connection and LegalDocumentService (the
 * TermsAcceptanceGuard dependency, from the global LegalDocumentModule).
 */
describe('SavedModule wiring', () => {
  @Global()
  @Module({
    providers: [
      { provide: getConnectionToken(), useValue: fakeConnection() },
      { provide: LegalDocumentService, useValue: {} },
    ],
    exports: [getConnectionToken(), LegalDocumentService],
  })
  class GlobalBootStandIns {}

  it('SavedModule > given the global boot providers > then builds the controller, its guards and the service', async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [GlobalBootStandIns, SavedModule],
    }).compile();

    expect(moduleRef.get(SavedController)).toBeInstanceOf(SavedController);
    expect(moduleRef.get(SavedItemsService)).toBeInstanceOf(SavedItemsService);
    await moduleRef.close();
  });

  it('SavedItemsDataModule > given only the connection > then builds and exports the member-data service the PDPA duties inject', async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [GlobalBootStandIns, SavedItemsDataModule],
    }).compile();

    expect(moduleRef.get(SavedItemsMemberDataService)).toBeInstanceOf(
      SavedItemsMemberDataService,
    );
    await moduleRef.close();
  });
});
