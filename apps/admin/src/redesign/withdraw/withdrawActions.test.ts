import { beforeEach, describe, expect, it, vi } from "vitest";

const { patch, markWithdrawPaid } = vi.hoisted(() => ({
  patch: vi.fn(),
  markWithdrawPaid: vi.fn(),
}));
vi.mock("@/lib/axios/client", () => ({ default: { patch } }));
vi.mock("@/lib/api", () => ({ apiClient: { markWithdrawPaid } }));

import type { Permission } from "@/lib/rbac";
import { ROLE_PERMISSIONS } from "@/lib/rbac/permissions";

import {
  canDecideWithdrawals,
  canMarkWithdrawPaid,
  confirmManualPayoutPaid,
  decisionFormData,
  FIX_REASONS,
  fieldsFromReasons,
  markPaidErrorMessage,
  reasonsFromFields,
  submitWithdrawDecision,
} from "./withdrawActions";
import { RECIPIENT } from "./withdrawFixtures";

const builtIn =
  (role: keyof typeof ROLE_PERMISSIONS) => (permission: Permission) =>
    ROLE_PERMISSIONS[role].includes(permission);
const custom = (granted: Permission[]) => (permission: Permission) =>
  granted.includes(permission);

function entries(form: FormData) {
  return [...form.entries()].map(([key, value]) => [
    key,
    value instanceof File ? `file:${value.name}` : value,
  ]);
}

beforeEach(() => {
  patch.mockReset();
  markWithdrawPaid.mockReset();
});

describe("who may act (mirrors the API's guards)", () => {
  it.each([
    ["superadmin", builtIn("super_admin"), true, true],
    ["approver", builtIn("admin"), true, true],
    ["accountant", builtIn("accountant"), true, true],
    ["support", builtIn("editor"), false, false],
    ["viewer", builtIn("viewer"), false, false],
    [undefined, builtIn("viewer"), false, false],
  ])(
    "API role %s > decide %s, mark paid %s",
    (apiRole, can, decide, markPaid) => {
      expect(canDecideWithdrawals(apiRole, can)).toBe(decide);
      expect(canMarkWithdrawPaid(apiRole, can)).toBe(markPaid);
    },
  );

  it("a custom role needs withdraw:manage to decide and withdraw:approve to mark paid", () => {
    expect(canDecideWithdrawals("ops_lead", custom(["withdraw:manage"]))).toBe(
      true,
    );
    expect(canMarkWithdrawPaid("ops_lead", custom(["withdraw:manage"]))).toBe(
      false,
    );
    expect(canMarkWithdrawPaid("ops_lead", custom(["withdraw:approve"]))).toBe(
      true,
    );
    expect(canDecideWithdrawals("ops_lead", custom(["withdraw:view"]))).toBe(
      false,
    );
  });
});

describe("what to fix", () => {
  it("the panel board's three boxes, in its order: Account number, Account name, Bank name", () => {
    expect(FIX_REASONS.map((reason) => reason.label)).toEqual([
      "Account number",
      "Account name",
      "Bank name",
    ]);
  });

  it("each box is one payout field the member re-checks, sent in the board's order", () => {
    expect(fieldsFromReasons(["account_name"])).toEqual(["account_name"]);
    expect(fieldsFromReasons(["bank_name", "account_number"])).toEqual([
      "account_number",
      "bank_name",
    ]);
    expect(reasonsFromFields(["account_number"])).toEqual(["account_number"]);
    expect(reasonsFromFields(["bank_name", "account_name"])).toEqual([
      "account_name",
      "bank_name",
    ]);
    expect(reasonsFromFields(undefined)).toEqual([]);
  });
});

