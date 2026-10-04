// The single-writer suite (test/support/writer-suite.ts) on PGlite, with an
// in-memory advisory lock table standing in for the server's (PGlite has one
// session, so it cannot refuse a second one), and the bridge's own lock
// rules (src/state/writer-lock.ts) on top, with short timings. Each claim
// increments the PGlite database's writer epoch, as the real claim does.

import { PGlite } from "@electric-sql/pglite";

import { createWriterLock } from "../src/state/writer-lock.ts";
import { LockServer, type FakeLockSession } from "./support/lock-server.ts";
import { pgliteSqlClient } from "./support/pglite.ts";
import { writerSuite, type TestLock } from "./support/writer-suite.ts";

const FAST = { initialBackoffMs: 10, maxBackoffMs: 50, heartbeatMs: 50, confirmTimeoutMs: 1_000 } as const;

writerSuite(async () => {
  const db = new PGlite();
  const server = new LockServer(pgliteSqlClient(db));
  return {
    sql: pgliteSqlClient(db),
    lock: async (): Promise<TestLock> => {
      let session: FakeLockSession | null = null;
      const lock = createWriterLock(async () => (session = server.open()), FAST);
      return { lock, kill: async () => session?.kill() };
    },
    close: () => db.close(),
  };
}, "pglite");
