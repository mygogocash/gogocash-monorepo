// Registers an e2e test on the file's replica set (test/rs0/harness.ts):
// skipped without one, failed when SYNC_BRIDGE_REQUIRE_MONGO=1 says it must
// exist. Kept apart from ./harness.ts, which the soak CLI imports outside
// node:test.

import assert from "node:assert/strict";
import { test } from "node:test";

import { rs0Test, type Rs0 } from "../rs0/harness.ts";
import { ON_PG, PG_REQUIRED } from "./harness.ts";

/**
 * Registers an e2e test on the file's replica set. With SYNC_BRIDGE_REQUIRE_PG=1
 * and no SYNC_BRIDGE_TEST_PG_URL it fails instead of falling back to PGlite.
 */
export function e2eTest(
  name: string,
  body: (rs: Rs0) => Promise<void>,
  timeout = 600_000,
  options: { readonly pgOnly?: string } = {},
): void {
  if (options.pgOnly !== undefined && !ON_PG && !PG_REQUIRED) {
    test(name, { skip: options.pgOnly }, () => {});
    return;
  }
  rs0Test(
    name,
    async (rs) => {
      if (PG_REQUIRED && !ON_PG) assert.fail("SYNC_BRIDGE_REQUIRE_PG=1 but SYNC_BRIDGE_TEST_PG_URL is not set.");
      await body(rs);
    },
    { timeout },
  );
}
