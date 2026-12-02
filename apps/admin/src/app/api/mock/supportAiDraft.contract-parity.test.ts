import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import {
  ADMIN_V2_SUPPORT_AI_DRAFTS_DISABLED,
  ADMIN_V2_SUPPORT_AI_NO_CUSTOMER_MESSAGE,
  type AdminV2SupportAiDraftResult,
  type AdminV2SupportAiDraftView,
} from "@gogocash/contracts";
import { beforeEach, describe, expect, it } from "vitest";

import { handleMockApiRequest } from "@/lib/mockApiCore";
import {
  __resetMockCustomerInboxForTest,
  mockCustomerInboxList,
} from "@/lib/mockCustomerInbox";

/**
 * Support AI stage 3: mock mode serves `GET` and `POST
 * /admin/customer-inbox/:threadId/ai-draft` in the API's shape, with the
 * API's codes, so the inbox's draft panel draws locally what it draws on the
 * real API. `apps/admin` does not depend on `apps/api`, so the API's codes,
 * words and draft fields are read from its source; each read checks it found
 * something, so a rename fails here instead of matching nothing.
 */

const REPO_ROOT = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "../../../../../..",
);
const source = (path: string) => readFileSync(resolve(REPO_ROOT, path), "utf8");

const CONTROLLER = source(
  "apps/api/src/support-ai/admin-support-ai.controller.ts",
);
const API_VIEW = source("apps/api/src/support-ai/support-ai-inbox.ts");
const CONTRACT = source("packages/contracts/src/admin-v2-support-ai.ts");

function contractFields(): string[] {
  const block = CONTRACT.match(
    /export type AdminV2SupportAiDraft = \{([\s\S]*?)\n\};/,
  );
  expect(block, "AdminV2SupportAiDraft not found").toBeTruthy();
  const fields = [...block![1].matchAll(/^ {2}(\w+):/gm)].map((m) => m[1]);
  expect(fields.length).toBeGreaterThanOrEqual(10);
  return fields.sort();
}

function apiViewFields(): string[] {
  const block = API_VIEW.match(
    /export function adminDraftView\([\s\S]*?return \{([\s\S]*?)\n {2}\};/,
  );
  expect(block, "adminDraftView not found").toBeTruthy();
  const fields = [...block![1].matchAll(/^ {4}(\w+):/gm)].map((m) => m[1]);
  expect(fields.length).toBeGreaterThanOrEqual(10);
  return fields.sort();
}

function apiWords(code: string): string {
  const match = CONTROLLER.match(
    new RegExp(`code: '${code}',\\s*message:\\s*'([^']+)'`),
  );
  expect(match, `${code} not thrown in the controller`).toBeTruthy();
  return match![1];
}

function call(method: "GET" | "POST", threadId: string) {
  return handleMockApiRequest({
    method,
    path: ["admin", "customer-inbox", threadId, "ai-draft"],
    searchParams: new URLSearchParams(),
    body: undefined,
    role: "super_admin",
  });
}

function firstThreadId(): string {
  const page = mockCustomerInboxList(new URLSearchParams("paged=1")).body as {
    items: Array<{ id: string }>;
  };
  expect(page.items.length).toBeGreaterThan(0);
  return page.items[0].id;
}

describe("support AI draft mock parity", () => {
  beforeEach(() => __resetMockCustomerInboxForTest());

  it("the API sends exactly the contract's draft fields", () => {
    expect(apiViewFields()).toEqual(contractFields());
  });

  it("the codes the API throws are the contract's", () => {
    apiWords(ADMIN_V2_SUPPORT_AI_DRAFTS_DISABLED);
    apiWords(ADMIN_V2_SUPPORT_AI_NO_CUSTOMER_MESSAGE);
  });

  it("reads no draft, then drafts once, then returns the same draft", async () => {
    const threadId = firstThreadId();
    const before = await call("GET", threadId);
    expect(before.status).toBe(200);
    expect(before.body as AdminV2SupportAiDraftView).toEqual({
      enabled: true,
      draft: null,
    });

    const first = await call("POST", threadId);
    expect(first.status).toBe(200);
    const made = first.body as AdminV2SupportAiDraftResult;
    expect(made.duplicate).toBe(false);
    expect(Object.keys(made.draft).sort()).toEqual(contractFields());

    const again = await call("POST", threadId);
    expect((again.body as AdminV2SupportAiDraftResult).duplicate).toBe(true);
    expect((again.body as AdminV2SupportAiDraftResult).draft).toEqual(
      made.draft,
    );

    const after = await call("GET", threadId);
    expect((after.body as AdminV2SupportAiDraftView).draft).toEqual(made.draft);
  });

  it("answers an unknown chat 404, like the API's scope check", async () => {
    expect((await call("GET", "000000000000000000000000")).status).toBe(404);
    expect((await call("POST", "000000000000000000000000")).status).toBe(404);
  });

  it("refuses a viewer the draft request, as RolesGuard does", async () => {
    const threadId = firstThreadId();
    const refused = await handleMockApiRequest({
      method: "POST",
      path: ["admin", "customer-inbox", threadId, "ai-draft"],
      searchParams: new URLSearchParams(),
      body: undefined,
      role: "viewer",
    });
    expect(refused.status).toBe(403);
  });
});
