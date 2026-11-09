/**
 * #4379 slice 4: the merge mock answers the contract in
 * `packages/contracts/src/admin-v2-member-merge.ts` in its exact shape.
 */
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { beforeEach, describe, expect, it } from "vitest";

import {
  ADMIN_V2_MEMBER_MERGE_BLOCK_CODES,
  ADMIN_V2_MEMBER_MERGE_MARKET_MESSAGE,
  ADMIN_V2_MEMBER_MERGE_WITHDRAWAL_MESSAGE,
  adminV2MemberMergeBlock,
  type AdminV2MemberMergeAccount,
  type AdminV2MemberMergeDeletion,
} from "@gogocash/contracts";
import { handleMockApiRequest } from "@/lib/mockApiCore";
import { __resetMockAdminV2MemberMergeForTest } from "@/lib/mockAdminV2MemberMerge";

const REPO_ROOT = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "../../../../../..",
);
const CONTRACT = readFileSync(
  resolve(REPO_ROOT, "packages/contracts/src/admin-v2-member-merge.ts"),
  "utf8",
);
const MOCK = readFileSync(
  resolve(REPO_ROOT, "apps/admin/src/lib/mockAdminV2MemberMerge.ts"),
  "utf8",
);
const API_MERGE = "apps/api/src/admin/member-merge";
const API_FACTS = readFileSync(
  resolve(REPO_ROOT, API_MERGE, "member-merge-facts.ts"),
  "utf8",
);
const API_PREVIEW = readFileSync(
  resolve(REPO_ROOT, API_MERGE, "member-merge-preview.service.ts"),
  "utf8",
);
const API_WRITE = readFileSync(
  resolve(REPO_ROOT, API_MERGE, "member-merge-write.ts"),
  "utf8",
);

/**
 * The one block that opens with `opening`, up to the first line that closes
 * it at the same indent. Fails unless `opening` occurs exactly once, so a pin
 * read inside it cannot match a twin elsewhere in the file.
 */
function block(source: string, opening: string): string {
  expect(source.split(opening).length - 1, opening).toBe(1);
  const from = source.indexOf(opening);
  const indent = /^ */.exec(opening)?.[0] ?? "";
  const to = source.indexOf(`\n${indent}}\n`, from);
  expect(to, `${opening} closes`).toBeGreaterThan(from);
  return source.slice(from, to + indent.length + 2);
}

/** The block's lines, trimmed, blank lines dropped. */
function lines(text: string): string[] {
  return text
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
}

type Fields = { required: string[]; optional: string[] };

function fields(name: string): Fields {
  const block = CONTRACT.match(
    new RegExp(`export interface ${name} \\{([\\s\\S]*?)\\n\\}`),
  );
  if (!block?.[1]) throw new Error(`missing interface ${name}`);
  const required: string[] = [];
  const optional: string[] = [];
  for (const match of block[1].matchAll(
    /^ {2}([A-Za-z_][A-Za-z0-9_]*)(\?)?:/gm,
  )) {
    (match[2] ? optional : required).push(match[1]);
  }
  return { required: required.sort(), optional: optional.sort() };
}

function expectShape(value: unknown, shape: Fields, label: string) {
  expect(
    typeof value === "object" && value !== null && !Array.isArray(value),
    label,
  ).toBe(true);
  const keys = Object.keys(value as object);
  for (const key of shape.required) {
    expect(keys, `${label} lacks ${key}`).toContain(key);
  }
  for (const key of keys) {
    expect(
      [...shape.required, ...shape.optional],
      `${label} has extra ${key}`,
    ).toContain(key);
  }
}

beforeEach(() => {
  __resetMockAdminV2MemberMergeForTest();
});

