import { decodeVaultRoles, VAULT_ACCOUNT_SIZE } from './solana-vault-layout';

/** Contract §3.2 decode vector V1 (just initialized, fixture roles). */
const VAULT_V1 = Buffer.from(
  'd308e82b0298757701fe01063b442cb3912157f13a933d0134282d032b5ffecd01a2dbf1b7790608df002ea7ad9e88ce36000f85568c63289a49ddb5ad5c2e62d1ef6ee076f8cf409e6538c6bb1f73e0018299d2baa571fb466bbc997d040e1dfcef3a49b10e363542b95c2a0000000000000000000000000000000000000000000000000000000000000000c659a02bdcd91d24d2608551c37a158ca8fe04fde0365b347de421756e22f2b70a955ff259cacd683426a5247f00cc6d836abe6e88a776cf86397852dbd90c04404b4c0000000000002d310100000000f850000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000',
  'hex',
);

describe('decodeVaultRoles (contract §3.2)', () => {
  it('decodes the V1 vector at the frozen offsets, with pending_admin default as none', () => {
    expect(VAULT_V1).toHaveLength(VAULT_ACCOUNT_SIZE);
    expect(decodeVaultRoles(VAULT_V1)).toEqual({
      mint: '4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU',
      admin: 'DbT4Ga79iuKxMZaZu4uXwkwijdtVjHXU9eHKHDuLvgth',
      pendingAdmin: null,
      guardian: 'EMGzPrfWeBk7E8vyrorptmRVUHtSFMhVkQKQGNSz8fFk',
      claimAuthority: 'iKBifpskDNLCbcbVQgWiPYXToJGr4ou8gxsdU92W843',
    });
  });

  it('returns a non-default pending_admin', () => {
    const data = Buffer.from(VAULT_V1);
    data.fill(9, 108, 140);
    expect(decodeVaultRoles(data)?.pendingAdmin).toBe(
      'cGfHiC6Kgg3FpFZvgwGcswsCRtp4aBP2fzuXRQPizuN',
    );
  });

  it('refuses a wrong size or discriminator instead of reading roles from it', () => {
    expect(decodeVaultRoles(VAULT_V1.subarray(0, 323))).toBeNull();
    expect(
      decodeVaultRoles(Buffer.concat([VAULT_V1, Buffer.of(0)])),
    ).toBeNull();
    const wrongDiscriminator = Buffer.from(VAULT_V1);
    wrongDiscriminator[0] ^= 1;
    expect(decodeVaultRoles(wrongDiscriminator)).toBeNull();
  });
});
