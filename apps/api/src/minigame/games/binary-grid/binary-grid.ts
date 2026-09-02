/**
 * Binary grid (Takuzu / Binairo), 6x6, two symbols.
 *
 * Pure and deterministic: the same seed always yields the same puzzle, so a
 * board can be regenerated server-side to re-check a submission and can be
 * reproduced for support without storing it. Nothing here reads the clock,
 * `Math.random`, or the database.
 *
 * Rules a finished grid must satisfy:
 *  - no three consecutive equal cells in any row or column
 *  - every row and column holds three of each symbol
 *  - no two rows are identical, and no two columns are identical
 */

export const BINARY_GRID_SIZE = 6;

/** Half of `BINARY_GRID_SIZE` — how many of each symbol a line must hold. */
const PER_LINE = BINARY_GRID_SIZE / 2;

export type BinaryCell = 0 | 1;

/** A board under construction; `null` is an empty cell. */
export type BinaryBoard = (BinaryCell | null)[][];

/** A finished board — every cell filled. */
export type BinarySolution = BinaryCell[][];

export const BINARY_GRID_VIOLATIONS = [
  'shape',
  'incomplete',
  'triple_in_row',
  'triple_in_column',
  'row_balance',
  'column_balance',
  'duplicate_row',
  'duplicate_column',
] as const;

export type BinaryGridViolation = (typeof BINARY_GRID_VIOLATIONS)[number];

export type BinaryGridCheck = {
  solved: boolean;
  violation: BinaryGridViolation | null;
};

export type BinaryGridPuzzle = {
  /** What the player is shown. `null` cells are theirs to fill. */
  givens: BinaryBoard;
  /** The unique completion of `givens`. Never sent to a client. */
  solution: BinarySolution;
};

function isCell(value: unknown): value is BinaryCell {
  return value === 0 || value === 1;
}

/** True when `board` is a 6x6 array of 0, 1 or null and nothing else. */
function hasBoardShape(board: unknown): board is BinaryBoard {
  if (!Array.isArray(board) || board.length !== BINARY_GRID_SIZE) return false;
  return board.every(
    (row) =>
      Array.isArray(row) &&
      row.length === BINARY_GRID_SIZE &&
      row.every((cell) => cell === null || isCell(cell)),
  );
}

function column(board: BinaryBoard, x: number): (BinaryCell | null)[] {
  return board.map((row) => row[x]);
}

/** A line is a row or a column, read as an array. */
type Line = (BinaryCell | null)[];

function hasTriple(line: Line): boolean {
  for (let i = 0; i + 2 < line.length; i += 1) {
    const first = line[i];
    if (first === null) continue;
    if (line[i + 1] === first && line[i + 2] === first) return true;
  }
  return false;
}

function isBalanced(line: Line): boolean {
  let ones = 0;
  let zeroes = 0;
  for (const cell of line) {
    if (cell === 1) ones += 1;
    else if (cell === 0) zeroes += 1;
  }
  return ones === PER_LINE && zeroes === PER_LINE;
}

/** `null`-free lines only; used for the duplicate-line checks. */
function lineKey(line: Line): string {
  return line.join('');
}

/**
 * Judge a submitted board.
 *
 * Order matters for the reported violation: shape and completeness first, so a
 * partially filled board is never reported as a rule break the player did not
 * commit.
 */
export function validateBinaryGrid(board: unknown): BinaryGridCheck {
  if (!hasBoardShape(board)) return { solved: false, violation: 'shape' };
  if (board.some((row) => row.some((cell) => cell === null))) {
    return { solved: false, violation: 'incomplete' };
  }

  const rows = board.map((row) => [...row]);
  const columns = rows.map((_, x) => column(rows, x));

  if (rows.some(hasTriple))
    return { solved: false, violation: 'triple_in_row' };
  if (columns.some(hasTriple)) {
    return { solved: false, violation: 'triple_in_column' };
  }
  if (!rows.every(isBalanced)) {
    return { solved: false, violation: 'row_balance' };
  }
  if (!columns.every(isBalanced)) {
    return { solved: false, violation: 'column_balance' };
  }
  if (new Set(rows.map(lineKey)).size !== rows.length) {
    return { solved: false, violation: 'duplicate_row' };
  }
  if (new Set(columns.map(lineKey)).size !== columns.length) {
    return { solved: false, violation: 'duplicate_column' };
  }

  return { solved: true, violation: null };
}

/**
 * True when placing cells so far breaks nothing yet. Partial lines are allowed
 * to be unbalanced; a line is only checked for balance once it is full.
 */
