import { model, models, Types } from 'mongoose';

import { SolanaAllowlistEntrySchema } from './solana-allowlist.schema';
import { SolanaAtaSponsorshipSchema } from './solana-ata-sponsorship.schema';
import {
  SOLANA_RECIPIENT_IN_USE,
  SolanaWalletBindingSchema,
} from './solana-wallet-binding.schema';
import {
  SolanaWithdrawChallenge,
  SolanaWithdrawChallengeSchema,
} from './solana-withdraw-challenge.schema';

/**
 * #2986 — the Solana rail's own collections (contract v0 §6.8). Their unique
 * indexes are on the rail's required-index list (SEC-11): a missing or weaker
 * one makes the rail config incomplete, so the exact keys, names, collation
 * and TTL are pinned here.
 */
const binary = { locale: 'simple' };

// Public test vectors from the contract (§4.6), not secrets.
const RECIPIENT = 'HupSGTuM8ra7TEsYhF4M2NuDt3iEPQVJv3WGnrtDg9D4';
const PAYOUT_ID =
  'c6a87a9e170995438a78874587cb95773a9fa752c5b1633c9e7ae23928c88021';
const NONCE = '75443685f715416cc93848184b356559';

describe('solana_withdraw_challenges', () => {
  const ChallengeModel =
    models.SolanaWithdrawChallengeContract ||
    model<SolanaWithdrawChallenge>(
      'SolanaWithdrawChallengeContract',
      SolanaWithdrawChallengeSchema.clone(),
    );

  function challenge(over: Record<string, unknown> = {}) {
    const issuedAtMs = Date.UTC(2026, 9, 2, 3, 4, 5, 678);
    return new ChallengeModel({
      user_id: new Types.ObjectId(),
      withdrawal_id: new Types.ObjectId(),
      payout_id: PAYOUT_ID,
      cluster: 'devnet',
      genesis_hash: RECIPIENT,
      program_id: RECIPIENT,
      usdc_mint: RECIPIENT,
      vault: RECIPIENT,
      vault_token_account: RECIPIENT,
      recipient: RECIPIENT,
      recipient_token_account: RECIPIENT,
      ata_sponsored: true,
      requested_minor: '15000',
      fee_minor: '1500',
      fee_policy_minor: '1500',
      fee_floor_minor: '1000',
      net_minor: '13500',
      value_minor: '13500',
      deducted_minor: '15000',
      remainder_minor: '0',
      payout_amount_atomic: '3972030',
      dust_policy: 'member_keeps_remainder',
      fx_source: 'exchangerate-api.com/v4/latest/USD',
      fx_raw: '33.98765432',
      fx_thb_per_usd_e8: '3398765432',
      fx_spread_bps: 0,
      fx_as_of: new Date(issuedAtMs - 60_000),
      fx_fetched_at: new Date(issuedAtMs),
      message: Buffer.from('message bytes', 'ascii'),
      domain: 'app-staging.gogocash.co',
      uri: 'https://app-staging.gogocash.co',
      nonce: NONCE,
      issued_at_ms: issuedAtMs,
      expiration_ms: issuedAtMs + 300_000,
      purge_at: new Date(issuedAtMs + 24 * 60 * 60 * 1000),
      ...over,
    });
  }

  it('uses its own collection', () => {
    expect(SolanaWithdrawChallengeSchema.get('collection')).toBe(
      'solana_withdraw_challenges',
    );
  });

  it('declares unique payout id and nonce, the per-user state lookup and the TTL purge', () => {
    expect(SolanaWithdrawChallengeSchema.indexes()).toEqual([
      [
        { payout_id: 1 },
        {
          name: 'uniq_solana_challenge_payout_id',
          unique: true,
          collation: binary,
        },
      ],
      [
        { nonce: 1 },
        {
          name: 'uniq_solana_challenge_nonce',
          unique: true,
          collation: binary,
        },
      ],
      [{ user_id: 1, state: 1 }, {}],
      [
        { purge_at: 1 },
        { name: 'ttl_solana_challenge_purge_at', expireAfterSeconds: 0 },
      ],
    ]);
  });

  it('is issued by default and validates a complete challenge', async () => {
    const doc = challenge();
    expect(doc.state).toBe('issued');
    await expect(doc.validate()).resolves.toBeUndefined();
  });

  it('keeps the recipient and message exactly as written', () => {
    const doc = challenge();
    expect(doc.recipient).toBe(RECIPIENT);
    expect(Buffer.from(doc.message)).toEqual(Buffer.from('message bytes'));
  });

  it.each([
    ['payout_id', PAYOUT_ID.toUpperCase()],
    ['nonce', NONCE.toUpperCase()],
    ['payout_amount_atomic', '0'],
    ['payout_amount_atomic', '18446744073709551616'],
    ['state', 'expired'],
    ['issued_at_ms', 1.5],
    ['cluster', 'testnet'],
  ])('rejects %s = %p', async (field, value) => {
    const error = (await challenge({ [field]: value })
      .validate()
      .catch((caught: unknown) => caught)) as { errors?: object };
    expect(Object.keys(error?.errors ?? {})).toEqual([field]);
  });

  // §6.1: a bigint is a decimal string with no sign, exponent, separator or
  // leading zero.
  it.each([
    'requested_minor',
    'fee_minor',
    'fee_policy_minor',
    'fee_floor_minor',
    'net_minor',
    'value_minor',
    'deducted_minor',
    'remainder_minor',
    'fx_thb_per_usd_e8',
  ])('holds %s to the decimal-string grammar', async (field) => {
    for (const value of ['1.5', '01', '-1', '1e4', ' 1', '1,000']) {
      const error = (await challenge({ [field]: value })
        .validate()
        .catch((caught: unknown) => caught)) as { errors?: object };
      expect({ value, paths: Object.keys(error?.errors ?? {}) }).toEqual({
        value,
        paths: [field],
      });
    }
    await expect(challenge({ [field]: '0' }).validate()).resolves.toBe(
      undefined,
    );
  });
});

