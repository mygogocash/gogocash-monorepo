import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  ADMIN_V2_PROBLEM_REPORT_EMAIL_MAX_LENGTH,
  ADMIN_V2_PROBLEM_REPORT_MAX_CHARACTERS,
  ADMIN_V2_PROBLEM_REPORT_MESSAGES,
  ADMIN_V2_PROBLEM_REPORT_PER_DAY,
  ADMIN_V2_PROBLEM_REPORT_SCREENSHOT_INVALID_CODE,
  ADMIN_V2_PROBLEM_REPORT_SCREENSHOT_MAX_BYTES,
  ADMIN_V2_PROBLEM_REPORT_SCREENSHOT_MAX_SIDE,
  ADMIN_V2_PROBLEM_REPORT_SCREENSHOT_PREFIX,
  ADMIN_V2_PROBLEM_REPORT_SCREENSHOT_TOO_LARGE_CODE,
  findProblemReportLeaks,
  isProblemReportEmail,
  isProblemReportErrorCode,
  isProblemReportRouteTemplate,
  normalizeProblemReportRequestId,
} from "./admin-v2-problem-reports.ts";

const REQUEST_ID = "0b1f4d1e-6f0a-4a63-9a48-3f1d2c9a7b10";

/**
 * A report in the shape `buildProblemReport` writes (E3), with every free-text
 * value already redacted. The admin's own test builds a real one and checks
 * the API accepts it, so this fixture cannot drift from the builder unseen.
 */
function report(overrides: Record<string, string> = {}): string {
  const line = (key: string, value: string) => overrides[key] ?? value;
  return [
    "## GoGoCash admin problem report",
    "",
    "Personal data is removed (names the admin pages mark, emails, phones, member and user ids, tokens, cookies, amounts and query values). It was sent by the admin who pressed Send to Super Admin.",
    "",
    "### The error",
    `- What failed: ${line("failed", "Brands list refresh")}`,
    "- Action: write",
    "- Case: conflict",
    `- Words shown: ${line("words", "Someone changed it since you opened it.")}`,
    `- Support code: ${line("code", "HTTP 409 · OFFER_CHANGED")}`,
    "- HTTP status: 409",
    "- API error code: OFFER_CHANGED",
    `- Request id: ${line("request", REQUEST_ID)}`,
    "- The failing call: 14:03:22 PATCH /admin/brands/:id → 409 in 182 ms",
    "",
    "### Where and when",
    "- Page: /brands/:id",
    `- Time (Bangkok, UTC+7): ${line("time", "2026-11-10 14:03:22")}`,
    `- Admin build: ${line("build", "4a3f9c1b2d7e")}`,
    "- Admin role: superadmin",
    "- Scope kind: hq",
    "- Design mix: all",
    "- API: real, through the admin proxy",
    "- Browser: Chrome 142 on macOS",
    "- Viewport: 1280 × 720",
    "- Theme: light",
    "",
    "### Last 2 API calls (oldest first)",
    "1. 14:03:20 GET /admin/brands/:id → 200 in 95 ms",
    "2. 14:03:22 PATCH /admin/brands/:id → 409 in 182 ms",
    "",
    "### Recent console errors (oldest first)",
    `1. 14:03:22 ${line("console", "Failed to save [email] ([number])")} (2 times)`,
    "",
  ].join("\n");
}

