import assert from "node:assert/strict";
import { test } from "node:test";

import {
  FallbackError,
  fallbackAuthorityFromEnv,
  requireFallbackAuthority,
  type FallbackErrorCode,
} from "../src/fallback.ts";

function codeOf(fn: () => unknown): FallbackErrorCode {
  try {
    fn();
  } catch (error) {
    assert.ok(error instanceof FallbackError);
    assert.equal(error.message, error.code);
    return error.code;
  }
  assert.fail("expected a FallbackError");
}

const LEDGER = "2026-10-03-compare-fallback-recheck";

test("an unset, empty or '0' flag disables the fallback", () => {
  for (const env of [{}, { COMPARE_FALLBACK_RECHECK: "" }, { COMPARE_FALLBACK_RECHECK: "0" }, { COMPARE_FALLBACK_RECHECK: "0", COMPARE_FALLBACK_LEDGER_ENTRY: LEDGER }]) {
    assert.deepEqual(fallbackAuthorityFromEnv(env), { enabled: false });
  }
});

test("'1' needs a ledger entry name", () => {
  assert.deepEqual(fallbackAuthorityFromEnv({ COMPARE_FALLBACK_RECHECK: "1", COMPARE_FALLBACK_LEDGER_ENTRY: LEDGER }), {
    enabled: true,
    ledgerEntry: LEDGER,
  });
  assert.equal(codeOf(() => fallbackAuthorityFromEnv({ COMPARE_FALLBACK_RECHECK: "1" })), "ledger-entry-missing");
  assert.equal(codeOf(() => fallbackAuthorityFromEnv({ COMPARE_FALLBACK_RECHECK: "1", COMPARE_FALLBACK_LEDGER_ENTRY: "" })), "ledger-entry-missing");
  for (const entry of ["compare-fallback", "2026-10-03", "2026-10-03-Upper", "2026-10-03-a_b", "2026-10-03-a/../b", " 2026-10-03-a", "2026-10-03-a-", "26-10-03-a"]) {
    assert.equal(
      codeOf(() => fallbackAuthorityFromEnv({ COMPARE_FALLBACK_RECHECK: "1", COMPARE_FALLBACK_LEDGER_ENTRY: entry })),
      "ledger-entry-invalid",
      entry,
    );
  }
});

test("any other flag value is flag-invalid, and the error never echoes it", () => {
  for (const flag of ["true", "yes", "2", " 1", "1 ", "on", "SENTINEL"]) {
    try {
      fallbackAuthorityFromEnv({ COMPARE_FALLBACK_RECHECK: flag, COMPARE_FALLBACK_LEDGER_ENTRY: LEDGER });
      assert.fail("expected a FallbackError");
    } catch (error) {
      assert.ok(error instanceof FallbackError);
      assert.equal(error.code, "flag-invalid");
      assert.ok(!String(error.stack).includes("SENTINEL"));
    }
  }
});

test("requireFallbackAuthority returns the ledger entry, or throws gate2-required", () => {
  assert.equal(requireFallbackAuthority({ enabled: true, ledgerEntry: LEDGER }), LEDGER);
  assert.equal(codeOf(() => requireFallbackAuthority({ enabled: false })), "gate2-required");
});