describe("member merge contract parity (#4379)", () => {
  it("the contract names the routes, the switch, and decision A", () => {
    expect(CONTRACT).toContain('"/admin/member-merges/preview"');
    expect(CONTRACT).toContain('"/admin/member-merges"');
    expect(CONTRACT).toContain("MEMBER_MERGE_ENABLED");
    expect(CONTRACT).toContain("both_gogopass");
    expect(CONTRACT).toContain('"gogopass"');
    expect(MOCK).not.toContain("apps/api/src/withdraw");
    expect(MOCK).toContain("tryMockAdminV2MemberMergeRequest");
  });

  it("a preview and a merge match the contract field for field", async () => {
    const preview = await handleMockApiRequest({
      method: "GET",
      path: ["admin", "member-merges", "preview"],
      searchParams: new URLSearchParams({ userId: "u1", otherUserId: "u4" }),
      body: undefined,
      role: "super_admin",
    });
    expect(preview.status).toBe(200);
    const sheet = preview.body as {
      member: { gogopass: unknown };
      other: unknown;
      blocked: unknown;
    };
    expectShape(sheet, fields("AdminV2MemberMergePreviewResponse"), "preview");
    expectShape(sheet.member, fields("AdminV2MemberMergeAccount"), "member");
    expectShape(sheet.other, fields("AdminV2MemberMergeAccount"), "other");
    expectShape(
      sheet.member.gogopass,
      fields("AdminV2MemberMergeGoGoPass"),
      "pass",
    );
    expect(sheet.blocked).toBeNull();

    const merged = await handleMockApiRequest({
      method: "POST",
      path: ["admin", "member-merges"],
      searchParams: new URLSearchParams(),
      body: {
        keptUserId: "u1",
        closedUserId: "u4",
        reason: "One person signed up twice.",
        mergeId: "merge-parity",
        confirmed: true,
        pictures: [
          {
            fileName: "slip.png",
            contentType: "image/png",
            dataBase64: "YQ==",
          },
        ],
      },
      role: "super_admin",
    });
    expect(merged.status).toBe(201);
    const body = merged.body as { pictures: unknown[]; moved: unknown };
    expectShape(body, fields("AdminV2MemberMergeResponse"), "merge");
    expectShape(body.moved, fields("AdminV2MemberMergeMoved"), "moved");
    expectShape(
      body.pictures[0],
      fields("AdminV2MemberMergeStoredPicture"),
      "picture",
    );

    const frozen = await handleMockApiRequest({
      method: "GET",
      path: ["admin", "member-merges", "preview"],
      searchParams: new URLSearchParams({ userId: "u1", otherUserId: "u2" }),
      body: undefined,
      role: "super_admin",
    });
    const blocked = (frozen.body as { blocked: unknown }).blocked;
    expectShape(blocked, fields("AdminV2MemberMergeBlock"), "block");

    const refused = await handleMockApiRequest({
      method: "POST",
      path: ["admin", "member-merges"],
      searchParams: new URLSearchParams(),
      body: {
        keptUserId: "u1",
        closedUserId: "u2",
        reason: "One person signed up twice.",
        mergeId: "merge-frozen",
        confirmed: true,
      },
      role: "super_admin",
    });
    expect(refused.status).toBe(409);
    expectShape(refused.body, fields("AdminV2MemberMergeErrorBody"), "error");
  });

  it("the founder's two blocks are in the contract, after both_gogopass, in his words (#4336 AC 17)", () => {
    expect(ADMIN_V2_MEMBER_MERGE_BLOCK_CODES).toEqual([
      "switched_off",
      "erased",
      "deletion_scheduled",
      "already_merged",
      "account_disabled",
      "wallet_frozen",
      "both_gogopass",
      "market_not_supported",
      "withdrawal_in_progress",
    ]);
    expect(ADMIN_V2_MEMBER_MERGE_MARKET_MESSAGE).toBe(
      "Can't merge: only accounts in Thailand can be merged for now.",
    );
    expect(ADMIN_V2_MEMBER_MERGE_WITHDRAWAL_MESSAGE).toBe(
      "Can't merge: both accounts have a withdrawal in progress. Pay or reject one first.",
    );
    // One order for the API and the mock: both call the contract's function.
    expect(CONTRACT).toContain("export function adminV2MemberMergeBlock(");
    expect(MOCK).toContain("adminV2MemberMergeBlock(");
    expect(MOCK).not.toContain('code: "wallet_frozen"');
  });

  it("the shared function checks the blocks in the contract's order, first hit wins", () => {
    const account = (userId: string) => ({
      userId,
      name: userId,
      email: null,
      phone: null,
      signInMethods: [],
      memberSince: "2024-01-01T00:00:00.000Z",
      lastLogin: null,
      walletBalance: 0,
      conversions: 0,
      friendsInvited: 0,
      withdrawals: 1,
      pendingWithdrawals: 1,
      questPoints: 0,
      payoutMethods: 0,
      membership: "none",
      creditScore: 0,
      walletFrozen: true,
      walletFrozenBy: "krit.n",
      walletFrozenAt: "2026-10-11T04:00:00.000Z",
      disabled: true,
      gogopass: {
        entitlementId: "gogopass" as const,
        active: true,
        renews: true,
        renewsAt: "2027-01-15T00:00:00.000Z",
        store: "app_store" as const,
      },
      mergedInto: { userId: "u0", name: "Kept" },
      deletion: "erased" as AdminV2MemberMergeDeletion,
    });
    // Every rule hits at once; lift them one by one, in order.
    const member: AdminV2MemberMergeAccount = account("m1");
    const other: AdminV2MemberMergeAccount = account("o1");
    const input = {
      member,
      other,
      switchedOff: true,
      markets: { member: "VN", other: "VN" } as {
        member: string | null;
        other: string | null;
      },
    };
    const seen: (string | null)[] = [];
    const lifts = [
      () => (input.switchedOff = false),
      () => (member.deletion = other.deletion = "scheduled"),
      () => (member.deletion = other.deletion = "none"),
      () => (member.mergedInto = other.mergedInto = null),
      // #5862 X3 (founder decision #5376): disabled, before frozen.
      () => (member.disabled = other.disabled = false),
      () => (member.walletFrozen = other.walletFrozen = false),
      () => (other.gogopass = null),
      () => (input.markets = { member: "TH", other: null }),
      () => (other.pendingWithdrawals = 0),
    ];
    for (const lift of [() => undefined, ...lifts]) {
      lift();
      seen.push(adminV2MemberMergeBlock(input)?.code ?? null);
    }
    expect(seen).toEqual([...ADMIN_V2_MEMBER_MERGE_BLOCK_CODES, null]);
  });

  it("a market block and a withdrawal block match the contract's block and error shapes", async () => {
    const abroad = await handleMockApiRequest({
      method: "GET",
      path: ["admin", "member-merges", "preview"],
      searchParams: new URLSearchParams({ userId: "u1", otherUserId: "u9" }),
      body: undefined,
      role: "super_admin",
    });
    const block = (abroad.body as { blocked: { code: string } }).blocked;
    expectShape(block, fields("AdminV2MemberMergeBlock"), "market block");
    expect(block.code).toBe("market_not_supported");

    const refused = await handleMockApiRequest({
      method: "POST",
      path: ["admin", "member-merges"],
      searchParams: new URLSearchParams(),
      body: {
        keptUserId: "u4",
        closedUserId: "u10",
        reason: "One person signed up twice.",
        mergeId: "merge-pending",
        confirmed: true,
      },
      role: "super_admin",
    });
    expect(refused.status).toBe(409);
    expectShape(refused.body, fields("AdminV2MemberMergeErrorBody"), "error");
  });
});

