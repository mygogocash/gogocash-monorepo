import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { runAuthProviderLifecycle } from "@mobile/auth/authProviderLifecycle";
import { resolveLineLoginOrigin } from "@mobile/auth/canonicalWebOrigin";
import {
  buildLineProofCallbackUrl,
  clearLineAuthState,
  getLiffProofId,
  isLineProofConfigured,
  LINE_AUTH_PROOF_INTENT,
  LineLoginNotConfiguredError,
  LineLoginRedirectStartedError,
  LineLoginSessionMissingError,
  prepareLineProofReturn,
  requestLineLogin,
  resumeLineLogin,
  runLineProofInit,
  startLineProofLogin,
} from "@mobile/auth/lineLogin";
import {
  getHeldLineProof,
  holdLineProof,
  LINE_PROOF_MARKER_KEY,
  peekLineProofMarker,
  startLineProofMarker,
} from "@mobile/auth/lineWebProof";

// #3670 s3c-1: the LIFF side of "confirm it's you with LINE" on the web.
// react-native resolves to react-native-web here, which pins Platform.OS to
// "web"; the native case flips it.
const platformState = { OS: "web" as "web" | "ios" | "android" };

vi.mock("react-native", async () => {
  const actual =
    await vi.importActual<typeof import("react-native")>("react-native");
  return {
    ...actual,
    get Platform() {
      return { ...actual.Platform, OS: platformState.OS };
    },
  };
});

const PAGE = "https://app.gogocash.co/profile/info";
const CALLBACK = "https://app.gogocash.co/auth/line-callback";
const RETURN_HREF_KEY = "gogocash.line.auth.returnHref.v1";

function createMemoryStorage(): Storage {
  const values = new Map<string, string>();
  return {
    clear: () => values.clear(),
    getItem: (key: string) => values.get(key) ?? null,
    key: (index: number) => [...values.keys()][index] ?? null,
    get length() {
      return values.size;
    },
    removeItem: (key: string) => {
      values.delete(key);
    },
    setItem: (key: string, value: string) => {
      values.set(key, value);
    },
  };
}

function createProofLiff(
  options: {
    idToken?: string | null;
    isLoggedIn?: boolean;
    withoutGetIdToken?: boolean;
  } = {},
) {
  return {
    getAccessToken: vi.fn(() => "line-access-token-must-not-be-read"),
    ...(options.withoutGetIdToken
      ? {}
      : { getIDToken: vi.fn(() => options.idToken ?? null) }),
    getProfile: vi.fn(async () => ({ userId: "U123" })),
    init: vi.fn(async () => undefined),
    isLoggedIn: vi.fn(() => options.isLoggedIn ?? false),
    login: vi.fn(),
    logout: vi.fn(),
  };
}

let session: Storage;
let local: Storage;

function stubWindow(
  liff: ReturnType<typeof createProofLiff>,
  href = `${CALLBACK}?intent=proof`,
) {
  const location = { href, origin: new URL(href).origin };
  // history.replaceState rewrites the address bar, as the browser does.
  const replaceState = vi.fn((_state: unknown, _title: string, url: string) => {
    location.href = url;
  });
  vi.stubGlobal("window", {
    history: { replaceState },
    liff,
    localStorage: local,
    location,
    sessionStorage: session,
  });
  return { location, replaceState };
}

