import {
  MINIGAME_TIMEZONE,
  isMinigamePuzzleDay,
  minigamePuzzleDay,
  minigamePuzzleSeed,
} from './minigame-day';

describe('minigamePuzzleDay', () => {
  it('rolls the day over at 17:00 UTC, which is midnight in Bangkok', () => {
    expect(minigamePuzzleDay(new Date('2026-09-02T16:59:59.999Z'))).toBe(
      '2026-09-02',
    );
    expect(minigamePuzzleDay(new Date('2026-09-02T17:00:00.000Z'))).toBe(
      '2026-09-03',
    );
  });

  it('does not depend on the host timezone', () => {
    // Same instant, expressed two ways.
    expect(minigamePuzzleDay(new Date('2026-09-02T17:30:00.000Z'))).toBe(
      minigamePuzzleDay(new Date('2026-09-03T00:30:00+07:00')),
    );
  });

  it('is locked to Asia/Bangkok', () => {
    expect(MINIGAME_TIMEZONE).toBe('Asia/Bangkok');
  });
});

describe('isMinigamePuzzleDay', () => {
  it('accepts a real calendar day', () => {
    expect(isMinigamePuzzleDay('2026-09-02')).toBe(true);
    expect(isMinigamePuzzleDay('2028-02-29')).toBe(true);
  });

  it('rejects malformed input and dates that do not exist', () => {
    for (const value of [
      '',
      '2026-9-2',
      '2026/09/02',
      '2026-13-01',
      '2026-02-30',
      '2027-02-29',
      'yesterday',
      null,
      20260902,
    ]) {
      expect(isMinigamePuzzleDay(value)).toBe(false);
    }
  });
});

describe('minigamePuzzleSeed', () => {
  const secret = 'test-secret';

  it('is stable for one game and day', () => {
    const seed = minigamePuzzleSeed({
      gameKey: 'binary_grid',
      puzzleDay: '2026-09-02',
      secret,
    });
    expect(
      minigamePuzzleSeed({
        gameKey: 'binary_grid',
        puzzleDay: '2026-09-02',
        secret,
      }),
    ).toBe(seed);
    expect(seed).toMatch(/^[0-9a-f]{64}$/);
  });

  it('separates days, games, and deployments', () => {
    const base = { gameKey: 'binary_grid', puzzleDay: '2026-09-02', secret };
    const otherDay = minigamePuzzleSeed({ ...base, puzzleDay: '2026-09-03' });
    const otherGame = minigamePuzzleSeed({ ...base, gameKey: 'mini_sudoku' });
    const otherSecret = minigamePuzzleSeed({ ...base, secret: 'other' });
    const seed = minigamePuzzleSeed(base);
    expect(new Set([seed, otherDay, otherGame, otherSecret]).size).toBe(4);
  });

  it('refuses to run without a secret, rather than falling back to a guessable seed', () => {
    for (const bad of [undefined, '', '   ']) {
      expect(() =>
        minigamePuzzleSeed({
          gameKey: 'binary_grid',
          puzzleDay: '2026-09-02',
          secret: bad,
        }),
      ).toThrow(/MINIGAME_SEED_SECRET/);
    }
  });

  it('refuses a day it cannot trust', () => {
    expect(() =>
      minigamePuzzleSeed({
        gameKey: 'binary_grid',
        puzzleDay: '2026-02-30',
        secret,
      }),
    ).toThrow(/invalid puzzle day/);
  });

  it('requires a game key', () => {
    expect(() =>
      minigamePuzzleSeed({ gameKey: '  ', puzzleDay: '2026-09-02', secret }),
    ).toThrow(/gameKey/);
  });
});
