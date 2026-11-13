import { describe, expect, it } from "vitest";
import type { AdminV2EmailCatalogEvent } from "@gogocash/contracts";

import {
  ALERT_ROUTING_PATH,
  audienceWord,
  channelLine,
  groupEvents,
  languagesLine,
  notSentYet,
  opsAlertsLine,
  sendRule,
  sentByServerLine,
  systemEmailsOf,
  WORD_LANGUAGES,
  wordsMissing,
  wordsNotWritten,
} from "./catalogModel";

function event(
  partial: Partial<AdminV2EmailCatalogEvent> &
    Pick<AdminV2EmailCatalogEvent, "key" | "label" | "category">,
): AdminV2EmailCatalogEvent {
  return {
    channels: ["email", "line"],
    always_send: false,
    sent_by_code: true,
    words: {
      en: {
        locale: "en",
        subject: "Hello",
        lines: ["Body"],
        push: { title: "Hello", body: "Body" },
      },
      th: {
        locale: "th",
        subject: "สวัสดี",
        lines: ["เนื้อหา"],
        push: { title: "สวัสดี", body: "เนื้อหา" },
      },
      vi: {
        locale: "vi",
        subject: "Xin chào",
        lines: ["Nội dung"],
        push: { title: "Xin chào", body: "Nội dung" },
      },
    },
    ...partial,
  };
}

describe("catalogModel (#4271)", () => {
  it("formats channels in sentence case", () => {
    expect(channelLine(["email", "line"])).toBe("Email and LINE");
    expect(channelLine(["email", "push", "line"])).toBe("Email, push and LINE");
  });

  it("groups Money, Rewards, then Safety", () => {
    const groups = groupEvents([
      event({ key: "a", label: "A", category: "rewards" }),
      event({ key: "b", label: "B", category: "security", always_send: true }),
      event({ key: "c", label: "C", category: "money" }),
    ]);
    expect(groups.map((group) => group.title)).toEqual([
      "Money",
      "Rewards",
      "Safety",
    ]);
    expect(groups[0]!.events[0]!.key).toBe("c");
  });

  it("draws the welcome email under its own Welcome group, after Safety, rather than hiding it (#5726 slice 5.6)", () => {
    // An event whose category has no group is dropped from the board, so a new
    // category without a group would make an email the server sends invisible.
    const groups = groupEvents([
      event({
        key: "account.welcome",
        label: "Welcome",
        category: "welcome",
        channels: ["email"],
        always_send: true,
      }),
      event({ key: "b", label: "B", category: "security", always_send: true }),
      event({ key: "c", label: "C", category: "money" }),
    ]);
    expect(groups.map((group) => group.title)).toEqual([
      "Money",
      "Safety",
      "Welcome",
    ]);
    expect(groups[2]!.events.map((e) => e.key)).toEqual(["account.welcome"]);
    expect(channelLine(groups[2]!.events[0]!.channels)).toBe("Email");
    expect(sendRule(true)).toBe("Always sent");
  });

  it("marks Always sent vs members can turn it off", () => {
    expect(sendRule(true)).toBe("Always sent");
    expect(sendRule(false)).toBe("Members can turn it off");
  });

  it("detects missing words and a language still in English", () => {
    expect(
      wordsMissing({} as { words: AdminV2EmailCatalogEvent["words"] }),
    ).toBe(true);
    const english = {
      locale: "en" as const,
      subject: "Hi",
      lines: ["x"],
      push: { title: "Hi", body: "x" },
    };
    expect(wordsNotWritten({ en: english, th: english }, "th")).toBe(true);
    expect(
      wordsNotWritten(
        {
          th: {
            locale: "th",
            subject: "สวัสดี",
            lines: ["x"],
            push: { title: "สวัสดี", body: "x" },
          },
        },
        "th",
      ),
    ).toBe(false);
    // #5723: Vietnamese the same way; absent or English is "not written".
    expect(wordsNotWritten({ en: english }, "vi")).toBe(true);
    expect(wordsNotWritten({ en: english, vi: english }, "vi")).toBe(true);
    expect(
      wordsNotWritten(
        {
          vi: {
            locale: "vi",
            subject: "Xin chào",
            lines: ["x"],
            push: { title: "Xin chào", body: "x" },
          },
        },
        "vi",
      ),
    ).toBe(false);
    expect(wordsMissing({ words: { vi: english } } as never)).toBe(false);
  });

  it("names the three word languages in order (#5723)", () => {
    expect(WORD_LANGUAGES.map((language) => language.heading)).toEqual([
      "English",
      "Thai",
      "Vietnamese",
    ]);
  });
});

describe("catalog truth (#5723)", () => {
  it("is Not sent yet only when the server says false; a missing field claims nothing", () => {
    const base = event({ key: "a", label: "A", category: "money" });
    expect(notSentYet({ ...base, sent_by_code: false })).toBe(true);
    expect(notSentYet({ ...base, sent_by_code: true })).toBe(false);
    const { sent_by_code: _gone, ...older } = base;
    expect(notSentYet(older as Partial<AdminV2EmailCatalogEvent>)).toBe(false);
    expect(sentByServerLine(true)).toBe("Yes");
    expect(sentByServerLine(false)).toBe(
      "Not sent yet. Nothing in the server sends it.",
    );
    expect(sentByServerLine(undefined)).toBeNull();
  });

  it("says who gets a system email and in which languages", () => {
    expect(audienceWord("member")).toBe("Members");
    expect(audienceWord("admin")).toBe("Admins");
    expect(audienceWord("partner")).toBe("partner");
    expect(languagesLine(["en"])).toBe("English");
    expect(languagesLine(["en", "th"])).toBe("English and Thai");
    expect(languagesLine(["en", "th", "vi"])).toBe(
      "English, Thai and Vietnamese",
    );
    expect(languagesLine(["en", "lo"])).toBe("English and lo");
    expect(languagesLine([])).toBe("No language listed");
  });

  it("reads the system emails only when the server sent a list; null means it sent none", () => {
    const row = {
      key: "admin.invite",
      label: "Admin invite",
      audience: "admin" as const,
      when: "An approver invites someone.",
      languages: ["en" as const],
      sent_by_code: true,
    };
    expect(systemEmailsOf({ system_emails: [row] })).toEqual([row]);
    // An empty list is the server saying there are none, not a missing part.
    expect(systemEmailsOf({ system_emails: [] })).toEqual([]);
    // An older server sends no list: waiting on the server, never "none".
    expect(systemEmailsOf({})).toBeNull();
    expect(systemEmailsOf({ system_emails: null } as never)).toBeNull();
    expect(systemEmailsOf(undefined)).toBeNull();
  });

  it("counts the ops alert kinds only when the server sent a count", () => {
    expect(opsAlertsLine(37)).toBe("37 kinds of ops alert email go to admins.");
    expect(opsAlertsLine(1)).toBe("1 kind of ops alert email goes to admins.");
    expect(opsAlertsLine(undefined)).toBe("Ops alert emails go to admins.");
    expect(opsAlertsLine(0)).toBe("Ops alert emails go to admins.");
    expect(opsAlertsLine("37" as never)).toBe("Ops alert emails go to admins.");
    expect(ALERT_ROUTING_PATH).toBe("/notifications?tab=ops");
  });
});
