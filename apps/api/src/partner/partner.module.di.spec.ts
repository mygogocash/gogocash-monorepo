import { getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';

import { EvmChainReceiptVerifier } from './chain/evm-chain-receipt-verifier';
import { PARTNER_PORT_PROVIDER } from './partner.mongo.adapter';
import { PartnerCircuitBreakerService } from './partner-circuit-breaker.service';
import { PartnerCredentialService } from './partner-credential.service';
import { MongoPartnerAdapter } from './partner.mongo.adapter';
import { PartnerPort } from './partner.port';
import { PartnerRegistryService } from './partner-registry.service';
import { PartnerApp } from './schemas/partner-app.schema';
import { PartnerChainClaim } from './schemas/partner-chain-claim.schema';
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
        EvmChainReceiptVerifier,
        { provide: getModelToken(PartnerApp.name), useValue: {} },
        { provide: getModelToken(PartnerCredential.name), useValue: {} },
        { provide: getModelToken(PartnerEventReceipt.name), useValue: {} },
        {
          provide: getModelToken(PartnerCircuitBreakerEvent.name),
          useValue: {},
        },
        { provide: getModelToken(PartnerChainClaim.name), useValue: {} },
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
      // #6398 Part 9b: the chain verifier reaches the claim pin through the port.
      const verifier = moduleRef.get(EvmChainReceiptVerifier);
      expect(verifier).toBeInstanceOf(EvmChainReceiptVerifier);
      expect((verifier as unknown as { partners: PartnerPort }).partners).toBe(
        moduleRef.get(PartnerPort),
      );
    } finally {
      await moduleRef.close();
    }
  });
});
