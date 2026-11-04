import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import { redactChatLinkParams, redactChatLinkText } from "@mobile/analytics/redactChatLinkParams";
import { buildProtectedLoginRedirect } from "@mobile/auth/routeGuard";
import { chatReturnPath } from "@mobile/chat/supportChatLinks";

/*
 * Web PostHog adds the page URL to every event it sends ($current_url, the
 * session entry URL, the initial person URL, heatmap buffers, autocaptured
 * hrefs). Chat links carry `?src=<entry>` and `?context=<kind>:<record id>`
 * (in-app support chat plan §15, S13), so without this step a LINE landing on
 * `/wallet/support?src=<anything>&context=missing_order:<id>` would ship the
 * raw `src` and the claim id to PostHog. Only the mapped entry-point enum may
 * reach analytics.
 */

const ID = "6512a1b2c3d4e5f6a7b8c9d0";
const RAW_SRC = "%3Cscript%3Ealert(1)%3C%2Fscript%3E";
const LANDING = `https://app.gogocash.co/wallet/support?src=${RAW_SRC}&context=missing_order:${ID}`;

describe("chat link params never reach PostHog raw", () => {
  it("support_chat_opened keeps neither the record id nor a raw src in any URL property", () => {
    const event = {
      event: "support_chat_opened",
      properties: {
        entry_point: "deep_link",
        has_context: true,
        $current_url: LANDING,
        $pathname: "/wallet/support",
        $session_entry_url: LANDING,
        $referrer: "https://line.me/R/home",
      },
      $set_once: { $initial_current_url: LANDING },
    };
    const out = redactChatLinkParams(event)!;
    const sent = JSON.stringify(out);
    expect(sent).not.toContain(ID);
    expect(sent).not.toContain("context=");
    expect(sent).not.toContain("script");
    expect(out.properties.$current_url).toBe("https://app.gogocash.co/wallet/support");
    expect(out.properties.$session_entry_url).toBe("https://app.gogocash.co/wallet/support");
    expect(out.$set_once.$initial_current_url).toBe("https://app.gogocash.co/wallet/support");
    // Everything else is untouched.
    expect(out.properties.entry_point).toBe("deep_link");
    expect(out.properties.$referrer).toBe("https://line.me/R/home");
  });

  it("keeps src only when it is a chat entry point, and other params as written", () => {
    const out = redactChatLinkParams({
      event: "$pageleave",
      properties: {
        $current_url: `https://app.gogocash.co/wallet/support?src=faqs_footer&context=withdrawal:${ID}`,
        $referrer: "https://app.gogocash.co/wallet?tab=messages&src=Somebody%20Else&utm_source=line",
      },
    })!;
    expect(out.properties.$current_url).toBe("https://app.gogocash.co/wallet/support?src=faqs_footer");
    expect(out.properties.$referrer).toBe("https://app.gogocash.co/wallet?tab=messages&utm_source=line");
  });

  it("scrubs heatmap buffers keyed by URL and autocaptured hrefs", () => {
    const out = redactChatLinkParams({
      event: "$$heatmap",
      properties: {
        $heatmap_data: { [LANDING]: [{ x: 1, y: 2 }] },
        $elements_chain: `a:attr__href="/wallet/support?SRC=x&Context=missing_order:${ID}"nth-child="1"`,
        $elements: [{ tag_name: "a", attr__href: `/wallet/support?context=missing_order:${ID}` }],
      },
    })!;
    expect(JSON.stringify(out)).not.toContain(ID);
    expect(Object.keys(out.properties.$heatmap_data as object)).toEqual(["https://app.gogocash.co/wallet/support"]);
    expect(out.properties.$elements_chain).toBe('a:attr__href="/wallet/support"nth-child="1"');
  });

  it("leaves every other URL alone and returns the same event when nothing changed", () => {
    const event = {
      event: "page_view",
      properties: {
        $current_url: "https://app.gogocash.co/shops?src=home&context=x",
        path: "/wallet/support",
      },
    };
    expect(redactChatLinkParams(event)).toBe(event);
    expect(redactChatLinkParams(null)).toBeNull();
  });

  it("a signed-out landing's login URL carries neither the record id nor a raw src", () => {
    const redirect = buildProtectedLoginRedirect(
      chatReturnPath("/wallet/support", { src: "line_rich_menu", context: `missing_order:${ID}` }),
    );
    const loginUrl = `https://app.gogocash.co${redirect}`;
    const out = redactChatLinkParams({
      event: "$pageleave",
      properties: { $current_url: loginUrl, $pathname: "/login" },
      $set_once: { $initial_current_url: loginUrl },
    })!;
    const sent = JSON.stringify(out);
    expect(sent).not.toContain(ID);
    expect(sent).not.toMatch(/context/i);
    expect(out.properties.$current_url).toBe(
      "https://app.gogocash.co/login?callbackUrl=%2Fwallet%2Fsupport%3Fsrc%3Dline_rich_menu",
    );
  });

  it("scrubs a chat link nested in another URL's parameter, at any encoding depth", () => {
    const chat = `/wallet/support?src=${RAW_SRC}&context=missing_order:${ID}`;
    const once = encodeURIComponent(chat);
    const twice = encodeURIComponent(`https://app.gogocash.co/auth/line-callback?callbackUrl=${once}`);
    const out = redactChatLinkParams({
      event: "login_started",
      properties: {
        $current_url: `https://app.gogocash.co/login?callbackUrl=${once}&intent=link`,
        lower: `https://app.gogocash.co/login?callbackUrl=${once.toLowerCase()}`,
        $referrer: `https://access.line.me/oauth2/v2.1/authorize?redirect_uri=${twice}&state=abc`,
        slashes: `https://app.gogocash.co/login?callbackUrl=/wallet/support%3Fsrc%3Dline_ack%26context%3Dwithdrawal%3A${ID}`,
        malformed: `https://app.gogocash.co/login?callbackUrl=%2Fwallet%2Fsupport%3Fcontext%3D%E0%A4%A${ID}`,
      },
    })!;
    const sent = JSON.stringify(out);
    expect(sent).not.toContain(ID);
    expect(sent).not.toContain("script");
    expect(out.properties.$current_url).toBe(
      "https://app.gogocash.co/login?callbackUrl=%2Fwallet%2Fsupport&intent=link",
    );
    expect(out.properties.$referrer).toBe(
      `https://access.line.me/oauth2/v2.1/authorize?redirect_uri=${encodeURIComponent(
        "https://app.gogocash.co/auth/line-callback?callbackUrl=%2Fwallet%2Fsupport",
      )}&state=abc`,
    );
    expect(out.properties.slashes).toBe(
      "https://app.gogocash.co/login?callbackUrl=/wallet/support%3Fsrc%3Dline_ack",
    );
    // Undecodable: the nested query is dropped whole rather than passed on.
    expect(out.properties.malformed).toBe("https://app.gogocash.co/login?callbackUrl=%2Fwallet%2Fsupport");
  });

  it("covers the updates feed's raw src too, and scrubs plain text for other sinks", () => {
    expect(redactChatLinkText("https://app.gogocash.co/wallet/updates?focus=abc&src=Partner%20X")).toBe(
      "https://app.gogocash.co/wallet/updates?focus=abc",
    );
    expect(redactChatLinkText("https://app.gogocash.co/wallet/updates?src=push&focus=abc")).toBe(
      "https://app.gogocash.co/wallet/updates?src=push&focus=abc",
    );
    expect(redactChatLinkText(`GET ${LANDING} failed`)).toBe(
      "GET https://app.gogocash.co/wallet/support failed",
    );
    expect(redactChatLinkText("https://app.gogocash.co/shops?src=home")).toBe(
      "https://app.gogocash.co/shops?src=home",
    );
  });

  it("Expo Observe's route telemetry drops the chat params and the reset code (and hides that URL)", () => {
    const layout = readFileSync(
      resolve(dirname(fileURLToPath(import.meta.url)), "../../app/_layout.tsx"),
      "utf8",
    );
    const list = /filteredParams:\s*\[([^\]]*)\]/.exec(layout)?.[1] ?? "";
    const keys = [...list.matchAll(/"([^"]+)"/g)].map((match) => match[1]);
    expect(keys).toEqual(expect.arrayContaining(["context", "src"]));
    expect(keys).toContain("oobCode");
  });

  it("is wired into the web client's before_send", () => {
    const source = readFileSync(
      resolve(dirname(fileURLToPath(import.meta.url)), "../analytics/createPostHogClient.web.ts"),
      "utf8",
    );
    // Production's before_send scrubs its own sensitive params
    // (`scrubSensitiveUrlParams`, #2248) where gogocash-v2 has
    // `redactAutocaptureUrls`; the chat-link step wraps it the same way.
    expect(source).toContain("redactChatLinkParams(scrubSensitiveUrlParams(suppressVendorOptInEvent(event)))");
  });
});
