import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { afterEach, describe, expect, it, vi } from "vitest";
import {
  ADMIN_V2_EMAIL_COUNTS_COUNTRY_SCOPED_CODE,
  ADMIN_V2_EMAIL_COUNTS_INDEX_NOT_READY_CODE,
  ADMIN_V2_EMAIL_COUNTS_PATH,
  adminV2EmailCountsWindowStart,
  bangkokDayKey,
  type AdminV2EmailCatalogResponse,
  type AdminV2EmailCountsResponse,
} from "@gogocash/contracts";

import { tryMockAdminV2SettingsInboxStoreRequest } from "@/lib/mockAdminV2SettingsInboxStore";
import {
  MOCK_EMAIL_COUNTS_HEAD_OFFICE_ONLY,
  MOCK_EMAIL_COUNTS_INDEX_NOT_READY,
  MOCK_EMAIL_COUNT_MESSAGES,
  MOCK_OPS_ALERT_KEYS,
  mockEmailCounts,
  tryMockEmailCountsRequest,
} from "@/lib/mockEmailCounts";
import { __resetRolesForTest, createRole } from "@/lib/rbac/roleStore";

/**
 * #5723 (email slice 2.3): mock mode serves `GET /admin/emails/counts` in the
 * API's shape, rows and refusals, so Transactional emails draws the same
 * locally as on the server. `apps/admin` does not depend on `apps/api`, so the
 * API's lists and words are read from its source; the sanity checks make a
 * rename fail here instead of matching nothing.
 */
const REPO_ROOT = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "../../../../../..",
);
const source = (path: string) => readFileSync(resolve(REPO_ROOT, path), "utf8");

const OPS_CATALOG = "apps/api/src/ops-alert/ops-alert-event.catalog.ts";
const SERVICE =
  "apps/api/src/notification-campaign/admin-email-counts.service.ts";
const CONTROLLER =
  "apps/api/src/notification-campaign/admin-email-counts.controller.ts";
const CONTRACT = "packages/contracts/src/admin-v2-email-counts.ts";

function apiOpsKeys(): string[] {
  const block = source(OPS_CATALOG).match(
    /export const OPS_ALERT_EVENT_KEYS = \[([\s\S]*?)\] as const;/,
  );
  expect(block, "OPS_ALERT_EVENT_KEYS not found in the API").toBeTruthy();
  return [...block![1].matchAll(/'([a-z_.]+)'/g)].map((m) => m[1]);
}

function contractRowFields(): string[] {
  const block = source(CONTRACT).match(
    /export interface AdminV2EmailCountRow \{([\s\S]*?)\n\}/,
  );
  expect(block, "AdminV2EmailCountRow not found in the contract").toBeTruthy();
  return [...block![1].matchAll(/^\s{2}([a-z_]+):/gm)].map((m) => m[1]).sort();
}

function call(role = "viewer") {
  return tryMockEmailCountsRequest({
    method: "GET",
    path: ["admin", "emails", "counts"],
    searchParams: new URLSearchParams(),
    body: undefined,
    role,
  });
}

function ok(role = "viewer"): AdminV2EmailCountsResponse {
  const result = call(role);
  expect(result?.status).toBe(200);
  return result!.body as AdminV2EmailCountsResponse;
}

afterEach(() => {
  vi.unstubAllEnvs();
  __resetRolesForTest();
});

