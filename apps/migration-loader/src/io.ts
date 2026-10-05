// The loader CLI's output channels and exit codes (#3022). Every line written
// through Io is value-free: codes, namespaces, table and column names,
// counts, SQLSTATEs and HMAC ids, never a document value or a server message.

export interface Io {
  out(line: string): void;
  err(line: string): void;
}

/** PASS: the run passed. FAIL: the run or a check failed. USAGE: refused before any work. */
export const EXIT = { PASS: 0, FAIL: 1, USAGE: 2 } as const;