function isPartiallyLegal(board: BinaryBoard): boolean {
  const columns = board.map((_, x) => column(board, x));
  const lines = [...board, ...columns];

  for (const line of lines) {
    if (hasTriple(line)) return false;
    let ones = 0;
    let zeroes = 0;
    let empty = 0;
    for (const cell of line) {
      if (cell === 1) ones += 1;
      else if (cell === 0) zeroes += 1;
      else empty += 1;
    }
    if (ones > PER_LINE || zeroes > PER_LINE) return false;
    if (empty === 0 && ones !== zeroes) return false;
  }

  // Duplicate check applies only to lines that are complete.
  for (const group of [board, columns]) {
    const seen = new Set<string>();
    for (const line of group) {
      if (line.some((cell) => cell === null)) continue;
      const key = lineKey(line);
      if (seen.has(key)) return false;
      seen.add(key);
    }
  }

  return true;
}

function emptyBoard(): BinaryBoard {
  return Array.from({ length: BINARY_GRID_SIZE }, () =>
    Array.from({ length: BINARY_GRID_SIZE }, () => null),
  );
}

function cloneBoard(board: BinaryBoard): BinaryBoard {
  return board.map((row) => [...row]);
}

/**
 * Count completions of `board`, stopping at `limit`.
 *
 * The carver uses this with `limit: 2` — it never needs the true count, only
 * whether a second solution exists.
 */
export function countBinaryGridSolutions(board: unknown, limit = 2): number {
  if (!hasBoardShape(board)) return 0;
  const working = cloneBoard(board);
  let found = 0;

  const step = (index: number): void => {
    if (found >= limit) return;
    if (index === BINARY_GRID_SIZE * BINARY_GRID_SIZE) {
      if (validateBinaryGrid(working).solved) found += 1;
      return;
    }
    const y = Math.floor(index / BINARY_GRID_SIZE);
    const x = index % BINARY_GRID_SIZE;
    if (working[y][x] !== null) {
      step(index + 1);
      return;
    }
    for (const candidate of [0, 1] as const) {
      working[y][x] = candidate;
      if (isPartiallyLegal(working)) step(index + 1);
      working[y][x] = null;
      if (found >= limit) return;
    }
  };

  step(0);
  return found;
}

/** xmur3 string hash, so a seed phrase becomes a 32-bit state. */
function seedState(seed: string): number {
  let h = 1779033703 ^ seed.length;
  for (let i = 0; i < seed.length; i += 1) {
    h = Math.imul(h ^ seed.charCodeAt(i), 3432918353);
    h = (h << 13) | (h >>> 19);
  }
  h = Math.imul(h ^ (h >>> 16), 2246822507);
  h = Math.imul(h ^ (h >>> 13), 3266489909);
  return (h ^= h >>> 16) >>> 0;
}

/** mulberry32 — small, fast, and deterministic across platforms. */
function createRandom(seed: string): () => number {
  let state = seedState(seed);
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function shuffled<T>(items: readonly T[], random: () => number): T[] {
  const out = [...items];
  for (let i = out.length - 1; i > 0; i -= 1) {
    const j = Math.floor(random() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

/** Fill an empty board by randomized backtracking. */
function buildSolution(random: () => number): BinarySolution {
  const board = emptyBoard();

  const step = (index: number): boolean => {
    if (index === BINARY_GRID_SIZE * BINARY_GRID_SIZE) {
      return validateBinaryGrid(board).solved;
    }
    const y = Math.floor(index / BINARY_GRID_SIZE);
    const x = index % BINARY_GRID_SIZE;
    for (const candidate of shuffled([0, 1] as const, random)) {
      board[y][x] = candidate;
      if (isPartiallyLegal(board) && step(index + 1)) return true;
      board[y][x] = null;
    }
    return false;
  };

  if (!step(0)) {
    // Unreachable: a 6x6 Takuzu always has solutions, and the search is
    // exhaustive. Throwing beats returning a half-built board.
    throw new Error('binary grid: no solution for seed');
  }
  return board as BinarySolution;
}

/**
 * Build the day's puzzle.
 *
 * Carving removes cells one at a time and keeps a removal only while exactly
 * one completion survives, so the player is never asked to guess between two
 * legal answers.
 */
export function generateBinaryGrid(seed: string): BinaryGridPuzzle {
  const random = createRandom(seed);
  const solution = buildSolution(random);
  const givens = cloneBoard(solution);

  const positions = shuffled(
    Array.from({ length: BINARY_GRID_SIZE * BINARY_GRID_SIZE }, (_, i) => i),
    random,
  );

  for (const index of positions) {
    const y = Math.floor(index / BINARY_GRID_SIZE);
    const x = index % BINARY_GRID_SIZE;
    const kept = givens[y][x];
    givens[y][x] = null;
    if (countBinaryGridSolutions(givens, 2) !== 1) {
      givens[y][x] = kept;
    }
  }

  return {
    givens,
    solution: solution.map((row) => [...row]) as BinarySolution,
  };
}
