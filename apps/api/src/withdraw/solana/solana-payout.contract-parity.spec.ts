import { createHash } from 'node:crypto';

import {
  SOLANA_CLAIM_STATES,
  SOLANA_CLAIM_STATE_DISPLAY,
  SOLANA_CLUSTERS,
  SOLANA_GENESIS_HASHES,
  SOLANA_PAID_BY,
  SOLANA_PAYOUT_METHOD_ID,
  SOLANA_RELEASE_REJECTION_REASON,
  SOLANA_USDC_DECIMALS,
  SOLANA_USDC_MINTS,
  isSolanaClaimState,
  isSolanaCluster,
  isStrictSolanaBase58,
  solanaClaimDisplayState,
} from '@gogocash/contracts';
import * as sdk from '@gogocash/solana-cashback';

import {
  SOLANA_CLAIM_STATES as API_CLAIM_STATES,
  viewSolanaClaimState,
} from './solana-claim-state';

/**
 * `packages/contracts/src/solana-payout.ts` is the copy of the Solana payout
 * vocabulary that the app and the admin can import without pulling in
 * @solana/kit (contract v0 D-M5). The API's security checks use the vendored
 * SDK (contract section 5.4: one implementation, in the SDK). This spec fences
 * the two together: any value or validator verdict that differs between the
 * contracts package and the vendored SDK fails the build.
 *
 * The API's claim-state machine (solana-claim-state.ts, #2987) carries its own
 * copy of the section 8.1 list and the section 8.3 mapping. It is fenced here
 * too, so the app/admin vocabulary and the state machine cannot drift apart.
 */

/** Contract v0 section 8.3, transcribed row by row. */
const SECTION_8_3 = [
  ['reserved', 'processing', 'pending', 'reserved', false],
  ['sending', 'processing', 'pending', 'reserved', false],
  ['submitted', 'processing', 'pending', 'reserved', false],
  ['needs_review', 'processing', 'pending', 'reserved', false],
  ['finalized', 'paid', 'paid', 'settled', true],
  ['released', 'cancelled', 'rejected', 'released', true],
] as const;

const TEST_KEY_1 = 'HupSGTuM8ra7TEsYhF4M2NuDt3iEPQVJv3WGnrtDg9D4';
const TEST_KEY_1_SIGNATURE =
  '5EMWeLtCM3Bofpf5DHDq3fKbgWPk2C4SZYFq6vCkPd4kYXWJWeePWvJyvJ3yfrC1tSEGMNcPDiRdUHD4RVYfg5Ru';

/** Deterministic byte strings: sha256 chained from a fixed label (no clock, no RNG). */
function deterministicBytes(label: string, count: number, length: number) {
  const out: Uint8Array[] = [];
  let state = createHash('sha256').update(label).digest();
  for (let i = 0; i < count; i += 1) {
    const chunks: Buffer[] = [];
    while (Buffer.concat(chunks).length < length) {
      state = createHash('sha256').update(state).digest();
      chunks.push(state);
    }
    const bytes = Uint8Array.from(Buffer.concat(chunks).subarray(0, length));
    // Every 4th value gets leading zero bytes, the case base58 encodes as '1'.
    if (i % 4 === 0) bytes.fill(0, 0, (i % 3) + 1);
    out.push(bytes);
  }
  return out;
}

function mutations(value: string): string[] {
  return [
    value,
    value.toLowerCase(),
    value.toUpperCase(),
    `1${value}`,
    value.slice(1),
    `${value}1`,
    `${value}z`,
    ` ${value}`,
    `${value}\n`,
    `0${value.slice(1)}`,
    `O${value.slice(1)}`,
    `I${value.slice(1)}`,
    `l${value.slice(1)}`,
    `${value.slice(0, -1)}+`,
  ];
}

function corpus(): string[] {
  const values = new Set<string>([
    TEST_KEY_1,
    TEST_KEY_1_SIGNATURE,
    sdk.V0_PLACEHOLDER_PROGRAM_ID,
    sdk.TOKEN_PROGRAM_ADDRESS,
    sdk.ASSOCIATED_TOKEN_PROGRAM_ADDRESS,
    sdk.SYSTEM_PROGRAM_ADDRESS,
    sdk.BPF_LOADER_UPGRADEABLE_ADDRESS,
    sdk.COMPUTE_BUDGET_PROGRAM_ADDRESS,
    sdk.TOKEN_2022_PROGRAM_ADDRESS,
    ...Object.values(sdk.USDC_MINT),
    ...Object.values(sdk.GENESIS_HASH),
    sdk.encodeBase58(new Uint8Array(32)),
    sdk.encodeBase58(new Uint8Array(64)),
    sdk.encodeBase58(new Uint8Array(32).fill(0xff)),
    sdk.encodeBase58(new Uint8Array(64).fill(0xff)),
    sdk.encodeBase58(new Uint8Array(31).fill(0xff)),
    sdk.encodeBase58(new Uint8Array(33).fill(0x01)),
    '',
    '1',
    '11111111111111111111111111111111',
    '111111111111111111111111111111111',
  ]);
  for (const length of [31, 32, 33, 63, 64, 65]) {
    for (const bytes of deterministicBytes(`parity-${length}`, 24, length)) {
      values.add(sdk.encodeBase58(bytes));
    }
  }
  return [...values].flatMap(mutations);
}

