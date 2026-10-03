import type { Model } from 'mongoose';

import type { OpsAlertService } from 'src/ops-alert/ops-alert.service';

import { SolanaHaltLatchService } from './solana-halt-latch.service';
import type { SolanaRailState } from './schemas/solana-rail-state.schema';

const AT = new Date('2026-10-02T05:00:00.000Z');
const CAUSE = {
  reason: 'program_pin_mismatch',
  key: 'program_pin_mismatch:CgjjwVZpirGFVos8ugDeYXLVCbnbikEhTM2JUsD58wQZ:7',
  evidence: { program_id: 'HWNF2cvXybfAjLbw2pydi7sNFmTfYBjpEWNtY3BJfCje' },
};
const STORED_CAUSE = { ...CAUSE, at: AT, set_by: 'config_pin_check' };

const duplicateKey = () =>
  Object.assign(new Error('E11000 duplicate key error'), { code: 11000 });

/** Each model call returns a query whose `exec()` yields the scripted value. */
function harness() {
  const query =
    (fn: jest.Mock) =>
    (...args: unknown[]) => {
      const result = () => fn(...args) as Promise<unknown>;
      const chain = { exec: result, lean: () => chain };
      return chain;
    };
  const findOneAndUpdate = jest.fn();
  const updateOne = jest.fn();
  const findOne = jest.fn();
  const model = {
    findOneAndUpdate: jest.fn(query(findOneAndUpdate)),
    updateOne: jest.fn(query(updateOne)),
    findOne: jest.fn(query(findOne)),
  };
  const opsAlerts = { dispatch: jest.fn(async () => ({ status: 'sent' })) };
  const service = new SolanaHaltLatchService(
    model as unknown as Model<SolanaRailState>,
    opsAlerts as unknown as OpsAlertService,
  );
  return { service, model, findOneAndUpdate, updateOne, findOne, opsAlerts };
}

const FIRST_CAUSE_FILTER = { _id: 'halt', halted: { $ne: true } };
const FIRST_CAUSE_UPDATE = {
  $set: {
    halted: true,
    reason: CAUSE.reason,
    at: AT,
    set_by: 'config_pin_check',
    causes: [STORED_CAUSE],
  },
  $inc: { version: 1 },
};
const FURTHER_CAUSE_FILTER = {
  _id: 'halt',
  halted: true,
  'causes.key': { $ne: CAUSE.key },
};
const FURTHER_CAUSE_UPDATE = {
  $push: { causes: STORED_CAUSE },
  $inc: { version: 1 },
};

const record = (service: SolanaHaltLatchService) =>
  service.recordCause({ ...CAUSE, setBy: 'config_pin_check', at: AT });