describe("decisionFormData: the old page's fields, exactly", () => {
  const slip = new File(["x"], "transfer-slip.jpg", { type: "image/jpeg" });

  it("approve sends the status and the slip", () => {
    expect(
      entries(decisionFormData("w1", { status: "approved", slip })),
    ).toEqual([
      ["id", "w1"],
      ["status", "approved"],
      ["file", "file:transfer-slip.jpg"],
    ]);
  });

  it("approve on a request that already carries its slip sends no file", () => {
    expect(
      entries(decisionFormData("w1", { status: "approved", slip: null })),
    ).toEqual([
      ["id", "w1"],
      ["status", "approved"],
    ]);
  });

  it("reject sends the trimmed reason", () => {
    expect(
      entries(
        decisionFormData("w1", { status: "rejected", reason: "  Wrong name " }),
      ),
    ).toEqual([
      ["id", "w1"],
      ["status", "rejected"],
      ["rejection_reason", "Wrong name"],
    ]);
  });

  it("ask sends the fields and the note only when there is one", () => {
    expect(
      entries(
        decisionFormData("w1", {
          status: "awaiting_payout_details",
          reasons: ["bank_name", "account_number"],
          note: " ",
        }),
      ),
    ).toEqual([
      ["id", "w1"],
      ["status", "awaiting_payout_details"],
      ["payout_correction_fields", "account_number,bank_name"],
    ]);
  });

  it("returned sends the admin-only reason, the fields, the note and the evidence", () => {
    expect(
      entries(
        decisionFormData("w1", {
          status: "returned",
          reason: "Account closed",
          evidence: slip,
          reasons: ["account_name"],
          note: "Use your own account",
        }),
      ),
    ).toEqual([
      ["id", "w1"],
      ["status", "returned"],
      ["return_reason", "Account closed"],
      ["payout_correction_fields", "account_name"],
      ["payout_correction_note", "Use your own account"],
      ["file", "file:transfer-slip.jpg"],
    ]);
  });

  it("submits to update-request-withdraw as multipart", async () => {
    patch.mockResolvedValue({ data: {} });
    await submitWithdrawDecision("w1", { status: "rejected", reason: "No" });
    expect(patch).toHaveBeenCalledWith(
      "/admin/update-request-withdraw",
      expect.any(FormData),
      expect.objectContaining({ timeout: 120_000 }),
    );
  });
});

describe("mark paid", () => {
  it("acknowledges the exact tuple with the trimmed hash", async () => {
    markWithdrawPaid.mockResolvedValue({ success: true });
    const hash = `0x${"a".repeat(64)}`;
    await confirmManualPayoutPaid("w9", ` ${hash} `, {
      chain: "CELO",
      currency: "USDC",
      amount: 45,
      recipient: RECIPIENT,
    });
    expect(markWithdrawPaid).toHaveBeenCalledWith("w9", {
      txHash: hash,
      chain: "CELO",
      currency: "USDC",
      amount: 45,
      recipient: RECIPIENT,
    });
  });

  it("a 403 shows the API's role copy; anything else a plain retry line", () => {
    expect(
      markPaidErrorMessage({
        status: 403,
        message: "Ask for the Accountant role.",
      }),
    ).toBe("Ask for the Accountant role.");
    expect(markPaidErrorMessage({ status: 500, message: "boom" })).toMatch(
      /^Couldn't mark this withdrawal as paid/,
    );
  });

  // The kit's refusal check (#5363): a 403 in either shape the admin client
  // rejects with keeps the server's words, and one with none never says to
  // try again, since trying again cannot change it.
  it("a 403 with its status on `response` keeps the server's words; one with no words reads the plain no-permission line, never a retry line", () => {
    expect(
      markPaidErrorMessage({
        response: {
          status: 403,
          data: { statusCode: 403, message: "Ask for the Accountant role." },
        },
      }),
    ).toBe("Ask for the Accountant role.");
    for (const refused of [{ status: 403 }, { status: 403, message: "  " }]) {
      expect(markPaidErrorMessage(refused)).toBe(
        "You don't have permission to do that. Ask an administrator if you need access.",
      );
    }
    for (const failed of [
      { status: 0, message: "Couldn't reach the server." },
      { status: 409, message: "Already paid." },
      new Error("Network Error"),
    ]) {
      expect(markPaidErrorMessage(failed)).toMatch(
        /^Couldn't mark this withdrawal as paid/,
      );
    }
  });
});
