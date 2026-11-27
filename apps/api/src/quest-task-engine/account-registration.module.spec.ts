import 'reflect-metadata';
import { MODULE_METADATA } from '@nestjs/common/constants';
import { getConnectionToken, getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import { TermsAcceptance } from 'src/legal-documents/schemas/terms-acceptance.schema';
import { TermsDecision } from 'src/legal-documents/schemas/terms-decision.schema';
import { MarketAvailabilityService } from 'src/market-availability/market-availability.service';
import { User } from 'src/user/schemas/user.schema';

import {
  ACCOUNT_REGISTRATION_PORT_PROVIDER,
  MongoAccountRegistrationAdapter,
} from './account-registration.mongo.adapter';
import { AccountRegistrationPort } from './account-registration.port';
import { AccountRegistrationService } from './account-registration.service';
import { QuestRevisionFenceService } from './quest-revision-fence.service';
import { QuestTaskEngineModule } from './quest-task-engine.module';
import { QuestTaskTransactionService } from './quest-task-transaction.service';
import { QuestAccountTransition } from './schemas/quest-account-transition.schema';
import { QuestOutbox } from './schemas/quest-outbox.schema';

/**
 * #6403 Part 4. AccountRegistrationService takes the registration port.
 * The adapter injects five models. One distinct stub per model, and the
 * test reads each one back from the adapter's own field, so an
 * `@InjectModel` token crossed with another fails it.
 */
describe('AccountRegistrationPort wiring (#6403 Part 4)', () => {
  const metadata = (key: string): unknown[] =>
    (Reflect.getMetadata(key, QuestTaskEngineModule) as
      unknown[] | undefined) ?? [];

  it('lists the Mongo adapter as the registration port', () => {
    expect(metadata(MODULE_METADATA.PROVIDERS)).toContain(
      ACCOUNT_REGISTRATION_PORT_PROVIDER,
    );
    expect(ACCOUNT_REGISTRATION_PORT_PROVIDER).toEqual({
      provide: AccountRegistrationPort,
      useClass: MongoAccountRegistrationAdapter,
    });
  });

  const stubs = () => ({
    users: { who: 'users' },
    terms: { who: 'terms' },
    decisions: { who: 'decisions' },
    transitions: { who: 'transitions' },
    outbox: { who: 'outbox' },
  });

  const providers = (model: ReturnType<typeof stubs>) => [
    AccountRegistrationService,
    { provide: getConnectionToken(), useValue: {} },
    { provide: QuestTaskTransactionService, useValue: {} },
    { provide: QuestRevisionFenceService, useValue: {} },
    { provide: MarketAvailabilityService, useValue: {} },
    { provide: getModelToken(User.name), useValue: model.users },
    { provide: getModelToken(TermsAcceptance.name), useValue: model.terms },
    { provide: getModelToken(TermsDecision.name), useValue: model.decisions },
    {
      provide: getModelToken(QuestAccountTransition.name),
      useValue: model.transitions,
    },
    { provide: getModelToken(QuestOutbox.name), useValue: model.outbox },
  ];

  it('cannot resolve the service without the port', async () => {
    await expect(
      Test.createTestingModule({ providers: providers(stubs()) }).compile(),
    ).rejects.toThrow(/AccountRegistrationPort/);
  });

  it('resolves the service from the port and keeps each model on its own token', async () => {
    const model = stubs();
    const moduleRef = await Test.createTestingModule({
      providers: [...providers(model), ACCOUNT_REGISTRATION_PORT_PROVIDER],
    }).compile();
    const service = moduleRef.get(AccountRegistrationService);
    const port = moduleRef.get(AccountRegistrationPort);
    expect(service).toBeInstanceOf(AccountRegistrationService);
    expect(port).toBeInstanceOf(MongoAccountRegistrationAdapter);
    // The adapter's own fields: the testing module answers the stub
    // registered for a token whatever the adapter's decorators ask for.
    const adapter = port as unknown as Record<string, unknown>;
    expect(adapter.userModel).toBe(model.users);
    expect(adapter.termsAcceptanceModel).toBe(model.terms);
    expect(adapter.termsDecisionModel).toBe(model.decisions);
    expect(adapter.accountTransitionModel).toBe(model.transitions);
    expect(adapter.outboxModel).toBe(model.outbox);
  });
});
