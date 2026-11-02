import { afterEach, describe, expect, it, vi } from "vitest";

import { tryMockProgrammeRulesRequest } from "@/lib/mockProgrammeRules";

function call(path = "admin/programme-rules/report", role = "viewer") {
  return tryMockProgrammeRulesRequest({
    method: "GET",
    path: path.split("/"),
    searchParams: new URLSearchParams(),
    body: undefined,
    role,
  });
}

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("mockProgrammeRules (#4225)", () => {
  it("answers the report with sample rows that cover every frame", () => {
    const result = call();
    expect(result?.status).toBe(200);
    const body = result?.body as {
      counts: Record<string, number>;
      rows: unknown[];
    };
    expect(body.counts.live).toBe(4);
    expect(body.counts.prohibits_cashback).toBe(1);
    expect(body.counts.terms_changed).toBe(1);
    expect(body.counts.no_rules).toBe(1);
    expect(body.counts.recheck_due).toBe(1);
    expect(body.rows).toHaveLength(4);
  });

  it("draws empty, error and refused from NEXT_PUBLIC_ADMIN_V2_MOCK", () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_V2_MOCK", "program-rules:empty");
    const empty = call()?.body as { counts: { live: number }; rows: unknown[] };
    expect(empty.counts.live).toBe(0);
    expect(empty.rows).toEqual([]);

    vi.stubEnv("NEXT_PUBLIC_ADMIN_V2_MOCK", "program-rules:error");
    expect(call()?.status).toBe(500);

    vi.stubEnv("NEXT_PUBLIC_ADMIN_V2_MOCK", "program-rules:refused");
    const refused = call();
    expect(refused).not.toBeNull();
    expect(refused!.status).toBe(403);
    expect((refused!.body as { message: string }).message).toMatch(
      /permission/i,
    );
  });

  it("ignores other paths", () => {
    expect(call("admin/programme-rules/offer/o1")).toBeNull();
    expect(call("admin/feature-status")).toBeNull();
  });
});
