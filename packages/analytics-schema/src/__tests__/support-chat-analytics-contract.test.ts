import { describe, expect, it } from "vitest";

import {
  CHAT_ENTRY_POINTS,
  EVENT_METADATA,
  EVENT_ROUTING_POLICY,
  FORBIDDEN_PII_KEYS,
  LEGITIMATE_INTEREST_EVENTS,
  PUSH_NOTIFICATION_TYPES,
  SUPPORT_CHAT_TOPICS,
  SUPPORT_CSAT_REASON_CODES,
  SUPPORT_CSAT_SCORES,
  SUPPORT_MESSAGE_FAILURE_CODES,
  SUPPORT_MESSAGE_SENT_KINDS,
  SUPPORT_SELF_SERVE_OUTCOMES,
  UPDATE_CATEGORIES,
  UPDATE_CTA_STATES,
  isChatEntryPoint,
  toSupportMessageFailureCode,
  type EventName,
  type EventPayloadMap,
} from "../index";
import { EVENT_PAYLOAD_KEYS, projectEventPayload } from "../project";

/**
 * In-app support chat + "GoGoCash updates" analytics contract
 * (docs/superpowers/plans/2026-09-27-in-app-support-chat.md §15, slice S1).
 *
 * The rule the whole section hangs on: no message text, URLs or paths ever
 * reach PostHog. Only enums, bands, booleans and the opaque campaign id.
 */
const CHAT_EVENT_KEYS = {
  chat_hub_opened: ["entry_point", "support_unread_band", "updates_unread_band"],
  support_chat_opened: ["entry_point", "has_context"],
  support_message_sent: ["kind", "length_band", "has_attachment", "is_retry"],
  support_message_failed: ["error_code"],
  support_topic_selected: ["topic"],
  support_self_serve_outcome: ["topic", "outcome"],
  support_csat_submitted: ["score", "reason_code"],
  updates_feed_opened: ["entry_point", "unread_band"],
  update_viewed: ["campaign_id", "category"],
  update_cta_tapped: ["campaign_id", "category", "state"],
} as const satisfies Partial<Record<EventName, readonly string[]>>;

const CHAT_EVENTS = Object.keys(CHAT_EVENT_KEYS) as (keyof typeof CHAT_EVENT_KEYS)[];

const CHAT_FREE_TEXT_KEYS = [
  "message",
  "body",
  "text",
  "preview",
  "caption",
  "file_name",
  "attachment_url",
  "signed_url",
  "path",
] as const;

