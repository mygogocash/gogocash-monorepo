import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Allow } from 'class-validator';

/**
 * #3123 — bodies of the two allowlist routes (contract v0 §7.3).
 *
 * The global ValidationPipe runs with `whitelist` and `forbidNonWhitelisted`,
 * so only these fields pass and an unknown field is a 400. Each field is
 * `@Allow()`ed rather than typed here on purpose: §7.3 gives every bad value
 * its own code (`SOLANA_INVALID_ID`, `SOLANA_ALLOWLIST_WALLET_INVALID`,
 * `SOLANA_ADMIN_REASON_INVALID`), which `SolanaAllowlistService` returns
 * before any database read. A class-validator failure would be code-less.
 */
export class AddSolanaAllowlistEntryDto {
  @ApiProperty({
    type: String,
    description: 'Member id: 24 lowercase hex characters.',
    example: '64f0000000000000004a9011',
  })
  @Allow()
  user_id: unknown;

  @ApiPropertyOptional({
    type: String,
    description:
      'Mainnet only, and required there: the one wallet this member may withdraw to (strict base58, case-sensitive). Must be absent on devnet.',
  })
  @Allow()
  wallet?: unknown;

  @ApiProperty({
    type: String,
    minLength: 10,
    maxLength: 500,
    description: 'Why this member is added (10 to 500 characters).',
  })
  @Allow()
  reason: unknown;
}

export class RemoveSolanaAllowlistEntryDto {
  @ApiProperty({
    type: String,
    minLength: 10,
    maxLength: 500,
    description: 'Why this member is removed (10 to 500 characters).',
  })
  @Allow()
  reason: unknown;
}
