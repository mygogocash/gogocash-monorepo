import { captureEveryLog } from 'src/test-support/capture-every-log';

import { MongoAlertDigestsAdapter } from './alert-digests.mongo.adapter';
import { OpsAlertRecipientsService } from './ops-alert-recipients.service';

/**
 * Who actually receives an alert.
 *
 * The shared ops mailbox is a FLOOR, never a fallback: it is copied on every
 * alert whatever the role lookup returns. An alert that vanished because a
 * database read failed would be the worst possible failure for a system whose
 * whole job is telling someone that something needs attention.
 */
describe('OpsAlertRecipientsService', () => {
  const SHARED = 'info@gogocash.co';

  /**
   * The mock APPLIES the role filter rather than returning every row. A mock
   * that ignores the query cannot fail when the query is wrong, which is the
   * whole thing these tests exist to check.
   */
  function build(admins: Record<string, unknown>[]) {
    const find = jest.fn((filter: { role?: { $in?: string[] } }) => {
      const wanted = filter?.role?.$in ?? [];
      const rows = admins.filter((a) => wanted.includes(String(a.role)));
      return { select: () => ({ lean: jest.fn().mockResolvedValue(rows) }) };
    });
    const service = new OpsAlertRecipientsService(
      new MongoAlertDigestsAdapter(
        {} as never,
        {} as never,
        {} as never,
        { find } as never,
      ),
    );
    return { service, find };
  }

  it('copies the role holders alongside the shared mailbox', async () => {
    const { service } = build([
      { email: 'boss@gogocash.co', role: 'super_admin' },
      { email: 'ops@gogocash.co', role: 'admin' },
    ]);

    await expect(
      service.recipientsFor('ops.offers.pending_review_batch', SHARED),
    ).resolves.toEqual([SHARED, 'boss@gogocash.co', 'ops@gogocash.co']);
  });

  /**
   * Scheduler faults are super-admin only, so the approver tier is not copied.
   *
   * This used withdrawals until the operator opened those to the Admin tier on
   * 2026-09-03. It is repointed rather than deleted: a narrow audience must
   * still actually exclude, or the total map would be decoration.
   */
  it('excludes a role the alert is not addressed to', async () => {
    const { service } = build([
      { email: 'boss@gogocash.co', role: 'super_admin' },
      { email: 'ops@gogocash.co', role: 'admin' },
    ]);

    await expect(
      service.recipientsFor('ops.scheduler.heartbeat_stale', SHARED),
    ).resolves.toEqual([SHARED, 'boss@gogocash.co']);
  });

  /** Withdrawals reach both approval tiers, amended by the operator 2026-09-03. */
  it('copies both approval tiers on a withdrawal', async () => {
    const { service } = build([
      { email: 'boss@gogocash.co', role: 'super_admin' },
      { email: 'ops@gogocash.co', role: 'admin' },
    ]);

    await expect(
      service.recipientsFor('ops.withdrawal.requested', SHARED),
    ).resolves.toEqual([SHARED, 'boss@gogocash.co', 'ops@gogocash.co']);
  });

  /**
   * Both role vocabularies exist in the data: invited admins carry the console
   * words, older accounts carry the API words. Matching only one silently drops
   * half the recipients.
   */
  it('matches the console and API spellings of a role', async () => {
    const { service } = build([
      { email: 'ui@gogocash.co', role: 'super_admin' },
      { email: 'api@gogocash.co', role: 'superadmin' },
    ]);

    await expect(
      service.recipientsFor('ops.withdrawal.requested', SHARED),
    ).resolves.toEqual([SHARED, 'ui@gogocash.co', 'api@gogocash.co']);
  });

  it('never sends the same person two copies', async () => {
    const { service } = build([
      { email: SHARED, role: 'super_admin' },
      { email: 'BOSS@gogocash.co', role: 'super_admin' },
      { email: 'boss@gogocash.co', role: 'superadmin' },
    ]);

    await expect(
      service.recipientsFor('ops.withdrawal.requested', SHARED),
    ).resolves.toEqual([SHARED, 'BOSS@gogocash.co']);
  });

  /** The floor holds when nobody matches. */
  it('still sends to the shared mailbox when no admin holds the role', async () => {
    const { service } = build([
      { email: 'viewer@gogocash.co', role: 'viewer' },
    ]);

    await expect(
      service.recipientsFor('ops.withdrawal.requested', SHARED),
    ).resolves.toEqual([SHARED]);
  });

  /**
   * The floor holds when the lookup THROWS. An alert must never be lost to a
   * database problem — that is a monitoring gap dressed as working software.
   */
  it('still sends to the shared mailbox when the lookup fails', async () => {
    const find = jest.fn(() => {
      throw new Error('mongo down');
    });
    const service = new OpsAlertRecipientsService(
      new MongoAlertDigestsAdapter(
        {} as never,
        {} as never,
        {} as never,
        { find } as never,
      ),
    );

    await expect(
      service.recipientsFor('ops.withdrawal.requested', SHARED),
    ).resolves.toEqual([SHARED]);
  });

  it('skips rows with no usable address', async () => {
    const { service } = build([
      { email: '   ', role: 'super_admin' },
      { email: 'not-an-email', role: 'super_admin' },
      { role: 'super_admin' },
      { email: 'ok@gogocash.co', role: 'super_admin' },
    ]);

    await expect(
      service.recipientsFor('ops.withdrawal.requested', SHARED),
    ).resolves.toEqual([SHARED, 'ok@gogocash.co']);
  });

  /** Reads only what it needs — never the whole admin record. */
  it('asks only for the roles this alert is addressed to', async () => {
    const { service, find } = build([]);
    await service.recipientsFor('ops.scheduler.heartbeat_stale', SHARED);

    expect(find).toHaveBeenCalledWith({
      role: { $in: ['superadmin', 'super_admin'] },
    });
  });

  describe('what it logs (#6401 Part 9)', () => {
    it('logs nothing on any channel when it finds the admins, and never an address', async () => {
      const { service } = build([
        { email: 'boss@gogocash.co', role: 'super_admin' },
        { email: 'ops@gogocash.co', role: 'admin' },
      ]);
      const capture = captureEveryLog();
      try {
        await service.recipientsFor('ops.withdrawal.requested', SHARED);

        expect(capture.calls).toEqual([]);
        expect(capture.writes).toEqual([]);
        expect(capture.dump()).not.toContain('boss@gogocash.co');
        expect(capture.dump()).not.toContain('ops@gogocash.co');
      } finally {
        capture.restore();
      }
    });

    it.each<[string, () => unknown]>([
      [
        'the read throws at once',
        () => {
          throw new Error('mongo down');
        },
      ],
      [
        'the read rejects',
        () => ({
          select: () => ({
            lean: async () => {
              throw new Error('mongo down');
            },
          }),
        }),
      ],
    ])(
      'logs one warning with the reason when %s, and nothing else on any channel',
      async (_label, find) => {
        const service = new OpsAlertRecipientsService(
          new MongoAlertDigestsAdapter(
            {} as never,
            {} as never,
            {} as never,
            { find } as never,
          ),
        );
        const capture = captureEveryLog();
        try {
          await expect(
            service.recipientsFor('ops.withdrawal.requested', SHARED),
          ).resolves.toEqual([SHARED]);

          expect(capture.calls).toEqual([
            {
              via: 'Logger.prototype.warn',
              args: [
                'Could not resolve role recipients for ops.withdrawal.requested; sending to the shared mailbox only: mongo down',
              ],
            },
          ]);
          expect(capture.writes).toEqual([]);
        } finally {
          capture.restore();
        }
      },
    );
  });
});
