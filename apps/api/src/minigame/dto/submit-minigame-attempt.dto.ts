import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsArray,
  IsInt,
  IsOptional,
  IsString,
  Max,
  Min,
} from 'class-validator';

/**
 * A submitted board plus the move log that produced it.
 *
 * Shapes are checked loosely here (array of arrays, array of objects) and
 * strictly in the service, which owns the real board grammar. Keeping the
 * grammar in one place means the validator and the replay cannot disagree.
 */
export class SubmitMinigameAttemptDto {
  @ApiProperty({ example: '2026-09-02' })
  @IsString()
  puzzle_day: string;

  @ApiProperty({
    description: 'Final board, 6x6, cells 0 | 1 | null.',
    example: [[0, 0, 1, 0, 1, 1]],
  })
  @IsArray()
  board: unknown;

  @ApiProperty({
    description: 'Ordered taps: { x, y, value }.',
    example: [{ x: 0, y: 0, value: 1 }],
  })
  @IsArray()
  moves: unknown;

  @ApiProperty({ example: 94_000 })
  @IsInt()
  @Min(0)
  // A day is the longest a puzzle can be open, so anything larger is a bug or
  // a forged payload rather than a long think.
  @Max(86_400_000)
  duration_ms: number;

  @ApiPropertyOptional({ example: 0 })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(64)
  hints_used?: number;
}
