import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { beforeEach, describe, expect, it, vi } from "vitest";

const mockClient = vi.hoisted(() => ({
  get: vi.fn(),
  put: vi.fn(),
  post: vi.fn(),
  patch: vi.fn(),
  delete: vi.fn(),
}));

vi.mock("@/lib/axios/client", () => ({
  default: mockClient,
}));

import { tryMockAdminFeaturesRequest } from "@/lib/mockAdminFeatures";

import { getCreditScoreAudit, getCreditScoreDetail } from "./adminModulesApi";

/**
 * #4070: the admin's credit score reads, and the mock behind them, pinned to
 * what the API really answers. On the live API the Audit was blank and the
 * detail card read 0, while the mock served the admin's own camelCase names,
 * so review never saw either. These guards read the API's source, as
 * `creditScoreOverride.contract-parity.test.ts` reads its DTO, and fail when
 * the mock or the translation drifts from it.
 */
const REPO_ROOT = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "../../../../..",
);
const API_SERVICE_PATH =
  "apps/api/src/admin/credit-scores/credit-scores.service.ts";
const API_AUDIT_SCHEMA_PATH =
  "apps/api/src/admin/credit-scores/schemas/credit-score-audit.schema.ts";

function apiSource(path: string): string {
  return readFileSync(resolve(REPO_ROOT, path), "utf8");
}

function notFound(what: string, path: string): Error {
  return new Error(
    `Could not find ${what} in ${path}. ` +
      "If it was renamed or moved, update this guard; do not delete it.",
  );
}

/** `getUserDetail`'s answer: its top-level keys and the keys of its `user`. */
function apiDetailFields(): { top: Set<string>; user: Set<string> } {
  const block = apiSource(API_SERVICE_PATH).match(
    /async getUserDetail\([\s\S]*?\n {4}return \{\n([\s\S]*?)\n {4}\};\n {2}\}/,
  );
  if (!block) throw notFound("getUserDetail's answer", API_SERVICE_PATH);
  const top = new Set<string>();
  const user = new Set<string>();
  for (const line of block[1].split("\n")) {
    const topKey = line.match(/^ {6}([A-Za-z_][A-Za-z0-9_]*)[:,]/);
    if (topKey) top.add(topKey[1]);
    const userKey = line.match(/^ {8}([A-Za-z_][A-Za-z0-9_]*):/);
    if (userKey) user.add(userKey[1]);
  }
  return { top, user };
}

/** The keys of the API's `ScoreBreakdown`. */
function apiBreakdownFields(): Set<string> {
  const block = apiSource(API_SERVICE_PATH).match(
    /export interface ScoreBreakdown \{([\s\S]*?)\n\}/,
  );
  if (!block) {
    throw notFound("export interface ScoreBreakdown", API_SERVICE_PATH);
  }
  const fields = new Set<string>();
  for (const line of block[1].split("\n")) {
    const match = line.match(/^ {2}([A-Za-z_][A-Za-z0-9_]*): number;$/);
    if (match) fields.add(match[1]);
  }
  return fields;
}

/**
 * A stored audit row's keys: the schema's props, plus the id, the version key
 * and the two timestamps every lean read carries.
 */
function apiAuditRowFields(): Set<string> {
  const source = apiSource(API_AUDIT_SCHEMA_PATH);
  const block = source.match(/export class CreditScoreAudit \{([\s\S]*?)\n\}/);
  if (!block || !source.includes("@Schema({ timestamps: true })")) {
    throw notFound("export class CreditScoreAudit", API_AUDIT_SCHEMA_PATH);
  }
  const fields = new Set<string>(["_id", "__v", "createdAt", "updatedAt"]);
  for (const line of block[1].split("\n")) {
    const match = line.match(
      /^ {2}([A-Za-z_][A-Za-z0-9_]*)[?!]?: [^;]+;(?:\s*\/\/.*)?$/,
    );
    if (match) fields.add(match[1]);
  }
  return fields;
}

/**
 * Fields the mock detail serves that the API does not. Each powers a panel
 * that renders in mock mode and stays empty on the live API, so add with
 * intent and delete when the API serves the field.
 */
const MOCK_ONLY_DETAIL_FIELDS = new Set([
  // The API serves no score history yet (#3480).
  "history",
  // The API sends `breakdown`; the admin does not draw it as factor bars yet.
  "factors",
]);

