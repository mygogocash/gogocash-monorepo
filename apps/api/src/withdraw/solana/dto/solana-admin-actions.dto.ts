import { ApiProperty } from '@nestjs/swagger';
import { Allow, IsInt, Min } from 'class-validator';

/**
 * #2991 — bodies of the Solana row and rail actions (contract v0 §7.3).
 *
 * The global ValidationPipe runs with `whitelist` and `forbidNonWhitelisted`,
 * so only these fields pass and an unknown field is a code-less 400. `reason`
 * and `acknowledged_payout_id` are `@Allow()`ed so the service returns their
 * own codes (`SOLANA_ADMIN_REASON_INVALID`, `SOLANA_INVALID_ID`) before any
 * read. `acknowledged_version` is typed: a value that is not a non-negative
 * integer is a mistyped field, the code-less 400 of the global pipe.
 */
export class SolanaAdminReasonDto {
  @ApiProperty({
    type: String,
    minLength: 10,
    maxLength: 500,
    description: 'Why the action is taken (10 to 500 characters).',
  })
  @Allow()
  reason: unknown;
}

export class SolanaAdminRetryDto {
  @ApiProperty({
    type: String,
    description:
      'The payout id the operator read (64 lowercase hex); must equal the stored one exactly.',
  })
  @Allow()
  acknowledged_payout_id: unknown;

  @ApiProperty({
    type: String,
    minLength: 10,
    maxLength: 500,
    description: 'Why the payout is retried (10 to 500 characters).',
  })
  @Allow()
  reason: unknown;
}

export class SolanaAdminResumeDto {
  @ApiProperty({
    type: Number,
    minimum: 0,
    description:
      'The halt latch `version` the operator read in GET rail; a cause added since then refuses the resume.',
  })
  @IsInt()
  @Min(0)
  acknowledged_version: number;

  @ApiProperty({
    type: String,
    minLength: 10,
    maxLength: 500,
    description: 'Why the rail is resumed (10 to 500 characters).',
  })
  @Allow()
  reason: unknown;
}