describe('SolanaHaltLatchService.recordCause (contract §7.8 set)', () => {
  it('given the latch is clear > then step 1 sets it with this first cause, by an upserting CAS, and alerts', async () => {
    const h = harness();
    h.findOneAndUpdate.mockResolvedValueOnce({ _id: 'halt' });

    await expect(record(h.service)).resolves.toEqual({
      recorded: true,
      first: true,
    });

    expect(h.model.findOneAndUpdate).toHaveBeenCalledWith(
      FIRST_CAUSE_FILTER,
      FIRST_CAUSE_UPDATE,
      { upsert: true },
    );
    expect(h.model.updateOne).not.toHaveBeenCalled();
    expect(h.opsAlerts.dispatch).toHaveBeenCalledTimes(1);
    expect(h.opsAlerts.dispatch).toHaveBeenCalledWith({
      event: 'ops.solana.rail_halted',
      occurrenceId: expect.stringMatching(
        /^solana-rail-halted:[0-9a-f]{32}:1790917200000$/,
      ),
      vars: {
        reason: 'program_pin_mismatch',
        machine: 'config_pin_check',
        occurredAt: '2026-10-02T05:00:00.000Z',
      },
    });
  });

  it('never puts the cause key or evidence into the alert', async () => {
    const h = harness();
    h.findOneAndUpdate.mockResolvedValueOnce({ _id: 'halt' });
    await record(h.service);

    const sent = JSON.stringify(h.opsAlerts.dispatch.mock.calls);
    expect(sent).not.toContain('CgjjwVZpirGFVos8ugDeYXLVCbnbikEhTM2JUsD58wQZ');
    expect(sent).not.toContain('HWNF2cvXybfAjLbw2pydi7sNFmTfYBjpEWNtY3BJfCje');
  });

  it('given the latch is already set > then the duplicate key falls through to step 2, which appends the cause and alerts', async () => {
    const h = harness();
    h.findOneAndUpdate.mockRejectedValueOnce(duplicateKey());
    h.updateOne.mockResolvedValueOnce({ matchedCount: 1, modifiedCount: 1 });

    await expect(record(h.service)).resolves.toEqual({
      recorded: true,
      first: false,
    });

    expect(h.model.updateOne).toHaveBeenCalledWith(
      FURTHER_CAUSE_FILTER,
      FURTHER_CAUSE_UPDATE,
    );
    expect(h.opsAlerts.dispatch).toHaveBeenCalledTimes(1);
  });

  it('given the same cause is already recorded > then nothing is written twice and no alert is raised', async () => {
    const h = harness();
    h.findOneAndUpdate.mockRejectedValueOnce(duplicateKey());
    h.updateOne.mockResolvedValueOnce({ matchedCount: 0, modifiedCount: 0 });
    h.findOne.mockResolvedValueOnce({ _id: 'halt' });

    await expect(record(h.service)).resolves.toEqual({
      recorded: false,
      first: false,
    });

    expect(h.model.findOne).toHaveBeenCalledWith(
      { _id: 'halt', halted: true, 'causes.key': CAUSE.key },
      { _id: 1 },
    );
    expect(h.model.findOneAndUpdate).toHaveBeenCalledTimes(1);
    expect(h.opsAlerts.dispatch).not.toHaveBeenCalled();
  });

  it('given the latch was cleared between step 1 and step 2 > then step 1 runs once more and records the cause', async () => {
    const h = harness();
    h.findOneAndUpdate
      .mockRejectedValueOnce(duplicateKey())
      .mockResolvedValueOnce({ _id: 'halt' });
    h.updateOne.mockResolvedValueOnce({ matchedCount: 0, modifiedCount: 0 });
    // The latch reads clear, so this cause is not a live cause.
    h.findOne.mockResolvedValueOnce(null);

    await expect(record(h.service)).resolves.toEqual({
      recorded: true,
      first: true,
    });

    expect(h.model.findOneAndUpdate).toHaveBeenCalledTimes(2);
    expect(h.model.findOneAndUpdate).toHaveBeenLastCalledWith(
      FIRST_CAUSE_FILTER,
      FIRST_CAUSE_UPDATE,
      { upsert: true },
    );
    expect(h.opsAlerts.dispatch).toHaveBeenCalledTimes(1);
  });

  it('given a clear and a re-set by another cause landed between step 2 and the re-read > then this cause is still recorded', async () => {
    // Found against a real MongoDB: the latch reads set again, but by another
    // cause, so "set" alone is no proof this cause was recorded.
    const h = harness();
    h.findOneAndUpdate
      .mockRejectedValueOnce(duplicateKey())
      .mockRejectedValueOnce(duplicateKey());
    h.updateOne
      .mockResolvedValueOnce({ matchedCount: 0 })
      .mockResolvedValueOnce({ matchedCount: 1, modifiedCount: 1 });
    h.findOne.mockResolvedValueOnce(null);

    await expect(record(h.service)).resolves.toEqual({
      recorded: true,
      first: false,
    });
    expect(h.model.updateOne).toHaveBeenCalledTimes(2);
    expect(h.model.updateOne).toHaveBeenLastCalledWith(
      FURTHER_CAUSE_FILTER,
      FURTHER_CAUSE_UPDATE,
    );
    expect(h.opsAlerts.dispatch).toHaveBeenCalledTimes(1);
  });

  it('given the latch keeps being cleared and re-set > then it stops after 3 attempts, throws, and claims nothing', async () => {
    const h = harness();
    h.findOneAndUpdate.mockRejectedValue(duplicateKey());
    h.updateOne.mockResolvedValue({ matchedCount: 0 });
    h.findOne.mockResolvedValue(null);

    await expect(record(h.service)).rejects.toThrow(
      'solana_rail_halt_record_contended',
    );
    expect(h.model.findOneAndUpdate).toHaveBeenCalledTimes(3);
    expect(h.model.updateOne).toHaveBeenCalledTimes(3);
    expect(h.model.findOne).toHaveBeenCalledTimes(3);
    expect(h.opsAlerts.dispatch).not.toHaveBeenCalled();
  });

  it('given a write error that is not a duplicate key > then it propagates and no alert claims a recorded halt', async () => {
    const h = harness();
    h.findOneAndUpdate.mockRejectedValueOnce(new Error('not primary'));

    await expect(record(h.service)).rejects.toThrow('not primary');
    expect(h.opsAlerts.dispatch).not.toHaveBeenCalled();
  });
});

describe('SolanaHaltLatchService.isHalted (contract §7.8 read)', () => {
  it.each([
    ['no latch document', null, false],
    ['a cleared latch', { _id: 'halt', halted: false }, false],
    ['a set latch', { _id: 'halt', halted: true }, true],
    ['a latch document without a halted flag', { _id: 'halt' }, true],
  ])('given %s > then halted is %s', async (_label, doc, expected) => {
    const h = harness();
    h.findOne.mockResolvedValueOnce(doc);
    await expect(h.service.isHalted()).resolves.toBe(expected);
    expect(h.model.findOne).toHaveBeenCalledWith(
      { _id: 'halt' },
      { halted: 1 },
    );
  });

  it('given the read fails > then it FAILS CLOSED: halted', async () => {
    const h = harness();
    h.findOne.mockRejectedValueOnce(new Error('connection reset'));
    await expect(h.service.isHalted()).resolves.toBe(true);
  });
});

