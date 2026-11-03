import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { mockWithdrawDetail } from "./data";

/**
 * The mock withdraw-detail `user` must match the API payload FIELD FOR FIELD.
 *
 * WHY THIS GUARD EXISTS
 * `listCheckWithdrawNew` returned only `{ email, mobile }` while this fixture
 * supplied twenty-plus fields including `createdAt`, `buyerId` and
 * `publisherId`. Every local review and design check therefore saw a fully
 * populated page, while production rendered an em dash for nineteen fields and
 * — because `Account created` falls back to the LINKED MyCashback document when
 * the GoGoCash value is absent — displayed the MyCashback account's creation
 * date under a GoGoCash label. A GoGoCash row created 2025-12-29 rendered as
 * "Account created: 11/02/2025".
 *
 * A fixture richer than its API silently disables local verification for every
 * field it over-supplies. The bug was invisible precisely BECAUSE the mock was
 * the flattering one. So the divergence itself is what this test fails on,
 * rather than any single symptom of it.
 *
 * Fields the API genuinely does not serve are declared in `MOCK_ONLY_FIELDS`
 * below. That list is deliberately explicit and is itself checked for staleness
 * — an allowlist nobody prunes becomes a rubber stamp.
 */

const REPO_ROOT = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "../../../../../..",
);

const API_SUMMARY_PATH = "apps/api/src/withdraw/admin-user-summary.ts";

/**
 * Fields present in the fixture that the API does NOT return today.
 *
 * Each one powers a panel that renders locally but stays empty in production
 * until the API serves it. Keeping them is a deliberate choice, not an
 * oversight — but every addition here widens the gap between what reviewers see
 * and what customers see, so add with intent and delete when the API catches up.
 *
 * `buyerId` / `publisherId` are deliberately NOT allowed: they live on the
 * MyCashback document and reach the page through
 * `/admin/get-mycashback-user`, so supplying them on the user would bypass the
 * very fallback path that produced the original bug.
 */
const MOCK_ONLY_FIELDS = new Set([
  "emails",
  "mobiles",
  "fullName",
  "firstName",
  "lastName",
  "gogopassActive",
  "rating",
  "creditScoreType",
  "totalCashback",
  "totalCashbackCurrency",
]);

/**
 * Keys of the `WithdrawUserSummary` type — the API's declared response shape.
 *
 * Parsed from source rather than imported: `apps/admin` does not depend on
 * `apps/api`, and adding that dependency to satisfy a test would be worse than
 * reading the file. The sanity assertions below exist so that a rename or
 * refactor makes this guard FAIL rather than silently match nothing — a parity
 * check that quietly stops checking is worse than no check at all.
 */
function apiSummaryFields(): Set<string> {
  const source = readFileSync(resolve(REPO_ROOT, API_SUMMARY_PATH), "utf8");
  const block = source.match(
    /export type WithdrawUserSummary = \{([\s\S]*?)\n\};/,
  );

  if (!block) {
    throw new Error(
      `Could not find "export type WithdrawUserSummary" in ${API_SUMMARY_PATH}. ` +
        `If it was renamed or moved, update this guard — do not delete it.`,
    );
  }

  const fields = new Set<string>();
  for (const line of block[1].split("\n")) {
    // Only top-level property declarations; doc comments and nested lines are
    // indented differently or do not match the `name?: type;` shape.
    const match = line.match(/^ {2}([A-Za-z_][A-Za-z0-9_]*)\??:/);
    if (match) fields.add(match[1]);
  }
  return fields;
}

describe("mock withdraw-detail user ↔ API payload parity", () => {
  const apiFields = apiSummaryFields();
  const mockFields = Object.keys(
    mockWithdrawDetail.user as Record<string, unknown>,
  );

  it("parses a plausible field set from the API type (guards against a vacuous check)", () => {
    expect(apiFields.size).toBeGreaterThan(10);
    // The two the original bug turned on.
    expect(apiFields.has("createdAt")).toBe(true);
    expect(apiFields.has("updatedAt")).toBe(true);
  });

  it("declares no fixture field that the API does not return", () => {
    const undeclared = mockFields.filter(
      (field) => !apiFields.has(field) && !MOCK_ONLY_FIELDS.has(field),
    );

    expect(
      undeclared,
      `The mock user carries field(s) the API never returns: ${undeclared.join(", ")}.\n` +
        `A fixture richer than its API hides bugs instead of surfacing them — that is\n` +
        `exactly how "Account created" came to show a MyCashback date in production.\n` +
        `Either remove the field, or add it to MOCK_ONLY_FIELDS with a reason.`,
    ).toEqual([]);
  });

  it("exercises every field the API does return", () => {
    const missing = [...apiFields].filter(
      (field) => !mockFields.includes(field),
    );

    expect(
      missing,
      `The API returns field(s) absent from the mock: ${missing.join(", ")}.\n` +
        `Local review would render these blank while production shows data, so the\n` +
        `fixture cannot verify them. Add them to the mock user.`,
    ).toEqual([]);
  });

  it("keeps MOCK_ONLY_FIELDS free of stale entries", () => {
    const stale = [...MOCK_ONLY_FIELDS].filter(
      (field) => !mockFields.includes(field),
    );

    expect(
      stale,
      `MOCK_ONLY_FIELDS names field(s) no longer in the mock: ${stale.join(", ")}.\n` +
        `Remove them, so the allowlist keeps meaning something.`,
    ).toEqual([]);
  });

  /**
   * #3478: sign-ins are not a member field. Both Login tabs read them from
   * `GET /admin/members/:userId/sign-ins`, which the mock answers from its own
   * fixture, so the user no longer carries a sample log the API never sends.
   */
  it("carries no sign-in log on the user (#3478)", () => {
    expect(mockFields).not.toContain("userLog");
    expect(MOCK_ONLY_FIELDS.has("userLog")).toBe(false);
  });

  /**
   * The specific regression. `buyerId` and `publisherId` belong to the
   * MyCashback document and must reach the page through the MyCashback
   * endpoint, never preloaded onto the user — that is what stopped the fallback
   * path from ever executing locally.
   */
  it("never supplies MyCashback identifiers on the user", () => {
    expect(mockFields).not.toContain("buyerId");
    expect(mockFields).not.toContain("publisherId");
  });
});
