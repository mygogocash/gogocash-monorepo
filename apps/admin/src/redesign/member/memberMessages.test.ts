import type { AdminV2MemberMessage } from "@gogocash/contracts";
import { describe, expect, it } from "vitest";

import {
  CHANNEL_OPTIONS,
  messageLines,
  messageStatus,
  messagesQuery,
} from "./memberMessages";

function row(over: Partial<AdminV2MemberMessage> = {}): AdminV2MemberMessage {
  return {
    id: "665000000000000000000001",
    event: "withdrawal.paid",
    eventLabel: "Withdrawal paid",
    channel: "email",
    status: "sent",
    errorKind: null,
    outcome: null,
    at: "2026-11-06T05:30:00.000Z",
    sentAt: "2026-11-06T05:30:02.000Z",
    providerIdShort: "4ef9a417",
    ...over,
  };
}

describe("member messages model (#5723 slice 2.4)", () => {
  it("names the event by the catalog, with its key under it, and the channel in words", () => {
    const [line] = messageLines([row()]);
    expect(line).toMatchObject({
      id: "665000000000000000000001",
      title: "Withdrawal paid",
      eventKey: "withdrawal.paid",
      channel: "Email",
      at: "2026-11-06T05:30:00.000Z",
      providerId: "4ef9a417",
    });
  });

  it("titles an event the catalog no longer has by its key, with no repeat under it", () => {
    const [line] = messageLines([
      row({ event: "promo.legacy_digest", eventLabel: null, channel: "line" }),
    ]);
    expect(line.title).toBe("promo.legacy_digest");
    expect(line.eventKey).toBeNull();
    expect(line.channel).toBe("LINE");
  });

  it("says each channel in words", () => {
    expect(
      messageLines(
        (["email", "push", "line", "in_app"] as const).map((channel) =>
          row({ channel, providerIdShort: null }),
        ),
      ).map((line) => line.channel),
    ).toEqual(["Email", "Push", "LINE", "In-app"]);
  });

  it("reads the provider's report over our own sent", () => {
    expect(messageStatus(row({ outcome: "delivered" }))).toEqual({
      label: "Delivered",
      tone: "positive",
      sub: null,
    });
    expect(messageStatus(row({ outcome: "complained" }))).toMatchObject({
      label: "Marked as spam",
      tone: "danger",
    });
    expect(messageStatus(row({ outcome: "bounced" }))).toMatchObject({
      label: "Bounced",
      tone: "danger",
    });
    expect(messageStatus(row({ outcome: "suppressed" }))).toMatchObject({
      label: "Not delivered",
      tone: "danger",
    });
    expect(messageStatus(row({ outcome: "failed" }))).toMatchObject({
      label: "Not delivered",
      tone: "danger",
    });
    expect(messageStatus(row({ outcome: "delayed" }))).toMatchObject({
      label: "Delayed",
      tone: "warning",
    });
  });

  it("says a sent email has no delivery report yet, and other channels just sent", () => {
    expect(messageStatus(row())).toEqual({
      label: "Sent",
      tone: "positive",
      sub: "No delivery report yet",
    });
    expect(
      messageStatus(row({ channel: "push", providerIdShort: null })),
    ).toEqual({ label: "Sent", tone: "positive", sub: null });
  });

  it("says why a failed email was not sent, and that some failures may still have arrived", () => {
    expect(
      messageStatus(
        row({ status: "failed", errorKind: "rate_limited", sentAt: null }),
      ),
    ).toEqual({
      label: "Not sent",
      tone: "danger",
      sub: "The email provider was busy (rate limited)",
    });
    expect(
      messageStatus(row({ status: "failed", errorKind: "network" })).sub,
    ).toBe("No answer from the email provider; it may still have arrived");
    expect(
      messageStatus(row({ status: "failed", errorKind: "something_new" })).sub,
    ).toBe("something_new");
    expect(messageStatus(row({ status: "failed", channel: "push" })).sub).toBe(
      "No device took it",
    );
    expect(messageStatus(row({ status: "failed", channel: "line" })).sub).toBe(
      "LINE did not take it",
    );
  });

  it("never calls a row with no answer sent or failed", () => {
    expect(messageStatus(row({ status: "claimed", sentAt: null }))).toEqual({
      label: "No answer",
      tone: "warning",
      sub: "Sending started; no outcome was recorded",
    });
  });

  it("builds the read's query, leaving out All channels", () => {
    expect(messagesQuery({ channel: "", page: 2, limit: 20 })).toEqual({
      page: 2,
      limit: 20,
    });
    expect(messagesQuery({ channel: "email", page: 1, limit: 50 })).toEqual({
      channel: "email",
      page: 1,
      limit: 50,
    });
    expect(messagesQuery({ channel: "sms", page: 1, limit: 20 })).toEqual({
      page: 1,
      limit: 20,
    });
  });

  it("offers All channels and each channel the API takes", () => {
    expect(CHANNEL_OPTIONS).toEqual([
      { value: "", label: "All channels" },
      { value: "email", label: "Email" },
      { value: "push", label: "Push" },
      { value: "line", label: "LINE" },
      { value: "in_app", label: "In-app" },
    ]);
  });
});