describe("isProblemReportEmail", () => {
  it("accepts one plain address", () => {
    for (const ok of [
      "ops@gogocash.co",
      "Reports.Team+admin@sub.example.com",
      "a@b.co",
      "o'neil@example.org",
    ]) {
      assert.equal(isProblemReportEmail(ok), true, ok);
    }
  });

  it("refuses a name, a list, a space, a quote and half an address", () => {
    for (const bad of [
      "",
      "ops",
      "ops@",
      "@gogocash.co",
      "ops@gogocash",
      "Somchai <ops@gogocash.co>",
      "a@b.co, c@d.co",
      "a@b.co;c@d.co",
      "a@b.co c@d.co",
      "a b@gogocash.co",
      "ops@@gogocash.co",
      "ops..x@gogocash.co",
      ".ops@gogocash.co",
      "ops.@gogocash.co",
      "ops@-gogocash.co",
      "ops@gogocash-.co",
      "ops@gogocash..co",
      "ops@gogocash.c0m",
      '"ops"@gogocash.co',
      "ops@[127.0.0.1]",
      "ops@gögocash.co",
      " ops@gogocash.co",
      "ops@gogocash.co ",
      "ops@gogocash.co\n",
      "ops@gogocash.co\r\nBcc: x@y.co",
    ]) {
      assert.equal(isProblemReportEmail(bad), false, JSON.stringify(bad));
    }
  });

  it("refuses an address that is too long, a long local part and anything that is not text", () => {
    const domain = "@gogocash.co";
    assert.equal(isProblemReportEmail(`${"a".repeat(64)}${domain}`), true);
    assert.equal(isProblemReportEmail(`${"a".repeat(65)}${domain}`), false);
    const tooLong = `a@${"b".repeat(ADMIN_V2_PROBLEM_REPORT_EMAIL_MAX_LENGTH)}.co`;
    assert.equal(isProblemReportEmail(tooLong), false);
    for (const notText of [null, undefined, 5, {}, ["ops@gogocash.co"]]) {
      assert.equal(isProblemReportEmail(notText), false);
    }
  });
});

describe("isProblemReportRouteTemplate", () => {
  it("accepts a template as the report writes it", () => {
    for (const ok of [
      "/",
      "/withdraw",
      "/brands/:id",
      "/admin/members/:id/conversions",
      "/admin/list-mycashback-users/summary?page=…&limit=…",
      "[route]",
    ]) {
      assert.equal(isProblemReportRouteTemplate(ok), true, ok);
    }
  });

  it("refuses a raw path, a name, an id, a number, a query value and anything long", () => {
    for (const bad of [
      "",
      "brands/:id",
      "/admin/somchai@gogocash.co",
      "/admin/0812345678",
      "/admin/members/66f1c2a9e4b07d3a1c5e8f20",
      "/admin/order-1234567",
      "/Admin/Brands",
      "/admin/Somchai",
      "/a?phone=0812345678",
      "/a?phone=…&",
      "/a b",
      "/a\n/b",
      `/${"a".repeat(200)}`,
      "https://admin.gogocash.co/brands",
    ]) {
      assert.equal(
        isProblemReportRouteTemplate(bad),
        false,
        JSON.stringify(bad),
      );
    }
    for (const notText of [null, undefined, 5, {}]) {
      assert.equal(isProblemReportRouteTemplate(notText), false);
    }
  });
});

describe("isProblemReportErrorCode", () => {
  it("accepts an API code and refuses anything else", () => {
    assert.equal(isProblemReportErrorCode("OFFER_CHANGED"), true);
    assert.equal(
      isProblemReportErrorCode("GLOBAL_SETTING_COUNTRY_SCOPED"),
      true,
    );
    for (const bad of [
      "",
      "A",
      "offer_changed",
      "OFFER CHANGED",
      "somchai@gogocash.co",
      "0812345678",
      "A".repeat(65),
      null,
      5,
    ]) {
      assert.equal(isProblemReportErrorCode(bad), false, String(bad));
    }
  });
});

describe("normalizeProblemReportRequestId", () => {
  it("lower-cases a UUID and an edge id, and refuses anything else", () => {
    assert.equal(
      normalizeProblemReportRequestId(REQUEST_ID.toUpperCase()),
      REQUEST_ID,
    );
    assert.equal(
      normalizeProblemReportRequestId("REQ_abcdefghijklmnop"),
      "req_abcdefghijklmnop",
    );
    for (const bad of [
      "somchai",
      "somchai@gogocash.co",
      "req_short",
      "req_abcdefghijklmnop1",
      `${REQUEST_ID}x`,
      "0812345678",
      null,
      5,
    ]) {
      assert.equal(normalizeProblemReportRequestId(bad), null, String(bad));
    }
  });
});

