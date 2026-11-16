import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { exchangeFirebaseIdToken } from "@mobile/auth/firebaseLogin";
import { FirebaseLoginExchangeError } from "@mobile/auth/firebaseLogin";
import { requestEmailOtp } from "@mobile/auth/emailLink";
import { EmailLinkError } from "@mobile/auth/emailLink";
import { linkVerifiedPhone, PhoneLinkError } from "@mobile/auth/phoneLink";
import { createMyCashbackClaimApi } from "@mobile/account/mycashbackClaimApi";
import {
  reportMaintenancePauseFromResponse,
  subscribeMaintenanceWrites,
  type MaintenanceWritesEvent,
} from "@mobile/maintenance/maintenanceWrites";

// #6406 Part 2 review: sign-in and a few writes call the API with their own
// fetch, not through the API client. Each must still raise the notice signal
// on the maintenance 503, and must otherwise behave exactly as before.

const CODE = "MAINTENANCE_WRITES_PAUSED";
const PAUSED_BODY = { statusCode: 503, code: CODE, message: "paused" };
const API = "https://api.example.com";

let seen: MaintenanceWritesEvent[] = [];
let unsubscribe: () => void;

beforeEach(() => {
  seen = [];
  unsubscribe = subscribeMaintenanceWrites((event) => seen.push(event));
});
afterEach(() => unsubscribe());

/** Lets the background clone read finish. */
async function flush() {
  for (let i = 0; i < 6; i += 1) await Promise.resolve();
  await new Promise((resolve) => setTimeout(resolve, 0));
}

function res(
  body: BodyInit | null,
  status: number,
  headers: Record<string, string> = {},
): Response {
  return new Response(body, { headers, status });
}

describe("reportMaintenancePauseFromResponse", () => {
  it("signals paused for the maintenance 503 and reads Retry-After", async () => {
    reportMaintenancePauseFromResponse(
      res(JSON.stringify(PAUSED_BODY), 503, { "Retry-After": "30" }),
    );
    await flush();
    expect(seen).toEqual([{ kind: "paused", retryAfterSeconds: 30 }]);
  });

  it("uses the default wait when Retry-After is missing", async () => {
    reportMaintenancePauseFromResponse(res(JSON.stringify(PAUSED_BODY), 503));
    await flush();
    expect(seen).toEqual([{ kind: "paused", retryAfterSeconds: 60 }]);
  });

  it.each([
    ["another 503 code", () => res(JSON.stringify({ code: "OTHER" }), 503)],
    [
      "a 200 with the code in the body",
      () => res(JSON.stringify(PAUSED_BODY), 200),
    ],
    [
      "a 500 with the code in the body",
      () => res(JSON.stringify(PAUSED_BODY), 500),
    ],
    ["an HTML body", () => res("<html>503</html>", 503)],
    ["a plain text body", () => res("Service Unavailable", 503)],
    ["an empty body", () => res(null, 503)],
    ["a JSON array", () => res(JSON.stringify([PAUSED_BODY]), 503)],
    ["a body that fails to parse", () => res('{"code":"MAINTENANCE_', 503)],
  ])("does nothing for %s", async (_name, make) => {
    expect(() => reportMaintenancePauseFromResponse(make())).not.toThrow();
    await flush();
    expect(seen).toEqual([]);
  });

  it("does nothing and does not throw when the body was already read", async () => {
    const response = res(JSON.stringify(PAUSED_BODY), 503);
    await response.text();
    expect(() => reportMaintenancePauseFromResponse(response)).not.toThrow();
    await flush();
    expect(seen).toEqual([]);
  });

  it("never throws for values that are not responses", async () => {
    const odd: unknown[] = [
      undefined,
      null,
      {},
      { status: 503 },
      { status: 503, clone: () => undefined },
      {
        status: 503,
        clone: () => {
          throw new Error("no clone");
        },
      },
      {
        status: 503,
        clone: () => ({ text: () => Promise.reject(new Error("x")) }),
      },
    ];
    for (const value of odd) {
      expect(() => reportMaintenancePauseFromResponse(value)).not.toThrow();
    }
    await flush();
    expect(seen).toEqual([]);
  });

  it("leaves the body readable for the caller, before and after the signal", async () => {
    const response = res(JSON.stringify(PAUSED_BODY), 503);
    reportMaintenancePauseFromResponse(response);
    expect(response.bodyUsed).toBe(false);
    await flush();
    expect(seen).toHaveLength(1);
    expect(response.bodyUsed).toBe(false);
    await expect(response.json()).resolves.toEqual(PAUSED_BODY);
  });

  it("never signals for a non-503 without touching the response", () => {
    const clone = vi.fn();
    reportMaintenancePauseFromResponse({ status: 200, clone });
    expect(clone).not.toHaveBeenCalled();
  });

  it("a throwing listener does not break the caller", async () => {
    const off = subscribeMaintenanceWrites(() => {
      throw new Error("listener");
    });
    try {
      expect(() =>
        reportMaintenancePauseFromResponse(
          res(JSON.stringify(PAUSED_BODY), 503),
        ),
      ).not.toThrow();
      await flush();
      expect(seen).toHaveLength(1);
    } finally {
      off();
    }
  });
});

