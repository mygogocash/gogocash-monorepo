import { decryptHmacSecret, encryptHmacSecret } from './partner-crypto';
import {
  rotatePartnerSigningKek,
  type PartnerCredentialKekRow,
  type PartnerCredentialKekStore,
} from './partner-kek-rotation';

describe('rotatePartnerSigningKek', () => {
  const originalKek = process.env.PARTNER_SIGNING_KEK;
  const originalPreviousKek = process.env.PARTNER_SIGNING_KEK_PREVIOUS;

  afterEach(() => {
    if (originalKek === undefined) {
      delete process.env.PARTNER_SIGNING_KEK;
    } else {
      process.env.PARTNER_SIGNING_KEK = originalKek;
    }
    if (originalPreviousKek === undefined) {
      delete process.env.PARTNER_SIGNING_KEK_PREVIOUS;
    } else {
      process.env.PARTNER_SIGNING_KEK_PREVIOUS = originalPreviousKek;
    }
  });

  function createMemoryStore(
    initialRows: PartnerCredentialKekRow[],
    options?: { concurrentConflictIds?: Set<string> },
  ): {
    store: PartnerCredentialKekStore;
    rows: Map<string, PartnerCredentialKekRow>;
    updates: Array<{ id: string; nextEncrypted: string }>;
  } {
    const rows = new Map(initialRows.map((row) => [row.id, { ...row }]));
    const updates: Array<{ id: string; nextEncrypted: string }> = [];
    const store: PartnerCredentialKekStore = {
      async listEncryptedCredentials() {
        return [...rows.values()].map((row) => ({ ...row }));
      },
      async updateEncryptedSecret(id, previousEncrypted, nextEncrypted) {
        if (options?.concurrentConflictIds?.has(id)) {
          return false;
        }
        const current = rows.get(id);
        if (!current || current.hmacSecretEncrypted !== previousEncrypted) {
          return false;
        }
        current.hmacSecretEncrypted = nextEncrypted;
        updates.push({ id, nextEncrypted });
        return true;
      },
    };
    return { store, rows, updates };
  }

  it('fails closed when PARTNER_SIGNING_KEK is missing or invalid', async () => {
    delete process.env.PARTNER_SIGNING_KEK;
    delete process.env.PARTNER_SIGNING_KEK_PREVIOUS;
    const { store } = createMemoryStore([]);
    await expect(
      rotatePartnerSigningKek(store, { apply: false }),
    ).rejects.toThrow(/PARTNER_SIGNING_KEK/);
  });

  it('dry-run counts rows without mutating the store and never leaks secrets', async () => {
    const oldKek = 'a'.repeat(64);
    const newKek = 'b'.repeat(64);
    const foreignKek = 'c'.repeat(64);

    process.env.PARTNER_SIGNING_KEK = oldKek;
    const oldEnvelope = encryptHmacSecret('secret-old');

    process.env.PARTNER_SIGNING_KEK = foreignKek;
    const foreignEnvelope = encryptHmacSecret('secret-foreign');

    process.env.PARTNER_SIGNING_KEK = newKek;
    const currentEnvelope = encryptHmacSecret('secret-current');

    process.env.PARTNER_SIGNING_KEK_PREVIOUS = oldKek;

    const { store, rows, updates } = createMemoryStore([
      {
        id: '1',
        credentialId: 'pk_old',
        partnerKey: 'acme',
        env: 'live',
        hmacSecretEncrypted: oldEnvelope,
      },
      {
        id: '2',
        credentialId: 'pk_cur',
        partnerKey: 'acme',
        env: 'sandbox',
        hmacSecretEncrypted: currentEnvelope,
      },
      {
        id: '3',
        credentialId: 'pk_bad',
        partnerKey: 'beta',
        env: 'live',
        hmacSecretEncrypted: foreignEnvelope,
      },
    ]);

    const report = await rotatePartnerSigningKek(store, { apply: false });
    expect(report.apply).toBe(false);
    expect(report.total).toBe(3);
    expect(report.alreadyCurrent).toBe(1);
    expect(report.wouldReencrypt).toBe(1);
    expect(report.reencrypted).toBe(0);
    expect(report.failed).toBe(1);
    expect(report.failures).toHaveLength(1);
    expect(report.failures[0]!.credentialId).toBe('pk_bad');
    expect(updates).toHaveLength(0);
    expect(rows.get('1')!.hmacSecretEncrypted).toBe(oldEnvelope);

    const serialized = JSON.stringify(report);
    expect(serialized).not.toContain(oldKek);
    expect(serialized).not.toContain(newKek);
    expect(serialized).not.toContain('secret-old');
    expect(serialized).not.toContain('secret-foreign');
  });

  it('apply re-encrypts previous-KEK rows under current KEK via CAS and tracks concurrent skips', async () => {
    const oldKek = 'a'.repeat(64);
    const newKek = 'b'.repeat(64);

    process.env.PARTNER_SIGNING_KEK = oldKek;
    const oldEnvelope1 = encryptHmacSecret('secret-1');
    const oldEnvelope2 = encryptHmacSecret('secret-2');

    process.env.PARTNER_SIGNING_KEK = newKek;
    const currentEnvelope = encryptHmacSecret('secret-current');

    process.env.PARTNER_SIGNING_KEK_PREVIOUS = oldKek;

    const { store, rows, updates } = createMemoryStore(
      [
        {
          id: '1',
          credentialId: 'pk_1',
          partnerKey: 'acme',
          env: 'live',
          hmacSecretEncrypted: oldEnvelope1,
        },
        {
          id: '2',
          credentialId: 'pk_2',
          partnerKey: 'acme',
          env: 'sandbox',
          hmacSecretEncrypted: oldEnvelope2,
        },
        {
          id: '3',
          credentialId: 'pk_3',
          partnerKey: 'acme',
          env: 'live',
          hmacSecretEncrypted: currentEnvelope,
        },
      ],
      { concurrentConflictIds: new Set(['2']) },
    );

    const report = await rotatePartnerSigningKek(store, { apply: true });
    expect(report).toEqual({
      apply: true,
      total: 3,
      alreadyCurrent: 1,
      wouldReencrypt: 0,
      reencrypted: 1,
      skippedConcurrent: 1,
      failed: 0,
      failures: [],
    });
    expect(updates).toHaveLength(1);
    expect(updates[0]!.id).toBe('1');

    // Removing PARTNER_SIGNING_KEK_PREVIOUS leaves the rotated row readable.
    delete process.env.PARTNER_SIGNING_KEK_PREVIOUS;
    expect(decryptHmacSecret(rows.get('1')!.hmacSecretEncrypted)).toBe(
      'secret-1',
    );
    expect(decryptHmacSecret(rows.get('3')!.hmacSecretEncrypted)).toBe(
      'secret-current',
    );
  });
});