describe("support chat + updates analytics contract (§15)", () => {
  describe("catalog", () => {
    it("declares exactly the §15 payload keys for every chat/updates event", () => {
      for (const name of CHAT_EVENTS) {
        expect(EVENT_PAYLOAD_KEYS[name], name).toEqual(CHAT_EVENT_KEYS[name]);
      }
    });

    it("routes every chat/updates event to PostHog only", () => {
      for (const name of CHAT_EVENTS) {
        expect(EVENT_ROUTING_POLICY[name], name).toEqual(["PH"]);
      }
    });

    it("catalogues them as client-sourced, PII-free, consent-gated product analytics", () => {
      for (const name of CHAT_EVENTS) {
        expect(EVENT_METADATA[name], name).toMatchObject({
          source: "client",
          destinations: ["PH"],
          pii: "none",
          consent_purpose: "product_analytics",
          retention_class: "product",
          idempotency: "none",
        });
        // Consent gating is unchanged (§15): none of these ride the
        // legitimate-interest exemption.
        expect(LEGITIMATE_INTEREST_EVENTS.has(name), name).toBe(false);
      }
    });

    it("stays lifecycle=planned until an app slice wires a producer", () => {
      // S8/S9/S12/S13/S16 move an event into ACTIVE_EVENTS (metadata.ts) in
      // the same PR that lands its call site; until then the client bus
      // no-ops and the server throws, so nothing reaches PostHog by accident.
      // S8 (apps/app/src/chat/chatTelemetry.ts) wired the Messages segment and
      // the "GoGoCash updates" feed.
      const S8_ACTIVE = new Set<string>([
        "chat_hub_opened",
        "updates_feed_opened",
        "update_viewed",
        "update_cta_tapped",
      ]);
      for (const name of CHAT_EVENTS) {
        expect(EVENT_METADATA[name].lifecycle, name).toBe(
          S8_ACTIVE.has(name) ? "active" : "planned",
        );
      }
    });

    it("makes push_opened active now that S9 wired its producer; push_received stays planned", () => {
      // S9: apps/app/src/push/pushOpenedTelemetry.ts (trackPushOpened), called
      // once per tap from PushNotificationBridge.native.tsx. Nothing emits
      // push_received yet, so it must keep refusing.
      expect(EVENT_METADATA.push_opened).toMatchObject({
        lifecycle: "active",
        source: "client",
        destinations: ["PH"],
        pii: "none",
        consent_purpose: "product_analytics",
      });
      expect(EVENT_METADATA.push_received.lifecycle).toBe("planned");
      expect(LEGITIMATE_INTEREST_EVENTS.has("push_opened")).toBe(false);
    });

    it("keeps push_received / push_opened on campaign_id, notification_type and hours_since_sent", () => {
      expect(EVENT_PAYLOAD_KEYS.push_received).toEqual([
        "campaign_id",
        "notification_type",
        "hours_since_sent",
      ]);
      expect(EVENT_PAYLOAD_KEYS.push_opened).toEqual([
        "campaign_id",
        "notification_type",
        "hours_since_sent",
      ]);
    });
  });

  describe("no text, URLs or paths", () => {
    it("adds the chat free-text keys to FORBIDDEN_PII_KEYS", () => {
      for (const key of CHAT_FREE_TEXT_KEYS) {
        expect(FORBIDDEN_PII_KEYS.has(key), key).toBe(true);
      }
    });

    it("projects a client push_opened to notification_type and the opaque campaign_id only", () => {
      // The real runtime guard the app bus calls (apps/app/src/analytics/bus.ts),
      // not a mocked bus: a planned event would come back null here and never
      // reach PostHog. Push copy and the tap path must be stripped.
      const campaignId = "65f000000000000000000001";
      expect(
        projectEventPayload(
          "push_opened",
          {
            notification_type: "campaign",
            campaign_id: campaignId,
            title: "5% back at Shop",
            body: "Tap to see the offer",
            path: `/wallet/updates?focus=${campaignId}`,
          },
          { side: "client" },
        ),
      ).toEqual({ notification_type: "campaign", campaign_id: campaignId });

      expect(
        projectEventPayload(
          "push_opened",
          { notification_type: "support_reply" },
          { side: "client" },
        ),
      ).toEqual({ notification_type: "support_reply" });
    });

    it("no chat/updates event declares a forbidden key", () => {
      for (const name of CHAT_EVENTS) {
        for (const key of EVENT_PAYLOAD_KEYS[name] ?? []) {
          expect(FORBIDDEN_PII_KEYS.has(key), `${name}.${key}`).toBe(false);
        }
      }
    });

    it("no catalogued event declares a forbidden key except the documented consent_granted.consent_id", () => {
      // Proves `path` (and the other new keys) strip nothing an existing event
      // relied on: the only declared-but-forbidden key stays the audit-trail
      // consent_id that project.ts documents as intentionally stripped.
      const collisions: string[] = [];
      for (const name of Object.keys(EVENT_PAYLOAD_KEYS) as EventName[]) {
        for (const key of EVENT_PAYLOAD_KEYS[name] ?? []) {
          if (FORBIDDEN_PII_KEYS.has(key)) collisions.push(`${name}.${key}`);
        }
      }
      expect(collisions).toEqual(["consent_granted.consent_id"]);
    });
  });

  describe("enum vocabularies", () => {
    // Owner decision 2026-09-27: chat and Activity are one hub, so the Home
    // header and Chat hub entry points became the Activity tab and its
    // Messages segment.
    it("entry_point covers the §15 list plus the Messages-segment row", () => {
      expect([...CHAT_ENTRY_POINTS]).toEqual([
        "activity_tab",
        "me_row",
        "faqs_footer",
        "missing_order_detail",
        "withdraw_detail",
        "push",
        "line_rich_menu",
        "line_greeting",
        "line_profile",
        "line_ack",
        "deep_link",
        "activity_messages",
      ]);
    });

    it("mirrors the §5.3 member-send, topic, self-serve and CSAT vocabularies", () => {
      expect([...SUPPORT_MESSAGE_SENT_KINDS]).toEqual([
        "text",
        "topic",
        "context",
        "self_serve_outcome",
      ]);
      expect([...SUPPORT_CHAT_TOPICS]).toEqual([
        "missing_cashback",
        "withdrawal",
        "coupon",
        "account",
        "other",
      ]);
      expect([...SUPPORT_SELF_SERVE_OUTCOMES]).toEqual(["helped", "need_help"]);
      expect([...SUPPORT_CSAT_SCORES]).toEqual(["helpful", "not_helpful"]);
      expect([...SUPPORT_CSAT_REASON_CODES]).toEqual([
        "not_solved",
        "too_slow",
        "unclear",
      ]);
    });

    it("mirrors the updates category and CTA state vocabularies", () => {
      expect([...UPDATE_CATEGORIES]).toEqual(["service", "promotional"]);
      expect([...UPDATE_CTA_STATES]).toEqual(["active", "expired"]);
    });

    it("types push notifications without carrying copy", () => {
      expect([...PUSH_NOTIFICATION_TYPES]).toEqual([
        "support_reply",
        "campaign",
        "transactional",
      ]);
    });

    it("failure codes are stable UPPER_SNAKE and include the client fallbacks", () => {
      for (const code of SUPPORT_MESSAGE_FAILURE_CODES) {
        expect(code).toMatch(/^[A-Z][A-Z0-9_]*$/);
      }
      expect(SUPPORT_MESSAGE_FAILURE_CODES).toEqual(
        expect.arrayContaining([
          "MESSAGE_TOO_LONG",
          "RATE_LIMITED",
          "SUPPORT_CHAT_PAUSED",
          "NETWORK_ERROR",
          "SERVER_ERROR",
          "UNKNOWN_ERROR",
        ]),
      );
    });
  });

  describe("isChatEntryPoint", () => {
    it("accepts only enum members, so a raw ?src= value never reaches analytics", () => {
      expect(isChatEntryPoint("line_rich_menu")).toBe(true);
      expect(isChatEntryPoint("activity_messages")).toBe(true);
      expect(isChatEntryPoint("activity_tab")).toBe(true);
      // Retired with the /chat hub (2026-09-27); never emitted.
      expect(isChatEntryPoint("home_header")).toBe(false);
      expect(isChatEntryPoint("chat_hub")).toBe(false);
      expect(isChatEntryPoint("LINE_RICH_MENU")).toBe(false);
      expect(isChatEntryPoint("https://app.gogocash.co/chat?src=x")).toBe(false);
      expect(isChatEntryPoint("")).toBe(false);
      expect(isChatEntryPoint(undefined)).toBe(false);
      expect(isChatEntryPoint(42)).toBe(false);
    });
  });

  describe("toSupportMessageFailureCode", () => {
    it("passes known codes through unchanged", () => {
      expect(toSupportMessageFailureCode("MESSAGE_TOO_LONG")).toBe("MESSAGE_TOO_LONG");
      expect(toSupportMessageFailureCode("NETWORK_ERROR")).toBe("NETWORK_ERROR");
    });

    it("collapses anything else to UNKNOWN_ERROR so a server message or member text cannot leak", () => {
      expect(toSupportMessageFailureCode("message_too_long")).toBe("UNKNOWN_ERROR");
      expect(toSupportMessageFailureCode("Your message 'call me on 0812345678' failed")).toBe(
        "UNKNOWN_ERROR",
      );
      expect(toSupportMessageFailureCode(undefined)).toBe("UNKNOWN_ERROR");
      expect(toSupportMessageFailureCode(null)).toBe("UNKNOWN_ERROR");
      expect(toSupportMessageFailureCode({ code: "RATE_LIMITED" })).toBe("UNKNOWN_ERROR");
    });
  });
});

