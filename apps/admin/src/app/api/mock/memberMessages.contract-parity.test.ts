import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import {
  ADMIN_V2_MEMBER_MESSAGE_CHANNELS,
  ADMIN_V2_MEMBER_MESSAGE_PROVIDER_ID_LENGTH,
  type AdminV2MemberMessagesResponse,
} from "@gogocash/contracts";
import { afterEach, describe, expect, it, vi } from "vitest";

import { handleMockApiRequest } from "@/lib/mockApiCore";
import { tryMockMemberMessagesRequest } from "@/lib/mockMemberMessages";

/**
 * #5723 slice 2.4: mock mode serves `GET /admin/members/:userId/messages` in
 * the API's shape, with the API's refusals, so the Messages tab draws locally
 * what it draws on the real API. `apps/admin` does not depend on `apps/api`,
 * so the API's words are read from its source; each read checks it found
 * something, so a rename fails here instead of matching nothing.
 */

const REPO_ROOT = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "../../../../../..",
);

function source(path: string): string {
  return readFileSync(resolve(REPO_ROOT, path), "utf8");
}

/** RolesGuard's refusal words. */
function rolesGuardWords(): string {
  const match = source("apps/api/src/admin/roles.guard.ts").match(
    /const FORBIDDEN_MESSAGE =\s*"([^"]+)";/,
  );
  expect(match, "FORBIDDEN_MESSAGE not found in roles.guard.ts").toBeTruthy();
  return match![1];
}

/** The API catalog's label for every event key. */
function catalogLabels(): Map<string, string> {
  const text = source(
    "apps/api/src/notification/notification-event.catalog.ts",
  );
  const labels = new Map<string, string>();
  for (const m of text.matchAll(
    /key: '([a-z_.]+)',[\s\S]*?label: '([^']+)'/g,
  )) {
    labels.set(m[1], m[2]);
  }
  expect(labels.size).toBeGreaterThanOrEqual(17);
  return labels;
}

/** The contract row's fields, from its interface. */
function contractFields(): string[] {
  const block = source(
    "packages/contracts/src/admin-v2-member-messages.ts",
  ).match(/export interface AdminV2MemberMessage \{([\s\S]*?)\n\}/);
  expect(block, "AdminV2MemberMessage not found").toBeTruthy();
  return [...block![1].matchAll(/^\s{2}([a-zA-Z]+)\??:/gm)]
    .map((m) => m[1])
    .sort();
}

function call(
  userId: string,
  query: Record<string, string | string[]> = {},
  role = "super_admin",
) {
  const searchParams = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    for (const one of Array.isArray(value) ? value : [value]) {
      searchParams.append(key, one);
    }
  }
  return tryMockMemberMessagesRequest({
    method: "GET",
    path: ["admin", "members", userId, "messages"],
    searchParams,
    body: undefined,
    role,
  });
}

function page(query: Record<string, string> = {}, userId = "u1") {
  const result = call(userId, query);
  expect(result?.status).toBe(200);
  return result!.body as AdminV2MemberMessagesResponse;
}

