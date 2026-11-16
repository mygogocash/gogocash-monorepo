import { Types } from 'mongoose';

import { expectPlainRow } from 'src/test-support/mongo-port-contract';
import type {
  PartnerCredentialPort,
  PartnerCredentialRow,
} from './partner-credential.port';

/** The contract every `PartnerCredentialPort` adapter keeps. */
export interface PartnerCredentialContractHarness {
  port(): PartnerCredentialPort;
  reset(): Promise<void>;
  /** Every stored row, read outside the port, with `_id`, without `__v`. */
  stored(): Promise<Array<Record<string, unknown>>>;
  brokenPort(): PartnerCredentialPort;
  /** Stores a row outside the port, with the given `created_at`. */
  store(row: PartnerCredentialRow, createdAt: Date): Promise<Types.ObjectId>;
}

const credential = (
  id: string,
  overrides: Partial<PartnerCredentialRow> = {},
): PartnerCredentialRow => ({
  partner_key: 'minipay',
  credential_id: id,
  env: 'sandbox',
  secret_hash: `hash-${id}`,
  secret_salt: `salt-${id}`,
  status: 'active',
  last_used_at: null,
  ...overrides,
});

export function describePartnerCredentialPortContract(
  name: string,
  harness: () => PartnerCredentialContractHarness,
): void {
  describe(`PartnerCredentialPort contract: ${name}`, () => {
    let h: PartnerCredentialContractHarness;
    beforeEach(async () => {
      h = harness();
      await h.reset();
    });

    it('lists the credentials of one partner newest first, filtered by env when one is given, and never returns the hash or salt', async () => {
      await h.store(credential('old'), new Date('2026-11-01T00:00:00Z'));
      await h.store(
        credential('new', { env: 'live' }),
        new Date('2026-11-03T00:00:00Z'),
      );
      await h.store(credential('mid'), new Date('2026-11-02T00:00:00Z'));
      await h.store(
        credential('other', { partner_key: 'p2' }),
        new Date('2026-11-04T00:00:00Z'),
      );
      const all = await h.port().listForPartner('minipay');
      expectPlainRow(all);
      expect(all.map((r) => r.credential_id)).toEqual(['new', 'mid', 'old']);
      const sandbox = await h.port().listForPartner('minipay', 'sandbox');
      expect(sandbox.map((r) => r.credential_id)).toEqual(['mid', 'old']);
      for (const row of all) {
        expect(row).not.toHaveProperty('secret_hash');
        expect(row).not.toHaveProperty('secret_salt');
      }
      await expect(h.port().listForPartner('nobody')).resolves.toEqual([]);
    });

    it('counts only active credentials of the exact partner and env', async () => {
      const at = new Date('2026-11-01T00:00:00Z');
      await h.store(credential('a'), at);
      await h.store(credential('b'), at);
      await h.store(credential('c', { status: 'revoked' }), at);
      await h.store(credential('d', { env: 'live' }), at);
      await h.store(credential('e', { partner_key: 'p2' }), at);
      await expect(h.port().countActive('minipay', 'sandbox')).resolves.toBe(2);
      await expect(h.port().countActive('minipay', 'live')).resolves.toBe(1);
      await expect(h.port().countActive('nobody', 'live')).resolves.toBe(0);
    });

    it('adds a credential and returns it as stored, with its id and created_at', async () => {
      const row = await h.port().insert(credential('c1'));
      expectPlainRow(row);
      expect(row).toEqual(
        expect.objectContaining({
          partner_key: 'minipay',
          credential_id: 'c1',
          env: 'sandbox',
          status: 'active',
          last_used_at: null,
        }),
      );
      expect(row._id).toBeInstanceOf(Types.ObjectId);
      expect(row.created_at).toBeInstanceOf(Date);
      const [stored] = await h.stored();
      expect(stored).toEqual(
        expect.objectContaining({
          credential_id: 'c1',
          secret_hash: 'hash-c1',
          secret_salt: 'salt-c1',
        }),
      );
    });

    it('refuses a second credential with the same id as a failure, and keeps the first', async () => {
      await h.port().insert(credential('c1'));
      await expect(
        h.port().insert(credential('c1', { partner_key: 'p2' })),
      ).rejects.toThrow();
      expect(await h.stored()).toHaveLength(1);
    });

    it('lets the schema refuse an env it does not know', async () => {
      await expect(
        h.port().insert(credential('c1', { env: 'prod' as never })),
      ).rejects.toThrow();
    });

    it('finds a credential by id WITH its hash and salt for verification, and null for an unknown id', async () => {
      await h.store(credential('c1', { status: 'revoked' }), new Date());
      const row = await h.port().findForVerify('c1');
      expectPlainRow(row);
      expect(row).toEqual(
        expect.objectContaining({
          credential_id: 'c1',
          partner_key: 'minipay',
          env: 'sandbox',
          status: 'revoked',
          secret_hash: 'hash-c1',
          secret_salt: 'salt-c1',
        }),
      );
      await expect(h.port().findForVerify('nope')).resolves.toBeNull();
    });

    it('sets last_used_at on one credential only, and a missing one is a no-op', async () => {
      await h.store(credential('c1'), new Date());
      await h.store(credential('c2'), new Date());
      const at = new Date('2026-11-09T01:02:03.004Z');
      await h.port().touchLastUsed('c1', at);
      await expect(h.port().touchLastUsed('nope', at)).resolves.toBeUndefined();
      const rows = await h.stored();
      expect(rows.find((r) => r.credential_id === 'c1')?.last_used_at).toEqual(
        at,
      );
      expect(
        rows.find((r) => r.credential_id === 'c2')?.last_used_at,
      ).toBeNull();
    });

    it('finds a credential by exact partner and id without its hash, and null for another partner', async () => {
      await h.store(credential('c1'), new Date());
      const row = await h.port().findByPartnerAndId('minipay', 'c1');
      expectPlainRow(row);
      expect(row).toEqual(
        expect.objectContaining({ credential_id: 'c1', status: 'active' }),
      );
      expect(row).not.toHaveProperty('secret_hash');
      await expect(h.port().findByPartnerAndId('p2', 'c1')).resolves.toBeNull();
      await expect(
        h.port().findByPartnerAndId('minipay', 'nope'),
      ).resolves.toBeNull();
    });

    it('revokes by setting only the status, again and again, and a missing row is a no-op', async () => {
      const id = await h.store(
        credential('c1'),
        new Date('2026-11-01T00:00:00Z'),
      );
      const [before] = await h.stored();
      await h.port().markRevoked(id);
      await h.port().markRevoked(id);
      await expect(
        h.port().markRevoked(new Types.ObjectId()),
      ).resolves.toBeUndefined();
      const [after] = await h.stored();
      expect(after).toEqual({ ...before, status: 'revoked' });
    });

    it('throws from every method when the database fails, never an empty answer, zero or null', async () => {
      const port = h.brokenPort();
      await expect(port.listForPartner('minipay')).rejects.toThrow();
      await expect(port.countActive('minipay', 'live')).rejects.toThrow();
      await expect(port.insert(credential('c1'))).rejects.toThrow();
      await expect(port.findForVerify('c1')).rejects.toThrow();
      await expect(port.touchLastUsed('c1', new Date())).rejects.toThrow();
      await expect(port.findByPartnerAndId('minipay', 'c1')).rejects.toThrow();
      await expect(port.markRevoked(new Types.ObjectId())).rejects.toThrow();
    });
  });
}
