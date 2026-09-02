import {
  BINARY_GRID_SIZE,
  countBinaryGridSolutions,
  generateBinaryGrid,
  validateBinaryGrid,
  type BinaryBoard,
} from './binary-grid';

/** Parse a compact fixture: rows of `0`, `1` or `.` for empty. */
function board(...rows: string[]): BinaryBoard {
  return rows.map((row) =>
    [...row].map((char) => (char === '.' ? null : char === '1' ? 1 : 0)),
  );
}

describe('validateBinaryGrid', () => {
  it('rejects anything that is not a 6x6 grid of 0, 1 or null', () => {
    expect(validateBinaryGrid(null).violation).toBe('shape');
    expect(validateBinaryGrid([]).violation).toBe('shape');
    expect(validateBinaryGrid(board('001011')).violation).toBe('shape');
    const wrongWidth = board(
      '00101',
      '110100',
      '010110',
      '101001',
      '011010',
      '100101',
    );
    expect(validateBinaryGrid(wrongWidth).violation).toBe('shape');
    const wrongValue = [
      [2, 0, 1, 0, 1, 1],
      [1, 1, 0, 1, 0, 0],
      [0, 1, 1, 0, 0, 1],
      [1, 0, 0, 1, 1, 0],
      [0, 1, 0, 1, 0, 1],
      [1, 0, 1, 0, 1, 0],
    ];
    expect(validateBinaryGrid(wrongValue).violation).toBe('shape');
  });

  it('reports an unfinished grid as incomplete, not as a rule break', () => {
    // This board also breaks nothing else, so `incomplete` is the honest answer.
    const partial = board(
      '.01011',
      '110100',
      '011001',
      '100110',
      '001101',
      '110010',
    );
    expect(validateBinaryGrid(partial)).toEqual({
      solved: false,
      violation: 'incomplete',
    });
  });

  it('rejects three in a row', () => {
    const triple = board(
      '000111',
      '111000',
      '010101',
      '101010',
      '011010',
      '100101',
    );
    expect(validateBinaryGrid(triple).violation).toBe('triple_in_row');
  });

  it('rejects three in a column', () => {
    // Every row is legal and balanced; column 0 reads 000111.
    const triple = board(
      '001011',
      '010101',
      '011001',
      '100110',
      '101010',
      '110010',
    );
    expect(validateBinaryGrid(triple).violation).toBe('triple_in_column');
  });

  it('rejects a row that is not three of each symbol', () => {
    // No triples anywhere, so balance is the first rule that can fail.
    // Row 0 (110110) holds four 1s.
    const rowHeavy = board(
      '110110',
      '001001',
      '010101',
      '101010',
      '011010',
      '100101',
    );
    expect(validateBinaryGrid(rowHeavy).violation).toBe('row_balance');
  });

  it('accepts a finished, legal grid', () => {
    const solved = board(
      '100110',
      '001101',
      '110010',
      '101100',
      '010011',
      '011001',
    );
    expect(validateBinaryGrid(solved)).toEqual({
      solved: true,
      violation: null,
    });
  });
});

describe('countBinaryGridSolutions', () => {
  it('counts a finished legal grid as its own single solution', () => {
    const solved = board(
      '100110',
      '001101',
      '110010',
      '101100',
      '010011',
      '011001',
    );
    expect(countBinaryGridSolutions(solved, 2)).toBe(1);
  });

  it('counts nothing for a finished grid that breaks a rule', () => {
    const broken = board(
      '000111',
      '111000',
      '010101',
      '101010',
      '011010',
      '100101',
    );
    expect(countBinaryGridSolutions(broken, 2)).toBe(0);
  });

  it('stops at the limit instead of enumerating every completion', () => {
    const empty = board(
      '......',
      '......',
      '......',
      '......',
      '......',
      '......',
    );
    expect(countBinaryGridSolutions(empty, 2)).toBe(2);
    expect(countBinaryGridSolutions(empty, 1)).toBe(1);
  });
});

describe('generateBinaryGrid', () => {
  const seeds = ['2026-09-02', 'binary-grid:2026-09-03', 'x'];

  it.each(seeds)('produces a solution that passes validation (%s)', (seed) => {
    const { solution } = generateBinaryGrid(seed);
    expect(validateBinaryGrid(solution)).toEqual({
      solved: true,
      violation: null,
    });
  });

  it.each(seeds)('leaves exactly one legal completion (%s)', (seed) => {
    const { givens } = generateBinaryGrid(seed);
    expect(countBinaryGridSolutions(givens, 2)).toBe(1);
  });

  it.each(seeds)('only ever hides cells of its own solution (%s)', (seed) => {
    const { givens, solution } = generateBinaryGrid(seed);
    for (let y = 0; y < BINARY_GRID_SIZE; y += 1) {
      for (let x = 0; x < BINARY_GRID_SIZE; x += 1) {
        const given = givens[y][x];
        if (given !== null) expect(given).toBe(solution[y][x]);
      }
    }
  });

  it('is deterministic: one seed always yields one puzzle', () => {
    expect(generateBinaryGrid('2026-09-02')).toEqual(
      generateBinaryGrid('2026-09-02'),
    );
  });

  it('gives different days different puzzles', () => {
    const monday = generateBinaryGrid('2026-09-02');
    const tuesday = generateBinaryGrid('2026-09-03');
    expect(monday.solution).not.toEqual(tuesday.solution);
  });

  it('actually hides something, so the player has work to do', () => {
    const { givens } = generateBinaryGrid('2026-09-02');
    const hidden = givens.flat().filter((cell) => cell === null).length;
    expect(hidden).toBeGreaterThan(0);
  });
});
