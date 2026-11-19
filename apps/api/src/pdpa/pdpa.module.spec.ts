import { MODULE_METADATA } from '@nestjs/common/constants';
import { getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';

import { PDPA_CONSENT_PORT_PROVIDER } from './pdpa-consent.mongo.adapter';
import { PDPA_EXPORT_PORT_PROVIDER } from './pdpa-export.mongo.adapter';
import {
  MongoPdpaGatherAdapter,
  PDPA_GATHER_PORT_PROVIDER,
} from './pdpa-gather.mongo.adapter';
import { PdpaGatherPort } from './pdpa-gather.port';
import { PdpaGatherService } from './pdpa-gather.service';
import { PdpaModule } from './pdpa.module';

const MEMBER = '665f0c0ffee0000000006399';

/**
 * #6399 Part 3. Nest builds PdpaConsentService and PdpaExportService only
 * when the module provides their ports. Dropping a provider fails this test.
 */
describe('PdpaModule ports (#6399 Part 3)', () => {
  it('provides the consent port and the export port', () => {
    const providers =
      (Reflect.getMetadata(MODULE_METADATA.PROVIDERS, PdpaModule) as
        unknown[] | undefined) ?? [];
    expect(providers).toContain(PDPA_CONSENT_PORT_PROVIDER);
    expect(providers).toContain(PDPA_EXPORT_PORT_PROVIDER);
  });

  it('provides the gather port (#6399 Part 4)', () => {
    const providers =
      (Reflect.getMetadata(MODULE_METADATA.PROVIDERS, PdpaModule) as
        unknown[] | undefined) ?? [];
    expect(providers).toContain(PDPA_GATHER_PORT_PROVIDER);
    expect(providers).toContain(PdpaGatherService);
  });
});

/**
 * #6399 Part 4. Nest builds the gather service on `MongoPdpaGatherAdapter`,
 * and each port method reads its own model: every model token gets a stub
 * that answers with its own name, so two crossed `@InjectModel` tokens, or a
 * `find` and a `findOne` swapped, fail by name.
 */
describe('PdpaGatherPort wiring (#6399 Part 4)', () => {
  const READS: ReadonlyArray<
    [string, (port: PdpaGatherPort) => Promise<unknown>, 'many' | 'one']
  > = [
    ['User', (p) => p.findMember(MEMBER), 'one'],
    ['UserMyCashback', (p) => p.listMyCashbacks([MEMBER]), 'many'],
    ['WithdrawMethod', (p) => p.listWithdrawMethods(MEMBER), 'many'],
    ['Withdraw', (p) => p.listWithdrawals(MEMBER), 'many'],
    ['FavoriteOffer', (p) => p.listFavoriteOffers(MEMBER), 'many'],
    ['MissionOrder', (p) => p.listMissingOrderClaims(MEMBER), 'many'],
    ['Point', (p) => p.listPoints(MEMBER), 'many'],
    ['SocialReward', (p) => p.listSocialRewards(MEMBER), 'many'],
    ['Deeplink', (p) => p.listDeeplinks(MEMBER), 'many'],
    [
      'AffiliateMintReservation',
      (p) => p.listAffiliateMintReservations(MEMBER),
      'many',
    ],
    [
      'GototrackActivationEvent',
      (p) => p.listManualOfferActivations(MEMBER),
      'many',
    ],
    ['GototrackUserSettings', (p) => p.findGototrackSettings(MEMBER), 'one'],
    ['TermsAcceptance', (p) => p.listTermsAcceptances(MEMBER), 'many'],
    ['TermsDecision', (p) => p.listTermsDecisions(MEMBER), 'many'],
    ['Membership', (p) => p.findGoGoPassMembership(MEMBER), 'one'],
    [
      'GoGoPassEnrollmentPermit',
      (p) => p.findGoGoPassEnrollmentPermit(MEMBER),
      'one',
    ],
    ['SpendWallet', (p) => p.listSpendWallets(MEMBER), 'many'],
    ['SpendCategory', (p) => p.listSpendCategories(MEMBER), 'many'],
    ['SpendTx', (p) => p.listSpendTransactions(MEMBER), 'many'],
    ['CommerceOrder', (p) => p.listCommerceOrders(MEMBER), 'many'],
  ];

  /** A model whose `find` answers a list and `findOne` a row, both naming it. */
  const stubModel = (name: string) => {
    const query = (value: unknown) => ({ lean: async () => value });
    return {
      find: () => query([{ model: name, read: 'find' }]),
      findOne: () => query({ model: name, read: 'findOne' }),
    };
  };

  let port: PdpaGatherPort;
  let service: PdpaGatherService;
  let close: () => Promise<void>;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      providers: [
        PDPA_GATHER_PORT_PROVIDER,
        PdpaGatherService,
        ...READS.map(([name]) => ({
          provide: getModelToken(name),
          useValue: stubModel(name),
        })),
      ],
    }).compile();
    port = moduleRef.get(PdpaGatherPort);
    service = moduleRef.get(PdpaGatherService);
    close = () => moduleRef.close();
  });

  afterAll(async () => {
    await close();
  });

  it('builds the service on the MongoDB adapter', () => {
    expect(port).toBeInstanceOf(MongoPdpaGatherAdapter);
    expect(service).toBeInstanceOf(PdpaGatherService);
  });

  it.each(READS)('reads %s through its own model', async (name, read, how) => {
    const row = { model: name, read: how === 'one' ? 'findOne' : 'find' };
    expect(await read(port)).toEqual(how === 'one' ? row : [row]);
  });
});