describe("findProblemReportLeaks", () => {
  it("finds nothing in a report as the builder writes it", () => {
    assert.deepEqual(findProblemReportLeaks(report()), []);
  });

  it("accepts the edge request id and the build sha the builder keeps", () => {
    assert.deepEqual(
      findProblemReportLeaks(report({ request: "req_abcdefghijklmnop" })),
      [],
    );
    assert.deepEqual(
      findProblemReportLeaks(report({ build: "not known" })),
      [],
    );
  });

  it("finds nothing in the placeholders the redaction leaves", () => {
    const text = report({
      // The redaction's header rule takes the rest of the line, so a redacted
      // header is always the last thing on its line.
      words:
        "Saved [email] [number] [id] [token] [amount] [personal] password=[redacted] Bearer [token] ?page=… Authorization: [redacted]",
    });
    assert.deepEqual(findProblemReportLeaks(text), []);
  });

  it("finds an email, and only says so", () => {
    assert.deepEqual(
      findProblemReportLeaks(report({ words: "Sent to somchai@gogocash.co" })),
      ["email"],
    );
    assert.deepEqual(
      findProblemReportLeaks(
        report({ console: "Failed for Somchai.J+test@Mail.Example.co.th" }),
      ),
      ["email"],
    );
  });

  it("finds a phone number in every common spelling", () => {
    for (const phone of [
      "0812345678",
      "081-234-5678",
      "081 234 5678",
      "+66 81 234 5678",
      "(081) 234-5678",
      "+84 90 123 4567",
      "66812345678",
      "user_0812345678",
    ]) {
      assert.deepEqual(
        findProblemReportLeaks(report({ words: `Call ${phone} now` })),
        ["phone"],
        phone,
      );
    }
  });

  it("finds a token in every common spelling", () => {
    const jwt = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiI2NmYxIn0.c2lnbmF0dXJlLXZhbHVl";
    for (const token of [
      jwt,
      `Bearer ${jwt}`,
      "Bearer abc123def456",
      "token=abc123xyz",
      "access_token: abc123xyz",
      'password="hunter2"',
      "api_key=sk_live_51Habcdef1234567890abcdefgh",
      "Authorization: Basic dXNlcjpwYXNz",
      "Cookie: session=abc123",
      "sk_live_51Habcdef1234567890abcdefgh",
      "a1b2c3d4e5f6a7b8c9d0e1f2a3b4",
    ]) {
      const leaks = findProblemReportLeaks(report({ console: token }));
      assert.ok(leaks.includes("token") || leaks.includes("member_id"), token);
    }
    assert.deepEqual(findProblemReportLeaks(report({ console: jwt })), [
      "token",
    ]);
  });

  it("finds a member id: an ObjectId, a UUID that is not the request id, a long hex id", () => {
    assert.deepEqual(
      findProblemReportLeaks(
        report({ words: "Member 66f1c2a9e4b07d3a1c5e8f20 not found" }),
      ),
      ["member_id"],
    );
    assert.deepEqual(
      findProblemReportLeaks(
        report({
          words: "User 7c9e6679-7425-40de-944b-e07fc1f90ae7 not found",
        }),
      ),
      ["member_id"],
    );
    assert.deepEqual(
      findProblemReportLeaks(
        report({ words: "id 0123456789abcdef0123456789abcdef" }),
      ),
      ["member_id"],
    );
  });

  it("holds the structured lines to their exact shape", () => {
    // The request id line may hold the id and nothing else.
    assert.deepEqual(
      findProblemReportLeaks(report({ request: "somchai@gogocash.co" })),
      ["email"],
    );
    assert.deepEqual(
      findProblemReportLeaks(report({ request: `${REQUEST_ID} 0812345678` })),
      ["phone", "member_id"],
    );
    // The same UUID anywhere else is a member id.
    assert.deepEqual(
      findProblemReportLeaks(report({ words: `Ref ${REQUEST_ID}` })),
      ["member_id"],
    );
    // The time line holds a Bangkok date and clock and nothing else.
    assert.deepEqual(
      findProblemReportLeaks(
        report({ time: "2026-11-10 14:03:22 0812345678" }),
      ),
      ["phone"],
    );
    assert.deepEqual(
      findProblemReportLeaks(report({ words: "At 2026-11-10 14:03:22" })),
      ["phone"],
    );
    // The build line holds 12 hex characters and nothing else.
    assert.deepEqual(
      findProblemReportLeaks(report({ build: "66f1c2a9e4b07d3a1c5e8f20" })),
      ["member_id"],
    );
  });

  it("lists each kind once, in a fixed order", () => {
    const text = report({
      words:
        "66f1c2a9e4b07d3a1c5e8f20 and 0812345678 and token=abc123xyz and a@b.co and 66f1c2a9e4b07d3a1c5e8f21",
    });
    assert.deepEqual(findProblemReportLeaks(text), [
      "email",
      "phone",
      "token",
      "member_id",
    ]);
  });
});

