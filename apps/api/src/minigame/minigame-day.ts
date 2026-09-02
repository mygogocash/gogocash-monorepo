import { createHmac } from 'node:crypto';

import { calendarDayIn } from '../app-open-popup/app-open-popup.contract';

/**
 * Puzzle days and the seeds derived from them.
 *
 * The whole module is pure apart from reading the clock through an injected
 * `now`, so a support request ("what was Tuesday's board?") is answerable by
 * calling `minigamePuzzleSeed` again rather than by storing every grid.
 */

/**
 * Enum-locked, like `Quest.timezone`. Asia/Bangkok is fixed UTC+07:00 with no
 * DST since 1976, so a puzzle day is one fixed instant worldwide: 17:00 UTC.
 * Members in PH (UTC+8) roll over at 01:00 local, which the client copy must
 * state — see `apps/app/src/quest/questDailyReset.ts` for the same obligation.
 */
export const MINIGAME_TIMEZONE = 'Asia/Bangkok';

const PUZZLE_DAY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

/**
 * The `YYYY-MM-DD` puzzle day for an instant.
 *
 * Borrowed from the app-open-popup contract rather than reimplemented: that
 * helper shifts by a fixed offset and reads UTC parts, so a Railway container
 * on UTC and a laptop on ICT agree, and it needs no ICU (Hermes ships without
 * full ICU on some builds). If a third caller appears, lift it into `common/`.
 */
export function minigamePuzzleDay(now: Date): string {
  return calendarDayIn(now, MINIGAME_TIMEZONE);
}

/** True for a well-formed `YYYY-MM-DD` that names a real calendar date. */
export function isMinigamePuzzleDay(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  if (!PUZZLE_DAY_PATTERN.test(trimmed)) return false;
  const [year, month, day] = trimmed.split('-').map(Number);
  const utc = new Date(Date.UTC(year, month - 1, day));
  return (
    utc.getUTCFullYear() === year &&
    utc.getUTCMonth() + 1 === month &&
    utc.getUTCDate() === day
  );
}

/**
 * The seed a generator turns into a board.
 *
 * HMAC rather than a plain hash of `game:day` so the sequence cannot be
 * extended by anyone who has seen previous boards: without the secret, next
 * week's puzzle is not derivable, so nobody can publish solutions ahead of
 * time or pre-solve a board before it opens.
 *
 * Throws when the secret is missing. A predictable seed on a surface that
 * awards points is not a degraded mode worth running.
 */
export function minigamePuzzleSeed(input: {
  gameKey: string;
  puzzleDay: string;
  secret: string | undefined;
}): string {
  const gameKey = input.gameKey.trim();
  if (!gameKey) throw new Error('minigame seed: gameKey is required');
  if (!isMinigamePuzzleDay(input.puzzleDay)) {
    throw new Error(`minigame seed: invalid puzzle day "${input.puzzleDay}"`);
  }
  const secret = input.secret?.trim();
  if (!secret) {
    throw new Error(
      'minigame seed: MINIGAME_SEED_SECRET is required — a guessable seed would let a board be pre-solved',
    );
  }
  return createHmac('sha256', secret)
    .update(`${gameKey}:${input.puzzleDay}`)
    .digest('hex');
}
