import { PosthogPersonDeletionService } from './posthog-person-deletion.service';

/** #6645 step 5: a stored request puts the member in the registry at once. */
describe('PosthogPersonDeletionService.enqueueDeletion and the registry', () => {
  const stored = { _id: 'row-1', distinct_id: 'member-1' };

  it('adds the id to the registry after the row is stored', async () => {
    const order: string[] = [];
    const port = {
      enqueue: jest.fn(async () => {
        order.push('enqueue');
        return stored;
      }),
    };
    const registry = {
      add: jest.fn(() => {
        order.push('add');
      }),
    };
    const service = new PosthogPersonDeletionService(
      port as never,
      registry as never,
    );

    await expect(
      service.enqueueDeletion({ distinctId: ' member-1 ', userId: 'u1' }),
    ).resolves.toBe(stored);

    expect(registry.add).toHaveBeenCalledWith('member-1');
    expect(order).toEqual(['enqueue', 'add']);
  });

  it('does not add the id when the store fails', async () => {
    const port = { enqueue: jest.fn().mockRejectedValue(new Error('down')) };
    const registry = { add: jest.fn() };
    const service = new PosthogPersonDeletionService(
      port as never,
      registry as never,
    );

    await expect(
      service.enqueueDeletion({ distinctId: 'member-1' }),
    ).rejects.toThrow('down');
    expect(registry.add).not.toHaveBeenCalled();
  });

  it('works with no registry wired', async () => {
    const port = { enqueue: jest.fn().mockResolvedValue(stored) };
    const service = new PosthogPersonDeletionService(port as never);
    await expect(
      service.enqueueDeletion({ distinctId: 'member-1' }),
    ).resolves.toBe(stored);
  });

  describe('the warning when the drain has no key', () => {
    afterEach(() => jest.restoreAllMocks());

    it('warns once, names the variable, says the rows are kept and that an operator drains them by hand, with the runbook, and never says they drain once the key is bound', async () => {
      const { Logger } = require('@nestjs/common');
      const warn = jest
        .spyOn(Logger.prototype, 'warn')
        .mockImplementation(() => undefined);
      const before = process.env.POSTHOG_PERSONAL_API_KEY;
      delete process.env.POSTHOG_PERSONAL_API_KEY;
      const port = { countQueued: jest.fn().mockResolvedValue(3) };
      const service = new PosthogPersonDeletionService(port as never);
      try {
        await service.processDue();
        await service.processDue();
      } finally {
        if (before !== undefined) process.env.POSTHOG_PERSONAL_API_KEY = before;
      }

      expect(warn).toHaveBeenCalledTimes(1);
      const text = String(warn.mock.calls[0][0]);
      expect(text).toContain('POSTHOG_PERSONAL_API_KEY');
      expect(text).toMatch(/cannot drain/);
      expect(text).toContain('Rows are preserved');
      expect(text).toContain('by hand');
      expect(text).toContain('docs/runbooks/posthog-deletion-drain.md');
      expect(text).not.toMatch(/drain once/);
    });
  });
});
