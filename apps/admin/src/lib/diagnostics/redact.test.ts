// @vitest-environment happy-dom
/**
 * The one redaction function behind "Copy for AI" (#5710 E3): every free-text
 * value in the problem report passes through `redactForReport`, and every
 * route goes through `routeTemplate` first.
 */
import { afterEach, describe, expect, it } from "vitest";

import {
  PERSONAL_DATA_ATTRIBUTE,
  markedTextsOnPage,
  personalValuePattern,
  personalValues,
  personalValuesOnPage,
  redactForReport,
  routeTemplate,
  usablePersonalValues,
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

  it("removes 8-digit phones and a number glued to a word or an underscore", () => {
    for (const [text, expected] of [
      ["SG phone 91234567 failed", "SG phone [number] failed"],
      ["Phone 9123 4567 taken", "Phone [number] taken"],
      ["Call user_0812345678 now", "Call user_[number] now"],
      ["tel0812345678", "tel[number]"],
      ["member 12345678 frozen", "member [number] frozen"],
    ]) {
      expect(redactForReport(text)).toBe(expected);
    }
  });

  // #5862 P-L5: an order number that mixes letters and digits, with fewer
  // than 8 digits in a row, so LONG_NUMBER never sees it.
  it("removes an order number that mixes letters and digits, separators included, and a number split by underscores", () => {
    for (const [text, expected] of [
      ["Order 2411087TABCDE not found", "Order [number] not found"],
      ["claim for GGC1A2B3C4D5 refused", "claim for [number] refused"],
      ["order SHP2411ABCD held", "order [number] held"],
      ["ref ORD-2411087-ABC is held", "ref [number] is held"],
      ["2411087tabcde", "[number]"],
      ["(order 241108ABCDEFGH)", "(order [number])"],
      ["user_2411087TABCDE left", "[number] left"],
      // Underscores split it for LONG_NUMBER; the run still goes.
      ["phone 0812_345_678 taken", "phone [number] taken"],
    ]) {
      expect(redactForReport(text)).toBe(expected);
    }
  });

  it("keeps ordinary words, codes, identifiers and times that hold letters and digits", () => {
    for (const kept of [
      "Something went wrong. Try again in a minute.",
      "MyCashbackUsersTable failed to render",
      "TypeError: Uint8Array is not a constructor",
      "Float64Array and Int32Array and base64Encode",
      "HTTP 409 · ADMIN_V2_REWARD_BATCH_DISABLED",
      "GET /admin-v2/quest-tasks/:id 503 in 1200 ms",
      "at 10:15:30.000Z the save timed out",
      "chunk 4821 failed after 3 retries",
      "SHA256 utf8 h264 ISO8601 at 1280x720 on v14.9.0",
      "Transactional emails: cashback.confirmed Not sent yet",
    ]) {
      expect(redactForReport(kept)).toBe(kept);
    }
  });

  it("removes an amount in baht words or after a money word, and a whole IP address", () => {
    expect(redactForReport("Paid 1500 บาท to member")).toBe(
      "Paid [amount] to member",
    );
    expect(redactForReport("Withdraw 500 for member")).toBe(
      "Withdraw [amount] for member",
    );
    expect(redactForReport("balance: 75 left")).toBe("balance: [amount] left");
    expect(redactForReport("IP 203.0.113.45 blocked")).toBe("IP [ip] blocked");
  });

  it("keeps the error number in a React or Next.js docs link, never its query values", () => {
    expect(
      redactForReport(
        "Minified React error #418; visit https://react.dev/errors/418?args[]=Somchai for the full message",
      ),
    ).toBe(
      "Minified React error #418; visit https://react.dev/errors/418?args[]=… for the full message",
    );
    // Any other host is still a route template.
    expect(
      redactForReport("GET https://api.gogocash.co/admin/errors/418"),
    ).toBe("GET /admin/errors/:id");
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

  it("splits the words from the whole of a long value, so its last words are removed too", () => {
    const address = `${"Long address line ".repeat(8)}Sukhumvit Soi Fifty Five Bangkok`;
    expect(address.length).toBeGreaterThan(120);
    const values = personalValues([address]);
    expect(values).toEqual(
      expect.arrayContaining(["Sukhumvit", "Fifty", "Five", "Bangkok"]),
    );
    expect(
      redactForReport("Delivered to Sukhumvit Soi Fifty Five Bangkok", {
        personal: values,
      }),
    ).toBe(
      "Delivered to [personal] [personal] [personal] [personal] [personal]",
    );
  });

  it("reads every marked row of a long list, so the last row's first name is still removed", () => {
    const rows = Array.from({ length: 300 }, (_, i) => {
      const n = String(i).padStart(3, "0");
      return `<tr><td ${PERSONAL_DATA_ATTRIBUTE}>Longname${n} Familyname${n}</td><td ${PERSONAL_DATA_ATTRIBUTE}>member${n}@example.com</td></tr>`;
    });
    rows.push(
      `<tr><td ${PERSONAL_DATA_ATTRIBUTE}>Nok Srisuk</td><td ${PERSONAL_DATA_ATTRIBUTE}>nok.s@example.com</td></tr>`,
    );
    document.body.innerHTML = `<table><tbody>${rows.join("")}</tbody></table>`;
    const values = personalValuesOnPage();
    expect(
      redactForReport("Could not load Nok Srisuk's wallet (Longname000)", {
        personal: values,
      }),
    ).toBe("Could not load [personal]'s wallet ([personal])");
  });
});

/*
 * #5710 E4: the masked screenshot acts on the same marked values the report
 * removes, so the three pieces it shares with `redactForReport` are exported
 * and pinned here, not copied: which text the page marks, which of it is safe
 * to act on everywhere, and the whole-word pattern that finds it.
 */
describe("markedTextsOnPage", () => {
  it("reads the text of every marked element and the value of every field in one", () => {
    document.body.innerHTML = `
      <p ${PERSONAL_DATA_ATTRIBUTE}>Somchai Jaidee</p>
      <div ${PERSONAL_DATA_ATTRIBUTE}><span>0812345678</span> <input value="typed@example.com" /></div>
      <input ${PERSONAL_DATA_ATTRIBUTE} value="Napat" />
      <p>Not marked</p>`;

    const texts = markedTextsOnPage(document);

    expect(texts).toContain("Somchai Jaidee");
    expect(texts.some((text) => text.includes("0812345678"))).toBe(true);
    expect(texts).toContain("typed@example.com");
    expect(texts).toContain("Napat");
    expect(texts.join("|")).not.toContain("Not marked");
  });

  it("reads nothing when no element is marked, and nothing without a document", () => {
    document.body.innerHTML = "<p>Somchai Jaidee</p>";
    expect(markedTextsOnPage(document)).toEqual([]);
    expect(markedTextsOnPage(null)).toEqual([]);
  });

  it("is what personalValuesOnPage is built from", () => {
    document.body.innerHTML = `<p ${PERSONAL_DATA_ATTRIBUTE}>Somchai Jaidee</p>`;
    expect(personalValuesOnPage(document)).toEqual(
      personalValues(markedTextsOnPage(document)),
    );
  });
});

describe("usablePersonalValues", () => {
  it("drops a short value, a role or route word and anything that is not text; trims, de-duplicates and puts the longest first", () => {
    expect(
      usablePersonalValues([
        " Somchai ",
        "Somchai Jaidee",
        "Somchai",
        "a",
        "",
        "Admin",
        "test",
        "Super Admin",
        null,
        undefined,
        "Napat",
      ]),
    ).toEqual(["Somchai Jaidee", "Somchai", "Napat"]);
  });

  it("is what redactForReport removes: nothing it drops is removed from a report", () => {
    expect(
      redactForReport("Admin test Somchai", {
        personal: ["Admin", "test", "Somchai"],
      }),
    ).toBe("Admin test [personal]");
  });
});

describe("personalValuePattern", () => {
  it("has no pattern for no values", () => {
    expect(personalValuePattern([])).toBeNull();
  });

  it("finds a value as a whole word, in any case, and never inside a longer word", () => {
    const pattern = personalValuePattern(["Anna", "Somchai Jaidee"]);
    expect(pattern).not.toBeNull();
    const found = (text: string) =>
      [...text.matchAll(pattern as RegExp)].map((match) => match[2]);

    expect(found("Saved ANNA and somchai jaidee, then Anna.")).toEqual([
      "ANNA",
      "somchai jaidee",
      "Anna",
    ]);
    expect(found("Annabelle and Joanna")).toEqual([]);
  });

  it("gives the edge and the value as two groups, so a caller can tell where the value starts", () => {
    const pattern = personalValuePattern(["Napat"]) as RegExp;
    const match = [...`Hello Napat!`.matchAll(pattern)][0];

    expect(match[1]).toBe(" ");
    expect(match[2]).toBe("Napat");
    expect(match.index! + match[1].length).toBe(6);
  });

  it("reads a Thai name with combining marks as one word, and stops at its edges", () => {
    const pattern = personalValuePattern(["สมชาย ใจดี"]) as RegExp;
    const found = (text: string) =>
      [...text.matchAll(pattern)].map((match) => match[2]);

    expect(found("คุณ สมชาย ใจดี ครับ")).toEqual(["สมชาย ใจดี"]);
    expect(found("สมชาย ใจดีมาก")).toEqual([]);
  });

  it("reads a space inside a value as any run of whitespace, so a line break or a double space does not hide a name", () => {
    const pattern = personalValuePattern(["Somchai Jaidee"]) as RegExp;
    const found = (text: string) =>
      [...text.matchAll(pattern)].map((match) => match[2]);

    expect(found("Somchai  Jaidee")).toEqual(["Somchai  Jaidee"]);
    expect(found("Somchai\n   Jaidee")).toEqual(["Somchai\n   Jaidee"]);
    expect(found("SomchaiJaidee")).toEqual([]);
  });

  it("escapes what a pattern treats as syntax", () => {
    const pattern = personalValuePattern(["a.b+c@x.co", "(081) 234"]) as RegExp;
    const found = (text: string) =>
      [...text.matchAll(pattern)].map((match) => match[2]);

    expect(found("mail a.b+c@x.co now")).toEqual(["a.b+c@x.co"]);
    expect(found("mail aXb+c@x.co now")).toEqual([]);
    expect(found("call (081) 234.")).toEqual(["(081) 234"]);
  });
});