function mockAnswer(method: string, path: string[], body?: unknown) {
  const result = tryMockAdminFeaturesRequest({
    method,
    path,
    searchParams: new URLSearchParams(),
    body,
  });
  if (!result) throw new Error(`The mock does not answer /${path.join("/")}`);
  return result;
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("credit score detail: the API's answer, the mock and the admin's reading (#4070)", () => {
  const api = apiDetailFields();

  it("parses the API's detail fields (guards against a vacuous check)", () => {
    expect([...api.top].sort()).toEqual(["breakdown", "user"]);
    expect(api.user.has("credit_score")).toBe(true);
    expect(api.user.has("credit_tier")).toBe(true);
    expect(apiBreakdownFields().has("final_score")).toBe(true);
  });

  it("the mock answers the API's own shape, plus only the declared mock-only fields", () => {
    const body = mockAnswer("GET", ["admin", "credit-scores", "u1"])
      .body as Record<string, unknown>;

    const undeclared = Object.keys(body).filter(
      (key) => !api.top.has(key) && !MOCK_ONLY_DETAIL_FIELDS.has(key),
    );
    expect(undeclared).toEqual([]);
    expect(Object.keys(body.user as object).sort()).toEqual(
      [...api.user].sort(),
    );
    expect(Object.keys(body.breakdown as object).sort()).toEqual(
      [...apiBreakdownFields()].sort(),
    );
  });

  it("keeps MOCK_ONLY_DETAIL_FIELDS free of stale entries", () => {
    const body = mockAnswer("GET", ["admin", "credit-scores", "u1"])
      .body as Record<string, unknown>;
    expect(
      [...MOCK_ONLY_DETAIL_FIELDS].filter((key) => !(key in body)),
    ).toEqual([]);
  });

  it("getCreditScoreDetail reads the score, the tier and the member from the API's answer", async () => {
    mockClient.get.mockResolvedValueOnce({
      data: {
        user: {
          _id: "65f0c0ffee1234567890abcd",
          email: "somchai@example.com",
          username: "somchai.p",
          credit_score: 712,
          credit_tier: "Gold",
          createdAt: "2025-12-29T00:00:00.000Z",
        },
        breakdown: { final_score: 712 },
      },
    });

    await expect(
      getCreditScoreDetail("65f0c0ffee1234567890abcd"),
    ).resolves.toEqual({
      userId: "65f0c0ffee1234567890abcd",
      userName: "somchai.p",
      email: "somchai@example.com",
      currentScore: 712,
      tier: "gold",
      // When the account was opened is not when the score last changed.
      lastUpdated: "",
      history: [],
      factors: [],
    });
  });

  it("getCreditScoreDetail reads the mock's answer the same way", async () => {
    const body = mockAnswer("GET", ["admin", "credit-scores", "u1"]).body as {
      user: { credit_score: number; credit_tier: string };
    };
    mockClient.get.mockResolvedValueOnce({ data: body });

    const detail = await getCreditScoreDetail("u1");

    expect(detail?.currentScore).toBe(body.user.credit_score);
    expect(detail?.tier).toBe(body.user.credit_tier.toLowerCase());
  });
});

describe("credit score audit: the stored rows, the mock and the admin's reading (#4070)", () => {
  const apiFields = apiAuditRowFields();

  it("parses the API's audit row fields (guards against a vacuous check)", () => {
    for (const key of [
      "admin_id",
      "admin_label",
      "admin_role",
      "previous_score",
      "new_score",
      "change_type",
      "reason",
      "createdAt",
    ]) {
      expect(apiFields.has(key)).toBe(true);
    }
  });

  it("the mock stores an override as the API's row and answers newest first, as a bare array", () => {
    mockAnswer("PUT", ["admin", "credit-scores", "u2", "override"], {
      newScore: 640,
      reason: "goodwill",
    });
    mockAnswer("PUT", ["admin", "credit-scores", "u2", "override"], {
      newScore: 660,
      reason: "fraud_review",
    });

    const body = mockAnswer("GET", ["admin", "credit-scores", "u2", "audit"])
      .body as Record<string, unknown>[];

    expect(Array.isArray(body)).toBe(true);
    for (const row of body) {
      expect(Object.keys(row).filter((key) => !apiFields.has(key))).toEqual([]);
    }
    expect(body.map((row) => row.new_score)).toEqual([660, 640]);
    expect(body[0]).toMatchObject({
      change_type: "manual_override",
      reason: "fraud_review",
      previous_score: 640,
      admin_label: "verified-admin",
      admin_role: "superadmin",
    });
  });

  it("getCreditScoreAudit reads the mock's rows into the table's names", async () => {
    mockAnswer("PUT", ["admin", "credit-scores", "u3", "override"], {
      newScore: 610,
      reason: "goodwill",
    });
    mockClient.get.mockResolvedValueOnce({
      data: mockAnswer("GET", ["admin", "credit-scores", "u3", "audit"]).body,
    });

    const [line] = await getCreditScoreAudit("u3");

    expect(line).toMatchObject({
      toScore: 610,
      reason: "goodwill",
      adminLabel: "verified-admin",
      adminRole: "superadmin",
    });
    expect(line?.adminId).not.toBe("");
    expect(line?.timestamp).not.toBe("");
  });

  it("the mock refuses a blank reason with 400 and writes no row, as the API does", () => {
    const result = mockAnswer(
      "PUT",
      ["admin", "credit-scores", "u4", "override"],
      { newScore: 500, reason: "   " },
    );

    expect(result.status).toBe(400);
    expect(
      mockAnswer("GET", ["admin", "credit-scores", "u4", "audit"]).body,
    ).toEqual([]);
  });
});
