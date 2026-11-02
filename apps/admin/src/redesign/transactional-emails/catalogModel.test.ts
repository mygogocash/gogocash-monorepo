import { describe, expect, it } from "vitest";
import type { AdminV2EmailCatalogEvent } from "@gogocash/contracts";

import {
  channelLine,
  groupEvents,
  sendRule,
  thaiNotWritten,
  wordsMissing,
} from "./catalogModel";

function event(
  partial: Partial<AdminV2EmailCatalogEvent> &
    Pick<AdminV2EmailCatalogEvent, "key" | "label" | "category">,
): AdminV2EmailCatalogEvent {
  return {
    channels: ["email", "line"],
    always_send: false,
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

  it("marks Always sent vs members can turn it off", () => {
    expect(sendRule(true)).toBe("Always sent");
    expect(sendRule(false)).toBe("Members can turn it off");
  });

  it("detects missing words and Thai still in English", () => {
    expect(
      wordsMissing({} as { words: AdminV2EmailCatalogEvent["words"] }),
    ).toBe(true);
    expect(
      thaiNotWritten({
        en: {
          locale: "en",
          subject: "Hi",
          lines: ["x"],
          push: { title: "Hi", body: "x" },
        },
        th: {
          locale: "en",
          subject: "Hi",
          lines: ["x"],
          push: { title: "Hi", body: "x" },
        },
      }),
    ).toBe(true);
    expect(
      thaiNotWritten({
        th: {
          locale: "th",
          subject: "สวัสดี",
          lines: ["x"],
          push: { title: "สวัสดี", body: "x" },
        },
      }),
    ).toBe(false);
  });
});
