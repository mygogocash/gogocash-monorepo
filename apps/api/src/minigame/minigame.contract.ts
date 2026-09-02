import {
  BINARY_GRID_SIZE,
  type BinaryBoard,
  type BinaryGridViolation,
} from './games/binary-grid/binary-grid';

/**
 * Shared shapes for the puzzle games. Kept free of Nest and Mongoose so the
 * rules can be unit-tested and, later, mirrored by a client contract test.
 */

export const MINIGAME_KEYS = ['binary_grid'] as const;
export type MinigameKey = (typeof MINIGAME_KEYS)[number];

export function isMinigameKey(value: unknown): value is MinigameKey {
  return (
    typeof value === 'string' &&
    (MINIGAME_KEYS as readonly string[]).includes(value)
  );
}

/**
 * Server switch. Fail-CLOSED (exact `'true'`), following
 * `QUEST_TASK_V2_ENABLED` rather than the fail-open customer-flag convention:
 * this surface will award points, and an unset env must never turn it on.
 */
export function isMinigameEnabled(
  value: string | undefined = process.env.MINIGAME_ENABLED,
): boolean {
  return value?.trim().toLowerCase() === 'true';
}

/** One tap. `value: null` is the player clearing a cell. */
export type MinigameMove = {
  x: number;
  y: number;
  value: 0 | 1 | null;
};

export type MinigameTodayResponse = {
  game_key: MinigameKey;
  puzzle_day: string;
  /** Board as shown, `null` where the player must fill. Never the solution. */
  givens: BinaryBoard;
  /** When this puzzle is replaced, as an ISO instant (17:00 UTC). */
  next_puzzle_at: string;
};

export const MINIGAME_ATTEMPT_STATUSES = [
  'solved',
  'rejected',
  'flagged',
  'duplicate',
] as const;
export type MinigameAttemptStatus = (typeof MINIGAME_ATTEMPT_STATUSES)[number];

/** Why a submission was not accepted. */
export const MINIGAME_REJECTIONS = [
  'unknown_game',
  'stale_day',
  'givens_tampered',
  'move_out_of_bounds',
  'move_on_given',
  'replay_mismatch',
  'rule_violation',
] as const;
export type MinigameRejection = (typeof MINIGAME_REJECTIONS)[number];

/** Why a solved board was held for review rather than credited. */
export const MINIGAME_FLAGS = ['too_fast'] as const;
export type MinigameFlag = (typeof MINIGAME_FLAGS)[number];

export type MinigameAttemptResult = {
  status: MinigameAttemptStatus;
  /** Set when `status` is `rejected`. */
  rejection?: MinigameRejection | null;
  /** Set when a rule was broken, for a useful in-game message. */
  violation?: BinaryGridViolation | null;
  /** Set when `status` is `flagged`. */
  flag?: MinigameFlag | null;
};

/**
 * Floors a human solve cannot beat.
 *
 * A 6x6 leaves ~20 cells to fill; nobody reads the board, reasons, and taps
 * twenty times in under eight seconds. Solves below either floor are recorded
 * and flagged rather than rejected, so the audit trail keeps the evidence
 * instead of discarding it.
 */
export const MINIGAME_PLAUSIBILITY = {
  binary_grid: { minDurationMs: 8_000 },
} as const satisfies Record<MinigameKey, { minDurationMs: number }>;

export const MINIGAME_BOARD_SIZE = BINARY_GRID_SIZE;
