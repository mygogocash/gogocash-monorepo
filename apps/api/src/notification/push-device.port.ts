import type { Types } from 'mongoose';

/**
 * The registered push devices, as a port of the data-access layer (#6400
 * Part 2). Only the question `NotificationPreferenceService` asks is here:
 * whether a member has any device. `MongoPushDeviceAdapter` is the MongoDB
 * side, and every adapter runs `push-device.port.contract.ts`.
 *
 * `PushDeviceService`, the dispatcher, the outbox consumer and the receipt
 * reconciler still use the model; their methods join this port in later Parts
 * of #6400.
 */
export abstract class PushDevicePort {
  /**
   * True when the member has at least one registered device, whatever its
   * transport or state. A store failure throws; it is never read as "none".
   */
  abstract hasAnyFor(userId: Types.ObjectId): Promise<boolean>;
}