beforeEach(() => {
  session = createMemoryStorage();
  local = createMemoryStorage();
  platformState.OS = "web";
  vi.stubEnv("EXPO_PUBLIC_LIFF_ID", "2008237916-SIGNIN01");
  vi.stubEnv("EXPO_PUBLIC_LIFF_PROOF_ID", "2008237916-PROOF001");
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("the proof LIFF id", () => {
  it("getLiffProofId > reads EXPO_PUBLIC_LIFF_PROOF_ID, trimmed", () => {
    vi.stubEnv("EXPO_PUBLIC_LIFF_PROOF_ID", "  2008237916-PROOF001 ");

    expect(getLiffProofId()).toBe("2008237916-PROOF001");
    expect(isLineProofConfigured()).toBe(true);
  });

  it.each([undefined, "", "   "])(
    "getLiffProofId > %j is not configured, and never falls back to the sign-in LIFF id",
    (value) => {
      if (value === undefined) {
        vi.stubEnv("EXPO_PUBLIC_LIFF_PROOF_ID", undefined as unknown as string);
      } else {
        vi.stubEnv("EXPO_PUBLIC_LIFF_PROOF_ID", value);
      }

      expect(getLiffProofId()).toBe("");
      expect(isLineProofConfigured()).toBe(false);
    },
  );

  it("LINE_AUTH_PROOF_INTENT > is the word the callback route branches on", () => {
    expect(LINE_AUTH_PROOF_INTENT).toBe("proof");
  });
});

describe("buildLineProofCallbackUrl", () => {
  it("builds the registered origin + /auth/line-callback + intent=proof and nothing else", () => {
    expect(
      buildLineProofCallbackUrl(
        `${PAGE}?callbackUrl=%2Fwallet&code=abc&state=xyz&liffRedirectUri=x`,
      ),
    ).toBe(`${CALLBACK}?intent=proof`);
  });

  it("follows the same canonical-origin rule as the sign-in and link redirects", () => {
    vi.stubEnv("EXPO_PUBLIC_FRONTEND_URL", "https://app-staging.gogocash.co");
    const alias = "https://app-staging.up.railway.app/profile/info";

    expect(buildLineProofCallbackUrl(alias)).toBe(
      new URL(
        "/auth/line-callback?intent=proof",
        resolveLineLoginOrigin(alias),
      ).toString(),
    );
  });
});

describe("startLineProofLogin", () => {
  it("given a clear proof LIFF app > then it inits with the proof id only and sends the member to LINE", async () => {
    const liff = createProofLiff({ isLoggedIn: false });
    stubWindow(liff, PAGE);

    await expect(startLineProofLogin()).rejects.toBeInstanceOf(
      LineLoginRedirectStartedError,
    );

    expect(liff.init).toHaveBeenCalledTimes(1);
    // withLoginOnExternalBrowser stays off, as for sign-in: LIFF must never log in on its own.
    expect(liff.init).toHaveBeenCalledWith({ liffId: "2008237916-PROOF001" });
    expect(liff.login).toHaveBeenCalledTimes(1);
    expect(liff.login).toHaveBeenCalledWith({
      redirectUri: `${CALLBACK}?intent=proof`,
    });
    expect(liff.init.mock.invocationCallOrder[0]).toBeLessThan(
      liff.login.mock.invocationCallOrder[0],
    );
  });

  it("never uses the sign-in LIFF id", async () => {
    const liff = createProofLiff({ isLoggedIn: false });
    stubWindow(liff, PAGE);

    await startLineProofLogin().catch(() => undefined);

    expect(liff.init).not.toHaveBeenCalledWith({
      liffId: "2008237916-SIGNIN01",
    });
  });

  it("given the proof id is not set > then it refuses before it touches LIFF", async () => {
    vi.stubEnv("EXPO_PUBLIC_LIFF_PROOF_ID", "");
    const liff = createProofLiff();
    stubWindow(liff, PAGE);

    await expect(startLineProofLogin()).rejects.toBeInstanceOf(
      LineLoginNotConfiguredError,
    );

    expect(liff.init).not.toHaveBeenCalled();
    expect(liff.login).not.toHaveBeenCalled();
  });

  it("given a warm proof session after init > then it never reuses it: no login, an error", async () => {
    const liff = createProofLiff({ isLoggedIn: true });
    stubWindow(liff, PAGE);

    const failure = await startLineProofLogin().then(
      () => null,
      (error: unknown) => error,
    );

    expect(failure).toBeInstanceOf(Error);
    expect(failure).not.toBeInstanceOf(LineLoginRedirectStartedError);
    expect(liff.login).not.toHaveBeenCalled();
  });

  it("given the phone apps > then it refuses, because the web flow is web only", async () => {
    platformState.OS = "android";
    const liff = createProofLiff();
    stubWindow(liff, PAGE);

    await expect(startLineProofLogin()).rejects.toBeTruthy();

    expect(liff.init).not.toHaveBeenCalled();
  });

  it("does not wait behind the auth provider queue", async () => {
    const liff = createProofLiff({ isLoggedIn: false });
    stubWindow(liff, PAGE);
    // Park one operation on the shared queue, and always release it: the queue
    // is module state, so a parked operation would hang every later test.
    let release!: () => void;
    const parked = runAuthProviderLifecycle(
      () => new Promise<void>((resolve) => (release = resolve)),
    );

    try {
      await expect(startLineProofLogin()).rejects.toBeInstanceOf(
        LineLoginRedirectStartedError,
      );
    } finally {
      release();
      await parked;
    }
  });
});

describe("prepareLineProofReturn", () => {
  // The caller says whether the document ARRIVED with LIFF return parameters
  // (the route reads it at module evaluation). The answer is that fact, never
  // recomputed from the address bar or from storage.
  it("given a document that arrived with return parameters still in the bar > then it is a code load and the bar is left alone", () => {
    const { replaceState } = stubWindow(
      createProofLiff(),
      `${CALLBACK}?intent=proof&code=abc&state=xyz&liffClientId=2008237916`,
    );

    expect(prepareLineProofReturn(true)).toEqual({ codeLoad: true });
    expect(replaceState).not.toHaveBeenCalled();
  });

  it("given the router already stripped them > then the snapshot is restored first and it is still a code load", () => {
    const returnHref = `${CALLBACK}?intent=proof&code=abc&state=xyz`;
    session.setItem(RETURN_HREF_KEY, returnHref);
    const { replaceState } = stubWindow(
      createProofLiff(),
      `${CALLBACK}?intent=proof`,
    );

    expect(prepareLineProofReturn(true)).toEqual({ codeLoad: true });
    expect(replaceState).toHaveBeenCalledWith(null, "", returnHref);
  });

  it("given a code load whose snapshot was lost (blocked storage) > then it is still a code load and nothing is restored", () => {
    const { replaceState } = stubWindow(
      createProofLiff(),
      `${CALLBACK}?intent=proof`,
    );

    expect(prepareLineProofReturn(true)).toEqual({ codeLoad: true });
    expect(replaceState).not.toHaveBeenCalled();
  });

  it("given a document that arrived without return parameters > then it is a final load", () => {
    stubWindow(createProofLiff(), `${CALLBACK}?intent=proof`);

    expect(prepareLineProofReturn(false)).toEqual({ codeLoad: false });
  });

  it("a final load with a leftover snapshot stays final: the snapshot is not put back in the address bar", () => {
    session.setItem(RETURN_HREF_KEY, `${CALLBACK}?code=stale&state=old`);
    const { replaceState } = stubWindow(
      createProofLiff(),
      `${CALLBACK}?intent=proof`,
    );

    expect(prepareLineProofReturn(false)).toEqual({ codeLoad: false });
    expect(replaceState).not.toHaveBeenCalled();
    expect(session.getItem(RETURN_HREF_KEY)).toBe(
      `${CALLBACK}?code=stale&state=old`,
    );
  });

  it("the arrival fact wins over what the address bar says now", () => {
    stubWindow(
      createProofLiff(),
      `${CALLBACK}?intent=proof&code=abc&liffClientId=1`,
    );

    expect(prepareLineProofReturn(false)).toEqual({ codeLoad: false });
  });

  it.each([
    "code=1",
    "liffClientId=1",
    "liffRedirectUri=x",
    "liff.state=x",
    "error=denied",
    "error_description=x",
  ])(
    "a snapshot with %s is a return the sign-in flow would restore, and a code load restores it too",
    (param) => {
      const returnHref = `${CALLBACK}?intent=proof&${param}`;
      session.setItem(RETURN_HREF_KEY, returnHref);
      const { replaceState } = stubWindow(
        createProofLiff(),
        `${CALLBACK}?intent=proof`,
      );

      expect(prepareLineProofReturn(true)).toEqual({ codeLoad: true });
      expect(replaceState).toHaveBeenCalledWith(null, "", returnHref);
    },
  );

  it("a snapshot left by an earlier sign-in is gone once a proof starts (clearLineAuthState removes it)", async () => {
    session.setItem(RETURN_HREF_KEY, `${CALLBACK}?code=stale&state=old`);
    stubWindow(createProofLiff(), `${CALLBACK}?intent=proof`);

    await clearLineAuthState();

    expect(session.getItem(RETURN_HREF_KEY)).toBeNull();
  });
});

describe("runLineProofInit", () => {
  it("given a code load whose init resolves with a session > then the redeem is done: code-load, and no token is read", async () => {
    const liff = createProofLiff({ idToken: "id-token-1", isLoggedIn: true });
    stubWindow(liff);

    await expect(
      runLineProofInit("2008237916-PROOF001", true),
    ).resolves.toEqual({ kind: "code-load" });

    expect(liff.init).toHaveBeenCalledWith({ liffId: "2008237916-PROOF001" });
    expect(liff.getIDToken).not.toHaveBeenCalled();
    expect(liff.getAccessToken).not.toHaveBeenCalled();
  });

  it("given a code load whose init resolves with no session > then it fails closed", async () => {
    stubWindow(createProofLiff({ isLoggedIn: false }));

    await expect(
      runLineProofInit("2008237916-PROOF001", true),
    ).rejects.toBeInstanceOf(LineLoginSessionMissingError);
  });

  it("given a code load whose init rejects > then it fails closed with that error", async () => {
    const liff = createProofLiff();
    liff.init.mockRejectedValue(new Error("invalid_grant"));
    stubWindow(liff);

    await expect(runLineProofInit("2008237916-PROOF001", true)).rejects.toThrow(
      "invalid_grant",
    );
  });

  it("given a code load whose init never settles (LIFF is navigating) > then it stays pending and starts no login", async () => {
    const liff = createProofLiff();
    liff.init.mockReturnValue(new Promise<undefined>(() => undefined));
    stubWindow(liff);

    const pending = Symbol("pending");
    const outcome = await Promise.race([
      runLineProofInit("2008237916-PROOF001", true),
      new Promise((resolve) => setTimeout(() => resolve(pending), 20)),
    ]);

    expect(outcome).toBe(pending);
    expect(liff.login).not.toHaveBeenCalled();
  });

  it("given a final load with a session > then it returns the ID token and nothing else of LINE's", async () => {
    const liff = createProofLiff({ idToken: "id-token-1", isLoggedIn: true });
    stubWindow(liff);

    const result = await runLineProofInit("2008237916-PROOF001", false);

    expect(result).toEqual({ idToken: "id-token-1", kind: "final" });
    expect(liff.getAccessToken).not.toHaveBeenCalled();
    expect(liff.getProfile).not.toHaveBeenCalled();
    expect(liff.login).not.toHaveBeenCalled();
  });

  it.each([
    ["null", { idToken: null }],
    ["an empty string", { idToken: "" }],
    ["a missing getIDToken", { withoutGetIdToken: true }],
  ])(
    "given %s from LIFF > then the ID token is null (openid is missing on the proof app)",
    async (_name, options) => {
      stubWindow(createProofLiff({ isLoggedIn: true, ...options }));

      await expect(
        runLineProofInit("2008237916-PROOF001", false),
      ).resolves.toEqual({ idToken: null, kind: "final" });
    },
  );

  it("given a final load with no session > then it fails closed and never starts a login", async () => {
    const liff = createProofLiff({ isLoggedIn: false });
    stubWindow(liff);

    await expect(
      runLineProofInit("2008237916-PROOF001", false),
    ).rejects.toBeInstanceOf(LineLoginSessionMissingError);
    expect(liff.login).not.toHaveBeenCalled();
  });

  it("spends the return snapshot before LIFF can redeem the code", async () => {
    session.setItem(RETURN_HREF_KEY, `${CALLBACK}?intent=proof&code=abc`);
    let storedAtInit: string | null = "not-called";
    const liff = createProofLiff({ isLoggedIn: true });
    liff.init.mockImplementation(async () => {
      storedAtInit = session.getItem(RETURN_HREF_KEY);
    });
    stubWindow(liff, `${CALLBACK}?intent=proof&code=abc`);

    await runLineProofInit("2008237916-PROOF001", true);

    expect(storedAtInit).toBeNull();
  });

  it("refuses without a proof LIFF id", async () => {
    stubWindow(createProofLiff());

    await expect(runLineProofInit("", true)).rejects.toBeInstanceOf(
      LineLoginNotConfiguredError,
    );
  });

  it("a code load whose init never settles does not block clearing state, so Start again always works", async () => {
    const liff = createProofLiff();
    liff.init.mockReturnValue(new Promise<undefined>(() => undefined));
    stubWindow(liff);
    void runLineProofInit("2008237916-PROOF001", true);

    await clearLineAuthState();

    // reached: the clear did not queue behind the stuck init.
    expect(true).toBe(true);
  });
});

describe("clearLineAuthState and the proof", () => {
  it("removes the marker and drops a held proof, together with the LIFF keys", async () => {
    stubWindow(createProofLiff());
    startLineProofMarker({
      addId: "phone_add",
      ownerScope: "user-a",
      purpose: "phone_add",
      returnPath: "/profile/info",
    });
    holdLineProof(
      { addId: "phone_add", ownerScope: "user-a", purpose: "phone_add" },
      "proof-1",
    );
    local.setItem("LIFF_STORE:2008237916-PROOF001:IDToken", "jwt");
    local.setItem("LIFF_STORE:2008237916-PROOF001:accessToken", "tok");
    local.setItem("unrelated", "keep");

    await clearLineAuthState();

    expect(session.getItem(LINE_PROOF_MARKER_KEY)).toBeNull();
    expect(peekLineProofMarker()).toBeNull();
    expect(
      getHeldLineProof({
        addId: "phone_add",
        ownerScope: "user-a",
        purpose: "phone_add",
      }),
    ).toBeNull();
    expect(local.getItem("LIFF_STORE:2008237916-PROOF001:IDToken")).toBeNull();
    expect(
      local.getItem("LIFF_STORE:2008237916-PROOF001:accessToken"),
    ).toBeNull();
    expect(local.getItem("unrelated")).toBe("keep");
  });
});

describe("sign-in and link never touch the ID token", () => {
  it("requestLineLogin > uses the sign-in LIFF id and never reads an ID token", async () => {
    const liff = createProofLiff({
      idToken: "must-not-be-read",
      isLoggedIn: true,
    });
    stubWindow(liff, PAGE);

    await requestLineLogin();

    expect(liff.init).toHaveBeenCalledWith({ liffId: "2008237916-SIGNIN01" });
    expect(liff.getIDToken).not.toHaveBeenCalled();
  });

  it("resumeLineLogin > uses the sign-in LIFF id and never reads an ID token", async () => {
    const liff = createProofLiff({
      idToken: "must-not-be-read",
      isLoggedIn: true,
    });
    stubWindow(liff, `${CALLBACK}?callbackUrl=%2Fwallet`);

    await resumeLineLogin();

    expect(liff.init).toHaveBeenCalledWith({ liffId: "2008237916-SIGNIN01" });
    expect(liff.getIDToken).not.toHaveBeenCalled();
  });
});

describe("the liff.init( call sites", () => {
  // The fallback in the design note adds `openid` to the sign-in LIFF app and
  // clears LIFF state after every init site, so every site must be known. A new
  // one fails here until it is listed with a reason.
  const sourceRoot = join(__dirname, "..");
  const expected: Record<string, number> = {
    "account/socialLinkInAppBrowser.ts": 1,
    "auth/lineLogin.ts": 4,
    "auth/lineMiniApp.ts": 1,
  };

  function walk(dir: string): string[] {
    return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        return entry.name === "__tests__" || entry.name === "node_modules"
          ? []
          : walk(full);
      }
      return /\.(ts|tsx)$/.test(entry.name) && !/\.test\./.test(entry.name)
        ? [full]
        : [];
    });
  }

  // A doc comment that talks about `liff.init()` is not a site.
  function stripComments(text: string): string {
    return text
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/(^|[^:])\/\/.*$/gm, "$1");
  }

  it("lists every call to liff.init( in the app source, awaited or not, and any other receiver given a liffId", () => {
    const found: Record<string, number> = {};
    for (const file of walk(sourceRoot)) {
      // `void liff.init({`, `liff.init({...}).then(` and `window.liff.init(` are
      // sites too, and so is an alias such as `sdk.init({ liffId })`.
      const count = (
        stripComments(readFileSync(file, "utf8")).match(
          /\bliff\.init\(|\.init\(\s*\{\s*liffId/g,
        ) ?? []
      ).length;
      if (count > 0) found[relative(sourceRoot, file)] = count;
    }

    expect(found).toEqual(expected);
  });
});
