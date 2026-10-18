import { describe, expect, it } from "vitest";

import { translateCopy } from "@mobile/i18n/messages";
import { NOTIFICATIONS_GUIDE_COPY as COPY } from "@mobile/screens/guide/notifications/notificationsGuideCopy";

/* Notifications in the design guide (owner, 2026-10-18): every line reads in Thai and Vietnamese. */
describe("notifications guide · words", () => {
  it.each(Object.entries(COPY))("words > given %s > Thai and Vietnamese are not left in English", (_key, english) => {
    expect(translateCopy(english, "th"), english).not.toBe(english);
    expect(translateCopy(english, "vi"), english).not.toBe(english);
  });
});
