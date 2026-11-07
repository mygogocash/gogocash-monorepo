// @vitest-environment happy-dom
/**
 * The one redaction function behind "Copy for AI" (#5710 E3): every free-text
 * value in the problem report passes through `redactForReport`, and every
 * route goes through `routeTemplate` first.
 */
import { afterEach, describe, expect, it } from "vitest";

import {
  PERSONAL_DATA_ATTRIBUTE,
  personalValuesOnPage,
  redactForReport,
  routeTemplate,
} from "./redact";

afterEach(() => {
  document.body.innerHTML = "";
});

describe("routeTemplate", () => {
  it("replaces record ids with :id and keeps the route's own words", () => {
    expect(routeTemplate("/members/66f1c2a9e4b07d3a1c5e8f20")).toBe(
      "/members/:id",
    );
    expect(
      routeTemplate(
        "/admin-v2/brands/abcdefab-1234-4abc-8def-0123456789ab/links",
      ),
    ).toBe("/admin-v2/brands/:id/links");
    expect(routeTemplate("/admin/withdraw/0812345678")).toBe(
      "/admin/withdraw/:id",
    );
    expect(
      routeTemplate("/admin/users/U4af4980629abcdef0123456789abcdef"),
    ).toBe("/admin/users/:id");
    expect(routeTemplate("/admin/users/Xy9fTq2LmN0pQr8sTu7vWx6yZa5b")).toBe(
      "/admin/users/:id",
    );
    expect(routeTemplate("/admin/orders/p-5031")).toBe("/admin/orders/:id");
    expect(routeTemplate("/quest/quest-tasks")).toBe("/quest/quest-tasks");
  });

  it("drops the origin and the admin proxy or mock prefix", () => {
    expect(
      routeTemplate(
        "https://admin.gogocash.co/api/backend/admin/members/66f1c2a9e4b07d3a1c5e8f20",
      ),
    ).toBe("/admin/members/:id");
    expect(routeTemplate("/api/mock/admin-v2/withdraws")).toBe(
      "/admin-v2/withdraws",
    );
  });

  it("keeps query keys and drops every query value and the hash", () => {
    expect(
      routeTemplate(
        "/admin/members?phone=0812345678&email=somchai%40example.com&page=2#row-5",
      ),
    ).toBe("/admin/members?phone=…&email=…&page=…");
  });

  it("treats a percent-encoded name or an email in the path as an id", () => {
    expect(routeTemplate("/admin/members/Somchai%20Jaidee")).toBe(
      "/admin/members/:id",
    );
    expect(routeTemplate("/admin/members/somchai@example.com/notes")).toBe(
      "/admin/members/:id/notes",
    );
  });
});

