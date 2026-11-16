import { Types } from 'mongoose';

import type { PushDevicePort } from './push-device.port';

/**
 * The contract every `PushDevicePort` adapter keeps (#6400 Part 2). It holds
 * the one question the port answers today; later Parts add their cases here.
 */
export interface PushDeviceContractHarness {
  port(): PushDevicePort;
  reset(): Promise<void>;
  /** Registers a device for the member, outside the port. */
  storeDevice(userId: Types.ObjectId, token: string): Promise<void>;
  /** A port whose database fails every read and refuses every write. */
  brokenPort(): PushDevicePort;
}

export function describePushDevicePortContract(
  name: string,
  harness: () => PushDeviceContractHarness,
): void {
  describe(`PushDevicePort contract: ${name}`, () => {
    let h: PushDeviceContractHarness;
    let member: Types.ObjectId;
    beforeEach(async () => {
      h = harness();
      await h.reset();
      member = new Types.ObjectId();
    });

    it('hasAnyFor is false for a member with no device, even when another member has one', async () => {
      await h.storeDevice(new Types.ObjectId(), 'token-of-someone-else');
      await expect(h.port().hasAnyFor(member)).resolves.toBe(false);
    });

    it('hasAnyFor is true, as a boolean, for a member with one device or several', async () => {
      await h.storeDevice(member, 'token-1');
      await expect(h.port().hasAnyFor(member)).resolves.toBe(true);
      await h.storeDevice(member, 'token-2');
      await expect(h.port().hasAnyFor(member)).resolves.toBe(true);
    });

    it('throws when the database fails, never false', async () => {
      await expect(h.brokenPort().hasAnyFor(member)).rejects.toThrow();
    });
  });
}
