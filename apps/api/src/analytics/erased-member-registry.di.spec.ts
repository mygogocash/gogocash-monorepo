import { Test } from '@nestjs/testing';
import { getModelToken } from '@nestjs/mongoose';

import { PdpaConsentService } from 'src/pdpa/pdpa-consent.service';
import { Conversion } from 'src/withdraw/schemas/conversion.schema';

import { AnalyticsOutboxConsumerService } from './analytics-outbox-consumer.service';
import { AnalyticsOutboxPort } from './analytics-outbox.port';
import { AnalyticsOutboxService } from './analytics-outbox.service';
import { AnalyticsService } from './analytics.service';
import { ErasedMemberRegistry } from './erased-member-registry';
import { PersonProfileSyncPort } from './person-profile-sync.port';
import { PersonProfileSyncService } from './person-profile-sync.service';
import { PosthogPersonDeletionPort } from './posthog-person-deletion.port';
import { PosthogPersonDeletionService } from './posthog-person-deletion.service';

jest.mock('./create-posthog-client', () => ({
  createPostHogClient: () => null,
}));

/**
 * #6645: the provider graph of the registry. It depends on the deletion port
 * only, so `PosthogPersonDeletionService` (called by `UserService`) can take it
 * without a cycle, and every sender gets the one instance.
 */
describe('ErasedMemberRegistry provider graph', () => {
  it('injects one registry into every sender, with the port as its only dependency', async () => {
    const moduleRef = await Test.createTestingModule({
      providers: [
        ErasedMemberRegistry,
        AnalyticsService,
        AnalyticsOutboxService,
        AnalyticsOutboxConsumerService,
        PersonProfileSyncService,
        PosthogPersonDeletionService,
        { provide: PosthogPersonDeletionPort, useValue: {} },
        { provide: AnalyticsOutboxPort, useValue: {} },
        { provide: PdpaConsentService, useValue: {} },
        { provide: getModelToken(Conversion.name), useValue: {} },
        { provide: PersonProfileSyncPort, useValue: {} },
      ],
    }).compile();

    const registry = moduleRef.get(ErasedMemberRegistry);
    const held = (target: object) =>
      (target as unknown as { erased?: unknown }).erased;
    expect(held(moduleRef.get(AnalyticsService))).toBe(registry);
    expect(held(moduleRef.get(AnalyticsOutboxConsumerService))).toBe(registry);
    expect(held(moduleRef.get(PersonProfileSyncService))).toBe(registry);
    expect(held(moduleRef.get(PosthogPersonDeletionService))).toBe(registry);
  });
});
