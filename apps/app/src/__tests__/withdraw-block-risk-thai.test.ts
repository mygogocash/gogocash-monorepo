import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import { ApiError } from "@mobile/api/client";
import { translateCopy } from "@mobile/i18n/messages";
import { toastErrorMessages } from "@mobile/i18n/toastMessages";
import {
  mapWithdrawFormError,
  userCopyForWithdrawFailure,
  WITHDRAW_FROZEN_USER_COPY,
} from "@mobile/analytics/withdrawTelemetry";

/*
 * #2515 / GGC-284 — Week B. Week A (login-then-mint) is on production
 * (`eac1f353`). Frozen-wallet blocks map to analytics `block_reason=risk`.
 * The member must see Thai (and Vietnamese), not the generic
 * "Could not complete withdrawal" swallow and not the raw English API line
 * as a silent tc() miss.
 *
 * Do not invent withdraw rates from the 806-user count.
 */
const testDir = path.dirname(fileURLToPath(import.meta.url));
const mobileRoot = path.resolve(testDir, "../..");

function read(relativePath: string): string {
  return fs.readFileSync(path.join(mobileRoot, relativePath), "utf8");
}

describe("Week B — withdraw on wallet (#2515)", () => {
  it("phone wallet hero is the withdraw entry (desktop keeps the row CTA)", () => {
    const hero = read("src/components/AccountPageShell.tsx");
    const start = hero.indexOf("export function AccountWalletHeroCard");
    const card = hero.slice(start, hero.indexOf("export function CashbackSummaryBreakdown"));
    expect(card).toContain('href="/withdraw"');
    expect(card).toContain('tc("Withdraw")');

    const wallet = read("src/screens/CustomerWalletScreen.tsx");
    expect(wallet).toContain("<AccountWalletHeroCard");
    expect(wallet).toContain("showWithdrawAction={isDesktop}");
  });
});

describe("Week B — block_reason=risk speaks Thai (#2515)", () => {
  it("frozen copy is a catalog hit in Thai and Vietnamese", () => {
    expect(translateCopy(WITHDRAW_FROZEN_USER_COPY, "th")).toBe(
      "กระเป๋าเงินถูกระงับ กรุณาติดต่อฝ่ายสนับสนุนก่อนถอนเงิน",
    );
    expect(translateCopy(WITHDRAW_FROZEN_USER_COPY, "vi")).toBe(
      "Ví của bạn đã bị đóng băng. Vui lòng liên hệ bộ phận hỗ trợ trước khi rút tiền.",
    );
  });

  it("withdraw submit catch maps catalog copy before the generic swallow", () => {
    const source = read("src/screens/CustomerMoneyActionScreen.tsx");
    expect(source).toContain("userCopyForWithdrawFailure");
    expect(source).toMatch(/catalogCopy \?\?\s*userErrorMessageFromUnknown/);
  });

  it("maps the frozen API message onto risk telemetry, not a free-text reason", () => {
    expect(mapWithdrawFormError(WITHDRAW_FROZEN_USER_COPY)).toEqual({
      field_name: "form",
      error_type: "wallet_frozen",
      block_reason: "risk",
    });
  });

  it("surfaces the frozen copy instead of swallowing it as withdrawalFailed", () => {
    const err = new ApiError(WITHDRAW_FROZEN_USER_COPY, 403, "FORBIDDEN");
    expect(userCopyForWithdrawFailure(err)).toBe(WITHDRAW_FROZEN_USER_COPY);
    expect(userCopyForWithdrawFailure(err)).not.toBe(
      toastErrorMessages.withdrawalFailed,
    );
  });

  it("maps the server preview insufficient string onto the already-translated overlay line", () => {
    expect(
      userCopyForWithdrawFailure(
        new ApiError("Insufficient cashback balance.", 400),
      ),
    ).toBe("Insufficient available balance.");
  });

  it("does not invent a withdraw rate from the 806-user count", () => {
    const copy = read("src/analytics/withdrawTelemetry.ts");
    expect(copy).not.toMatch(/806\s*%/);
    expect(copy).not.toMatch(/rate:\s*806/);
  });
});
