import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";

import { Platform } from "react-native";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  CLIENT_BUILD_HEADER,
  readClientBuildHeader,
} from "@mobile/api/clientBuildHeader";
import { exchangeFirebaseIdToken } from "@mobile/auth/firebaseLogin";
import { exchangeLineAuth } from "@mobile/auth/lineLogin";
import { exchangeMiniPaySiweAuth } from "@mobile/auth/minipaySiwe";
import { exchangeTelegramAuth } from "@mobile/auth/telegramLogin";
import { exchangeTelegramMiniAppAuth } from "@mobile/auth/telegramMiniApp";
import { PDPA_CONSENT_ID_HEADER } from "@mobile/pdpa/consentHeaders";

/*
 * #5364 — the API records each member sign-in with a platform and an app
 * version (#3478 PR 1, behind MEMBER_SIGN_IN_LOG_ENABLED), and reads both from
 * `X-GoGoCash-Client`. The sign-in requests are plain fetches outside
 * MobileApiClient, so before this fix none of them sent the header and every
 * sign-in row had platform and app_version null.
 *
 * These cases run the real readClientBuildHeader(). The node lane aliases
 * react-native to react-native-web (Platform.OS is writable) and stubs
 * expo-application at version 1.0.0, so the header is "<os>/1.0.0". An OS the
 * API does not know makes readClientBuildHeader() return null: the "send
 * nothing" case.
 *
 * The table runs all six requests the API logs a sign-in row for. MiniPay's
 * POST /auth/minipay-siwe was the last one without the header (finding L1).
 */

const API_URL = "https://api-staging.gogocash.co";
const getConsentId = async () => "install-5364";

type SignInCase = {
  name: string;
  path: string;
  run: (fetchImpl: typeof fetch) => Promise<unknown>;
};

const SIGN_IN_CASES: SignInCase[] = [
  {
    name: "Firebase log-in",
    path: "/auth/log-in",
    run: (fetchImpl) =>
      exchangeFirebaseIdToken({
        apiUrl: API_URL,
        fetchImpl,
        getConsentId,
        idToken: "firebase-id-token",
      }),
  },
  {
    name: "Firebase register",
    path: "/auth/register",
    run: (fetchImpl) =>
      exchangeFirebaseIdToken({
        ageAttested: true,
        apiUrl: API_URL,
        fetchImpl,
        getConsentId,
        idToken: "firebase-id-token",
        intent: "register",
      }),
  },
  {
    name: "LINE",
    path: "/auth/line-login",
    run: (fetchImpl) =>
      exchangeLineAuth({
        accessToken: "line-access",
        apiUrl: API_URL,
        fetchImpl,
        getConsentId,
        profile: { userId: "U5364" },
      }),
  },
  {
    name: "Telegram",
    path: "/auth/log-in/telegram",
    run: (fetchImpl) =>
      exchangeTelegramAuth({
        apiUrl: API_URL,
        fetchImpl,
        getConsentId,
        payload: { auth_date: 1, first_name: "Tele", hash: "h", id: 5364 },
      }),
  },
  {
    name: "Telegram Mini App",
    path: "/auth/log-in/telegram-miniapp",
    run: (fetchImpl) =>
      exchangeTelegramMiniAppAuth({
        apiUrl: API_URL,
        fetchImpl,
        getConsentId,
        initData: "auth_date=1&hash=h&user=%7B%22id%22%3A5364%7D",
      }),
  },
  {
    name: "MiniPay SIWE",
    path: "/auth/minipay-siwe",
    run: (fetchImpl) =>
      exchangeMiniPaySiweAuth({
        address: `0x${"a".repeat(40)}`,
        apiUrl: API_URL,
        fetchImpl,
        getConsentId,
        message: "siwe-message",
        signature: `0x${"1".repeat(130)}`,
      }),
  },
];

const originalOS = Platform.OS;

afterEach(() => {
  (Platform as { OS: string }).OS = originalOS;
});

function okFetch() {
  return vi.fn(
    async (_url: RequestInfo | URL, _init?: RequestInit) =>
      ({
        json: async () => ({ token: "backend-jwt", user: { _id: "u5364" } }),
        ok: true,
        status: 200,
      }) as unknown as Response,
  );
}

function sentRequest(fetchMock: ReturnType<typeof okFetch>) {
  expect(fetchMock).toHaveBeenCalledTimes(1);
  const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
  return { headers: (init.headers ?? {}) as Record<string, string>, url };
}