/**
 * Compile-time proof that the props are enum-typed, not free strings.
 * `npm run typecheck -w @gogocash/analytics-schema` fails if any
 * `@ts-expect-error` below stops being an error.
 */
export const typedPayloadExamples: {
  [K in keyof typeof CHAT_EVENT_KEYS | "push_opened"]: EventPayloadMap[K][];
} = {
  chat_hub_opened: [
    { entry_point: "activity_tab", support_unread_band: "0", updates_unread_band: "6+" },
    // @ts-expect-error home_header was retired with the Home header chat icon
    { entry_point: "home_header", support_unread_band: "0", updates_unread_band: "0" },
    // @ts-expect-error entry_point is an enum, not a raw ?src= string
    { entry_point: "line", support_unread_band: "1", updates_unread_band: "1" },
  ],
  support_chat_opened: [{ entry_point: "push", has_context: false }],
  support_message_sent: [
    { kind: "text", length_band: "21-100", has_attachment: false, is_retry: false },
    { kind: "topic", has_attachment: false, is_retry: false },
    // @ts-expect-error length_band is a band, never a raw count
    { kind: "text", length_band: "37", has_attachment: false, is_retry: false },
  ],
  support_message_failed: [
    { error_code: "RATE_LIMITED" },
    // @ts-expect-error error_code is a stable code, never a server message
    { error_code: "Too many requests" },
  ],
  support_topic_selected: [{ topic: "withdrawal" }],
  support_self_serve_outcome: [{ topic: "missing_cashback", outcome: "need_help" }],
  support_csat_submitted: [
    { score: "not_helpful", reason_code: "too_slow" },
    { score: "helpful" },
    // @ts-expect-error score is helpful/not_helpful, not a number
    { score: 5 },
  ],
  updates_feed_opened: [{ entry_point: "activity_messages", unread_band: "2-5" }],
  update_viewed: [{ campaign_id: "65f000000000000000000001", category: "service" }],
  update_cta_tapped: [
    { campaign_id: "65f000000000000000000001", category: "promotional", state: "expired" },
  ],
  push_opened: [
    { notification_type: "support_reply" },
    { campaign_id: "65f000000000000000000001", notification_type: "campaign", hours_since_sent: 2 },
    // @ts-expect-error notification_type is an enum
    { notification_type: "cashback approved" },
  ],
};