describe("email counts mock matches the API (#5723 slice 2.3)", () => {
  it("answers the contract's path and nothing else", () => {
    expect(ADMIN_V2_EMAIL_COUNTS_PATH).toBe("/admin/emails/counts");
    expect(source(CONTROLLER)).toContain("@Controller('admin/emails')");
    expect(source(CONTROLLER)).toContain("@Get('counts')");
    for (const path of [
      ["admin", "emails", "counts", "x"],
      ["admin", "emails", "catalog"],
      ["admin", "email", "counts"],
    ]) {
      expect(
        tryMockEmailCountsRequest({
          method: "GET",
          path,
          searchParams: new URLSearchParams(),
          body: undefined,
        }),
      ).toBeNull();
    }
    expect(
      tryMockEmailCountsRequest({
        method: "POST",
        path: ["admin", "emails", "counts"],
        searchParams: new URLSearchParams(),
        body: undefined,
      }),
    ).toBeNull();
  });

  it("lists the ops alert kinds the API lists, in its order", () => {
    expect(apiOpsKeys()).toHaveLength(38);
    expect([...MOCK_OPS_ALERT_KEYS]).toEqual(apiOpsKeys());
  });

  it("lists the catalog mock's messages on their channels, in catalog order", () => {
    const catalog = tryMockAdminV2SettingsInboxStoreRequest({
      method: "GET",
      path: ["admin", "emails", "catalog"],
      searchParams: new URLSearchParams(),
      body: undefined,
      role: "superadmin",
    });
    expect(catalog?.status).toBe(200);
    const events = (catalog!.body as AdminV2EmailCatalogResponse).events;
    expect(events.length).toBeGreaterThan(10);
    expect(
      MOCK_EMAIL_COUNT_MESSAGES.map((m) => `${m.key}:${m.channels.join(",")}`),
    ).toEqual(events.map((e) => `${e.key}:${e.channels.join(",")}`));
  });

  it("answers the API's shape: every message on its channels then in_app, then every ops kind by email", () => {
    const body = ok();
    expect(Object.keys(body).sort()).toEqual([
      "rows",
      "skips_recorded",
      "window",
    ]);
    expect(body.skips_recorded).toBe(false);
    expect(
      body.rows.map((r) => `${r.ledger}:${r.event_key}:${r.channel}`),
    ).toEqual([
      ...MOCK_EMAIL_COUNT_MESSAGES.flatMap((m) =>
        [...m.channels, "in_app"].map((c) => `member:${m.key}:${c}`),
      ),
      ...MOCK_OPS_ALERT_KEYS.map((key) => `ops:${key}:email`),
    ]);
    const fields = contractRowFields();
    expect(fields).toContain("failed_by_kind");
    for (const row of body.rows) {
      expect(Object.keys(row).sort()).toEqual(fields);
      expect(row.failed).toBe(
        row.failed_by_kind.reduce((total, entry) => total + entry.count, 0),
      );
      if (row.sent === 0) expect(row.last_sent_at).toBeNull();
    }
    // Counts only, as the API: no member id, address or provider id.
    expect(JSON.stringify(body)).not.toMatch(/[0-9a-f]{24}|@|re_[0-9a-f]/);
  });

  it("puts the window on the Bangkok clock, 30 days, with every sent time inside it", () => {
    vi.useFakeTimers();
    try {
      // 7 Nov 2026, 01:30 in Bangkok (6 Nov, 18:30Z): the Bangkok day, not UTC's.
      vi.setSystemTime(new Date("2026-11-06T18:30:00.000Z"));
      const body = ok();
      expect(body.window).toEqual({
        days: 30,
        from: "2026-10-08T17:00:00.000Z",
        to: "2026-11-06T18:30:00.000Z",
        time_zone: "Asia/Bangkok",
      });
      expect(Date.parse(body.window.from)).toBe(
        adminV2EmailCountsWindowStart(Date.parse(body.window.to)),
      );
      expect(bangkokDayKey(Date.parse(body.window.from))).toBe("2026-10-09");
      const sent = body.rows.filter((r) => r.last_sent_at !== null);
      expect(sent.length).toBeGreaterThan(5);
      for (const row of sent) {
        const at = Date.parse(row.last_sent_at!);
        expect(at).toBeGreaterThanOrEqual(Date.parse(body.window.from));
        expect(at).toBeLessThan(Date.parse(body.window.to));
      }
    } finally {
      vi.useRealTimers();
    }
  });

  it("orders failure kinds as the API: most first, then by name", () => {
    const paid = mockEmailCounts(Date.now()).rows.find(
      (r) => r.event_key === "withdrawal.paid" && r.channel === "email",
    );
    expect(paid?.failed_by_kind).toEqual([
      { kind: "rate_limited", count: 2 },
      { kind: "network", count: 1 },
    ]);
  });

  it("lets every built-in rank read, a custom role only with notification:view, as the API", () => {
    for (const role of [
      "viewer",
      "accountant",
      "support",
      "approver",
      "superadmin",
    ]) {
      expect({ role, status: call(role)?.status }).toEqual({
        role,
        status: 200,
      });
    }
    const reader = createRole({
      label: "Message Reader",
      permissions: ["notification:view"],
    });
    const other = createRole({
      label: "Inbox Reader",
      permissions: ["inbox:view"],
    });
    expect(call(reader.id)?.status).toBe(200);
    const refused = call(other.id);
    expect(refused?.status).toBe(403);
    expect(refused?.body).toMatchObject({
      statusCode: 403,
      message:
        "You don't have permission for this action. Ask an administrator if you need access.",
      path: "/admin/emails/counts",
    });
    expect(refused?.body).not.toHaveProperty("code");
  });

  it("refused: 403 EMAIL_COUNTS_COUNTRY_SCOPED with the API's words", () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_V2_MOCK", "email-counts:refused");
    expect(ADMIN_V2_EMAIL_COUNTS_COUNTRY_SCOPED_CODE).toBe(
      "EMAIL_COUNTS_COUNTRY_SCOPED",
    );
    expect(source(SERVICE)).toContain(
      `'${MOCK_EMAIL_COUNTS_HEAD_OFFICE_ONLY}'`,
    );
    expect(source(SERVICE)).toContain("code: 'EMAIL_COUNTS_COUNTRY_SCOPED'");
    const result = call("superadmin");
    expect(result?.status).toBe(403);
    expect(result?.body).toMatchObject({
      statusCode: 403,
      code: "EMAIL_COUNTS_COUNTRY_SCOPED",
      message: MOCK_EMAIL_COUNTS_HEAD_OFFICE_ONLY,
      path: "/admin/emails/counts",
    });
  });

  it("not-ready: 503 EMAIL_COUNTS_INDEX_NOT_READY with the API's words", () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_V2_MOCK", "email-counts:not-ready");
    expect(ADMIN_V2_EMAIL_COUNTS_INDEX_NOT_READY_CODE).toBe(
      "EMAIL_COUNTS_INDEX_NOT_READY",
    );
    expect(source(SERVICE)).toContain(`'${MOCK_EMAIL_COUNTS_INDEX_NOT_READY}'`);
    expect(source(SERVICE)).toContain("code: 'EMAIL_COUNTS_INDEX_NOT_READY'");
    const result = call();
    expect(result?.status).toBe(503);
    expect(result?.body).toMatchObject({
      statusCode: 503,
      code: "EMAIL_COUNTS_INDEX_NOT_READY",
      message: MOCK_EMAIL_COUNTS_INDEX_NOT_READY,
    });
  });

  it("error: 500 with the filter's words; empty: the same rows, every one zero", () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_V2_MOCK", "email-counts:error");
    expect(call()).toMatchObject({
      status: 500,
      body: { statusCode: 500, message: "Internal server error" },
    });
    vi.stubEnv("NEXT_PUBLIC_ADMIN_V2_MOCK", "*:empty");
    const body = ok();
    expect(body.rows).toHaveLength(mockEmailCounts(Date.now()).rows.length);
    for (const row of body.rows) {
      expect(row).toMatchObject({
        sent: 0,
        failed: 0,
        failed_by_kind: [],
        no_outcome: 0,
        last_sent_at: null,
      });
    }
  });
});
