import { describe, expect, it } from "vitest";

import {
  GOLINK_SIGN_IN_PROMPT,
  goLinkPasteSignInRoute,
} from "@mobile/features/goLinkSignInGate";
import { translateCopy } from "@mobile/i18n/messages";

/*
 * #2587 — founder decision 2026-10-03: GoGoLink paste-to-resolve requires
 * sign-in. A guest's paste goes to sign-in (and back to GoGoLink) instead of
 * to the API.
 */
describe("goLinkPasteSignInRoute", () => {
  it("given a guest in backend mode whose session read has settled > then sends them to sign-in, returning to GoGoLink", () => {
    expect(goLinkPasteSignInRoute({ isAuthed: false, live: true, ready: true })).toBe(
      "/login?callbackUrl=%2Fgolink",
    );
  });

  it("given a signed-in member > then lets the paste resolve as today", () => {
    expect(goLinkPasteSignInRoute({ isAuthed: true, live: true, ready: true })).toBeNull();
  });

  it("given fixtures mode > then keeps the demo flow, which never calls the API", () => {
    expect(goLinkPasteSignInRoute({ isAuthed: false, live: false, ready: true })).toBeNull();
    expect(goLinkPasteSignInRoute({ isAuthed: false, live: false, ready: false })).toBeNull();
  });

  /*
   * On native the session is read asynchronously, so `isAuthed` is false
   * until `ready` flips. Reading that as "guest" would send a signed-in member
   * who pastes in the first moments to sign-in. Only a settled read redirects;
   * before it, the paste resolves as it does today.
   */
  it("given the session read has not settled > then does not redirect", () => {
    expect(goLinkPasteSignInRoute({ isAuthed: false, live: true, ready: false })).toBeNull();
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