describe("ADMIN_V2_PROBLEM_REPORT_MESSAGES", () => {
  it("writes the size cap and the daily limit with the numbers they really are", () => {
    assert.equal(ADMIN_V2_PROBLEM_REPORT_MAX_CHARACTERS, 12_000);
    assert.match(
      ADMIN_V2_PROBLEM_REPORT_MESSAGES.tooLarge,
      /\(over 12,000 characters\)/,
    );
    assert.match(
      ADMIN_V2_PROBLEM_REPORT_MESSAGES.dailyLimit,
      new RegExp(`^${ADMIN_V2_PROBLEM_REPORT_PER_DAY} problem reports `),
    );
  });

  it("says nothing was sent for every refusal that stopped the send, and only the unconfirmed one says it may have been", () => {
    const stopped = [
      "tooLarge",
      "notRedacted",
      "notConfigured",
      "dailyLimit",
      "sendFailed",
      "empty",
      "badFacts",
    ] as const;
    for (const key of stopped) {
      assert.match(
        ADMIN_V2_PROBLEM_REPORT_MESSAGES[key],
        /Nothing was sent\./,
        key,
      );
    }
    assert.match(
      ADMIN_V2_PROBLEM_REPORT_MESSAGES.sendUnconfirmed,
      /may have been sent/,
    );
    assert.doesNotMatch(
      ADMIN_V2_PROBLEM_REPORT_MESSAGES.sendUnconfirmed,
      /Nothing was sent/,
    );
    // A refused save is not a refused send.
    assert.match(
      ADMIN_V2_PROBLEM_REPORT_MESSAGES.notAnEmail,
      /Nothing was saved\./,
    );
  });
});

describe("the screenshot limits", () => {
  it("allows 2 MiB once decoded, as a PNG data URL", () => {
    assert.equal(ADMIN_V2_PROBLEM_REPORT_SCREENSHOT_MAX_BYTES, 2 * 1024 * 1024);
    assert.equal(
      ADMIN_V2_PROBLEM_REPORT_SCREENSHOT_PREFIX,
      "data:image/png;base64,",
    );
    assert.equal(ADMIN_V2_PROBLEM_REPORT_SCREENSHOT_MAX_SIDE, 16_384);
  });

  it("has its own two codes, apart from the report's", () => {
    assert.equal(
      ADMIN_V2_PROBLEM_REPORT_SCREENSHOT_TOO_LARGE_CODE,
      "PROBLEM_REPORT_SCREENSHOT_TOO_LARGE",
    );
    assert.equal(
      ADMIN_V2_PROBLEM_REPORT_SCREENSHOT_INVALID_CODE,
      "PROBLEM_REPORT_SCREENSHOT_INVALID",
    );
  });
});

describe("the screenshot messages", () => {
  it("say nothing was sent, and the size message names the real cap", () => {
    assert.match(
      ADMIN_V2_PROBLEM_REPORT_MESSAGES.screenshotTooLarge,
      /Nothing was sent\./,
    );
    assert.match(
      ADMIN_V2_PROBLEM_REPORT_MESSAGES.screenshotTooLarge,
      /over 2 MB/,
    );
    assert.match(
      ADMIN_V2_PROBLEM_REPORT_MESSAGES.screenshotInvalid,
      /Nothing was sent\./,
    );
    assert.match(ADMIN_V2_PROBLEM_REPORT_MESSAGES.screenshotInvalid, /PNG/);
  });
});
