import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { bangkokDayKey } from "@gogocash/contracts";
import { afterEach, describe, expect, it, vi } from "vitest";

import { normaliseProgrammeRulesView } from "@/lib/api/programmeRulesApi";
import { handleMockApiRequest } from "@/lib/mockApiCore";
import { tryMockProgrammeRulesRequest } from "@/lib/mockProgrammeRules";
import { __resetRolesForTest, createRole } from "@/lib/rbac/roleStore";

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
    expect(call("admin/programme-rules/offer/o1/history")).toBeNull();
    expect(call("admin/feature-status")).toBeNull();
  });
});

/**
 * #5705: the program page reads one programme's rules with
 * `GET /admin/programme-rules/offer/:id`, which answered 404 in mock mode. The
 * mock now answers `ProgrammeRulesService.viewForOffer`'s shape for the mock
 * offers (`o1` has a recorded rule and the partner's terms, `o3` is due a
 * re-check, `o4`'s partner terms changed to prohibit cashback; the others
 * have none yet). The API's keys, words and method list are read from its source,
 * so a rename there fails here.
 */
describe("mock API > GET /admin/programme-rules/offer/:id (viewForOffer)", () => {
  const REPO_ROOT = resolve(
    dirname(fileURLToPath(import.meta.url)),
    "../../../..",
  );
  const source = (path: string) =>
    readFileSync(resolve(REPO_ROOT, path), "utf8");
  const SERVICE = source(
    "apps/api/src/programme-rules/programme-rules.service.ts",
  );
  const POLICY = source(
    "apps/api/src/programme-rules/programme-rules.policy.ts",
  );
  const TERMS = source("apps/api/src/programme-rules/programme-rules.terms.ts");

  function typeKeys(text: string, name: string): string[] {
    const match = text.match(
      new RegExp(`export type ${name} = \\{([\\s\\S]*?)\\n\\};`),
    );
    expect(match, `${name} not found in the API`).toBeTruthy();
    return [...match![1].matchAll(/^\s{2}([a-z_]+)[?]?:/gm)].map((m) => m[1]);
  }

  /** The keys of the object `view()` returns, top level only. */
  function viewKeys(): string[] {
    const start = SERVICE.indexOf("  private async view(");
    const body = SERVICE.slice(start, SERVICE.indexOf("\n  }\n", start));
    // `block,` is shorthand; the others are `key: value`.
    return [...body.matchAll(/^ {6}([a-z_]+)(?::|,$)/gm)].map((m) => m[1]);
  }

  async function get(offerId: string, role = "super_admin") {
    return handleMockApiRequest({
      method: "GET",
      path: ["admin", "programme-rules", "offer", offerId],
      searchParams: new URLSearchParams(),
      body: undefined,
      role,
    });
  }

  type View = {
    offer: Record<string, unknown>;
    status: Record<string, unknown>;
    block: { code: string; message: string } | null;
    current: Record<string, unknown> | null;
    partner_terms: Record<string, unknown> | null;
    history: Record<string, unknown>[];
    methods: { key: string; label: string }[];
    recheck_after_days: number;
  };

  it("answers o1, the program page's offer, in the API's shape with its recorded rule", async () => {
    const answer = await get("o1");
    expect(answer.status).toBe(200);
    const view = answer.body as View;
    expect(viewKeys()).toContain("recheck_after_days");
    expect(Object.keys(view).sort()).toEqual(viewKeys().sort());
    expect(view.offer).toEqual({
      id: "o1",
      name: "Banana IT (TH)",
      source: "involve",
      programme_id: "1001",
      cashback_allowed: null,
    });
    expect(Object.keys(view.status).sort()).toEqual(
      typeKeys(POLICY, "ProgrammeRulesStatus").sort(),
    );
    expect(view.status).toMatchObject({
      has_rules: true,
      cashback: "allowed",
      go_live_block: null,
      terms_changed_since_check: false,
      recheck_due: false,
      prohibits_cashback: false,
    });
    expect(view.block).toBeNull();
    // `current` spreads OperatorRules with its dates as text; `partner_terms`
    // spreads PartnerTermsReading and adds the text.
    expect(Object.keys(view.current!).sort()).toEqual(
      typeKeys(POLICY, "OperatorRules").sort(),
    );
    expect(Object.keys(view.partner_terms!).sort()).toEqual(
      [...typeKeys(POLICY, "PartnerTermsReading"), "text"].sort(),
    );
    expect(view.current!.checked_on).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(view.history.map((row) => row.kind)).toEqual([
      "operator",
      "partner_terms",
    ]);
  });

  it("sends the API's method list and re-check days", async () => {
    const view = (await get("o1")).body as View;
    const methods = [
      ...TERMS.matchAll(/\{ key: '([a-z_]+)', label: '([^']+)' \}/g),
    ].map((m) => ({ key: m[1], label: m[2] }));
    expect(methods.length).toBeGreaterThan(5);
    expect(view.methods).toEqual(methods);
    expect(view.recheck_after_days).toBe(
      Number(POLICY.match(/PROGRAMME_RULES_RECHECK_AFTER_DAYS = (\d+)/)![1]),
    );
  });

  it("is read by the page's own normaliser with nothing dropped", async () => {
    const view = normaliseProgrammeRulesView((await get("o1")).body);
    expect(view).not.toBeNull();
    expect(view!.current?.cashback).toBe("allowed");
    expect(view!.partner_terms?.from).toBe("sync");
    expect(view!.history).toHaveLength(2);
  });

  it("answers an offer with no record yet as missing, with the API's block words", async () => {
    const view = (await get("o2")).body as View;
    const missing = POLICY.match(
      /code: PROGRAMME_RULES_MISSING,\s*message:\s*"([^"]+)"/,
    );
    expect(missing).toBeTruthy();
    expect(view.offer).toMatchObject({ id: "o2", programme_id: "1002" });
    expect(view.status).toMatchObject({
      has_rules: false,
      cashback: "unknown",
      go_live_block: "PROGRAMME_RULES_MISSING",
    });
    expect(view.block).toEqual({
      code: "PROGRAMME_RULES_MISSING",
      message: missing![1],
    });
    expect(view.current).toBeNull();
    expect(view.history).toEqual([]);
  });

  it("answers 404 Programme not found. for an unknown offer, and a viewer's read is allowed", async () => {
    const missing = await get("no-such-offer");
    expect(missing.status).toBe(404);
    expect((missing.body as { message: string }).message).toBe(
      "Programme not found.",
    );
    expect((await get("o1", "viewer")).status).toBe(200);
  });

  // #5705 review round 1, L1: the guards below had no test.
  it("refuses a custom role without brands:view, as viewer + @RequirePermission('brands:view'), and lets one with it read", async () => {
    const controller = source(
      "apps/api/src/programme-rules/programme-rules.controller.ts",
    );
    expect(controller).toMatch(
      /@Roles\('viewer'\)\s*@RequirePermission\('brands:view'\)\s*@Get\('offer\/:offerId'\)/,
    );
    const reader = createRole({
      label: "Rules Reader",
      permissions: ["brands:view"],
    });
    const other = createRole({
      label: "Dashboard Reader",
      permissions: ["dashboard:view"],
    });
    try {
      expect((await get("o1", reader.id)).status).toBe(200);
      const refused = await get("o1", other.id);
      expect(refused.status).toBe(403);
      expect((refused.body as { message: string }).message).toBe(
        "You don't have permission for this action. Ask an administrator if you need access.",
      );
    } finally {
      __resetRolesForTest();
    }
  });

  it("answers o3, checked 40 Bangkok days ago, as due a re-check past the API's re-check days, and still free to go live", async () => {
    const view = (await get("o3")).body as View;
    expect(view.offer).toMatchObject({ id: "o3", programme_id: "1003" });
    const days = Math.round(
      (Date.parse(`${bangkokDayKey(Date.now())}T00:00:00.000Z`) -
        Date.parse(`${String(view.current!.checked_on)}T00:00:00.000Z`)) /
        86_400_000,
    );
    expect(days).toBeGreaterThan(view.recheck_after_days);
    expect(view.status).toMatchObject({
      has_rules: true,
      cashback: "allowed",
      go_live_block: null,
      terms_changed_since_check: false,
      recheck_due: true,
      prohibits_cashback: false,
    });
    expect(view.block).toBeNull();
  });

  it("answers o4, whose partner's terms changed after its rules and now prohibit cashback, as blocked with the API's words", async () => {
    const words = POLICY.match(
      /termsChangedSinceCheck\(state\) &&[\s\S]*?message:\s*"([^"]+)"/,
    );
    expect(words).toBeTruthy();
    const view = (await get("o4")).body as View;
    expect(view.offer).toMatchObject({ id: "o4", programme_id: "1004" });
    expect(view.status).toMatchObject({
      has_rules: true,
      cashback: "allowed",
      partner_terms_cashback: "prohibited",
      go_live_block: "PROGRAMME_RULES_PROHIBIT_CASHBACK",
      terms_changed_since_check: true,
      recheck_due: false,
      prohibits_cashback: true,
    });
    expect(view.block).toEqual({
      code: "PROGRAMME_RULES_PROHIBIT_CASHBACK",
      message: words![1],
    });
    expect(view.current!.against_terms_hash).not.toBe(
      view.partner_terms!.terms_hash,
    );
    // Newest first: the new terms, the rules, then the terms they were read
    // against.
    expect(
      view.history.map((row) => `${String(row.kind)} ${String(row.cashback)}`),
    ).toEqual([
      "partner_terms prohibited",
      "operator allowed",
      "partner_terms allowed",
    ]);
  });
});
