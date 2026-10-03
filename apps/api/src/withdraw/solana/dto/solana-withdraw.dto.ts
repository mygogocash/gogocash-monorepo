import { ApiProperty } from '@nestjs/swagger';
import { IsString } from 'class-validator';

/**
 * #2988 — bodies of the Solana member routes (contract v0 §7.1).
 *
 * The global ValidationPipe runs with `whitelist` and `forbidNonWhitelisted`
 * and no implicit conversion: an unknown, missing or non-string field is the
 * code-less 400 of §7.2. Each field is only typed here. Its GRAMMAR (amount,
 * strict base58, lowercase hex, padded base64) is checked by the service, in
 * the §7.1 order, so each bad value gets its own code. Nothing here trims,
 * case-folds or otherwise rewrites a value.
 */
export class SolanaChallengeDto {
  @ApiProperty({
    type: String,
    example: '100.00',
    description:
      'Gross THB amount, at most 10 integer digits and 2 decimals (the fee comes out of it).',
  })
  @IsString()
  amount: string;

  @ApiProperty({ type: String, example: 'THB' })
  @IsString()
  currency: string;

  @ApiProperty({
    type: String,
    description:
      'The wallet that signs and receives: strict base58, 32 bytes, case-sensitive.',
  })
  @IsString()
  recipient: string;
}

export class SolanaSubmitDto {
  @ApiProperty({ type: String, description: '24 lowercase hex.' })
  @IsString()
  challenge_id: string;

  @ApiProperty({
    type: String,
    description: 'The signer; must equal the challenge recipient exactly.',
  })
  @IsString()
  address: string;

  @ApiProperty({
    type: String,
    description:
      'Standard padded base64 of the bytes before the last 64 of the wallet payload, or "".',
  })
  @IsString()
  signed_message: string;

  @ApiProperty({
    type: String,
    description: 'Strict base58 of the 64-byte Ed25519 signature.',
  })
  @IsString()
  signature: string;
}
