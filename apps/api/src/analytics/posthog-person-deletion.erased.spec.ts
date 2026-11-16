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
});
