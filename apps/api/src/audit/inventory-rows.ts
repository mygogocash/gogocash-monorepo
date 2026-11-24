import { lstatSync, readdirSync } from 'node:fs';
import path from 'node:path';

/**
 * The physical form of a rows file (#6667): one JSON object per line, an empty
 * line between rows, rows in the order the caller gives (the callers sort by
 * module name). Two pull requests that change two different modules change two
 * different lines with an unchanged line between them, so git merges them
 * without a conflict. A row holds only numbers that depend on its own module:
 * nothing is computed across modules.
 */
export function serializeRows(rows: readonly object[]): string {
  return `${rows.map((row) => JSON.stringify(row)).join('\n\n')}\n`;
}

/**
 * Source files that have a shard under `dir`. A shard's path is the path of
 * its source file under `apps/api/src`, plus `.json`. The names come back
 * with `/` separators, sorted by code unit, so two runs list the same set.
 * A missing directory is an empty set: the generator creates it by writing.
 * A symbolic link throws, and so does a file whose name does not end in
 * `.json`, so a walk cannot follow a link out of the shard folder.
 */
export function listShardSourceFiles(dir: string): string[] {
  const out: string[] = [];
  const walk = (current: string): void => {
    let entries: string[];
    try {
      entries = readdirSync(current);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return;
      throw err;
    }
    for (const entry of entries) {
      const full = path.join(current, entry);
      const stat = lstatSync(full);
      if (stat.isSymbolicLink()) {
        throw new Error(`refusing a symbolic link: ${full}`);
      }
      if (stat.isDirectory()) {
        walk(full);
        continue;
      }
      if (!entry.endsWith('.json')) {
        throw new Error(`shard file must end in .json: ${full}`);
      }
      out.push(
        path
          .relative(dir, full)
          .split(path.sep)
          .join('/')
          .slice(0, -'.json'.length),
      );
    }
  };
  walk(dir);
  out.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  return out;
}

/** The rows of a rows file, in file order. Empty lines are the separators. */
export function parseRows<T>(text: string): T[] {
  return text
    .split('\n')
    .filter((line) => line !== '')
    .map((line) => JSON.parse(line) as T);
}
