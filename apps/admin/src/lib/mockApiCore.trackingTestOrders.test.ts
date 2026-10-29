import { describe, expect, it } from "vitest";

import { handleMockApiRequest, type MockApiResult } from "@/lib/mockApiCore";

/** The Lazada seed row: iPhone, offer 520, tracked against partner record 763322654. */
const LAZADA_ID = "652a3ed1d92d82000b8b5037";
const RESULT_PATH = (id: string) => [
  "admin",
  "tracking-test-orders",
  id,
  "result",
];
const LOG_PATH = ["admin", "tracking-test-orders"];

function call(
  role: string,
  method: string,
  path: string[],
  body?: unknown,
  query = "",
): Promise<MockApiResult> {
  return handleMockApiRequest({
    method,
    path,
    searchParams: new URLSearchParams(query),
    body,
    role,
  });
}

type Row = { id: string; tested_at: string; offer_id?: number };

describe("mock API > admin/tracking-test-orders (#3133 B4)", () => {
  it("lists the log for a viewer, newest test purchase first, with the offer id", async () => {
    const result = await call(
      "viewer",
      "GET",
      LOG_PATH,
      undefined,
      "limit=100",
    );
    expect(result.status).toBe(200);
    const items = (result.body as { items: Row[] }).items;
    const times = items.map((item) => Date.parse(item.tested_at));
    expect(times).toEqual([...times].sort((a, b) => b - a));
    expect(items.find((item) => item.id === LAZADA_ID)?.offer_id).toBe(520);
  });

  it("records a test order for an editor and lists it first", async () => {
    const testedAt = new Date(Date.now() - 60_000).toISOString();
    const created = await call("editor", "POST", LOG_PATH, {
      tested_at: testedAt,
      platform: "android",
      app_version: "1.0.13 (140)",
      shop_name: "Shopee TH",
    });
    expect(created.status).toBe(201);
    const id = (created.body as { id: string }).id;

    const listed = await call("viewer", "GET", LOG_PATH);
    expect((listed.body as { items: Row[] }).items[0].id).toBe(id);
  });

  it("sets a partner record id for an editor, and a null removes it", async () => {
    const set = await call("editor", "PATCH", RESULT_PATH(LAZADA_ID), {
      result: "tracked",
      conversion_id: "987654321",
    });
    expect(set.status).toBe(200);
    expect((set.body as { conversion_id?: string }).conversion_id).toBe(
      "987654321",
    );

    const resultOnly = await call("editor", "PATCH", RESULT_PATH(LAZADA_ID), {
      result: "not_tracked",
    });
    expect(resultOnly.status).toBe(200);
    expect((resultOnly.body as { conversion_id?: string }).conversion_id).toBe(
      "987654321",
    );

    const cleared = await call("editor", "PATCH", RESULT_PATH(LAZADA_ID), {
      result: "tracked",
      conversion_id: null,
    });
    expect(cleared.status).toBe(200);
    expect(cleared.body).not.toHaveProperty("conversion_id");

    const tooLong = await call("editor", "PATCH", RESULT_PATH(LAZADA_ID), {
      result: "tracked",
      conversion_id: "12345678901234567",
    });
    expect(tooLong.status).toBe(400);
    expect(tooLong.body).toEqual({
      message: "conversion_id must match /^\\d{1,16}$/ regular expression",
    });
  });

  it("refuses a viewer's record with 403", async () => {
    const result = await call("viewer", "POST", LOG_PATH, {
      tested_at: new Date(Date.now() - 60_000).toISOString(),
      platform: "ios",
      app_version: "1.0.13 (140)",
      shop_name: "Lazada TH",
    });
    expect(result.status).toBe(403);
  });

  it("answers 404 for an unknown id and 400 for a malformed one", async () => {
    const unknown = await call(
      "editor",
      "PATCH",
      RESULT_PATH("652a3ed1d92d82000b8b5099"),
      { result: "tracked" },
    );
    expect(unknown.status).toBe(404);

    const malformed = await call("editor", "PATCH", RESULT_PATH("nope"), {
      result: "tracked",
    });
    expect(malformed.status).toBe(400);
  });
});
