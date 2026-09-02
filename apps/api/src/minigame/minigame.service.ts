import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';

import {
  generateBinaryGrid,
  validateBinaryGrid,
  type BinaryBoard,
  type BinaryCell,
} from './games/binary-grid/binary-grid';
import {
  MINIGAME_BOARD_SIZE,
  MINIGAME_PLAUSIBILITY,
  isMinigameEnabled,
  isMinigameKey,
  type MinigameAttemptResult,
  type MinigameKey,
  type MinigameMove,
  type MinigameTodayResponse,
} from './minigame.contract';
import { minigamePuzzleDay, minigamePuzzleSeed } from './minigame-day';
import {
  MinigameAttempt,
  type MinigameAttemptDocument,
} from './schemas/minigame-attempt.schema';

/** 17:00 UTC is midnight in Asia/Bangkok — see `minigame-day.ts`. */
const ROLLOVER_UTC_HOUR = 17;

type SubmitInput = {
  userId: string;
  gameKey: string;
  puzzleDay: string;
  board: unknown;
  moves: unknown;
  durationMs: number;
  hintsUsed?: number;
  now?: Date;
};

@Injectable()
export class MinigameService {
  constructor(
    @InjectModel(MinigameAttempt.name)
    private readonly attempts: Model<MinigameAttemptDocument>,
  ) {}

  /**
   * The board for right now.
   *
   * Regenerated from the seed on every call rather than stored: the seed is
   * the source of truth, so there is no board to drift or to leak.
   */
  today(gameKey: string, now = new Date()): MinigameTodayResponse {
    this.assertEnabled();
    const key = this.assertGameKey(gameKey);
    const puzzleDay = minigamePuzzleDay(now);
    const { givens } = this.buildPuzzle(key, puzzleDay);

    return {
      game_key: key,
      puzzle_day: puzzleDay,
      givens,
      next_puzzle_at: nextRolloverIso(now),
    };
  }

  /**
   * Judge a submission and record it.
   *
   * Nothing the client sends is trusted: the board is rebuilt from the seed,
   * the givens are compared cell by cell, the move log is replayed, and only
   * then is the result validated. Phase 1 awards no points — this proves the
   * pattern before anything is at stake.
   */
  async submit(input: SubmitInput): Promise<MinigameAttemptResult> {
    this.assertEnabled();
    const key = this.assertGameKey(input.gameKey);
    const now = input.now ?? new Date();
    const today = minigamePuzzleDay(now);

    // A member may only submit the puzzle that is currently open. Accepting a
    // past day would let someone bank solves and drip-feed them.
    if (input.puzzleDay !== today) {
      return this.record(input, key, today, {
        status: 'rejected',
        rejection: 'stale_day',
      });
    }

    const { givens } = this.buildPuzzle(key, today);
    const board = asBoard(input.board);
    if (!board) {
      return this.record(input, key, today, {
        status: 'rejected',
        rejection: 'givens_tampered',
      });
    }

    // The player must not have rewritten a cell the puzzle handed them.
    for (let y = 0; y < MINIGAME_BOARD_SIZE; y += 1) {
      for (let x = 0; x < MINIGAME_BOARD_SIZE; x += 1) {
        const given = givens[y][x];
        if (given !== null && board[y][x] !== given) {
          return this.record(input, key, today, {
            status: 'rejected',
            rejection: 'givens_tampered',
          });
        }
      }
    }

    const moves = asMoves(input.moves);
    if (!moves) {
      return this.record(input, key, today, {
        status: 'rejected',
        rejection: 'move_out_of_bounds',
      });
    }

    const replay = replayMoves(givens, moves);
    if (replay.rejection) {
      return this.record(input, key, today, {
        status: 'rejected',
        rejection: replay.rejection,
      });
    }
    if (!boardsEqual(replay.board, board)) {
      return this.record(input, key, today, {
        status: 'rejected',
        rejection: 'replay_mismatch',
      });
    }

    const check = validateBinaryGrid(board);
    if (!check.solved) {
      return this.record(input, key, today, {
        status: 'rejected',
        rejection: 'rule_violation',
        violation: check.violation,
      });
    }

    // Solved and self-consistent. Hold it for review if no human could have
    // done it that fast — recorded, not discarded, so the evidence survives.
    //
    // There is deliberately no "too few moves" check: the replay above already
    // guarantees the board was produced by these moves, and filling N empty
    // cells takes at least N of them, so a short move log cannot reach a
    // finished board. Duration is the only signal replay does not already give.
    if (input.durationMs < MINIGAME_PLAUSIBILITY[key].minDurationMs) {
      return this.record(input, key, today, {
        status: 'flagged',
        flag: 'too_fast',
      });
    }

    return this.record(input, key, today, { status: 'solved' });
  }

  private assertEnabled(): void {
    if (!isMinigameEnabled()) {
      throw new NotFoundException({
        code: 'MINIGAME_DISABLED',
        message: 'Puzzles are not available.',
      });
    }
  }

