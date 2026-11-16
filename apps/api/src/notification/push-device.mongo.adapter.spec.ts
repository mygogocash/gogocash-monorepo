import { Types } from 'mongoose';

import {
  MongoPushDeviceAdapter,
  PUSH_DEVICE_PORT_PROVIDER,
} from './push-device.mongo.adapter';
import { PushDevicePort } from './push-device.port';

/** #6400 Part 2: what the push device adapter sends, checked with no database. */
const USER = new Types.ObjectId();

describe('MongoPushDeviceAdapter queries', () => {
  it('hasAnyFor: exists by user_id, and a found row is true', async () => {
    const model = { exists: jest.fn().mockResolvedValue({ _id: 'x' }) };
    await expect(
      new MongoPushDeviceAdapter(model as never).hasAnyFor(USER),
    ).resolves.toBe(true);
    expect(model.exists).toHaveBeenCalledWith({ user_id: USER });
  });

  it('hasAnyFor: no row is false', async () => {
    const model = { exists: jest.fn().mockResolvedValue(null) };
    await expect(
      new MongoPushDeviceAdapter(model as never).hasAnyFor(USER),
    ).resolves.toBe(false);
  });

  it('the provider binds the port to this adapter', () => {
    expect(PUSH_DEVICE_PORT_PROVIDER).toEqual({
      provide: PushDevicePort,
      useClass: MongoPushDeviceAdapter,
    });
  });
});
