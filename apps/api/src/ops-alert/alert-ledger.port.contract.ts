import type { AlertLedgerClaim, AlertLedgerPort } from './alert-ledger.port';

/**
 * The contract every `AlertLedgerPort` adapter keeps (#6401 Part 4).
 * The MongoDB adapter runs it now; a Postgres adapter runs the same suite.
 *
 * A store failure rejects with an error whose message is not the unfinished-port
 * sentinel. A fulfilled promise fails this helper, so an adapter that swallows
 * the store error cannot pass. The red run points the port at a stub that
 * throws that sentinel, so those tests fail on the assertion until a real
 * adapter is wired. Data is synthetic.
 */
const UNBUILT_PORT_SENTINEL = 'alert-ledger port is not built';

export interface AlertLedgerContractHarness {
  port(): AlertLedgerPort;
  reset(): Promise<void>;
  /** Every delivery row, read outside the port, without `__v`. */
  stored(): Promise<Array<Record<string, unknown>>>;
  /** Inserts one row outside the port, so a keyless document can already exist. */
  store(row: Record<string, unknown>): Promise<void>;
  brokenPort(): AlertLedgerPort;
}

const CLAIM: AlertLedgerClaim = {
  event_key: 'ops.conversion.save_failed',
  recipient: 'ops@example.test',
  channel: 'email',
  idempotency_key: 'ops.conversion.save_failed:email:occ-1',
};

const OTHER: AlertLedgerClaim = {
  ...CLAIM,
  event_key: 'ops.daily_report',
  idempotency_key: 'ops.daily_report:email:2026-11-16',
};

const SENT_AT = new Date('2026-11-16T05:00:00.000Z');

async function expectStoreFailure(run: () => Promise<unknown>): Promise<void> {
  const pending = run();
  await expect(pending).rejects.toBeInstanceOf(Error);
  await pending.catch((caught: unknown) => {
    expect(caught).toBeInstanceOf(Error);
    expect((caught as Error).message).not.toContain(UNBUILT_PORT_SENTINEL);
  });
}

export function describeAlertLedgerPortContract(
  name: string,
  harness: () => AlertLedgerContractHarness,
): void {
  describe(`AlertLedgerPort contract: ${name}`, () => {
    let h: AlertLedgerContractHarness;
    beforeEach(async () => {
      h = harness();
      await h.reset();
    });

    describe('claim', () => {
      it('inserts one claimed row and omits batch_size when the caller omitted it', async () => {
        await expect(h.port().claim(CLAIM)).resolves.toBe('claimed');
        const rows = await h.stored();
        expect(rows).toHaveLength(1);
        expect(rows[0]).toEqual(
          expect.objectContaining({
            event_key: CLAIM.event_key,
            recipient: CLAIM.recipient,
            channel: 'email',
            idempotency_key: CLAIM.idempotency_key,
            status: 'claimed',
          }),
        );
        expect(rows[0].batch_size).toBeUndefined();
        expect(rows[0].createdAt).toBeInstanceOf(Date);
        expect(rows[0].updatedAt).toBeInstanceOf(Date);
      });

      it('stores batch_size when the caller set it', async () => {
        await expect(h.port().claim({ ...CLAIM, batch_size: 4 })).resolves.toBe(
          'claimed',
        );
        const [row] = await h.stored();
        expect(row.batch_size).toBe(4);
        expect(row.status).toBe('claimed');
      });

      it('the same key claimed twice gives duplicate and leaves the first row', async () => {
        const port = h.port();
        await expect(port.claim(CLAIM)).resolves.toBe('claimed');
        await expect(
          port.claim({
            ...CLAIM,
            batch_size: 9,
            recipient: 'other@example.test',
          }),
        ).resolves.toBe('duplicate');
        const rows = await h.stored();
        expect(rows).toHaveLength(1);
        expect(rows[0].recipient).toBe(CLAIM.recipient);
        expect(rows[0].batch_size).toBeUndefined();
        expect(rows[0].status).toBe('claimed');
      });

      it('keyless rows never collide', async () => {
        // The document requires a key, so `claim` cannot write these. They are
        // stored the way a row without a usable key can exist, and the partial
        // unique index must let every one of them in.
        await h.store({
          event_key: 'ops.conversion.save_failed',
          recipient: 'ops@example.test',
          channel: 'email',
          status: 'claimed',
        });
        await h.store({
          event_key: 'ops.conversion.save_failed',
          recipient: 'ops@example.test',
          channel: 'email',
          status: 'claimed',
          idempotency_key: '',
        });
        await h.store({
          event_key: 'ops.daily_report',
          recipient: 'other@example.test',
          channel: 'email',
          status: 'claimed',
          idempotency_key: '',
        });
        const rows = await h.stored();
        expect(rows).toHaveLength(3);
        expect(rows.filter((row) => row.idempotency_key === '')).toHaveLength(
          2,
        );
        expect(rows.filter((row) => !('idempotency_key' in row))).toHaveLength(
          1,
        );
      });

      it('an empty key is refused and is not a duplicate', async () => {
        const port = h.port();
        await expectStoreFailure(() =>
          port.claim({ ...CLAIM, idempotency_key: '' }),
        );
      });

      it('throws when the database fails, and does not answer duplicate', async () => {
        await expectStoreFailure(() => h.brokenPort().claim(CLAIM));
      });
    });

    describe('marks', () => {
      it('the failed and sent marks touch only their own key', async () => {
        const port = h.port();
        await port.claim(CLAIM);
        await port.claim(OTHER);
        await port.markFailed(CLAIM.idempotency_key, 'network');
        await port.markSent(OTHER.idempotency_key, 'msg-9', SENT_AT);
        const rows = await h.stored();
        const failed = rows.find(
          (row) => row.idempotency_key === CLAIM.idempotency_key,
        );
        const sent = rows.find(
          (row) => row.idempotency_key === OTHER.idempotency_key,
        );
        expect(failed).toEqual(
          expect.objectContaining({
            status: 'failed',
            provider_error_kind: 'network',
          }),
        );
        expect(failed?.provider_message_id).toBeUndefined();
        expect(failed?.sent_at).toBeUndefined();
        expect(sent).toEqual(
          expect.objectContaining({
            status: 'sent',
            provider_message_id: 'msg-9',
            sent_at: SENT_AT,
          }),
        );
        expect(sent?.provider_error_kind).toBeUndefined();
      });

      it('a failed mark throws when the database fails, and does not answer duplicate', async () => {
        await expectStoreFailure(() =>
          h.brokenPort().markFailed(CLAIM.idempotency_key, 'network'),
        );
      });

      it('a sent mark throws when the database fails, and does not answer duplicate', async () => {
        await expectStoreFailure(() =>
          h.brokenPort().markSent(CLAIM.idempotency_key, 'msg-9', SENT_AT),
        );
      });
    });
  });
}
