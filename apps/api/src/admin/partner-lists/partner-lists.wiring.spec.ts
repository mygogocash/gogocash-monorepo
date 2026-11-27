import 'reflect-metadata';
import { readFileSync } from 'node:fs';
import path from 'node:path';

import {
  MODULE_METADATA,
  OPTIONAL_DEPS_METADATA,
  PARAMTYPES_METADATA,
  SELF_DECLARED_DEPS_METADATA,
} from '@nestjs/common/constants';
import { getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';

import { PartnerFeedBaseline } from 'src/affiliate/schemas/partner-feed-baseline.schema';
import { DataAccessModule } from 'src/data-access/data-access.module';
import { TRANSACTION_PORT_PROVIDER } from 'src/data-access/transaction.mongo.adapter';
import { TransactionPort } from 'src/data-access/transaction.port';

import { AdminActivityService } from '../activity/admin-activity.service';
import {
  MongoPartnerListsAdapter,
  PARTNER_LISTS_PORT_PROVIDER,
} from './partner-lists.mongo.adapter';
import { PartnerListsModule } from './partner-lists.module';
import { PartnerListsPort } from './partner-lists.port';
import { PartnerListsService } from './partner-lists.service';

/**
 * #6402 Part 31: the partner-lists port is wired as production wires it.
 * `PartnerListsModule` lists the port's provider and the transaction port's,
 * and imports the data access module the transaction port reads its pool
 * from; `PartnerListsService` takes the port, the activity service (still
 * parameter 1) and the transaction port, none optional, and injects no model
 * and no connection; the adapter gets the baseline model by its own token,
 * and nothing else.
 */
const declaredOf = (target: object) =>
  (
    (Reflect.getMetadata(SELF_DECLARED_DEPS_METADATA, target) ?? []) as Array<{
      index: number;
      param: unknown;
    }>
  )
    .slice()
    .sort((a, b) => a.index - b.index);

describe("the partner-lists port's wiring (#6402 Part 31)", () => {
  it('lists the service, the port provider and the transaction port in PartnerListsModule, and imports the data access module', () => {
    const providers = Reflect.getMetadata(
      MODULE_METADATA.PROVIDERS,
      PartnerListsModule,
    ) as unknown[];
    expect(providers).toContain(PartnerListsService);
    expect(providers).toContain(PARTNER_LISTS_PORT_PROVIDER);
    expect(providers).toContain(TRANSACTION_PORT_PROVIDER);
    expect(
      Reflect.getMetadata(MODULE_METADATA.IMPORTS, PartnerListsModule),
    ).toContain(DataAccessModule);
  });

  it('gives PartnerListsService the port, the activity service and the transaction port, none optional, and no model or connection', () => {
    expect(
      Reflect.getMetadata(PARAMTYPES_METADATA, PartnerListsService),
    ).toEqual([PartnerListsPort, AdminActivityService, TransactionPort]);
    expect(declaredOf(PartnerListsService)).toEqual([]);
    expect(
      Reflect.getMetadata(OPTIONAL_DEPS_METADATA, PartnerListsService),
    ).toBeUndefined();
  });

  it("injects the adapter's one model by its own token, not as optional", () => {
    expect(declaredOf(MongoPartnerListsAdapter).map((d) => d.param)).toEqual([
      getModelToken(PartnerFeedBaseline.name),
    ]);
    expect(
      Reflect.getMetadata(OPTIONAL_DEPS_METADATA, MongoPartnerListsAdapter),
    ).toBeUndefined();
  });

  it('provides the port by its MongoDB adapter, on the baseline model', async () => {
    const model = { find: jest.fn() };
    const moduleRef = await Test.createTestingModule({
      providers: [
        PARTNER_LISTS_PORT_PROVIDER,
        { provide: getModelToken(PartnerFeedBaseline.name), useValue: model },
      ],
    }).compile();
    const port = moduleRef.get(PartnerListsPort);
    expect(port).toBeInstanceOf(MongoPartnerListsAdapter);
    model.find.mockReturnValue({
      lean: () => ({ exec: async () => [{ _id: 'involve' }] }),
    });
    expect(await port.listBaselines(['involve'])).toEqual([{ _id: 'involve' }]);
    expect(model.find).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['the port', PartnerListsPort, /PartnerListsPort/],
    ['the transaction port', TransactionPort, /TransactionPort/],
  ])(
    'refuses to build PartnerListsService in a module without %s, naming it',
    async (_name, missing, named) => {
      await expect(
        Test.createTestingModule({ providers: [PartnerListsService] })
          .useMocker((token) => (token === missing ? undefined : {}))
          .compile(),
      ).rejects.toThrow(named);
    },
  );

  /**
   * The folder is on the data-access layer's lint list, so a model injected
   * outside the adapter again fails `lint:ci`, and the activity row's session
   * is its one named exception. Read as the stage-1 audit reads the list
   * (`audit/stage-1-modules.ts`).
   */
  it("lists admin/partner-lists on the data-access layer's lint list, with one named exception", () => {
    const lint = readFileSync(
      path.join(__dirname, '../../../../../scripts/lint-model-injection.mjs'),
      'utf8',
    );
    const list =
      /MODULES_BEHIND_THE_LAYER\s*=\s*Object\.freeze\(\[([^\]]*)\]/.exec(
        lint,
      )?.[1] ?? '';
    const entries = [
      ...list.replace(/\/\/.*$/gm, '').matchAll(/'([^']+)'/g),
    ].map((match) => match[1]);
    expect(entries).toContain('admin/partner-lists');
    const exceptions = [
      ...lint.matchAll(
        /file: 'admin\/partner-lists\/[^']+',\s*call: '([^']+)'/g,
      ),
    ].map((match) => match[1]);
    expect(exceptions).toEqual(['mongoSessionOf(tx)']);
  });
});
