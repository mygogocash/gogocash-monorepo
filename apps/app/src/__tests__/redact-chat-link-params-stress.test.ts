import { describe, expect, it } from "vitest";

import { redactChatLinkParams, redactChatLinkText } from "@mobile/analytics/redactChatLinkParams";

/*
 * Fuzz and scale for the chat-link scrub that runs on every web PostHog event
 * and GA4 hit: whatever order, casing or nesting a link arrives in, a record
 * id from `?context=` and a raw `?src=` never survive, and every other
 * parameter does. A deterministic generator keeps failures reproducible.
 */

const IDS = ["6512a1b2c3d4e5f6a7b8c9d0", "66f6a1b2c3d4e5f6a7b8c9d1", "0123456789abcdef01234567"];
const RAW_SRCS = ["Partner X", "<script>alert(1)</script>", "line_rich_menu_x", "ดีล", "a=b&c", "%00"];
const GOOD_SRCS = ["line_rich_menu", "faqs_footer", "push", "activity_messages"];
const PATHS = ["/wallet", "/wallet/", "/wallet/support", "/wallet/support/", "/wallet/updates"];
const KEEP = [
  ["tab", "messages"],
  ["utm_source", "line"],
  ["focus", "0123456789abcdef0123456f"],
];

/** Small LCG: the same sequence on every run. */
function random(seed: number) {
  let value = seed >>> 0;
  return () => {
    value = (Math.imul(value, 1664525) + 1013904223) >>> 0;
    return value / 2 ** 32;
  };
}

function pick<T>(next: () => number, values: readonly T[]): T {
  return values[Math.floor(next() * values.length)]!;
}

function encodeTimes(value: string, times: number): string {
  let out = value;
  for (let index = 0; index < times; index += 1) out = encodeURIComponent(out);
  return out;
}

type Case = { url: string; id: string; rawSrc: string | null; goodSrc: string | null; kept: string[] };

function chatLink(next: () => number): Case {
  const id = pick(next, IDS);
  const kind = next() < 0.5 ? "missing_order" : "withdrawal";
  const rawSrc = next() < 0.5 ? pick(next, RAW_SRCS) : null;
  const goodSrc = rawSrc === null && next() < 0.5 ? pick(next, GOOD_SRCS) : null;
  const kept = KEEP.filter(() => next() < 0.5).map(([key, value]) => `${key}=${value}`);
  const params = [
    `${next() < 0.3 ? "CONTEXT" : "context"}=${kind}${next() < 0.5 ? ":" : "%3A"}${id}`,
    ...(rawSrc !== null ? [`src=${encodeURIComponent(rawSrc)}`] : []),
    ...(goodSrc !== null ? [`src=${goodSrc}`] : []),
    ...kept,
  ].sort(() => next() - 0.5);
  return { url: `${pick(next, PATHS)}?${params.join("&")}`, id, rawSrc, goodSrc, kept };
}

/** The chat link as a page URL, or nested (percent-encoded 1–3 times) in a login or LINE URL. */
function wrap(next: () => number, link: string): { text: string; depth: number } {
  const depth = Math.floor(next() * 4);
  if (depth === 0) return { text: `https://app.gogocash.co${link}`, depth };
  const nested = encodeTimes(link, depth);
  const cased = next() < 0.3 ? nested.toLowerCase() : nested;
  return {
    text: `https://access.line.me/oauth2/v2.1/authorize?redirect_uri=${cased}&state=xyz&scope=profile`,
    depth,
  };
}

describe("chat link scrub under fuzz", () => {
  it("2000 generated links: no record id or raw src survives; kept params do", () => {
    const next = random(20260927);
    for (let round = 0; round < 2000; round += 1) {
      const link = chatLink(next);
      const { text, depth } = wrap(next, link.url);
      const out = redactChatLinkText(text);
      const fully = (() => {
        let decoded = out;
        for (let index = 0; index < 4; index += 1) {
          try {
            decoded = decodeURIComponent(decoded);
          } catch {
            break;
          }
        }
        return decoded;
      })();
      const context = `round ${round}: ${text} → ${out}`;
      expect(fully.includes(link.id), context).toBe(false);
      expect(/context/i.test(fully), context).toBe(false);
      if (link.rawSrc !== null) expect(fully.includes(`src=${link.rawSrc}`), context).toBe(false);
      if (link.goodSrc !== null) expect(fully.includes(`src=${link.goodSrc}`), context).toBe(true);
      for (const param of link.kept) expect(fully.includes(param), context).toBe(true);
      if (depth > 0) expect(out.endsWith("&state=xyz&scope=profile"), context).toBe(true);
    }
  });

  it("a whole PostHog event with the link in every URL-bearing slot comes out clean", () => {
    const next = random(7);
    for (let round = 0; round < 200; round += 1) {
      const link = chatLink(next);
      const url = `https://app.gogocash.co${link.url}`;
      const event = {
        event: "$autocapture",
        properties: {
          $current_url: url,
          $session_entry_url: url,
          $referrer: url,
          $elements: [{ tag_name: "a", attr__href: link.url, $el_text: "Chat" }],
          $elements_chain: `a:attr__href="${link.url}"nth-child="1"`,
          $heatmap_data: { [url]: [{ x: 1, y: 2 }] },
        },
        $set: { $current_url: url },
        $set_once: { $initial_current_url: url },
      };
      const sent = JSON.stringify(redactChatLinkParams(event));
      expect(sent.includes(link.id), `round ${round}: ${url}`).toBe(false);
      expect(/context/i.test(sent), `round ${round}: ${url}`).toBe(false);
    }
  });
});

describe("chat link scrub at scale and against pathological input", () => {
  it("scrubs a 1 MB string with many links in well under a second", () => {
    const link = `/wallet/support?src=Raw&context=missing_order:${IDS[0]}`;
    const text = Array.from({ length: 5_000 }, () => `https://app.gogocash.co${link} `).join("").padEnd(1_000_000, "x");
    const started = performance.now();
    const out = redactChatLinkText(text);
    expect(performance.now() - started).toBeLessThan(1_000);
    expect(out.includes(IDS[0]!)).toBe(false);
  });

  it("stays linear on long runs of encoded percent signs and slashes", () => {
    for (const text of [
      `/wallet${"%25".repeat(100_000)}2F`,
      `%2Fwallet%2F${"%2525".repeat(50_000)}3F`,
      `${"/wallet".repeat(50_000)}?`,
      `${"%2Fwallet%3F".repeat(30_000)}`,
    ]) {
      const started = performance.now();
      redactChatLinkText(text);
      expect(performance.now() - started, text.slice(0, 40)).toBeLessThan(1_000);
    }
  });

  it("returns the same event object when nothing needed scrubbing (no allocation per event)", () => {
    const event = {
      event: "$pageview",
      properties: { $current_url: "https://app.gogocash.co/shops?tab=all", nested: { deep: ["a", "b"] } },
      $set_once: { $initial_current_url: "https://app.gogocash.co/" },
    };
    expect(redactChatLinkParams(event)).toBe(event);
    expect(redactChatLinkParams(null)).toBeNull();
  });
});
