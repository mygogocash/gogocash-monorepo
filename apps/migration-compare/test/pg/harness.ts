/**
 * Shared harness for the real-Postgres tier (test:pg). It runs against a
 * disposable postgres:18 named by COMPARE_TEST_PG_URL, for example
 * `postgres://postgres@127.0.0.1:55432/postgres` in the conformance workflow.
 * Each suite gets a fresh database, dropped afterwards.
 *
 * Without the URL the suites skip; with COMPARE_REQUIRE_PG=1 a missing URL
 * is a failure, so the conformance workflow cannot pass by skipping (the
 * apps/ops-run rs0 harness pattern).
 */

import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { test, type TestContext } from "node:test";

import { connectPg } from "../../src/sql/pg.ts";
import type { PgConnection } from "../../src/sql/session.ts";

const BASE_URL = process.env.COMPARE_TEST_PG_URL;
const REQUIRED = process.env.COMPARE_REQUIRE_PG === "1";

/**
 * Registers `body` as a real-Postgres test, skipped without a URL unless the
 * URL is required, in which case a missing URL fails the run.
 */
export function pgTest(name: string, body: (t: TestContext) => Promise<void>): void {
  if (BASE_URL) {
    test(name, { timeout: 120_000 }, body);
  } else if (REQUIRED) {
    test(name, () => {
      assert.fail("COMPARE_REQUIRE_PG=1 but COMPARE_TEST_PG_URL is not set.");
    });
  } else {
    test(name, { skip: "COMPARE_TEST_PG_URL is not set" }, () => {});
  }
}

export interface FreshDatabase {
  /** The test URL with the fresh database as its path. */
  readonly url: string;
  /** A writable session on the fresh database, for setup. */
  connect(options?: { readonly readOnly?: boolean }): Promise<PgConnection>;
  drop(): Promise<void>;
}

/** Creates `compare_<random>` on the test server; drop() removes it. */
export async function freshDatabase(): Promise<FreshDatabase> {
  assert.ok(BASE_URL, "COMPARE_TEST_PG_URL is not set");
  const name = `compare_${randomBytes(6).toString("hex")}`;
  const admin = await connectPg(BASE_URL, { readOnly: false, applicationName: "migration-compare-test" });
  try {
    await admin.query(`CREATE DATABASE ${name}`);
  } finally {
    await admin.end();
  }
  const target = new URL(BASE_URL);
  target.pathname = `/${name}`;
  const url = target.toString();
  return {
    url,
    connect: (options) =>
      connectPg(url, { readOnly: options?.readOnly ?? false, applicationName: "migration-compare-test" }),
    async drop() {
      const cleanup = await connectPg(BASE_URL, { readOnly: false, applicationName: "migration-compare-test" });
      try {
        await cleanup.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
      } finally {
        await cleanup.end();
      }
    },
  };
}
