import { BadRequestException } from '@nestjs/common';
import { Types } from 'mongoose';

import { MongoUserAccountAdapter } from './user-account.mongo.adapter';

describe('MongoUserAccountAdapter NoSQL input guards (#161)', () => {
  const makeModel = () => ({
    findById: jest.fn(),
    findByIdAndUpdate: jest.fn(),
    updateMany: jest.fn().mockResolvedValue({ modifiedCount: 1 }),
  });

  it('clearMemberAddressUndeliverable validates addresses, fingerprint, and clearedAt and wraps fingerprint in $eq', async () => {
    const model = makeModel();
    const adapter = new MongoUserAccountAdapter(model as never);
    const clearedAt = new Date('2026-12-01T00:00:00.000Z');

    const count = await adapter.clearMemberAddressUndeliverable({
      addresses: ['alice@example.com'],
      fingerprint: 'fp-123',
      clearedAt,
    });

    expect(count).toBe(1);
    expect(model.updateMany).toHaveBeenCalledWith(
      {
        email: { $in: ['alice@example.com'] },
        email_undeliverable_fingerprint: { $eq: 'fp-123' },
      },
      expect.objectContaining({
        $set: { email_undeliverable_cleared_at: clearedAt },
      }),
    );
  });

  it('clearMemberAddressUndeliverable short-circuits empty addresses after validating fingerprint and clearedAt', async () => {
    const model = makeModel();
    const adapter = new MongoUserAccountAdapter(model as never);

    const count = await adapter.clearMemberAddressUndeliverable({
      addresses: [],
      fingerprint: 'fp-123',
      clearedAt: new Date('2026-12-01T00:00:00.000Z'),
    });

    expect(count).toBe(0);
    expect(model.updateMany).not.toHaveBeenCalled();
  });

  it('clearMemberAddressUndeliverable rejects $-operator / non-string fingerprint, non-string addresses, and invalid clearedAt before hitting Mongoose', async () => {
    const model = makeModel();
    const adapter = new MongoUserAccountAdapter(model as never);
    const validDate = new Date('2026-12-01T00:00:00.000Z');

    await expect(
      adapter.clearMemberAddressUndeliverable({
        addresses: ['alice@example.com'],
        fingerprint: { $ne: null } as unknown as string,
        clearedAt: validDate,
      }),
    ).rejects.toThrow(BadRequestException);

    await expect(
      adapter.clearMemberAddressUndeliverable({
        addresses: [{ $gt: '' } as unknown as string],
        fingerprint: 'fp-123',
        clearedAt: validDate,
      }),
    ).rejects.toThrow(BadRequestException);

    await expect(
      adapter.clearMemberAddressUndeliverable({
        addresses: ['alice@example.com'],
        fingerprint: 'fp-123',
        clearedAt: new Date('invalid') as Date,
      }),
    ).rejects.toThrow(BadRequestException);

    expect(model.updateMany).not.toHaveBeenCalled();
  });

  it('rejects object / $-operator ids on findById* and modifyById while allowing ObjectId and string ids', async () => {
    const model = makeModel();
    const adapter = new MongoUserAccountAdapter(model as never);
    const id = new Types.ObjectId();

    model.findById.mockResolvedValue(null);
    await adapter.findById(id);
    await adapter.findById(id.toHexString());
    expect(model.findById).toHaveBeenCalledTimes(2);

    model.findById.mockClear();
    await expect(adapter.findById({ $ne: null })).rejects.toThrow(
      BadRequestException,
    );
    await expect(
      adapter.findByIdLean({ $gt: '' }, { email: 1 }),
    ).rejects.toThrow(BadRequestException);
    expect(() => adapter.findByIdSelect({ $ne: '' }, 'email')).toThrow(
      BadRequestException,
    );
    expect(() => adapter.findByIdProject({ $ne: '' }, { email: 1 })).toThrow(
      BadRequestException,
    );
    expect(() =>
      adapter.modifyById({ $ne: '' }, { $set: { disabled: true } }, {}),
    ).toThrow(BadRequestException);
    expect(model.findById).not.toHaveBeenCalled();
    expect(model.findByIdAndUpdate).not.toHaveBeenCalled();
  });
});