describe("direct API calls raise the signal and keep their own result", () => {
  const paused = () =>
    res(JSON.stringify(PAUSED_BODY), 503, { "Retry-After": "45" });
  const plain503 = () => res(JSON.stringify({ message: "down" }), 503);

  async function errorOf(run: () => Promise<unknown>): Promise<unknown> {
    try {
      await run();
    } catch (error) {
      return error;
    }
    return undefined;
  }

  it("Firebase login: same thrown error as any other 503", async () => {
    const run = (fetchImpl: typeof fetch) => () =>
      exchangeFirebaseIdToken({
        apiUrl: API,
        fetchImpl,
        idToken: "t",
        getConsentId: async () => "c",
      });
    const withCode = await errorOf(run(vi.fn().mockResolvedValue(paused())));
    await flush();
    expect(seen).toEqual([{ kind: "paused", retryAfterSeconds: 45 }]);
    seen = [];
    const without = await errorOf(run(vi.fn().mockResolvedValue(plain503())));
    await flush();
    expect(seen).toEqual([]);
    expect(withCode).toBeInstanceOf(FirebaseLoginExchangeError);
    expect((withCode as FirebaseLoginExchangeError).kind).toBe(
      "service-unavailable",
    );
    expect((withCode as FirebaseLoginExchangeError).status).toBe(503);
    expect((withCode as Error).message).toBe((without as Error).message);
  });

  it("phone link: same thrown error as any other 503", async () => {
    const run = (fetchImpl: typeof fetch) => () =>
      linkVerifiedPhone({
        apiUrl: API,
        backendAccessToken: "jwt",
        fetchImpl,
        firebaseIdToken: "fb",
      });
    const withCode = await errorOf(run(vi.fn().mockResolvedValue(paused())));
    await flush();
    expect(seen).toEqual([{ kind: "paused", retryAfterSeconds: 45 }]);
    seen = [];
    const without = await errorOf(run(vi.fn().mockResolvedValue(plain503())));
    await flush();
    expect(seen).toEqual([]);
    expect(withCode).toBeInstanceOf(PhoneLinkError);
    expect((withCode as PhoneLinkError).code).toBe("AUTH_SERVICE_UNAVAILABLE");
    expect((withCode as PhoneLinkError).code).toBe(
      (without as PhoneLinkError).code,
    );
  });

  it("email link: same thrown error as any other 503", async () => {
    const run = (fetchImpl: typeof fetch) => () =>
      requestEmailOtp({ apiUrl: API, email: "a@b.co", fetchImpl });
    const withCode = await errorOf(run(vi.fn().mockResolvedValue(paused())));
    await flush();
    expect(seen).toEqual([{ kind: "paused", retryAfterSeconds: 45 }]);
    seen = [];
    const without = await errorOf(run(vi.fn().mockResolvedValue(plain503())));
    await flush();
    expect(seen).toEqual([]);
    expect(withCode).toBeInstanceOf(EmailLinkError);
    expect((withCode as EmailLinkError).code).toBe("AUTH_SERVICE_UNAVAILABLE");
    expect((withCode as EmailLinkError).code).toBe(
      (without as EmailLinkError).code,
    );
  });

  it("MyCashBack claim (a non-auth write): same thrown error as any other 503", async () => {
    const run = (fetchImpl: typeof fetch) => () =>
      createMyCashbackClaimApi({
        apiUrl: API,
        accessToken: "jwt",
        fetchImpl,
      }).requestEmailClaim("a@b.co");
    const withCode = await errorOf(run(vi.fn().mockResolvedValue(paused())));
    await flush();
    expect(seen).toEqual([{ kind: "paused", retryAfterSeconds: 45 }]);
    seen = [];
    const without = await errorOf(run(vi.fn().mockResolvedValue(plain503())));
    await flush();
    expect(seen).toEqual([]);
    expect(withCode).toBeInstanceOf(Error);
    expect((withCode as Error).constructor).toBe(
      (without as Error).constructor,
    );
    expect((withCode as { status?: number }).status).toBe(503);
  });
});

describe("every direct write to our API reports the maintenance answer", () => {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const src = path.resolve(here, "..");
  const files = [
    "auth/firebaseLogin.ts",
    "auth/phoneLink.ts",
    "auth/emailLink.ts",
    "auth/lineLogin.ts",
    "auth/telegramMiniApp.ts",
    "auth/telegramLogin.ts",
    "auth/minipaySiwe.ts",
    "auth/nativeSocialBrowserHandoff.ts",
    "auth/socialLinkClient.ts",
    "auth/addSignInProof.ts",
    "screens/CustomerAuthCallbackScreen.tsx",
    "pdpa/api.ts",
    "pdpa/consentAccountLinkRepair.ts",
    "account/mycashbackClaimApi.ts",
    "api/golinkPreview.ts",
    "api/affiliateDeeplink.ts",
  ];

  it.each(files)("%s imports and calls the helper", (file) => {
    const source = fs.readFileSync(path.join(src, file), "utf8");
    expect(source).toContain('from "@mobile/maintenance/maintenanceWrites"');
    expect(source).toContain("reportMaintenancePauseFromResponse(");
  });

  it("the helper is not called for the Telegram login-widget result (a third party)", () => {
    const source = fs.readFileSync(
      path.join(src, "auth/telegramLogin.ts"),
      "utf8",
    );
    const start = source.indexOf("async function readTelegramAuthResult");
    const end = source.indexOf("export", start);
    expect(source.slice(start, end)).not.toContain(
      "reportMaintenancePauseFromResponse",
    );
  });
});
