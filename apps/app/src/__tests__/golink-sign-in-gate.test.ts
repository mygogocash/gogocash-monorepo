import { describe, expect, it } from "vitest";

import {
  GOLINK_SIGN_IN_PROMPT,
  goLinkPasteSignInRoute,
} from "@mobile/features/goLinkSignInGate";
import { translateCopy } from "@mobile/i18n/messages";

/*
 * #2587 — founder decision 2026-10-03: GoGoLink paste-to-resolve requires
 * sign-in. POST /golink/preview is member-only, so a guest's paste goes to
 * sign-in (and back to GoGoLink) instead of to the API.
 */
describe("goLinkPasteSignInRoute", () => {
  it("given a guest in backend mode > then sends them to sign-in, returning to GoGoLink", () => {
    expect(goLinkPasteSignInRoute({ isAuthed: false, live: true })).toBe(
      "/login?callbackUrl=%2Fgolink",
    );
  });

  it("given a signed-in member > then lets the paste resolve as today", () => {
    expect(goLinkPasteSignInRoute({ isAuthed: true, live: true })).toBeNull();
  });

  it("given fixtures mode > then keeps the demo flow, which never calls the API", () => {
    expect(goLinkPasteSignInRoute({ isAuthed: false, live: false })).toBeNull();
  });
});

describe("GoGoLink sign-in prompt copy", () => {
  it.each([
    ["th", "เข้าสู่ระบบเพื่อตรวจสอบเงินคืนของลิงก์นี้"],
    ["vi", "Đăng nhập để kiểm tra hoàn tiền cho liên kết này."],
  ] as const)("reads in %s", (locale, translated) => {
    expect(translateCopy(GOLINK_SIGN_IN_PROMPT, locale)).toBe(translated);
  });
});
