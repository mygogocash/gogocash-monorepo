import { describe, expect, it } from "vitest";

import {
  isWebLineExternalBrowserBreakout,
  resolveStepUpMethodSupport,
  STEP_UP_ELSEWHERE_COPY,
  type StepUpMethodSupportContext,
} from "@mobile/auth/addSignInProof";
import { isWebLineProofOrigin } from "@mobile/auth/lineProofFlow";
import { translateCopy } from "@mobile/i18n/messages";

const WEB_BASE: StepUpMethodSupportContext = {
  hasEmail: false,
  hasPhone: false,
  miniPayRuntime: false,
  nativeFacebookConfigured: false,
  nativeLineConfigured: false,
  platform: "web",
  purpose: "phone_add",
  restrictedInAppBrowser: false,
  telegramLoginConfigured: false,
  telegramMiniApp: false,
  webLineOriginMatches: true,
  webLineProofConfigured: true,
  webLineRequestAllowed: true,
};

describe("#3670 s3c-1b Part 2 — web LINE support rule and origin check", () => {
  it.each([
    "phone_add",
    "social_link",
    "telegram_link",
    "minipay_link",
    "line_link",
  ] as const)(
    "allows web LINE for %s when configured, canonical origin, external browser, and webLine opted in",
    (purpose) => {
      expect(
        resolveStepUpMethodSupport("line", { ...WEB_BASE, purpose }),
      ).toBe(true);
    },
  );

  it.each([
    ["no webLine opt-in", { webLineRequestAllowed: false }],
    ["payout_wallet purpose", { purpose: "payout_wallet" as const }],
    ["email_password_link purpose", { purpose: "email_password_link" as const }],
    ["alias host (origin mismatch)", { webLineOriginMatches: false }],
    ["restricted in-app browser (LINE/FB)", { restrictedInAppBrowser: true }],
    ["unset EXPO_PUBLIC_LIFF_PROOF_ID", { webLineProofConfigured: false }],
  ])("hides web LINE when %s", (_label, patch) => {
    expect(
      resolveStepUpMethodSupport("line", { ...WEB_BASE, ...patch }),
    ).toBe(false);
  });

  it("hides web LINE when optional webLine fields are omitted (fail-closed default)", () => {
    expect(
      resolveStepUpMethodSupport("line", {
        hasEmail: false,
        hasPhone: false,
        miniPayRuntime: false,
        nativeFacebookConfigured: false,
        nativeLineConfigured: true,
        platform: "web",
        purpose: "phone_add",
        restrictedInAppBrowser: false,
        telegramLoginConfigured: false,
        telegramMiniApp: false,
      }),
    ).toBe(false);
  });

  it("offers LINE external-browser breakout only in LINE's own browser when all other web-LINE guards pass", () => {
    expect(
      isWebLineExternalBrowserBreakout({
        ...WEB_BASE,
        restrictedInAppBrowser: true,
        lineInAppBrowser: true,
      }),
    ).toBe(true);

    // Non-LINE in-app browser, alias host, unset id, payout_wallet, email, no webLine, native -> false.
    expect(
      isWebLineExternalBrowserBreakout({
        ...WEB_BASE,
        restrictedInAppBrowser: true,
        lineInAppBrowser: false,
      }),
    ).toBe(false);
    expect(
      isWebLineExternalBrowserBreakout({
        ...WEB_BASE,
        lineInAppBrowser: true,
        webLineOriginMatches: false,
      }),
    ).toBe(false);
    expect(
      isWebLineExternalBrowserBreakout({
        ...WEB_BASE,
        lineInAppBrowser: true,
        webLineProofConfigured: false,
      }),
    ).toBe(false);
    expect(
      isWebLineExternalBrowserBreakout({
        ...WEB_BASE,
        lineInAppBrowser: true,
        webLineRequestAllowed: false,
      }),
    ).toBe(false);
    expect(
      isWebLineExternalBrowserBreakout({
        ...WEB_BASE,
        lineInAppBrowser: true,
        purpose: "payout_wallet",
      }),
    ).toBe(false);
    expect(
      isWebLineExternalBrowserBreakout({
        ...WEB_BASE,
        lineInAppBrowser: true,
        purpose: "email_password_link",
      }),
    ).toBe(false);
    expect(
      isWebLineExternalBrowserBreakout({
        ...WEB_BASE,
        platform: "ios",
        lineInAppBrowser: true,
      }),
    ).toBe(false);
  });

  it("isWebLineProofOrigin accepts canonical app origins and rejects every alias host", () => {
    expect(
      isWebLineProofOrigin(
        "https://app.gogocash.co/profile/phone",
        "https://gogocash.co",
      ),
    ).toBe(true);
    expect(
      isWebLineProofOrigin(
        "https://app.gogocash.co/profile/phone",
        "https://app.gogocash.co",
      ),
    ).toBe(true);
    expect(
      isWebLineProofOrigin(
        "https://app-staging.gogocash.co/profile/phone",
        "https://app-staging.gogocash.co",
      ),
    ).toBe(true);

    expect(
      isWebLineProofOrigin(
        "https://preview.gogocash.co/profile/phone",
        "https://preview.gogocash.co",
      ),
    ).toBe(true);

    // Alias hosts, unset EXPO_PUBLIC_FRONTEND_URL, scheme/port mismatches, and
    // non-canonical preview hosts must all fail closed (T6).
    for (const [href, frontendUrl] of [
      ["https://app.gogocash.co/profile/phone", ""],
      ["https://gogocash.co/profile/phone", ""],
      ["https://gogocash.co/profile/phone", "https://gogocash.co"],
      ["https://www.gogocash.co/profile/phone", "https://gogocash.co"],
      ["https://beta.gogocash.co/profile/phone", "https://gogocash.co"],
      ["https://beta.gogocash.co/profile/phone", "https://beta.gogocash.co"],
      [
        "https://staging.gogocash.co/profile/phone",
        "https://app-staging.gogocash.co",
      ],
      [
        "https://gogocash-app-web.up.railway.app/profile/phone",
        "https://app.gogocash.co",
      ],
      [
        "https://gogocash-customer-web.mygogocash.workers.dev/profile/phone",
        "https://app.gogocash.co",
      ],
      ["http://app.gogocash.co/profile/phone", "https://app.gogocash.co"],
      [
        "https://app.gogocash.co:8443/profile/phone",
        "https://app.gogocash.co",
      ],
      [
        "https://preview.gogocash.co/profile/phone",
        "https://app-staging.gogocash.co",
      ],
      ["", "https://app.gogocash.co"],
      ["not-a-url", "https://app.gogocash.co"],
    ] as const) {
      expect(
        isWebLineProofOrigin(href, frontendUrl),
        `${href} vs ${frontendUrl}`,
      ).toBe(false);
    }
  });

  it("translates all Part 2 and Part 3 overlay lines into Thai and Vietnamese", () => {
    expect(translateCopy("Opening LINE", "th")).toBe("กำลังเปิด LINE");
    expect(translateCopy("Opening LINE", "vi")).toBe("Đang mở LINE");
    expect(translateCopy(STEP_UP_ELSEWHERE_COPY.line, "th")).toBe(
      "เปิด GoGoCash ใน Safari หรือ Chrome เพื่อยืนยันตัวตนด้วย LINE",
    );
    expect(translateCopy(STEP_UP_ELSEWHERE_COPY.line, "vi")).toBe(
      "Mở GoGoCash bằng Safari hoặc Chrome để xác nhận bằng LINE.",
    );
    expect(translateCopy("This confirmation expired. Start again.", "th")).toBe(
      "การยืนยันนี้หมดอายุแล้ว กรุณาเริ่มต้นใหม่",
    );
    expect(translateCopy("This confirmation expired. Start again.", "vi")).toBe(
      "Xác nhận này đã hết hạn. Hãy bắt đầu lại.",
    );
    expect(
      translateCopy("Confirmed with LINE. Add your number now.", "th"),
    ).toBe("ยืนยันด้วย LINE แล้ว เพิ่มเบอร์โทรของคุณได้เลย");
    expect(
      translateCopy("Confirmed with LINE. Add your number now.", "vi"),
    ).toBe("Đã xác nhận bằng LINE. Hãy thêm số điện thoại của bạn ngay.");
  });
});
