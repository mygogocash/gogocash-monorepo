import { spawnSync } from 'node:child_process';
import { closeSync, mkdirSync, openSync, statSync, unlinkSync } from 'node:fs';
import path from 'node:path';

const API_DIR = path.resolve(__dirname, '../../..');
const LOCK = path.join(API_DIR, 'node_modules/.generated/prisma-generate.lock');

/**
 * The `prisma:generate` script. Specs that load the client call it in
 * `beforeAll`. The client is git-ignored, and a lock keeps two Jest workers
 * from writing it at once.
 */
export function generatePrismaClient(): void {
  mkdirSync(path.dirname(LOCK), { recursive: true });
  const fd = lock();
  try {
    const result = spawnSync('npm', ['run', 'prisma:generate'], {
      cwd: API_DIR,
      encoding: 'utf8',
      timeout: 110_000,
    });
    if (result.status !== 0) {
      throw new Error(
        `prisma generate failed\n${result.stdout ?? ''}\n${result.stderr ?? ''}\n${result.error ?? ''}`,
      );
    }
  } finally {
    closeSync(fd);
    try {
      unlinkSync(LOCK);
    } catch {
      // The lock was already removed.
    }
  }
}

function lock(): number {
  const deadline = Date.now() + 120_000;
  for (;;) {
    try {
      return openSync(LOCK, 'wx');
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== 'EEXIST') throw error;
      try {
        if (Date.now() - statSync(LOCK).mtimeMs > 180_000) unlinkSync(LOCK);
      } catch {
        // The holder removed it.
      }
      if (Date.now() > deadline) {
        throw new Error('prisma generate stayed locked');
      }
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100);
    }
  }
}