describe("sign-in requests send X-GoGoCash-Client (#5364)", () => {
  describe.each(SIGN_IN_CASES)("$name", ({ path, run }) => {
    it.each(["android", "ios", "web"])(
      "a %s build sends <platform>/<app version>",
      async (os) => {
        (Platform as { OS: string }).OS = os;
        const fetchMock = okFetch();

        await expect(
          run(fetchMock as unknown as typeof fetch),
        ).resolves.toMatchObject({ access_token: "backend-jwt" });

        const { headers, url } = sentRequest(fetchMock);
        expect(url).toBe(`${API_URL}${path}`);
        expect(headers[CLIENT_BUILD_HEADER]).toBe(`${os}/1.0.0`);
        expect(headers[CLIENT_BUILD_HEADER]).toBe(readClientBuildHeader());
        // The build header joins the request's own headers; it replaces none.
        expect(headers["Content-Type"]).toBe("application/json");
        expect(headers[PDPA_CONSENT_ID_HEADER]).toBe("install-5364");
      },
    );

    it("sends no header when readClientBuildHeader() returns null", async () => {
      (Platform as { OS: string }).OS = "windows";
      expect(readClientBuildHeader()).toBeNull();
      const fetchMock = okFetch();

      await expect(
        run(fetchMock as unknown as typeof fetch),
      ).resolves.toMatchObject({ access_token: "backend-jwt" });

      const { headers } = sentRequest(fetchMock);
      expect(headers).not.toHaveProperty(CLIENT_BUILD_HEADER);
      expect(headers[PDPA_CONSENT_ID_HEADER]).toBe("install-5364");
    });

    it("a platform read that throws cannot block the sign-in", async () => {
      // Telemetry only: whatever goes wrong reading the build, the member
      // still signs in, just without the header.
      const descriptor = Object.getOwnPropertyDescriptor(Platform, "OS");
      Object.defineProperty(Platform, "OS", {
        configurable: true,
        get() {
          throw new Error("platform unavailable");
        },
      });
      try {
        const fetchMock = okFetch();

        await expect(
          run(fetchMock as unknown as typeof fetch),
        ).resolves.toMatchObject({ access_token: "backend-jwt" });

        const { headers } = sentRequest(fetchMock);
        expect(headers).not.toHaveProperty(CLIENT_BUILD_HEADER);
      } finally {
        if (descriptor) Object.defineProperty(Platform, "OS", descriptor);
      }
    });
  });
});

/*
 * The table runs the requests it names; this pins the set. A plain fetch to
 * /auth/ that carries the install's PDPA consent id is a sign-in request, so
 * one added without the build header fails here. Each check reads that call's
 * own text (opening paren to the end of its statement), not the whole file.
 */
describe("every sign-in fetch in the source sends the build header (#5364)", () => {
  const SRC = resolve(__dirname, "..");
  const signIns = (readdirSync(SRC, { recursive: true }) as string[])
    .filter((file) => /\.tsx?$/.test(file) && !/__tests__|\.test\./.test(file))
    .flatMap((file) =>
      readFileSync(join(SRC, file), "utf8")
        .split(/\bfetch(?:Impl)?\(/)
        .slice(1)
        .map((call) => ({ call: call.split("});")[0], file }))
        .filter(({ call }) => call.slice(0, 100).includes("/auth/"))
        .filter(({ call }) => call.includes("consentHeaders")),
    );

  it("finds the five fetches behind the table's six requests", () => {
    // Firebase's one fetch serves both log-in and register.
    expect(signIns.map(({ file }) => file)).toHaveLength(5);
  });

  it("spreads readClientBuildHeaders() inside each of them", () => {
    const without = signIns.filter(
      ({ call }) => !call.includes("...readClientBuildHeaders()"),
    );
    expect(without.map(({ file }) => file)).toEqual([]);
  });
});

/*
 * The sign-in transports now import clientBuildHeader, so nothing that module
 * loads at runtime may import a transport back. It used to read the MiniPay
 * check from minipaySiwe, which imports firebaseLogin: a require cycle Metro
 * reports on every boot, and under which a binding can be read before it is
 * set. Walks the real runtime import graph (type-only imports are erased).
 */
describe("clientBuildHeader stays out of a require cycle (#5364)", () => {
  const SRC = resolve(__dirname, "..");
  const SIGN_IN_TRANSPORTS = [
    "auth/firebaseLogin.ts",
    "auth/lineLogin.ts",
    "auth/minipaySiwe.ts",
    "auth/telegramLogin.ts",
    "auth/telegramMiniApp.ts",
  ];

  function resolveImport(from: string, spec: string): string | null {
    let base: string;
    if (spec.startsWith("@mobile/")) base = join(SRC, spec.slice(8));
    else if (spec.startsWith(".")) base = resolve(dirname(from), spec);
    else return null;
    for (const ext of [".ts", ".tsx", "/index.ts", "/index.tsx"]) {
      if (existsSync(base + ext)) return base + ext;
    }
    return null;
  }

  function runtimeImports(file: string): string[] {
    const source = readFileSync(file, "utf8");
    const found: string[] = [];
    const statement =
      /^\s*(?:import|export)\s+(type\s+)?([^;]*?)\s*from\s+["']([^"']+)["']/gms;
    for (const match of source.matchAll(statement)) {
      const [, typeOnly, clause, spec] = match;
      const names = /^\{([^}]*)\}$/.exec(clause.trim())?.[1];
      const allTypes =
        names !== undefined &&
        names
          .split(",")
          .map((name) => name.trim())
          .filter(Boolean)
          .every((name) => name.startsWith("type "));
      if (typeOnly || allTypes) continue;
      const target = resolveImport(file, spec);
      if (target) found.push(target);
    }
    return found;
  }

  it("loads no sign-in transport, directly or through another module", () => {
    const start = join(SRC, "api/clientBuildHeader.ts");
    const seen = new Set<string>([start]);
    const queue = [start];
    while (queue.length > 0) {
      for (const next of runtimeImports(queue.shift() as string)) {
        if (!seen.has(next)) {
          seen.add(next);
          queue.push(next);
        }
      }
    }
    const loaded = [...seen].map((file) => relative(SRC, file));

    // The walk really follows @mobile imports: the MiniPay check is reached.
    expect(loaded).toContain("auth/miniPayRuntime.ts");
    expect(loaded.filter((file) => SIGN_IN_TRANSPORTS.includes(file))).toEqual(
      [],
    );
  });
});
