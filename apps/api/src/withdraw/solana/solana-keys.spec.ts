import { createHash, generateKeyPairSync } from 'node:crypto';

import { decodeStrictBase58, encodeBase58 } from './solana-base58';
import {
  BPF_LOADER_UPGRADEABLE_ID,
  SOLANA_CLUSTER_PINS,
  SOLANA_SIWS_PINS,
} from './solana-cluster-pins';
import {
  deriveVaultAddress,
  ed25519PublicKeyFromSeed,
  findProgramAddress,
  isOnEd25519Curve,
} from './solana-keys';

const PLACEHOLDER_PROGRAM = 'HWNF2cvXybfAjLbw2pydi7sNFmTfYBjpEWNtY3BJfCje';
const key = (value: string) => decodeStrictBase58(value, 32)!;

describe('cluster pins (contract §2, §4.4, §7.7)', () => {
  it('pins the §2.1 genesis hashes and the §2.3 classic USDC mints', () => {
    expect(SOLANA_CLUSTER_PINS.devnet.genesisHash).toBe(
      'EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG',
    );
    expect(SOLANA_CLUSTER_PINS.mainnet.genesisHash).toBe(
      '5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d',
    );
    expect(SOLANA_CLUSTER_PINS.devnet.usdcMint).toBe(
      '4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU',
    );
    expect(SOLANA_CLUSTER_PINS.mainnet.usdcMint).toBe(
      'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v',
    );
  });

  it('pins the v0 placeholder on devnet, which is base58(sha256(label)), and no mainnet id', () => {
    expect(SOLANA_CLUSTER_PINS.devnet.programId).toBe(PLACEHOLDER_PROGRAM);
    expect(
      encodeBase58(
        createHash('sha256')
          .update('gogocash_cashback placeholder program id v0')
          .digest(),
      ),
    ).toBe(PLACEHOLDER_PROGRAM);
    expect(SOLANA_CLUSTER_PINS.mainnet.programId).toBeNull();
  });

  it('keeps every pinned key a strict 32-byte base58 value', () => {
    const pinned = [
      BPF_LOADER_UPGRADEABLE_ID,
      ...Object.values(SOLANA_CLUSTER_PINS).flatMap((pin) =>
        [pin.genesisHash, pin.usdcMint, pin.programId].filter(
          (value): value is string => value !== null,
        ),
      ),
    ];
    for (const value of pinned) {
      expect({ value, strict: decodeStrictBase58(value, 32) !== null }).toEqual(
        { value, strict: true },
      );
    }
  });

  it('pins the §4.4 SIWS rows', () => {
    expect(SOLANA_SIWS_PINS).toEqual({
      staging: {
        domain: 'app-staging.gogocash.co',
        uri: 'https://app-staging.gogocash.co',
      },
      production: {
        domain: 'app.gogocash.co',
        uri: 'https://app.gogocash.co',
      },
    });
  });
});

describe('ed25519PublicKeyFromSeed', () => {
  it('derives the same public key node:crypto generated for the seed', () => {
    const { privateKey, publicKey } = generateKeyPairSync('ed25519');
    const seed = Buffer.from(
      privateKey.export({ format: 'jwk' }).d!,
      'base64url',
    );
    const expected = Buffer.from(
      publicKey.export({ format: 'jwk' }).x!,
      'base64url',
    );

    expect(Buffer.from(ed25519PublicKeyFromSeed(seed))).toEqual(expected);
  });

  it('refuses a seed that is not exactly 32 bytes', () => {
    expect(() => ed25519PublicKeyFromSeed(new Uint8Array(31))).toThrow(
      'seed must be 32 bytes',
    );
  });
});

describe('program-derived addresses (contract §2.4 vectors)', () => {
  it('derives the placeholder ProgramData address under the upgradeable loader', () => {
    const [address, bump] = findProgramAddress(
      [key(PLACEHOLDER_PROGRAM)],
      key(BPF_LOADER_UPGRADEABLE_ID),
    );
    expect(encodeBase58(address)).toBe(
      '5TKnZEGM435amgcnJX53LoPoiTsYA3yxUMFmd6UvLF7g',
    );
    expect(bump).toBe(254);
  });

  it('derives the devnet and mainnet-mint vaults', () => {
    expect(
      deriveVaultAddress(
        PLACEHOLDER_PROGRAM,
        SOLANA_CLUSTER_PINS.devnet.usdcMint,
      ),
    ).toBe('4CyfLznBBXqSvKhsLTXgRiqHX5NoxeAe7eaMjfKVsWNG');
    expect(
      deriveVaultAddress(
        PLACEHOLDER_PROGRAM,
        SOLANA_CLUSTER_PINS.mainnet.usdcMint,
      ),
    ).toBe('2eDusayXKM6xkoo86HM2iYjVuJtizTwAL9qvrFpZTinb');
  });

  it('derives the receipt vector, whose canonical bump is below 255', () => {
    const [address, bump] = findProgramAddress(
      [
        Buffer.from('receipt'),
        key('4CyfLznBBXqSvKhsLTXgRiqHX5NoxeAe7eaMjfKVsWNG'),
        Buffer.from(
          'c6a87a9e170995438a78874587cb95773a9fa752c5b1633c9e7ae23928c88021',
          'hex',
        ),
      ],
      key(PLACEHOLDER_PROGRAM),
    );
    expect(encodeBase58(address)).toBe(
      '3abi6WfgCceNoMX3Gq5HcqhBePA6T6oNuy7ahhWUQNJR',
    );
    expect(bump).toBe(251);
  });

  it('treats a real public key as on the curve and a PDA as off it', () => {
    const { publicKey } = generateKeyPairSync('ed25519');
    const raw = Buffer.from(
      publicKey.export({ format: 'jwk' }).x!,
      'base64url',
    );
    expect(isOnEd25519Curve(raw)).toBe(true);
    expect(
      isOnEd25519Curve(key('4CyfLznBBXqSvKhsLTXgRiqHX5NoxeAe7eaMjfKVsWNG')),
    ).toBe(false);
  });

  it('returns null for a vault when an input is not a strict key', () => {
    expect(deriveVaultAddress(null, SOLANA_CLUSTER_PINS.devnet.usdcMint)).toBe(
      null,
    );
    expect(deriveVaultAddress(PLACEHOLDER_PROGRAM.toLowerCase(), 'x')).toBe(
      null,
    );
  });
});
