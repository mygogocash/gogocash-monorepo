import { getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import { Types } from 'mongoose';

import {
  generateBinaryGrid,
  type BinaryBoard,
} from './games/binary-grid/binary-grid';
import { minigamePuzzleSeed } from './minigame-day';
import { MinigameService } from './minigame.service';
import { MinigameAttempt } from './schemas/minigame-attempt.schema';

/** 2026-09-02 10:00 Asia/Bangkok. */
const NOW = new Date('2026-09-02T03:00:00.000Z');
const TODAY = '2026-09-02';
const SECRET = 'spec-secret';
const USER = new Types.ObjectId().toHexString();

/** Rebuild the day's puzzle the way the service does. */
function puzzleFor(day = TODAY) {
  return generateBinaryGrid(
    minigamePuzzleSeed({
      gameKey: 'binary_grid',
      puzzleDay: day,
      secret: SECRET,
    }),
  );
}

/** The honest moves that turn `givens` into `solution`, in reading order. */
function honestMoves(givens: BinaryBoard, solution: number[][]) {
  const moves: { x: number; y: number; value: 0 | 1 }[] = [];
  givens.forEach((row, y) =>
    row.forEach((cell, x) => {
      if (cell === null) moves.push({ x, y, value: solution[y][x] as 0 | 1 });
    }),
  );
  return moves;
}

describe('MinigameService', () => {
  let service: MinigameService;
  let rows: Map<string, Record<string, unknown>>;

  /** Stand-in for the Mongo upsert, including updatedExisting semantics. */
  const findOneAndUpdate = jest.fn(
    async (
      filter: { dedupe_key: string },
      update: Record<string, Record<string, unknown>>,
    ) => {
      const existing = rows.get(filter.dedupe_key);
      if (existing) {
        existing.attempts = Number(existing.attempts ?? 1) + 1;
        return { lastErrorObject: { updatedExisting: true }, value: existing };
      }
      const inserted = { ...update.$setOnInsert, attempts: 1 };
      rows.set(filter.dedupe_key, inserted);
      return { lastErrorObject: { updatedExisting: false }, value: inserted };
    },
  );

  beforeEach(async () => {
    process.env.MINIGAME_ENABLED = 'true';
    process.env.MINIGAME_SEED_SECRET = SECRET;
    rows = new Map();
    findOneAndUpdate.mockClear();

    const moduleRef = await Test.createTestingModule({
      providers: [
        MinigameService,
        {
          provide: getModelToken(MinigameAttempt.name),
          useValue: { findOneAndUpdate },
        },
      ],
    }).compile();
    service = moduleRef.get(MinigameService);
  });

  afterEach(() => {
    delete process.env.MINIGAME_ENABLED;
    delete process.env.MINIGAME_SEED_SECRET;
  });

  const submit = (overrides: Record<string, unknown> = {}) => {
    const { givens, solution } = puzzleFor();
    return service.submit({
      userId: USER,
      gameKey: 'binary_grid',
      puzzleDay: TODAY,
      board: solution,
      moves: honestMoves(givens, solution),
      durationMs: 90_000,
      now: NOW,
      ...overrides,
    });
  };

  describe('today', () => {
    it('serves the givens and never the solution', () => {
      const today = service.today('binary_grid', NOW);
      expect(today.puzzle_day).toBe(TODAY);
      expect(today.game_key).toBe('binary_grid');
      expect(JSON.stringify(today)).not.toContain('solution');
      // Something must be left to do, or there is no puzzle.
      expect(
        today.givens.flat().filter((cell) => cell === null).length,
      ).toBeGreaterThan(0);
    });

    it('announces the next rollover at 17:00 UTC', () => {
      expect(service.today('binary_grid', NOW).next_puzzle_at).toBe(
        '2026-09-02T17:00:00.000Z',
      );
      // Just after a rollover, the next one is a day later.
      expect(
        service.today('binary_grid', new Date('2026-09-02T17:00:01.000Z'))
          .next_puzzle_at,
      ).toBe('2026-09-03T17:00:00.000Z');
    });

    it('hides the whole surface when the kill switch is off', () => {
      process.env.MINIGAME_ENABLED = 'false';
      expect(() => service.today('binary_grid', NOW)).toThrow(/not available/i);
      // An unset switch must also stay off — this awards points later.
      delete process.env.MINIGAME_ENABLED;
      expect(() => service.today('binary_grid', NOW)).toThrow(/not available/i);
    });

    it('rejects a game it does not know', () => {
      expect(() => service.today('sudoku', NOW)).toThrow(/Unknown game/);
    });
  });

  describe('submit', () => {
    it('accepts an honest solve', async () => {
      await expect(submit()).resolves.toEqual({ status: 'solved' });
      expect(rows.size).toBe(1);
      expect([...rows.values()][0]).toMatchObject({
        game_key: 'binary_grid',
        puzzle_day: TODAY,
        status: 'solved',
        dedupe_key: `binary_grid:${TODAY}:${USER}`,
      });
    });

    it('records one row per member per day, however many times it is sent', async () => {
      await submit();
      await expect(submit()).resolves.toMatchObject({ status: 'duplicate' });
      expect(rows.size).toBe(1);
      expect([...rows.values()][0].attempts).toBe(2);
    });

    it('will not let a retry launder a flagged solve into a clean one', async () => {
      // First submission is impossibly fast, so it is held.
      await expect(submit({ durationMs: 1_000 })).resolves.toMatchObject({
        status: 'flagged',
        flag: 'too_fast',
      });
      // A second, slower submission must not overwrite that verdict.
      const retry = await submit({ durationMs: 90_000 });
      expect(retry.status).toBe('duplicate');
      expect(retry.flag).toBe('too_fast');
      expect([...rows.values()][0].status).toBe('flagged');
    });

    it('refuses a board for a day that is no longer open', async () => {
      await expect(submit({ puzzleDay: '2026-09-01' })).resolves.toEqual({
        status: 'rejected',
        rejection: 'stale_day',
      });
    });

    it('refuses a board whose givens were rewritten', async () => {
      const { givens, solution } = puzzleFor();
      const tampered = solution.map((row) => [...row]);
      const y = givens.findIndex((row) => row.some((cell) => cell !== null));
      const x = givens[y].findIndex((cell) => cell !== null);
      tampered[y][x] = tampered[y][x] === 1 ? 0 : 1;
      await expect(
        submit({ board: tampered, moves: honestMoves(givens, solution) }),
      ).resolves.toEqual({
        status: 'rejected',
        rejection: 'givens_tampered',
      });
    });

    it('refuses a move played on a cell the puzzle supplied', async () => {
      const { givens, solution } = puzzleFor();
      const y = givens.findIndex((row) => row.some((cell) => cell !== null));
      const x = givens[y].findIndex((cell) => cell !== null);
      await expect(
        submit({
          moves: [
            ...honestMoves(givens, solution),
            { x, y, value: solution[y][x] },
          ],
        }),
      ).resolves.toEqual({ status: 'rejected', rejection: 'move_on_given' });
    });

    it('refuses a move off the board', async () => {
      await expect(
        submit({ moves: [{ x: 9, y: 0, value: 1 }] }),
      ).resolves.toEqual({
        status: 'rejected',
        rejection: 'move_out_of_bounds',
      });
    });

    it('refuses a correct board the move log does not account for', async () => {
      // The board is the real solution, but the player claims no moves —
      // the shape a client that skipped the game and posted the answer takes.
      await expect(submit({ moves: [] })).resolves.toEqual({
        status: 'rejected',
        rejection: 'replay_mismatch',
      });
    });

    it('refuses a board that breaks a rule, and says which', async () => {
      const { givens } = puzzleFor();
      // Fill every empty cell with 1: guaranteed to break balance or a triple.
      const moves = givens.flatMap((row, y) =>
        row.flatMap((cell, x) => (cell === null ? [{ x, y, value: 1 }] : [])),
      );
      const board = givens.map((row) =>
        row.map((cell) => (cell === null ? 1 : cell)),
      );
      const result = await submit({ board, moves });
      expect(result.status).toBe('rejected');
      expect(result.rejection).toBe('rule_violation');
      expect(result.violation).toBeTruthy();
    });

    it('refuses an unfinished board as incomplete, not as a rule break', async () => {
      const { givens, solution } = puzzleFor();
      const moves = honestMoves(givens, solution).slice(0, -1);
      const board = givens.map((row) => [...row]);
      for (const move of moves) board[move.y][move.x] = move.value;

      const result = await submit({ board, moves });
      expect(result.status).toBe('rejected');
      expect(result.rejection).toBe('rule_violation');
      expect(result.violation).toBe('incomplete');
    });

    it('stays shut when the kill switch is off', async () => {
      process.env.MINIGAME_ENABLED = '1';
      await expect(submit()).rejects.toThrow(/not available/i);
      expect(rows.size).toBe(0);
    });
  });
});