describe('solana payout contract parity (contracts package vs vendored SDK)', () => {
  it("pins the payout method id 'solana_usdc'", () => {
    expect(SOLANA_PAYOUT_METHOD_ID).toBe('solana_usdc');
  });

  describe('clusters (contract section 2.1)', () => {
    it('lists the same cluster keys as the SDK', () => {
      expect([...SOLANA_CLUSTERS]).toEqual([...sdk.CLUSTERS]);
      expect([...SOLANA_CLUSTERS]).toEqual(['devnet', 'mainnet']);
    });

    it.each([
      ['devnet', true],
      ['mainnet', true],
      ['testnet', false],
      ['Devnet', false],
      ['mainnet-beta', false],
      [undefined, false],
    ])('isSolanaCluster(%s) is %s and agrees with the SDK', (value, ok) => {
      expect(isSolanaCluster(value)).toBe(ok);
      expect(sdk.isCluster(value)).toBe(ok);
    });

    it('pins the genesis hashes to the SDK values', () => {
      expect(SOLANA_GENESIS_HASHES).toEqual({ ...sdk.GENESIS_HASH });
      expect(SOLANA_GENESIS_HASHES).toEqual({
        devnet: 'EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG',
        mainnet: '5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d',
      });
    });
  });

  describe('USDC (contract section 2.3)', () => {
    it('pins the mints to the SDK values', () => {
      expect(SOLANA_USDC_MINTS).toEqual({ ...sdk.USDC_MINT });
      expect(SOLANA_USDC_MINTS).toEqual({
        devnet: '4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU',
        mainnet: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v',
      });
    });

    it('pins 6 decimals to the SDK value', () => {
      expect(SOLANA_USDC_DECIMALS).toBe(sdk.USDC_MINT_DECIMALS);
      expect(SOLANA_USDC_DECIMALS).toBe(6);
    });
  });

  describe('strict base58 validator (contract section 5.4)', () => {
    it('passes test key 1 and its signature', () => {
      expect(isStrictSolanaBase58(TEST_KEY_1, 32)).toBe(true);
      expect(isStrictSolanaBase58(TEST_KEY_1_SIGNATURE, 64)).toBe(true);
    });

    it.each([
      ['a 31-byte value', sdk.encodeBase58(new Uint8Array(31).fill(7))],
      ['a value with 0', `0${TEST_KEY_1.slice(1)}`],
      ['the lower-cased address', TEST_KEY_1.toLowerCase()],
      ['an extra leading 1', `1${TEST_KEY_1}`],
      ['a padded address', ` ${TEST_KEY_1}`],
    ])('fails %s', (_, value) => {
      expect(isStrictSolanaBase58(value, 32)).toBe(false);
    });

    it('fails non-strings and unsupported byte lengths', () => {
      for (const value of [null, undefined, 32, {}, [TEST_KEY_1]]) {
        expect(isStrictSolanaBase58(value, 32)).toBe(false);
      }
      expect(isStrictSolanaBase58(TEST_KEY_1, 33 as 32)).toBe(false);
    });

    it('gives the same verdict as the SDK on every corpus value, for 32 and 64 bytes', () => {
      const values = corpus();
      expect(values.length).toBeGreaterThan(1000);
      const disagreements: string[] = [];
      let accepted = 0;
      for (const value of values) {
        for (const n of [32, 64] as const) {
          const ours = isStrictSolanaBase58(value, n);
          if (ours !== sdk.isStrictBase58(value, n)) {
            disagreements.push(`${n}:${JSON.stringify(value)}`);
          }
          if (ours) accepted += 1;
        }
      }
      expect(disagreements).toEqual([]);
      // Not vacuous: the corpus holds both accepted and rejected values.
      expect(accepted).toBeGreaterThan(50);
      expect(accepted).toBeLessThan(values.length);
    });
  });

  describe('claim states (contract section 8)', () => {
    it('lists the six states in contract order', () => {
      expect([...SOLANA_CLAIM_STATES]).toEqual(
        SECTION_8_3.map(([state]) => state),
      );
    });

    it.each(SECTION_8_3)(
      '%s maps to display %s, ledger %s, balance %s, terminal %s',
      (state, displayState, ledgerStatus, balance, terminal) => {
        expect(SOLANA_CLAIM_STATE_DISPLAY[state]).toEqual({
          displayState,
          ledgerStatus,
          balance,
          terminal,
        });
        expect(solanaClaimDisplayState(state)).toBe(displayState);
        expect(isSolanaClaimState(state)).toBe(true);
      },
    );

    it('never invents a display state for an unknown value', () => {
      for (const value of ['pending', 'paid', 'FINALIZED', '', null, 7]) {
        expect(isSolanaClaimState(value)).toBe(false);
        expect(solanaClaimDisplayState(value)).toBeNull();
      }
    });

    it('pins the section 8.3 ledger annotations', () => {
      expect(SOLANA_PAID_BY).toBe('system:solana_reconciler');
      expect(SOLANA_RELEASE_REJECTION_REASON).toBe('solana_release_proven');
    });

    it('lists the same states, in the same order, as the API state machine', () => {
      expect([...API_CLAIM_STATES]).toEqual([...SOLANA_CLAIM_STATES]);
    });

    it.each(SECTION_8_3)(
      '%s has the same display, ledger and terminal view in the API state machine',
      (state) => {
        const contracts = SOLANA_CLAIM_STATE_DISPLAY[state];
        expect(viewSolanaClaimState(state)).toEqual({
          display_state: contracts.displayState,
          ledger_status: contracts.ledgerStatus,
          terminal: contracts.terminal,
        });
      },
    );

    it('fails when the vendored SDK starts exporting claim states, so the parity is wired then', () => {
      // The SDK at the vendored commit has no claim-state export; the contract
      // table above is the reference until it does.
      expect(
        Object.keys(sdk).filter((name) => /claim_?state/i.test(name)),
      ).toEqual([]);
    });
  });
});
