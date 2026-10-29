import { describe, expect, it } from "vitest";

import { handleMockApiRequest, type MockApiResult } from "@/lib/mockApiCore";

const RUNS_PATH = ["admin", "shop-orders-watch", "runs"];

function call(query = ""): Promise<MockApiResult> {
  return handleMockApiRequest({
    method: "GET",
    path: RUNS_PATH,
    searchParams: new URLSearchParams(query),
    body: undefined,
    role: "viewer",
  });
}

type Report = {
  retention_days: number;
  runs: { day: string }[];
  run: { day: string; status: string; shops: unknown[] } | null;
};

describe("mock API > admin/shop-orders-watch/runs (#3133 F2)", () => {
  it("lists the saved runs for a viewer, newest first, with the newest run and its three shops", async () => {
    const result = await call();

    expect(result.status).toBe(200);
    const body = result.body as Report;
    expect(body.retention_days).toBe(90);
    expect(body.runs.map((run) => run.day)).toEqual([
      "2026-10-29",
      "2026-10-28",
    ]);
    expect(body.run?.day).toBe("2026-10-29");
    expect(body.run?.shops).toHaveLength(3);
  });

  it("reads a chosen day, including one whose tap read was refused", async () => {
    const result = await call("day=2026-10-28");

    expect(result.status).toBe(200);
    expect((result.body as Report).run).toMatchObject({
      day: "2026-10-28",
      status: "taps_unreadable",
      shops: [],
    });
  });

  it("answers a day with no run with run null, not an error", async () => {
    const result = await call("day=2020-01-01");

    expect(result.status).toBe(200);
    expect((result.body as Report).run).toBeNull();
  });

  it("refuses a day that is not yyyy-mm-dd with a 400", async () => {
    const result = await call("day=bad");

    expect(result.status).toBe(400);
  });

  it("refuses a day with extra characters with a 400", async () => {
    expect((await call("day=2026-10-28x")).status).toBe(400);
  });
});
