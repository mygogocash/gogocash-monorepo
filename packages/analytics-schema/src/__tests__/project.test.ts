import { describe, expect, it, vi } from "vitest";
import { EVENT_METADATA } from "../index";
import { FORBIDDEN_PII_KEYS, projectEventPayload } from "../project";

describe("projectEventPayload", () => {
  describe("given an unknown event", () => {
    it("throws regardless of side", () => {
      expect(() =>
        projectEventPayload("not_a_real_event" as never, {}, { side: "server" }),
      ).toThrow(/no catalog metadata/);
      expect(() =>
        projectEventPayload("not_a_real_event" as never, {}, { side: "client" }),
      ).toThrow(/no catalog metadata/);
    });
  });

  describe("given a lifecycle=planned event", () => {
    // `favorite_added` v2 fields aside, pick a genuinely uncatalogued-producer
    // event: `subscription_started` has no known client or server emitter yet.
    const plannedEvent = "subscription_started";

    it("then throws on the server side", () => {
      expect(() =>
        projectEventPayload(plannedEvent as never, {}, { side: "server" }),
      ).toThrow(/lifecycle="planned"/);
    });

    it("then no-ops with a console warning on the client side", () => {
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
      const result = projectEventPayload(plannedEvent as never, {}, { side: "client" });
      expect(result).toBeNull();
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('lifecycle="planned"'));
      warn.mockRestore();
    });
  });

  describe("given a client-side emit of a source=server event", () => {
    // `points_granted` is lifecycle=active, source=server, with no client producer.
    const serverOnlyEvent = "points_granted";

    it("then no-ops with a console warning instead of throwing", () => {
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
      const result = projectEventPayload(
        serverOnlyEvent as never,
        { points: 10 },
        { side: "client" },
      );
      expect(result).toBeNull();
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('source="server"'));
      warn.mockRestore();
    });

    it("then the server side still projects normally", () => {
      const result = projectEventPayload(
        serverOnlyEvent as never,
        { points: 10, reason: "quest" },
        { side: "server" },
      );
      expect(result).toEqual({ points: 10, reason: "quest" });
    });
  });

  describe("given a source=both event emitted client-side", () => {
    // withdraw_requested/cashback_withdraw_success etc. are source:"both" —
    // both an authoritative server emit and an optimistic client emit for
    // Ads/GA conversion attribution are legitimate.
    it("then it is projected, not rejected", () => {
      const result = projectEventPayload(
        "cashback_withdraw_success" as never,
        { amount_band: "100-500", withdraw_method: "promptpay" },
        { side: "client" },
      );
      expect(result).toEqual({
        amount_band: "100-500",
        withdraw_method: "promptpay",
      });
    });

    it("then gototrack_activation_completed (survey trigger) is projected on the client", () => {
      const result = projectEventPayload(
        "gototrack_activation_completed" as never,
        { merchant_id: "shopee", source: "gototrack" },
        { side: "client" },
      );
      expect(result).toMatchObject({
        merchant_id: "shopee",
        source: "gototrack",
      });
    });
  });

  describe("gototrack_activation_completed survey trigger contract", () => {
    it("is catalogued as source=both so the in-process SDK capture can arm PostHog Surveys", () => {
      expect(EVENT_METADATA.gototrack_activation_completed.source).toBe("both");
    });
  });

  describe("gototrack_post_activation_survey_ready deferred-survey trigger", () => {
    it("is a client-only PostHog event with no PII", () => {
      expect(EVENT_METADATA.gototrack_post_activation_survey_ready).toMatchObject({
        source: "client",
        destinations: ["PH"],
        pii: "none",
      });
    });

    it("projects merchant_id, activation_event_id and delay_hours on the client", () => {
      const result = projectEventPayload(
        "gototrack_post_activation_survey_ready" as never,
        {
          merchant_id: "shopee",
          activation_event_id: "act-42",
          delay_hours: 13,
          not_a_real_field: "dropped",
        },
        { side: "client" },
      );
      expect(result).toEqual({
        merchant_id: "shopee",
        activation_event_id: "act-42",
        delay_hours: 13,
      });
    });
  });

  describe("gototrack_settings_returned_without_grant drop-off trigger", () => {
    it("is a client-only PostHog event with no PII", () => {
      expect(EVENT_METADATA.gototrack_settings_returned_without_grant).toMatchObject({
        source: "client",
        destinations: ["PH"],
        pii: "none",
      });
    });

    it("projects permission_type and attempts on the client", () => {
      const result = projectEventPayload(
        "gototrack_settings_returned_without_grant" as never,
        {
          permission_type: "usage_access",
          attempts: 2,
          not_a_real_field: "dropped",
        },
        { side: "client" },
      );
      expect(result).toEqual({ permission_type: "usage_access", attempts: 2 });
    });
  });

  describe("given an active client event with a mix of known/unknown keys", () => {
    it("then drops keys not in the event's schema, super-prop allowlist, or PostHog specials", () => {
      const result = projectEventPayload(
        "brand_detail_opened" as never,
        {
          brand_id: "shop_1",
          source_section: "home",
          journey_id: "j_abc",
          not_a_real_field: "should be dropped",
          platform: "ios",
          session_id: "s_abc",
          analytics_session_id: "s_abc",
          $set: { foo: "bar" },
          $set_once: { baz: "qux" },
          $insert_id: "evt_123",
        },
        { side: "client" },
      );

      expect(result).toEqual({
        brand_id: "shop_1",
        source_section: "home",
        journey_id: "j_abc",
        platform: "ios",
        session_id: "s_abc",
        analytics_session_id: "s_abc",
        $set: { foo: "bar" },
        $set_once: { baz: "qux" },
        $insert_id: "evt_123",
      });
    });
  });

  describe("given forbidden PII keys", () => {
    it("then strips email/phone/username/name/consent_id/search_term even when the event's own schema declares them", () => {
      // consent_granted's typed schema legitimately includes consent_id —
      // FORBIDDEN_PII_KEYS wins anyway (defense in depth).
      const result = projectEventPayload(
        "consent_granted" as never,
        {
          purposes: ["essential"],
          method: "banner",
          consent_id: "c_123",
          email: "user@example.com",
          phone: "0800000000",
          username: "someone",
          name: "Someone",
          search_term: "raw query text",
        },
        { side: "server" },
      );

      expect(result).toEqual({ purposes: ["essential"], method: "banner" });
      expect(result).not.toHaveProperty("consent_id");
      expect(result).not.toHaveProperty("email");
      expect(result).not.toHaveProperty("phone");
      expect(result).not.toHaveProperty("username");
      expect(result).not.toHaveProperty("name");
      expect(result).not.toHaveProperty("search_term");
    });

    it("then strips destination_url/href/deeplink/tracking_link off activation events", () => {
      const result = projectEventPayload(
        "cashback_activation_started" as never,
        {
          brand_id: "shop-1",
          brand_name: "Shopee",
          inventory_kind: "golink",
          destination_host: "shopee.co.th",
          destination_url: "https://shopee.co.th/product/1?user=secret",
          href: "/shop/abc?xtraShopId=1",
          deeplink: "https://invl.me/aff_m?url=secret",
          tracking_link: "https://invl.me/aff_m",
        },
        { side: "client" },
      );
      expect(result).toMatchObject({
        brand_id: "shop-1",
        brand_name: "Shopee",
        inventory_kind: "golink",
        destination_host: "shopee.co.th",
      });
      expect(result).not.toHaveProperty("destination_url");
      expect(result).not.toHaveProperty("href");
      expect(result).not.toHaveProperty("deeplink");
      expect(result).not.toHaveProperty("tracking_link");
    });

    it("then strips support-chat / push free text (message/body/text/preview/caption/file_name/attachment_url/signed_url/path)", () => {
      const freeTextKeys = [
        "message",
        "body",
        "text",
        "preview",
        "caption",
        "file_name",
        "attachment_url",
        "signed_url",
        "path",
      ];
      for (const key of freeTextKeys) {
        expect(FORBIDDEN_PII_KEYS.has(key), key).toBe(true);
      }

      // A careless spread of a push payload into an active client event.
      const result = projectEventPayload(
        "push_permission_requested" as never,
        {
          prompt_context: "activity_messages",
          is_reprompt: false,
          title: "GoGoCash Support",
          message: "call me on 0812345678",
          body: "Your withdrawal to 123-4-56789-0 is stuck",
          text: "my address is ...",
          preview: "Your withdrawal...",
          caption: "receipt",
          file_name: "IMG_0042.jpg",
          attachment_url: "https://api.example/support/chat/attachments/abc",
          signed_url: "https://r2.example/support/abc.webp?X-Amz-Signature=secret",
          path: "/missing-orders/65f000000000000000000001",
        },
        { side: "client" },
      );
      expect(result).toEqual({ prompt_context: "activity_messages", is_reprompt: false });
    });
  });

  describe("given an overlong string value", () => {
    it("then truncates it to 256 characters", () => {
      const longValue = "x".repeat(500);
      const result = projectEventPayload(
        "search_submit" as never,
        { query_length_band: longValue, source_section: "home" },
        { side: "client" },
      );

      expect((result?.query_length_band as string).length).toBe(256);
      expect(result?.source_section).toBe("home");
    });

    it("then truncates nested string values inside $set", () => {
      const longValue = "y".repeat(400);
      const result = projectEventPayload(
        "points_granted" as never,
        { points: 5, $set: { note: longValue } },
        { side: "server" },
      );

      const nested = result?.$set as Record<string, unknown>;
      expect((nested.note as string).length).toBe(256);
    });
  });
});
