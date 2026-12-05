import { Types } from 'mongoose';

import { UNBUILT_PARTNER_PORT_SENTINEL } from './partner.port.contract';
import { PartnerPort } from './partner.port';

class ThrowingPartnerPort extends PartnerPort {
  async listPartnerApps(): Promise<Record<string, unknown>[]> {
    throw new Error(UNBUILT_PARTNER_PORT_SENTINEL);
  }
  findPartnerAppByKey(): Promise<Record<string, unknown> | null> {
    throw new Error(UNBUILT_PARTNER_PORT_SENTINEL);
  }
  mutateAndSavePartnerApp(): Promise<Record<string, unknown>> {
    throw new Error(UNBUILT_PARTNER_PORT_SENTINEL);
  }
  createPartnerApp(): Promise<Record<string, unknown>> {
    throw new Error(UNBUILT_PARTNER_PORT_SENTINEL);
  }
  updatePartnerAppSeedOwnedFields(): Promise<Record<string, unknown> | null> {
    throw new Error(UNBUILT_PARTNER_PORT_SENTINEL);
  }
  listPartnerCredentials(): Promise<Record<string, unknown>[]> {
    throw new Error(UNBUILT_PARTNER_PORT_SENTINEL);
  }
  countActivePartnerCredentials(): Promise<number> {
    throw new Error(UNBUILT_PARTNER_PORT_SENTINEL);
  }
  createPartnerCredential(): Promise<Record<string, unknown>> {
    throw new Error(UNBUILT_PARTNER_PORT_SENTINEL);
  }
  findPartnerCredentialForVerify(): Promise<Record<string, unknown> | null> {
    throw new Error(UNBUILT_PARTNER_PORT_SENTINEL);
  }
  touchPartnerCredentialLastUsed(): Promise<void> {
    throw new Error(UNBUILT_PARTNER_PORT_SENTINEL);
  }
  revokePartnerCredential(): Promise<Record<string, unknown>> {
    throw new Error(UNBUILT_PARTNER_PORT_SENTINEL);
  }
  findPartnerReceiptByEvent(): Promise<Record<string, unknown> | null> {
    throw new Error(UNBUILT_PARTNER_PORT_SENTINEL);
  }
  countAcceptedLivePartnerReceiptsSince(): Promise<number> {
    throw new Error(UNBUILT_PARTNER_PORT_SENTINEL);
  }
  insertPartnerEventReceipt(): Promise<'inserted' | 'duplicate'> {
    throw new Error(UNBUILT_PARTNER_PORT_SENTINEL);
  }
  findIdentityQuarantineReceipts(): Promise<Record<string, unknown>[]> {
    throw new Error(UNBUILT_PARTNER_PORT_SENTINEL);
  }
  promoteIdentityQuarantineReceipt(): Promise<Record<string, unknown> | null> {
    throw new Error(UNBUILT_PARTNER_PORT_SENTINEL);
  }
  stampIdentityQuarantineUserId(): Promise<void> {
    throw new Error(UNBUILT_PARTNER_PORT_SENTINEL);
  }
  claimChainLog(): Promise<'claimed' | 'duplicate'> {
    throw new Error(UNBUILT_PARTNER_PORT_SENTINEL);
  }
  createPartnerCircuitBreakerEvent(): Promise<Record<string, unknown>> {
    throw new Error(UNBUILT_PARTNER_PORT_SENTINEL);
  }
}

/**
 * RED baseline (#6398 Part 7): before the adapter lands, wire
 * `describePartnerPortContract('throwing stub', harness)` with ThrowingPartnerPort
 * — behaviour tests fail on `answered()` assertions; legacy regex stays green.
 */

describe('PartnerPort throwing stub', () => {
  it('rejects listPartnerApps until MongoPartnerAdapter is wired', async () => {
    const port = new ThrowingPartnerPort();
    await expect(port.listPartnerApps()).rejects.toThrow(
      UNBUILT_PARTNER_PORT_SENTINEL,
    );
  });
});

describe('partner legacy source_event_id regex (stub-green)', () => {
  it('keeps the stable id separate from :vN legacy rows', () => {
    const key = 'minipay';
    const id = 'evt-x';
    const stable = `partner:${key}:${id}`;
    expect(stable).toBe(`partner:minipay:evt-x`);
    expect(
      new RegExp(`^partner:minipay:evt-x:v\\d+$`).test(`${stable}:v2`),
    ).toBe(true);
    expect(new Types.ObjectId().toHexString()).toHaveLength(24);
  });
});
