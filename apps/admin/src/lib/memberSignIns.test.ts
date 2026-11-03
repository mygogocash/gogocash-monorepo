import type { AdminV2MemberSignIn } from "@gogocash/contracts";
import { describe, expect, it } from "vitest";

import { signInLines, signInsQuery, signInsRefusal } from "./memberSignIns";

// Rows as the API sends them (`toSignIn` in the sign-in service, #3478):
// UTC instants, newest first. 17:05Z on 27 Oct is 00:05 on 28 Oct in Bangkok,
// so a page that printed the viewer's own zone would show another day.
const ROWS: AdminV2MemberSignIn[] = [
  {
    at: "2026-10-28T02:15:00.000Z",
    action: "sign_in",
    authMethod: "line",
    ip: "203.0.113.24",
    ipTrusted: true,
    platform: "ios",
    appVersion: "3.12.0",
  },
  {
    at: "2026-10-27T17:05:00.000Z",
    action: "sign_in",
    authMethod: "firebase",
    ip: "198.51.100.7",
    ipTrusted: false,
    platform: "web",
    appVersion: null,
  },
  {
    at: "2026-10-27T16:55:00.000Z",
    action: "sign_in",
    authMethod: "firebase",
    ip: "203.0.113.24",
    ipTrusted: true,
    platform: "android",
    appVersion: "3.11.2",
  },
  {
    at: "2026-10-12T08:00:00.000Z",
    action: "sign_in",
    authMethod: "telegram_miniapp",
    ip: "2001:db8::1",
    ipTrusted: true,
    platform: null,
    appVersion: null,
  },
  {
    at: "2026-09-30T10:00:00.000Z",
    action: "sign_in",
    authMethod: "minipay",
    ip: "203.0.113.99",
    ipTrusted: true,
    platform: "android",
    appVersion: "3.10.0",
  },
  {
    at: "2026-09-02T04:30:00.000Z",
    action: "register",
    authMethod: "telegram",
    ip: "203.0.113.24",
    ipTrusted: true,
    platform: "ios",
    appVersion: "3.9.1",
  },
];

/** The admin client rejects with the response itself (`lib/axios/client.ts`). */
function apiError(status: number, message: string) {
  return {
    status,
    data: {
      statusCode: status,
      message,
      timestamp: "2026-10-28T03:00:00.000Z",
      path: "/admin/members/u1/sign-ins?ip=[redacted]",
    },
  };
}

describe("member sign-ins (#3478)", () => {
  it("rows > Bangkok date and time whatever the browser's zone, the action with its method, the IP and the app", () => {
    expect(
      signInLines(ROWS).map((line) => [
        line.date,
        line.time,
        line.action,
        line.ip,
        line.unverified,
        line.app,
      ]),
    ).toEqual([
      [
        "28/10/2026",
        "09:15",
        "Sign in · LINE",
        "203.0.113.24",
        false,
        "iOS · 3.12.0",
      ],
      [
        "28/10/2026",
        "00:05",
        "Sign in · Firebase",
        "198.51.100.7",
        true,
        "Web",
      ],
      [
        "27/10/2026",
        "23:55",
        "Sign in · Firebase",
        "203.0.113.24",
        false,
        "Android · 3.11.2",
      ],
      [
        "12/10/2026",
        "15:00",
        "Sign in · Telegram mini app",
        "2001:db8::1",
        false,
        "Not reported",
      ],
      [
        "30/09/2026",
        "17:00",
        "Sign in · MiniPay",
        "203.0.113.99",
        false,
        "Android · 3.10.0",
      ],
      [
        "02/09/2026",
        "11:30",
        "Register · Telegram",
        "203.0.113.24",
        false,
        "iOS · 3.9.1",
      ],
    ]);
  });

  it("rows > an IP the API could not read says Unknown and is never marked unverified", () => {
    const [line] = signInLines([{ ...ROWS[1]!, ip: "  " }]);
    expect(line?.ip).toBe("Unknown");
    expect(line?.unverified).toBe(false);
  });

  it("rows > a time that cannot be read, and values the contract does not list, are shown as they are", () => {
    const [line] = signInLines([
      {
        ...ROWS[0]!,
        at: "",
        action: "sign_out" as AdminV2MemberSignIn["action"],
        authMethod: "passkey" as AdminV2MemberSignIn["authMethod"],
        platform: "HarmonyOS",
        appVersion: " ",
      },
    ]);
    expect([line?.date, line?.time, line?.action, line?.app]).toEqual([
      "Unknown",
      "",
      "sign_out · passkey",
      "HarmonyOS",
    ]);
  });

  it("rows > the app's platform in words whatever its case, the LINE mini app included, and a missing IP read as unread", () => {
    expect(
      signInLines([
        { ...ROWS[0]!, platform: "IOS", appVersion: "3.12.0" },
        { ...ROWS[0]!, platform: "miniapp", appVersion: "1.0.3" },
        {
          ...ROWS[1]!,
          ip: null as unknown as string,
          platform: "Web",
          appVersion: null,
        },
      ]).map((line) => [line.app, line.ip, line.unverified]),
    ).toEqual([
      ["iOS · 3.12.0", "203.0.113.24", false],
      ["LINE mini app · 1.0.3", "203.0.113.24", false],
      ["Web", "Unknown", false],
    ]);
  });

  it("query > a blank filter is left out, because the API refuses an empty one; the IP is trimmed", () => {
    expect(
      signInsQuery({ from: null, to: "", ip: "   ", page: 1, limit: 20 }),
    ).toStrictEqual({ page: 1, limit: 20 });
    expect(
      signInsQuery({
        from: "2026-10-01",
        to: "2026-10-28",
        ip: " 203.0.113. ",
        page: 2,
        limit: 50,
      }),
    ).toStrictEqual({
      from: "2026-10-01",
      to: "2026-10-28",
      ip: "203.0.113.",
      page: 2,
      limit: 50,
    });
  });

  it("refusal > the API's own words for a 400, a 403 and a 404; nothing for a failure Try again can fix", () => {
    expect(
      signInsRefusal(
        apiError(403, "This record is outside your assigned markets."),
      ),
    ).toBe("This record is outside your assigned markets.");
    expect(
      signInsRefusal(
        apiError(
          400,
          "Search by an IP address or its start, for example 203.0.113.",
        ),
      ),
    ).toBe("Search by an IP address or its start, for example 203.0.113.");
    expect(signInsRefusal(apiError(404, "User not found"))).toBe(
      "User not found",
    );
    expect(signInsRefusal(apiError(500, "Internal server error"))).toBeNull();
    expect(signInsRefusal(apiError(429, "Too Many Requests"))).toBeNull();
    expect(
      signInsRefusal(
        new Error(
          "Couldn't reach the server. Check your connection and try again.",
        ),
      ),
    ).toBeNull();
  });
});