  private assertGameKey(gameKey: string): MinigameKey {
    if (!isMinigameKey(gameKey)) {
      throw new BadRequestException({
        code: 'MINIGAME_UNKNOWN_GAME',
        message: `Unknown game "${gameKey}".`,
      });
    }
    return gameKey;
  }

  private buildPuzzle(gameKey: MinigameKey, puzzleDay: string) {
    const seed = minigamePuzzleSeed({
      gameKey,
      puzzleDay,
      secret: process.env.MINIGAME_SEED_SECRET,
    });
    return generateBinaryGrid(seed);
  }

  /**
   * Write the attempt, keyed so one member holds one row per puzzle day.
   *
   * A repeat submission increments `attempts` and leaves the first recorded
   * outcome alone, and the caller is told `duplicate` — so a retry can never
   * turn a flagged solve into a clean one, nor (once points land) pay twice.
   */
  private async record(
    input: SubmitInput,
    gameKey: MinigameKey,
    puzzleDay: string,
    result: MinigameAttemptResult,
  ): Promise<MinigameAttemptResult> {
    const dedupeKey = `${gameKey}:${puzzleDay}:${input.userId}`;
    const now = input.now ?? new Date();

    const written = await this.attempts.findOneAndUpdate(
      { dedupe_key: dedupeKey },
      {
        $setOnInsert: {
          user_id: new Types.ObjectId(input.userId),
          game_key: gameKey,
          puzzle_day: puzzleDay,
          dedupe_key: dedupeKey,
          status: result.status,
          duration_ms: Math.max(0, Math.trunc(input.durationMs)),
          move_count: Array.isArray(input.moves) ? input.moves.length : 0,
          hints_used: Math.max(0, Math.trunc(input.hintsUsed ?? 0)),
          boost_sources: [],
          flagged_reason: result.flag ?? null,
        },
        $inc: { attempts: 1 },
        $max: { last_attempt_at: now },
      },
      { includeResultMetadata: true, new: true, upsert: true },
    );

    // `lastErrorObject.updatedExisting` distinguishes a fresh insert from a
    // replay, the same way `addPointsToUser` does.
    const replayed = written?.lastErrorObject?.updatedExisting === true;
    if (!replayed) return result;

    const stored = written?.value;
    return {
      status: 'duplicate',
      rejection: null,
      violation: null,
      flag: (stored?.flagged_reason as MinigameAttemptResult['flag']) ?? null,
    };
  }
}

/** The next 17:00 UTC at or after `now`, as an ISO instant. */
function nextRolloverIso(now: Date): string {
  const next = new Date(
    Date.UTC(
      now.getUTCFullYear(),
      now.getUTCMonth(),
      now.getUTCDate(),
      ROLLOVER_UTC_HOUR,
    ),
  );
  if (next.getTime() <= now.getTime()) {
    next.setUTCDate(next.getUTCDate() + 1);
  }
  return next.toISOString();
}

function asBoard(value: unknown): BinaryBoard | null {
  if (!Array.isArray(value) || value.length !== MINIGAME_BOARD_SIZE)
    return null;
  const rows: (BinaryCell | null)[][] = [];
  for (const row of value) {
    if (!Array.isArray(row) || row.length !== MINIGAME_BOARD_SIZE) return null;
    const cells: (BinaryCell | null)[] = [];
    for (const cell of row) {
      if (cell === null || cell === 0 || cell === 1) cells.push(cell);
      else return null;
    }
    rows.push(cells);
  }
  return rows;
}

function asMoves(value: unknown): MinigameMove[] | null {
  if (!Array.isArray(value)) return null;
  const moves: MinigameMove[] = [];
  for (const raw of value) {
    if (!raw || typeof raw !== 'object') return null;
    const { x, y, value: cell } = raw as Record<string, unknown>;
    if (typeof x !== 'number' || typeof y !== 'number') return null;
    if (!Number.isInteger(x) || !Number.isInteger(y)) return null;
    if (cell !== null && cell !== 0 && cell !== 1) return null;
    // Narrow explicitly: inequality checks do not refine `unknown`.
    const value: 0 | 1 | null = cell === null ? null : cell === 0 ? 0 : 1;
    moves.push({ x, y, value });
  }
  return moves;
}

function replayMoves(
  givens: BinaryBoard,
  moves: readonly MinigameMove[],
): { board: BinaryBoard; rejection?: 'move_out_of_bounds' | 'move_on_given' } {
  const board = givens.map((row) => [...row]);
  for (const move of moves) {
    if (
      move.x < 0 ||
      move.y < 0 ||
      move.x >= MINIGAME_BOARD_SIZE ||
      move.y >= MINIGAME_BOARD_SIZE
    ) {
      return { board, rejection: 'move_out_of_bounds' };
    }
    if (givens[move.y][move.x] !== null) {
      return { board, rejection: 'move_on_given' };
    }
    board[move.y][move.x] = move.value;
  }
  return { board };
}

function boardsEqual(a: BinaryBoard, b: BinaryBoard): boolean {
  return a.every((row, y) => row.every((cell, x) => cell === b[y][x]));
}