describe('SolanaHaltLatchService.clear (contract §7.8 clear, for #2991)', () => {
  const input = {
    acknowledgedVersion: 3,
    clearedBy: 'admin:64b000000000000000000001',
    clearReason: 'pins updated after the planned upgrade',
    at: AT,
  };

  it('given the acknowledged version > then one CAS clears it and keeps the causes as last_cleared_causes', async () => {
    const h = harness();
    h.findOne.mockResolvedValueOnce({
      _id: 'halt',
      halted: true,
      version: 3,
      causes: [STORED_CAUSE],
    });
    h.updateOne.mockResolvedValueOnce({ matchedCount: 1, modifiedCount: 1 });

    await expect(h.service.clear(input)).resolves.toEqual({
      cleared: true,
      causes: [STORED_CAUSE],
    });
    expect(h.model.updateOne).toHaveBeenCalledWith(
      // `halted: true` for every document this service writes; fail closed
      // for any other value, as `isHalted` reads it.
      { _id: 'halt', halted: { $ne: false }, version: 3 },
      {
        $set: {
          halted: false,
          cleared_by: input.clearedBy,
          cleared_at: AT,
          clear_reason: input.clearReason,
          last_cleared_causes: [STORED_CAUSE],
          causes: [],
        },
        $inc: { version: 1 },
      },
      {},
    );
  });

  it('given a newer version (a cause arrived after the admin looked) > then nothing is cleared', async () => {
    const h = harness();
    h.findOne.mockResolvedValueOnce({ _id: 'halt', halted: true, version: 4 });

    await expect(h.service.clear(input)).resolves.toEqual({
      cleared: false,
      causes: [],
    });
    expect(h.model.updateOne).not.toHaveBeenCalled();
  });

  it('given the CAS loses a race > then it reports not cleared', async () => {
    const h = harness();
    h.findOne.mockResolvedValueOnce({
      _id: 'halt',
      halted: true,
      version: 3,
      causes: [],
    });
    h.updateOne.mockResolvedValueOnce({ matchedCount: 0 });

    await expect(h.service.clear(input)).resolves.toEqual({
      cleared: false,
      causes: [],
    });
  });

  it.each([
    ['a cleared latch', { _id: 'halt', halted: false, version: 3 }],
    ['no latch document', null],
  ])('given %s > then there is nothing to clear', async (_label, doc) => {
    const h = harness();
    h.findOne.mockResolvedValueOnce(doc);
    await expect(h.service.clear(input)).resolves.toEqual({
      cleared: false,
      causes: [],
    });
    expect(h.model.updateOne).not.toHaveBeenCalled();
  });

  it('given a latch document without a halted flag (which isHalted reads as set) > then the acknowledged version clears it', async () => {
    const h = harness();
    h.findOne.mockResolvedValueOnce({ _id: 'halt', version: 3, causes: [] });
    h.updateOne.mockResolvedValueOnce({ matchedCount: 1 });

    await expect(h.service.clear(input)).resolves.toEqual({
      cleared: true,
      causes: [],
    });
  });

  it('passes a session through, so the resume route can run it in its transaction', async () => {
    const h = harness();
    const session = { id: 'session' } as never;
    h.findOne.mockResolvedValueOnce({
      _id: 'halt',
      halted: true,
      version: 3,
      causes: [],
    });
    h.updateOne.mockResolvedValueOnce({ matchedCount: 1 });

    await h.service.clear({ ...input, session });

    expect(h.model.findOne).toHaveBeenCalledWith({ _id: 'halt' }, null, {
      session,
    });
    expect(h.model.updateOne.mock.calls[0][2]).toEqual({ session });
  });
});

describe('SolanaHaltLatchService.read (#2991: GET rail and resume)', () => {
  it('returns the stored latch, read inside the given session', async () => {
    const h = harness();
    const doc = {
      _id: 'halt',
      halted: true,
      version: 2,
      causes: [STORED_CAUSE],
    };
    h.findOne.mockResolvedValueOnce(doc);
    const session = { id: 'resume-tx' };

    await expect(h.service.read(session as never)).resolves.toBe(doc);

    expect(h.model.findOne).toHaveBeenCalledWith(
      { _id: 'halt' },
      { halted: 1, reason: 1, at: 1, version: 1, causes: 1 },
      { session },
    );
  });

  it('returns null before anything set the latch', async () => {
    const h = harness();
    h.findOne.mockResolvedValueOnce(null);
    await expect(h.service.read()).resolves.toBeNull();
  });

  it('propagates a read error instead of guessing (unlike isHalted)', async () => {
    const h = harness();
    h.findOne.mockRejectedValueOnce(new Error('db down'));
    await expect(h.service.read()).rejects.toThrow('db down');
  });
});