describe("member merge names, API and mock (D3, #3667)", () => {
  it("the API names an account by its trimmed username, else its user ID, and an erased one 'Deleted member'; the preview and the write use that one rule", () => {
    expect(
      lines(
        block(
          API_FACTS,
          "export function memberMergeName(user: MemberMergeUserRow): string {",
        ),
      ),
    ).toEqual([
      "export function memberMergeName(user: MemberMergeUserRow): string {",
      "if (memberMergeDeletion(user) === 'erased') return MEMBER_MERGE_ERASED_NAME;",
      "return text(user.username) || String(user._id);",
      "}",
    ]);
    expect(
      lines(block(API_FACTS, "function text(value: unknown): string {")),
    ).toEqual([
      "function text(value: unknown): string {",
      "return typeof value === 'string' ? value.trim() : '';",
      "}",
    ]);
    expect(API_FACTS.match(/const MEMBER_MERGE_ERASED_NAME = .*;/g)).toEqual([
      "const MEMBER_MERGE_ERASED_NAME = 'Deleted member';",
    ]);
    // The compare sheet's account, built once per side.
    const account = block(API_PREVIEW, "  private async account(");
    expect(account.match(/^ {6}name: .*$/gm)).toEqual([
      "      name: memberMergeName(user),",
    ]);
    // The write's answer names the kept account by the same rule.
    const write = block(API_WRITE, "async function mergeInTransaction(");
    expect(write.match(/const keptName = .*;/g)).toEqual([
      "const keptName = memberMergeName(kept);",
    ]);
    expect(write).toContain("        keptName,\n");
  });

  it("the mock answers by the same rule: the username, else the user ID; never a full name", async () => {
    const sheet = await handleMockApiRequest({
      method: "GET",
      path: ["admin", "member-merges", "preview"],
      searchParams: new URLSearchParams({
        userId: "u1",
        otherUserId: "665f0c0ffee00000000000a3",
      }),
      body: undefined,
      role: "super_admin",
    });
    expect(sheet.status).toBe(200);
    const { member, other } = sheet.body as {
      member: AdminV2MemberMergeAccount;
      other: AdminV2MemberMergeAccount;
    };
    expect(member.name).toBe("alice_smith_1");
    expect(other.name).toBe("665f0c0ffee00000000000a3");
    expect(MOCK).not.toMatch(/name: "[A-Z][a-z]+ [A-Z]/);
  });
});
