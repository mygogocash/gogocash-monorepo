import { readFileSync } from 'node:fs';
import path from 'node:path';

import { MODULE_METADATA } from '@nestjs/common/constants';
import { Test } from '@nestjs/testing';
import { getModelToken } from '@nestjs/mongoose';

import { Offer } from 'src/offer/schemas/offer.schema';

import { GototrackModule } from './gototrack.module';
import {
  GOTOTRACK_PORT_PROVIDER,
  MongoGototrackAdapter,
} from './gototrack.mongo.adapter';
import { GototrackPort } from './gototrack.port';
import { GototrackService } from './gototrack.service';
import { GototrackActivationEvent } from './schemas/gototrack-activation-event.schema';
import { GototrackDetectionEvent } from './schemas/gototrack-detection-event.schema';
import { GototrackMerchant } from './schemas/gototrack-merchant.schema';
import { GototrackScreenshotJob } from './schemas/gototrack-screenshot-job.schema';
import { GototrackUserSettings } from './schemas/gototrack-user-settings.schema';

describe('GototrackModule wiring (#6398 Part 6)', () => {
  const imports = (): unknown[] =>
    (Reflect.getMetadata(MODULE_METADATA.IMPORTS, GototrackModule) as
      unknown[] | undefined) ?? [];

  it('provides the gototrack port and exports the service', () => {
    const providers =
      (Reflect.getMetadata(MODULE_METADATA.PROVIDERS, GototrackModule) as
        { provide?: unknown }[] | undefined) ?? [];
    expect(providers).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ provide: GototrackPort }),
      ]),
    );
    expect(
      Reflect.getMetadata(MODULE_METADATA.EXPORTS, GototrackModule),
    ).toEqual(expect.arrayContaining([GototrackService]));
  });

  it("lists GototrackModule on the data-access layer's lint registry", () => {
    const lint = readFileSync(
      path.join(__dirname, '../../../../scripts/lint-model-injection.mjs'),
      'utf8',
    );
    const list =
      /MODULES_BEHIND_THE_LAYER\s*=\s*Object\.freeze\(\[([^\]]*)\]/.exec(
        lint,
      )?.[1] ?? '';
    const entries = [
      ...list.replace(/\/\/.*$/gm, '').matchAll(/'([^']+)'/g),
    ].map((match) => match[1]);
    expect(entries).toContain('gototrack');
  });

  function throwingModel(label: string) {
    const fail = (method: string) => () => {
      throw new Error(`unexpected ${method} on ${label}`);
    };
    return {
      find: fail('find'),
      findOne: fail('findOne'),
      create: fail('create'),
      findOneAndUpdate: fail('findOneAndUpdate'),
      findByIdAndUpdate: fail('findByIdAndUpdate'),
      deleteOne: fail('deleteOne'),
    };
  }

  function merchantsModel() {
    return {
      find: jest.fn(() => ({
        lean: jest.fn().mockResolvedValue([]),
      })),
    };
  }

  function offersModel() {
    return {
      find: jest.fn(() => ({
        select: jest.fn(() => ({
          lean: jest.fn().mockResolvedValue([]),
        })),
      })),
    };
  }

  it('D04 — each @InjectModel token is distinct so a crossed wire fails', async () => {
    const merchants = merchantsModel();
    const offers = offersModel();
    const detection = throwingModel(GototrackDetectionEvent.name);
    const activation = throwingModel(GototrackActivationEvent.name);
    const screenshot = throwingModel(GototrackScreenshotJob.name);
    const userSettings = throwingModel(GototrackUserSettings.name);
    const swappedOffers = throwingModel(Offer.name);

    const moduleRef = await Test.createTestingModule({
      providers: [
        GOTOTRACK_PORT_PROVIDER,
        {
          provide: getModelToken(GototrackMerchant.name),
          useValue: merchants,
        },
        {
          provide: getModelToken(GototrackDetectionEvent.name),
          useValue: detection,
        },
        {
          provide: getModelToken(GototrackActivationEvent.name),
          useValue: activation,
        },
        {
          provide: getModelToken(GototrackScreenshotJob.name),
          useValue: screenshot,
        },
        {
          provide: getModelToken(GototrackUserSettings.name),
          useValue: userSettings,
        },
        { provide: getModelToken(Offer.name), useValue: offers },
      ],
    }).compile();
    const port = moduleRef.get(GototrackPort);
    expect(port).toBeInstanceOf(MongoGototrackAdapter);
    await port.listEnabledMerchants();
    expect(merchants.find).toHaveBeenCalled();
    await port.readLiveCatalogOffers({});
    expect(offers.find).toHaveBeenCalled();

    const crossed = await Test.createTestingModule({
      providers: [
        GOTOTRACK_PORT_PROVIDER,
        {
          provide: getModelToken(GototrackMerchant.name),
          useValue: merchants,
        },
        {
          provide: getModelToken(GototrackDetectionEvent.name),
          useValue: detection,
        },
        {
          provide: getModelToken(GototrackActivationEvent.name),
          useValue: activation,
        },
        {
          provide: getModelToken(GototrackScreenshotJob.name),
          useValue: screenshot,
        },
        {
          provide: getModelToken(GototrackUserSettings.name),
          useValue: userSettings,
        },
        { provide: getModelToken(Offer.name), useValue: swappedOffers },
      ],
    }).compile();
    const wrongPort = crossed.get(GototrackPort);
    expect(() => {
      wrongPort.readLiveCatalogOffers({});
    }).toThrow(/unexpected find on Offer/);
  });

  it('registers every model the port adapter injects, not the service', () => {
    const tokens = imports()
      .flatMap(
        (imported) =>
          (imported as { providers?: { provide?: unknown }[] })?.providers ??
          [],
      )
      .map((provider) => provider?.provide);
    for (const model of [
      Offer.name,
      GototrackMerchant.name,
      GototrackDetectionEvent.name,
      GototrackActivationEvent.name,
      GototrackScreenshotJob.name,
      GototrackUserSettings.name,
    ]) {
      expect(tokens).toContain(getModelToken(model));
    }
  });
});
