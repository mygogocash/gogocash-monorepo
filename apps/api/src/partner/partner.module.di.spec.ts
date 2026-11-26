import { getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';

import { PARTNER_PORT_PROVIDER } from './partner.mongo.adapter';
import { PartnerCircuitBreakerService } from './partner-circuit-breaker.service';
import { PartnerCredentialService } from './partner-credential.service';
import { MongoPartnerAdapter } from './partner.mongo.adapter';
import { PartnerPort } from './partner.port';
import { PartnerRegistryService } from './partner-registry.service';
import { PartnerApp } from './schemas/partner-app.schema';
import { PartnerCircuitBreakerEvent } from './schemas/partner-circuit-breaker-event.schema';
import { PartnerCredential } from './schemas/partner-credential.schema';
import { PartnerEventReceipt } from './schemas/partner-event-receipt.schema';

describe('PartnerModule DI compilation', () => {
  it('resolves PartnerPort to MongoPartnerAdapter and the five services without a database', async () => {
    const moduleRef = await Test.createTestingModule({
      providers: [
        PARTNER_PORT_PROVIDER,
        PartnerRegistryService,
        PartnerCredentialService,
        PartnerCircuitBreakerService,
        { provide: getModelToken(PartnerApp.name), useValue: {} },
        { provide: getModelToken(PartnerCredential.name), useValue: {} },
        { provide: getModelToken(PartnerEventReceipt.name), useValue: {} },
        {
          provide: getModelToken(PartnerCircuitBreakerEvent.name),
          useValue: {},
        },
      ],
    }).compile();

    try {
      expect(moduleRef.get(PartnerPort)).toBeInstanceOf(MongoPartnerAdapter);
      expect(moduleRef.get(PartnerRegistryService)).toBeInstanceOf(
        PartnerRegistryService,
      );
      expect(moduleRef.get(PartnerCredentialService)).toBeInstanceOf(
        PartnerCredentialService,
      );
      expect(moduleRef.get(PartnerCircuitBreakerService)).toBeInstanceOf(
        PartnerCircuitBreakerService,
      );
    } finally {
      await moduleRef.close();
    }
  });
});
