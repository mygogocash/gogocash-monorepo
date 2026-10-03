import {
  isAllowlistWalletAcceptable,
  isRefusedSolanaRecipient,
} from './solana-recipient-rules';

// Public contract vectors: §5.4 test key 1, the devnet USDC mint and the
// placeholder program id (§2.3, §2.4). None is a real wallet.
const TEST_KEY_1 = 'HupSGTuM8ra7TEsYhF4M2NuDt3iEPQVJv3WGnrtDg9D4';
const DEVNET_MINT = '4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU';
const PLACEHOLDER_PROGRAM = 'HWNF2cvXybfAjLbw2pydi7sNFmTfYBjpEWNtY3BJfCje';
const RAIL = [PLACEHOLDER_PROGRAM, DEVNET_MINT];

/** The 8 encodings of §4.7 step 2, base58-encoded. */
const SMALL_ORDER = [
  '4uQeVj5tqViQh7yWWGStvkEG1Zmhx6uasJtWCJziofM',
  'Gx9dDNxzpALCowVuZb7pBceBLJugLA8sPa6TJDXrpfeW',
  '11111111111111111111111111111111',
  '11111111111111111111111111111113D',
  '3ctC68zTqpRDQShoondiQKDHwZDAUjRyxiPNdg8cD6Pe',
  '3ctC68zTqpRDQShoondiQKDHwZDAUjRyxiPNdg8cD6Rr',
  'EQAqmjhcsBQhpBv5GJkYgEB7emGHZNoo1j1yAjiFLNvD',
  'EQAqmjhcsBQhpBv5GJkYgEB7emGHZNoo1j1yAjiFLNxR',
];

describe('Solana recipient rules, offline half (contract v0 §7.1 step 6)', () => {
  it('accepts an ordinary wallet', () => {
    expect(isRefusedSolanaRecipient(TEST_KEY_1, RAIL)).toBe(false);
  });

  it.each(SMALL_ORDER)('refuses the small-order encoding %s', (key) => {
    expect(isRefusedSolanaRecipient(key, RAIL)).toBe(true);
  });

  it.each([
    ['System', '11111111111111111111111111111111'],
    ['Token', 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA'],
    ['Associated Token', 'ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL'],
  ])('refuses the %s program', (_label, key) => {
    expect(isRefusedSolanaRecipient(key, [])).toBe(true);
  });

  it('refuses the rail’s own accounts it is given', () => {
    expect(isRefusedSolanaRecipient(PLACEHOLDER_PROGRAM, RAIL)).toBe(true);
    expect(isRefusedSolanaRecipient(DEVNET_MINT, RAIL)).toBe(true);
    expect(isRefusedSolanaRecipient(DEVNET_MINT, [])).toBe(false);
  });

  it.each([
    ['lower-cased', TEST_KEY_1.toLowerCase()],
    ['with a trailing space', `${TEST_KEY_1} `],
    ['with an extra leading 1', `1${TEST_KEY_1}`],
    ['a 64-byte signature', '5'.repeat(88)],
    ['empty', ''],
  ])('refuses a value that is not strict base58: %s', (_label, value) => {
    expect(isRefusedSolanaRecipient(value, RAIL)).toBe(true);
  });
});

describe('the POST allowlist wallet rule per mode (contract v0 §7.3)', () => {
  it('devnet (user-only): the wallet must be absent', () => {
    expect(isAllowlistWalletAcceptable('devnet', undefined, RAIL)).toBe(true);
    expect(isAllowlistWalletAcceptable('devnet', TEST_KEY_1, RAIL)).toBe(false);
    expect(isAllowlistWalletAcceptable('devnet', null, RAIL)).toBe(false);
    expect(isAllowlistWalletAcceptable('devnet', '', RAIL)).toBe(false);
  });

  it('mainnet (pinned): the wallet is required and must pass the recipient rules', () => {
    expect(isAllowlistWalletAcceptable('mainnet', TEST_KEY_1, RAIL)).toBe(true);
    expect(isAllowlistWalletAcceptable('mainnet', undefined, RAIL)).toBe(false);
    expect(isAllowlistWalletAcceptable('mainnet', null, RAIL)).toBe(false);
    expect(isAllowlistWalletAcceptable('mainnet', 42, RAIL)).toBe(false);
    expect(isAllowlistWalletAcceptable('mainnet', { $gt: '' }, RAIL)).toBe(
      false,
    );
    expect(isAllowlistWalletAcceptable('mainnet', DEVNET_MINT, RAIL)).toBe(
      false,
    );
    expect(isAllowlistWalletAcceptable('mainnet', SMALL_ORDER[0], RAIL)).toBe(
      false,
    );
  });
});
