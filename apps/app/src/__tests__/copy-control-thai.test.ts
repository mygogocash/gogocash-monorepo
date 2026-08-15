import { describe, expect, it } from "vitest";

import { translateCopy } from "@mobile/i18n/messages";
import {
  authEmailNoticeMessages,
  toastErrorMessages,
} from "@mobile/i18n/toastMessages";
import { webProfileHeroCard } from "@mobile/design/webDesignParity";

/*
 * The copy controls on the wallet hero and Personal Information rendered ENGLISH to Thai
 * members: their labels and toasts were never added to the catalog, and tc() resolves Thai
 * by looking the English string up — so a missing entry is silent, with nothing failing.
 *
 * Found while adding a copy control to the claim rows on 2026-08-14 and fixed on the
 * founder's call. Pinned here because the same silence would hide the next one.
 */
describe("copy controls speak Thai", () => {
  const strings = [
    webProfileHeroCard.userIdRevealAria,
    webProfileHeroCard.userIdHideAria,
    webProfileHeroCard.userIdCopyAria,
    webProfileHeroCard.userIdCopiedToast,
    webProfileHeroCard.inviteLinkCopyAria,
    webProfileHeroCard.inviteLinkCopiedToast,
    toastErrorMessages.copyFailed,
  ];

  it.each(strings)("%s resolves to Thai rather than falling back to English", (english) => {
    expect(translateCopy(english, "th")).not.toBe(english);
  });
});

/*
 * #1865 — the reset-password confirmation was a 2.5s toast and is now a panel a
 * member reads properly, so English leaking through it is a much louder defect
 * than it was. Same silent failure mode as the copy controls above: tc() falls
 * back to the English input on a catalog miss, so nothing fails without a guard.
 */
describe("password-reset confirmation speaks Thai", () => {
  const strings = [
    authEmailNoticeMessages.resetEmailSent,
    authEmailNoticeMessages.resetEmailSentToLabel,
    authEmailNoticeMessages.resetEmailInboxHint,
    authEmailNoticeMessages.resetEmailCooldownLabel,
  ];

  it.each(strings)("%s resolves to Thai rather than falling back to English", (english) => {
    expect(translateCopy(english, "th")).not.toBe(english);
  });
});
