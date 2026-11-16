import { Types } from 'mongoose';

import { MongoProblemReportAdapter } from './problem-report.mongo.adapter';

/**
 * #6400 Part 1: what the adapter sends, call for call, checked in CI with no
 * database. The real-MongoDB contract is
 * `problem-report.port.contract.mongo.spec.ts` and stays the authority.
 */

/** A query that records each call and answers `value` on `exec`. */
function queryOf(value: unknown) {
  return {
    lean: jest.fn().mockReturnThis(),
    maxTimeMS: jest.fn().mockReturnThis(),
    exec: jest.fn(async () => value),
  };
}

describe('MongoProblemReportAdapter queries', () => {
  it('findSettings: findById singleton, maxTimeMS 5000, lean, exec', async () => {
    const row = { _id: 'singleton', email: 'ops@gogocash.co' };
    const query = queryOf(row);
    const settings = { findById: jest.fn(() => query) };
    const port = new MongoProblemReportAdapter(settings as never, {} as never);

    await expect(port.findSettings()).resolves.toBe(row);

    expect(settings.findById).toHaveBeenCalledWith('singleton');
    expect(query.maxTimeMS).toHaveBeenCalledWith(5_000);
    expect(query.lean).toHaveBeenCalledTimes(1);
    expect(query.exec).toHaveBeenCalledTimes(1);
  });

  it('setAddress: findByIdAndUpdate with $set and $setOnInsert, upsert and returnDocument after, lean, exec', async () => {
    const row = { _id: 'singleton' };
    const query = queryOf(row);
    const settings = { findByIdAndUpdate: jest.fn(() => query) };
    const port = new MongoProblemReportAdapter(settings as never, {} as never);

    await expect(port.setAddress(null, 'admin-1')).resolves.toBe(row);

    expect(settings.findByIdAndUpdate).toHaveBeenCalledWith(
      'singleton',
      {
        $set: { email: null, updated_by: 'admin-1' },
        $setOnInsert: { _id: 'singleton' },
      },
      { upsert: true, returnDocument: 'after' },
    );
    expect(query.lean).toHaveBeenCalledTimes(1);
    expect(query.exec).toHaveBeenCalledTimes(1);
  });

  it('countRecordsSince: countDocuments with $gte the ObjectId of that second, maxTimeMS 5000, exec', async () => {
    const query = queryOf(7);
    const records = { countDocuments: jest.fn(() => query) };
    const port = new MongoProblemReportAdapter({} as never, records as never);

    await expect(
      port.countRecordsSince(new Date(1_800_000_000_999)),
    ).resolves.toBe(7);

    const [filter] = records.countDocuments.mock.calls[0] as unknown as [
      { _id: { $gte: Types.ObjectId } },
    ];
    expect(Object.keys(filter)).toEqual(['_id']);
    expect(Object.keys(filter._id)).toEqual(['$gte']);
    expect(filter._id.$gte.toHexString()).toBe(
      Types.ObjectId.createFromTime(1_800_000_000).toHexString(),
    );
    expect(query.maxTimeMS).toHaveBeenCalledWith(5_000);
    expect(query.exec).toHaveBeenCalledTimes(1);
  });

  it('insertRecord: create with the row itself, not an array', async () => {
    const create = jest.fn(async () => ({}));
    const port = new MongoProblemReportAdapter(
      {} as never,
      { create } as never,
    );
    const row = {
      _id: new Types.ObjectId(),
      admin_id: 'admin-1',
      route: '/brands/:id',
      error_code: null,
      request_id: null,
    };

    await port.insertRecord(row);

    expect(create).toHaveBeenCalledTimes(1);
    expect(create).toHaveBeenCalledWith(row);
  });

  it('deleteRecord: deleteOne by _id', async () => {
    const deleteOne = jest.fn(async () => ({ deletedCount: 1 }));
    const port = new MongoProblemReportAdapter(
      {} as never,
      { deleteOne } as never,
    );
    const id = new Types.ObjectId();

    await port.deleteRecord(id);

    expect(deleteOne).toHaveBeenCalledWith({ _id: id });
  });

  it('lets a store error through from every method', async () => {
    const fail = jest.fn(() => {
      throw new Error('store down');
    });
    const port = new MongoProblemReportAdapter(
      { findById: fail, findByIdAndUpdate: fail } as never,
      { countDocuments: fail, create: fail, deleteOne: fail } as never,
    );
    await expect(port.findSettings()).rejects.toThrow('store down');
    await expect(port.setAddress('a@b.co', 'x')).rejects.toThrow('store down');
    await expect(port.countRecordsSince(new Date(0))).rejects.toThrow(
      'store down',
    );
    await expect(
      port.insertRecord({ _id: new Types.ObjectId() } as never),
    ).rejects.toThrow('store down');
    await expect(port.deleteRecord(new Types.ObjectId())).rejects.toThrow(
      'store down',
    );
  });
});