function refusal(result: ReturnType<typeof call>) {
  return result!.body as { statusCode: number; message: string; path: string };
}

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("member messages mock matches the API contract (#5723 slice 2.4)", () => {
  it("answers only its own route", () => {
    expect(
      tryMockMemberMessagesRequest({
        method: "GET",
        path: ["admin", "members", "u1", "sign-ins"],
        searchParams: new URLSearchParams(),
        body: undefined,
        role: "super_admin",
      }),
    ).toBeNull();
    expect(
      tryMockMemberMessagesRequest({
        method: "POST",
        path: ["admin", "members", "u1", "messages"],
        searchParams: new URLSearchParams(),
        body: {},
        role: "super_admin",
      }),
    ).toBeNull();
  });

  it("is reached through the mock API's dispatcher, the role it signed in with included", async () => {
    const ok = await handleMockApiRequest({
      method: "GET",
      path: ["admin", "members", "u1", "messages"],
      searchParams: new URLSearchParams({ limit: "5" }),
      body: undefined,
      role: "super_admin",
    });
    expect(ok.status).toBe(200);
    expect((ok.body as AdminV2MemberMessagesResponse).data).toHaveLength(5);
    const refused = await handleMockApiRequest({
      method: "GET",
      path: ["admin", "members", "u1", "messages"],
      searchParams: new URLSearchParams(),
      body: undefined,
      role: "viewer",
    });
    expect(refused.status).toBe(403);
  });

  it("every row has exactly the contract's fields, a listed channel and a provider id no longer than the API sends", () => {
    const fields = contractFields();
    expect(fields).toContain("providerIdShort");
    const rows = page({ limit: "100" }).data;
    expect(rows.length).toBeGreaterThan(20);
    for (const row of rows) {
      expect(Object.keys(row).sort()).toEqual(fields);
      expect(ADMIN_V2_MEMBER_MESSAGE_CHANNELS).toContain(row.channel);
      if (row.providerIdShort !== null) {
        expect(row.providerIdShort.length).toBeLessThanOrEqual(
          ADMIN_V2_MEMBER_MESSAGE_PROVIDER_ID_LENGTH,
        );
      }
    }
  });

  it("names each event as the API catalog does, and a key it no longer has as null", () => {
    const labels = catalogLabels();
    const rows = page({ limit: "100" }).data;
    expect(rows.some((row) => row.eventLabel === null)).toBe(true);
    for (const row of rows) {
      expect(row.eventLabel).toBe(labels.get(row.event) ?? null);
    }
  });

  it("draws every channel, status and a provider report, newest first", () => {
    const rows = page({ limit: "100" }).data;
    expect(new Set(rows.map((row) => row.channel))).toEqual(
      new Set(ADMIN_V2_MEMBER_MESSAGE_CHANNELS),
    );
    expect(new Set(rows.map((row) => row.status))).toEqual(
      new Set(["sent", "failed", "claimed"]),
    );
    expect(rows.some((row) => row.outcome === "bounced")).toBe(true);
    expect(rows.some((row) => row.errorKind !== null)).toBe(true);
    const times = rows.map((row) => Date.parse(row.at));
    expect(times).toEqual([...times].sort((a, b) => b - a));
  });

  it("pages and filters like the API, with its meta", () => {
    const all = page({ limit: "100" });
    const first = page();
    expect(first.meta).toEqual({
      total: all.meta.total,
      page: 1,
      limit: 20,
      totalPages: Math.ceil(all.meta.total / 20),
    });
    expect(first.data).toEqual(all.data.slice(0, 20));
    const second = page({ page: "2" });
    expect(second.data).toEqual(all.data.slice(20, 40));

    const email = page({ channel: "email", limit: "100" });
    expect(email.data.length).toBeGreaterThan(0);
    expect(email.data.every((row) => row.channel === "email")).toBe(true);
    expect(email.meta.total).toBe(
      all.data.filter((row) => row.channel === "email").length,
    );
  });

  it("answers another member with the empty page", () => {
    expect(page({}, "u2")).toEqual({
      data: [],
      meta: { total: 0, page: 1, limit: 20, totalPages: 0 },
    });
  });

  it("refuses every role below Super Admin with RolesGuard's words", () => {
    const words = rolesGuardWords();
    for (const role of ["admin", "editor", "viewer", "accountant", ""]) {
      const result = call("u1", {}, role);
      expect(result?.status).toBe(403);
      expect(refusal(result).message).toBe(words);
    }
    expect(call("u1", {}, "super_admin")?.status).toBe(200);
  });

  it("refuses a bad query in the validation pipe's words, before the member lookup", () => {
    const cases: [Record<string, string | string[]>, string][] = [
      [{ limit: "101" }, "limit must not be greater than 100"],
      [{ page: "0" }, "page must not be less than 1"],
      [
        { channel: "sms" },
        "channel must be one of the following values: email, push, line, in_app",
      ],
      [{ search: "x" }, "property search should not exist"],
      [
        { channel: ["email", "push"] },
        "channel must be one of the following values: email, push, line, in_app, channel must be a string",
      ],
    ];
    for (const [query, words] of cases) {
      const result = call("not-a-member", query);
      expect(result?.status).toBe(400);
      expect(refusal(result).message).toBe(words);
    }
  });

  it("answers the member lookup's words: a malformed id 400, an unknown member 404", () => {
    const bad = call("nope");
    expect(bad?.status).toBe(400);
    expect(refusal(bad).message).toBe("User not found");
    const unknown = call("u999999");
    expect(unknown?.status).toBe(404);
    expect(refusal(unknown).message).toBe("User not found");
  });

  it("reads the API's channel list and Super Admin floor from the same contract the route uses", () => {
    const dto = source(
      "apps/api/src/admin/member-activity/dto/member-messages-query.dto.ts",
    );
    expect(dto).toContain("@IsIn(ADMIN_V2_MEMBER_MESSAGE_CHANNELS)");
    expect(dto).toContain("@Max(ADMIN_V2_MEMBER_MESSAGES_MAX_LIMIT)");
    const controller = source(
      "apps/api/src/admin/member-activity/member-activity.controller.ts",
    );
    expect(controller).toMatch(
      /@Get\(':userId\/messages'\)\s*@Roles\('superadmin'\)/,
    );
  });

  it("draws the fixture switch's empty, error and refused states", () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_V2_MOCK", "member-messages:empty");
    expect(page().meta.total).toBe(0);
    vi.stubEnv("NEXT_PUBLIC_ADMIN_V2_MOCK", "member-messages:error");
    expect(call("u1")?.status).toBe(500);
    vi.stubEnv("NEXT_PUBLIC_ADMIN_V2_MOCK", "member-messages:refused");
    const refused = call("u1");
    expect(refused?.status).toBe(403);
    expect(refusal(refused).message).toBe(
      "This record is outside your assigned markets.",
    );
  });
});