describe("redactForReport", () => {
  it("removes emails", () => {
    expect(redactForReport("Invite sent to somchai.j+test@example.co.th")).toBe(
      "Invite sent to [email]",
    );
  });

  it("removes phone numbers in the shapes Thai and Vietnamese admins type", () => {
    for (const phone of [
      "0812345678",
      "081-234-5678",
      "+66 81 234 5678",
      "+66812345678",
      "(081) 234-5678",
      "0912 345 678",
    ]) {
      expect(redactForReport(`Member phone ${phone} is taken`)).toBe(
        "Member phone [number] is taken",
      );
    }
  });

  it("removes member and user ids: ObjectIds, UUIDs, long hex and long tokens", () => {
    expect(redactForReport("member 66f1c2a9e4b07d3a1c5e8f20 not found")).toBe(
      "member [id] not found",
    );
    expect(
      redactForReport("ref abcdefab-1234-4abc-8def-0123456789ab failed"),
    ).toBe("ref [id] failed");
    expect(
      redactForReport("LINE user U4af4980629abcdef0123456789abcdef unlinked"),
    ).toBe("LINE user [token] unlinked");
  });

  it("removes tokens: JWTs, bearer values, secret pairs, cookies", () => {
    // A made-up JWT, built from its parts so the secret scanner does not read it as a real one.
    const jwt = [
      btoa(JSON.stringify({ alg: "HS256" })).replace(/=+$/, ""),
      btoa(JSON.stringify({ sub: "66f1c2a9e4b07d3a1c5e8f20" })).replace(
        /=+$/,
        "",
      ),
      btoa("signature-value-123").replace(/=+$/, ""),
    ].join(".");
    expect(redactForReport(`session ${jwt} expired`)).toBe(
      "session [token] expired",
    );
    expect(redactForReport("Authorization: Bearer abc.def-123")).toBe(
      "Authorization: [redacted]",
    );
    expect(redactForReport("sent with Bearer abc.def-123 header")).toBe(
      "sent with Bearer [token] header",
    );
    expect(redactForReport('{"access_token":"s3cr3t-value","ok":true}')).toBe(
      '{"access_token":"[redacted]","ok":true}',
    );
    // `&next=1` reads as a query pair, so its value goes too.
    expect(redactForReport("password=hunter2&next=1")).toBe(
      "password=[redacted]&next=…",
    );
    expect(
      redactForReport("cookie: next-auth.session-token=abc123; theme=dark"),
    ).toBe("cookie: [redacted]");
  });

  it("removes query values from any URL or query string in the text", () => {
    expect(
      redactForReport(
        "GET https://api.gogocash.co/admin/members/66f1c2a9e4b07d3a1c5e8f20?phone=0812345678 failed",
      ),
    ).toBe("GET /admin/members/:id?phone=… failed");
    expect(redactForReport("retry ?q=somchai&page=3")).toBe(
      "retry ?q=…&page=…",
    );
  });

  it("removes amounts: with a currency, grouped, or with two decimals", () => {
    expect(redactForReport("Balance 1,234.56 THB is too low")).toBe(
      "Balance [amount] is too low",
    );
    expect(redactForReport("Paid ฿350 to the member")).toBe(
      "Paid [amount] to the member",
    );
    expect(redactForReport("needs 12,500 more")).toBe("needs [amount] more");
    expect(redactForReport("cashback 3.50 pending")).toBe(
      "cashback [amount] pending",
    );
  });

  it("removes the values it is given (names the page marks), in any case and as whole words", () => {
    expect(
      redactForReport("Could not save SOMCHAI JAIDEE (somchai)", {
        personal: ["Somchai Jaidee", "Somchai", "Jaidee"],
      }),
    ).toBe("Could not save [personal] ([personal])");
    // A value inside a longer word is left alone.
    expect(redactForReport("Annabelle signed in", { personal: ["Anna"] })).toBe(
      "Annabelle signed in",
    );
  });

  it("never removes a role, route or test-account word, even when a name is one ('Admin')", () => {
    const kept =
      "GET /admin/members/:id as super_admin (Super Admin) from test";
    expect(
      redactForReport(kept, {
        personal: ["Admin", "admin", "Super Admin", "members", "Test"],
      }),
    ).toBe(kept);
    // A real name next to them still goes.
    expect(
      redactForReport("admin saved Somchai", {
        personal: ["Admin", "Somchai"],
      }),
    ).toBe("admin saved [personal]");
  });

  it("keeps what support needs: kit words, support codes, statuses and route words", () => {
    const kept =
      "Someone changed it since you opened it. HTTP 409 · GLOBAL_SETTING_COUNTRY_SCOPED, HTTP 503 · ADMIN_V2_REWARD_BATCH_DISABLED /admin-v2/referral-payouts/:id 503 in 240 ms";
    expect(redactForReport(kept)).toBe(kept);
  });

  it("is idempotent: redacting a report again changes nothing", () => {
    const once = redactForReport(
      "somchai@example.com 0812345678 66f1c2a9e4b07d3a1c5e8f20 ?q=x 1,234.56 THB",
    );
    expect(redactForReport(once)).toBe(once);
  });

  it("turns control characters into spaces so a value cannot forge report lines", () => {
    expect(redactForReport("a\u0000b\u001bc")).toBe("a b c");
  });
});

describe("personalValuesOnPage", () => {
  it("reads every element marked as personal data, whole and word by word", () => {
    document.body.innerHTML = `
      <span ${PERSONAL_DATA_ATTRIBUTE}>Somchai  Jaidee</span>
      <span>Not marked</span>
      <label ${PERSONAL_DATA_ATTRIBUTE}><input value="nok@example.com" /></label>
    `;
    const values = personalValuesOnPage();
    expect(values).toEqual(
      expect.arrayContaining([
        "Somchai Jaidee",
        "Somchai",
        "Jaidee",
        "nok@example.com",
      ]),
    );
    expect(values).not.toContain("Not marked");
    // Longest first, so a whole name goes before its parts.
    expect(values.indexOf("Somchai Jaidee")).toBeLessThan(
      values.indexOf("Somchai"),
    );
  });

  it("reads nothing when no element is marked", () => {
    document.body.innerHTML = "<p>Somchai Jaidee</p>";
    expect(personalValuesOnPage()).toEqual([]);
  });
});