describe('solana_wallet_bindings', () => {
  it('uses its own collection', () => {
    expect(SolanaWalletBindingSchema.get('collection')).toBe(
      'solana_wallet_bindings',
    );
  });

  it('binds one wallet to one member: unique recipient under binary collation, unique user', () => {
    expect(SolanaWalletBindingSchema.indexes()).toEqual([
      [
        { recipient: 1 },
        {
          name: 'uniq_solana_wallet_binding_recipient',
          unique: true,
          collation: binary,
        },
      ],
      [
        { user_id: 1 },
        { name: 'uniq_solana_wallet_binding_user_id', unique: true },
      ],
    ]);
  });

  it('exports the 409 code a duplicate recipient maps to', () => {
    expect(SOLANA_RECIPIENT_IN_USE).toBe('SOLANA_RECIPIENT_IN_USE');
  });

  it('never normalises the recipient', () => {
    const options = SolanaWalletBindingSchema.path('recipient').options;
    expect([options.lowercase, options.uppercase, options.trim]).toEqual([
      undefined,
      undefined,
      undefined,
    ]);
  });
});

describe('solana_ata_sponsorships', () => {
  it('sponsors at most one token account per member', () => {
    expect(SolanaAtaSponsorshipSchema.get('collection')).toBe(
      'solana_ata_sponsorships',
    );
    expect(SolanaAtaSponsorshipSchema.indexes()).toEqual([
      [
        { user_id: 1 },
        { name: 'uniq_solana_ata_sponsorship_user_id', unique: true },
      ],
    ]);
  });
});

describe('solana_allowlist', () => {
  it('holds at most one entry per member', () => {
    expect(SolanaAllowlistEntrySchema.get('collection')).toBe(
      'solana_allowlist',
    );
    expect(SolanaAllowlistEntrySchema.indexes()).toEqual([
      [{ user_id: 1 }, { name: 'uniq_solana_allowlist_user_id', unique: true }],
    ]);
  });
});
