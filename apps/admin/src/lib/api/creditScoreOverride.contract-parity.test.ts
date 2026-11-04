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

import { putCreditScoreOverride } from "./adminModulesApi";

/**
 * #4070: the admin sent `adminId` with every credit score override. The API's
 * `OverrideCreditScoreDto` never declared it, and the global ValidationPipe
 * (`forbidNonWhitelisted`) answers 400 to an undeclared body key, so no
 * override saved on the live API while the mock accepted it. This guard reads
 * the DTO from source, as `withdrawUser.contract-parity.test.ts` reads its API
 * type, and fails when the client would send a key the DTO lacks.
 */
const REPO_ROOT = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "../../../../..",
);
const API_DTO_PATH = "apps/api/src/admin/credit-scores/dto/credit-score.dto.ts";

function overrideDtoFields(): Set<string> {
  const source = readFileSync(resolve(REPO_ROOT, API_DTO_PATH), "utf8");
  const block = source.match(
    /export class OverrideCreditScoreDto \{([\s\S]*?)\n\}/,
  );
  if (!block) {
    throw new Error(
      `Could not find "export class OverrideCreditScoreDto" in ${API_DTO_PATH}. ` +
        "If it was renamed or moved, update this guard; do not delete it.",
    );
  }
  const fields = new Set<string>();
  for (const line of block[1].split("\n")) {
    // Property declarations only; decorator lines start with "@".
    const match = line.match(/^ {2}([A-Za-z_][A-Za-z0-9_]*)[?!]?: [^;]+;$/);
    if (match) fields.add(match[1]);
  }
  return fields;
}

describe("credit score override body and the API's OverrideCreditScoreDto (#4070)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockClient.put.mockResolvedValue({ data: {} });
  });

  it("parses the DTO's fields (guards against a vacuous check)", () => {
    const fields = overrideDtoFields();
    expect(fields.has("newScore")).toBe(true);
    expect(fields.has("reason")).toBe(true);
  });

  it("sends only fields the DTO declares, whatever the caller passes", async () => {
    const fields = overrideDtoFields();
    const legacyForm = { newScore: 650, reason: "goodwill", adminId: "admin" };

    await putCreditScoreOverride("u1", legacyForm);

    expect(mockClient.put).toHaveBeenCalledTimes(1);
    const [url, body] = mockClient.put.mock.calls[0] as [
      string,
      Record<string, unknown>,
    ];
    expect(url).toBe("/admin/credit-scores/u1/override");
    const undeclared = Object.keys(body).filter((key) => !fields.has(key));
    expect(
      undeclared,
      `The override body carries key(s) the API's DTO does not declare: ${undeclared.join(", ")}. ` +
        "The global ValidationPipe answers 400 to those.",
    ).toEqual([]);
    expect(body).toEqual({ newScore: 650, reason: "goodwill" });
  });
});
