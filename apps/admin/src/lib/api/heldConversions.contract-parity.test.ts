import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { afterEach, describe, expect, it, vi } from "vitest";

import { tryMockHeldConversionsRequest } from "@/lib/mockHeldConversions";

/**
 * #5185: the admin mock answers the held list and the held preview with the
 * keys the API's `heldRowView` sends: the keys it always sends, and the
 * member, D3's name and the click proof only with `include_review`. The keys
 * are read from the API's source, as `creditScoreReads.contract-parity.test.ts`
 * reads its service, so a key renamed or added on either side fails here.
 */
const REPO_ROOT = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "../../../../..",
);
const SERVICE_PATH =
  "apps/api/src/admin/money-operations/admin-money-operations.service.ts";
const DTO_PATH =
  "apps/api/src/admin/money-operations/dto/money-operation.dto.ts";
const ROUTE = "admin/money-operations/held-conversions";

function apiSource(path: string): string {
  return readFileSync(resolve(REPO_ROOT, path), "utf8");
}

function notFound(what: string, path: string): Error {
  return new Error(
    `Could not find ${what} in ${path}. ` +
      "If it was renamed or moved, update this guard; do not delete it.",
  );
}

/**
 * Keys the API sends on every row that no admin page reads, so the admin's
 * type and mock leave them out: the status word (the pages read `open_hold`
 * and `release`) and #4955's rule text (page 17 draws its own partner-check
 * line, decision 1 of #4202). Each must still be one the API sends.
 */
const NOT_READ = ["conversion_status", "rule"];

/** heldRowView's answer: the keys it always sends, and the keys only a review adds. */
function apiRowKeys(): { always: string[]; review: string[] } {
  const block = apiSource(SERVICE_PATH).match(
    /\n {2}private heldRowView\([\s\S]*?\n {4}return \{\n([\s\S]*?)\n {4}\};\n {2}\}/,
  );
  if (!block) throw notFound("heldRowView's answer", SERVICE_PATH);
  const always = [...block[1].matchAll(/^ {6}([A-Za-z_][A-Za-z0-9_]*)[:,]/gm)]
    .map((match) => match[1])
    .sort();
  const review = [...block[1].matchAll(/\.\.\.\(review\s*\?\s*\{([^}]*)\}/g)]
    .flatMap((match) => [...match[1].matchAll(/([A-Za-z_][A-Za-z0-9_]*):/g)])
    .map((match) => match[1])
    .sort();
  return { always, review };
}

/** The keys of `HeldReview.clickProof`, the click proof a review sends. */
function apiClickProofKeys(): string[] {
  const block = apiSource(SERVICE_PATH).match(
    /\ntype HeldReview = \{[\s\S]*?\n {2}clickProof: \{\n([\s\S]*?)\n {2}\} \| null;\n\};/,
  );
  if (!block) throw notFound("HeldReview's clickProof", SERVICE_PATH);
  return [...block[1].matchAll(/^ {4}([A-Za-z_][A-Za-z0-9_]*):/gm)]
    .map((match) => match[1])
    .sort();
}

/** A DTO class's fields. */
function dtoFields(name: string): string[] {
  const block = apiSource(DTO_PATH).match(
    new RegExp(`\\nexport class ${name} \\{([\\s\\S]*?)\\n\\}`),
  );
  if (!block) throw notFound(`export class ${name}`, DTO_PATH);
  return [...block[1].matchAll(/^ {2}([A-Za-z_][A-Za-z0-9_]*)[?!]?:/gm)]
    .map((match) => match[1])
    .sort();
}

function list(query = "") {
  const answer = tryMockHeldConversionsRequest({
    method: "GET",
    path: ROUTE.split("/"),
    searchParams: new URLSearchParams(query),
    body: undefined,
    role: "viewer",
  });
  expect(answer?.status).toBe(200);
  const body = answer?.body as { rows: Record<string, unknown>[] };
  return body.rows;
}

function preview(body: Record<string, unknown>) {
  return tryMockHeldConversionsRequest({
    method: "POST",
    path: `${ROUTE}/preview`.split("/"),
    searchParams: new URLSearchParams(),
    body,
    role: "super_admin",
  });
}

function keysOf(value: unknown): string[] {
  return Object.keys(value as object).sort();
}

function summaryKeys(answer: ReturnType<typeof preview>): string[] {
  expect(answer?.status).toBe(200);
  const body = answer?.body as { summary: unknown };
  return keysOf(body.summary);
}

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("held conversions: the admin mock against the API's source (#5185)", () => {
  it("reads the API's row keys: the order date and its network always, the member, D3's name and the click proof only on request", () => {
    const { always, review } = apiRowKeys();
    for (const key of [
      "member_ref",
      "ordered_at",
      "source",
      "evidence",
      ...NOT_READ,
    ]) {
      expect(always).toContain(key);
    }
    expect(review).toEqual(["click_proof", "memberName", "user_id"]);
    expect(apiClickProofKeys()).toEqual([
      "first_link_at",
      "other_clicks",
      "this_shop_clicks",
      "window_days",
    ]);
    expect(dtoFields("HeldListQueryDto")).toEqual(["include_review"]);
    expect(dtoFields("HeldConversionPreviewDto")).toEqual([
      "conversion_id",
      "include_review",
    ]);
  });

  it("without include_review, each list row and the preview's summary carry exactly the keys the API always sends, less the two no page reads", () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_V2_MOCK", "held-conversions:board");
    const always = apiRowKeys().always.filter((key) => !NOT_READ.includes(key));
    const rows = list();
    expect(rows).toHaveLength(10);
    for (const row of rows) expect(keysOf(row)).toEqual(always);
    expect(summaryKeys(preview({ conversion_id: "90472" }))).toEqual(
      [...always, "keep"].sort(),
    );
  });

  it("with include_review, each list row and the preview's summary add exactly the API's review keys, and each click proof the API's keys", () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_V2_MOCK", "held-conversions:board");
    const { review } = apiRowKeys();
    const always = apiRowKeys().always.filter((key) => !NOT_READ.includes(key));
    const proofKeys = apiClickProofKeys();
    const rows = list("include_review=true");
    expect(rows).toHaveLength(10);
    for (const row of rows) {
      expect(keysOf(row)).toEqual([...always, ...review].sort());
      expect(keysOf(row.memberName)).toEqual(["displayName", "source"]);
      if (row.click_proof !== null) {
        expect(keysOf(row.click_proof)).toEqual(proofKeys);
      }
    }
    expect(
      summaryKeys(preview({ conversion_id: "90472", include_review: true })),
    ).toEqual([...always, ...review, "keep"].sort());
  });

  it("the preview takes exactly the fields the API's DTO declares, and refuses any other as the API does", () => {
    const fields = dtoFields("HeldConversionPreviewDto");
    const body = Object.fromEntries(
      fields.map((field) => [
        field,
        field === "conversion_id" ? "90411" : true,
      ]),
    );
    expect(preview(body)?.status).toBe(200);
    expect(preview({ ...body, member: "x" })).toMatchObject({
      status: 400,
      body: { message: "property member should not exist" },
    });
  });
});
