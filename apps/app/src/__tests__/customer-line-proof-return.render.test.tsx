import { createElement } from "react";
import { render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// #3670 s3c-1, end to end with the real flow: only the session store, fetch,
// LIFF and the router are replaced. This is the proof that the pieces are wired
// together the way the design note says, not just that mocks agree.

const routerState = vi.hoisted(() => ({
  params: { intent: "proof" } as Record<string, string>,
  replace: vi.fn(),
}));

vi.mock("expo-router", async () => {
  const actual = await vi.importActual<
    typeof import("../test-support/expoRouterStub")
  >("../test-support/expoRouterStub");
  return {
    ...actual,
    useLocalSearchParams: () => routerState.params,
    useRouter: () => ({ ...actual.router, replace: routerState.replace }),
  };
});

const sessionStore = vi.hoisted(() => ({ getSession: vi.fn() }));
vi.mock("@mobile/auth/sharedSessionStore", () => ({
  getSharedSessionStore: async () => sessionStore,
}));

import { STEP_UP_ERROR_COPY } from "@mobile/auth/addSignInProof";
import { resetLineProofReturnForTests } from "@mobile/auth/lineProofFlow";
import {
  dropHeldLineProof,
  getHeldLineProof,
  LINE_PROOF_MARKER_KEY,
  peekLineProofMarker,
  setLineProofPhase,
  startLineProofMarker,
} from "@mobile/auth/lineWebProof";
import { CustomerLineProofCallbackScreen } from "@mobile/screens/CustomerLineProofCallbackScreen";

const ORIGIN = "https://app.gogocash.co";
const RETURN_PATH = "/profile/verify-phone";
const KEY = {
  addId: "phone_add",
  ownerScope: "user-a",
  purpose: "phone_add",
} as const;
const PROOF_LIFF = "2008237916-PROOF001";
const LINE_ID_TOKEN = "line.id.token-value";
const LINE_ACCESS_TOKEN = "line-access-token-must-never-be-sent";

function stubLocation(href: string) {
  const replace = vi.fn();
  const replaceState = vi.fn();
  vi.stubGlobal("location", { href, origin: ORIGIN, replace });
  Object.defineProperty(window, "location", {
    configurable: true,
    value: { href, origin: ORIGIN, replace },
  });
  Object.defineProperty(window, "history", {
    configurable: true,
    value: { replaceState, state: null },
  });
  return { replace, replaceState };
}

function stubLiff(options: { isLoggedIn: boolean; idToken?: string | null }) {
  const liff = {
    getAccessToken: vi.fn(() => LINE_ACCESS_TOKEN),
    getIDToken: vi.fn(() => options.idToken ?? null),
    getProfile: vi.fn(async () => ({ userId: "U123" })),
    init: vi.fn(async () => undefined),
    isLoggedIn: vi.fn(() => options.isLoggedIn),
    login: vi.fn(),
    logout: vi.fn(),
  };
  (window as unknown as { liff: typeof liff }).liff = liff;
  return liff;
}

function stubFetch(answer: { body: unknown; ok: boolean; status: number }) {
  const fetchMock = vi.fn(async () => ({
    json: async () => answer.body,
    ok: answer.ok,
    status: answer.status,
  }));
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

function seedLiffStorage() {
  window.localStorage.setItem(
    `LIFF_STORE:${PROOF_LIFF}:IDToken`,
    LINE_ID_TOKEN,
  );
  window.localStorage.setItem(
    `LIFF_STORE:${PROOF_LIFF}:accessToken`,
    LINE_ACCESS_TOKEN,
  );
  window.localStorage.setItem("unrelated", "keep");
}

describe("the proof page with the real flow", () => {
  const originalLocation = window.location;
  const originalHistory = window.history;

  beforeEach(() => {
    vi.stubEnv("EXPO_PUBLIC_ACCOUNT_DATA_SOURCE", "backend");
    vi.stubEnv("EXPO_PUBLIC_API_URL", "https://api-staging.gogocash.co");
    vi.stubEnv("EXPO_PUBLIC_LIFF_PROOF_ID", PROOF_LIFF);
    routerState.params = { intent: "proof" };
    routerState.replace.mockReset();
    window.sessionStorage.clear();
    window.localStorage.clear();
    sessionStore.getSession.mockReset();
    sessionStore.getSession.mockResolvedValue({
      _id: "user-a",
      access_token: "jwt-a",
      provider: "line",
    });
    dropHeldLineProof();
    resetLineProofReturnForTests();
    startLineProofMarker({ ...KEY, returnPath: RETURN_PATH });
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    Object.defineProperty(window, "location", {
      configurable: true,
      value: originalLocation,
    });
    Object.defineProperty(window, "history", {
      configurable: true,
      value: originalHistory,
    });
    resetLineProofReturnForTests();
    delete (window as unknown as { liff?: unknown }).liff;
    window.sessionStorage.clear();
    window.localStorage.clear();
    dropHeldLineProof();
  });

  it("the final load > one POST with the ID token in the body, state cleared, the proof held for that add, soft return", async () => {
    setLineProofPhase("redeeming");
    stubLocation(`${ORIGIN}/auth/line-callback?intent=proof`);
    const liff = stubLiff({ idToken: LINE_ID_TOKEN, isLoggedIn: true });
    seedLiffStorage();
    const fetchMock = stubFetch({
      body: { reauth_proof: "proof-from-server" },
      ok: true,
      status: 201,
    });

    render(createElement(CustomerLineProofCallbackScreen));

    await waitFor(() => {
      expect(routerState.replace).toHaveBeenCalledWith(RETURN_PATH);
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [
      string,
      { body: string; headers: Record<string, string>; method: string },
    ];
    expect(url).toBe("https://api-staging.gogocash.co/auth/reauth/add-sign-in");
    expect(init.method).toBe("POST");
    expect(init.headers.Authorization).toBe("Bearer jwt-a");
    expect(JSON.parse(init.body)).toEqual({
      line_id_token: LINE_ID_TOKEN,
      purpose: "phone_add",
    });
    // LINE's access token and profile are never read, let alone sent.
    expect(liff.getAccessToken).not.toHaveBeenCalled();
    expect(liff.getProfile).not.toHaveBeenCalled();
    expect(JSON.stringify(fetchMock.mock.calls)).not.toContain(
      LINE_ACCESS_TOKEN,
    );
    // Cleared whatever happened: marker, LIFF keys, but not unrelated keys.
    expect(window.sessionStorage.getItem(LINE_PROOF_MARKER_KEY)).toBeNull();
    expect(
      window.localStorage.getItem(`LIFF_STORE:${PROOF_LIFF}:IDToken`),
    ).toBeNull();
    expect(
      window.localStorage.getItem(`LIFF_STORE:${PROOF_LIFF}:accessToken`),
    ).toBeNull();
    expect(window.localStorage.getItem("unrelated")).toBe("keep");
    // Held in memory for that add only.
    expect(getHeldLineProof(KEY)).toBe("proof-from-server");
    expect(
      getHeldLineProof({ ...KEY, addId: "social_link:google" }),
    ).toBeNull();
    expect(getHeldLineProof({ ...KEY, ownerScope: "user-b" })).toBeNull();
  });

  it("the code load > flips the phase, sets the address bar then replaces the location once, posts nothing and clears nothing", async () => {
    const { replace, replaceState } = stubLocation(
      `${ORIGIN}/auth/line-callback?intent=proof&code=abc&state=xyz&liffClientId=2008237916`,
    );
    stubLiff({ idToken: LINE_ID_TOKEN, isLoggedIn: true });
    seedLiffStorage();
    const fetchMock = stubFetch({ body: {}, ok: true, status: 201 });

    render(
      createElement(CustomerLineProofCallbackScreen, {
        arrivedWithReturnParams: true,
      }),
    );

    await waitFor(() => {
      expect(replace).toHaveBeenCalledTimes(1);
    });
    expect(replace).toHaveBeenCalledWith(
      `${ORIGIN}/auth/line-callback?intent=proof`,
    );
    // The final load's referrer is this page: the address bar is clean first.
    expect(replaceState).toHaveBeenCalledTimes(1);
    expect(replaceState).toHaveBeenCalledWith(
      null,
      "",
      "/auth/line-callback?intent=proof",
    );
    expect(replaceState.mock.invocationCallOrder[0]).toBeLessThan(
      replace.mock.invocationCallOrder[0],
    );
    expect(fetchMock).not.toHaveBeenCalled();
    expect(peekLineProofMarker()).toMatchObject({ phase: "redeeming" });
    expect(
      window.localStorage.getItem(`LIFF_STORE:${PROOF_LIFF}:IDToken`),
    ).toBe(LINE_ID_TOKEN);
    expect(routerState.replace).not.toHaveBeenCalled();
    expect(getHeldLineProof(KEY)).toBeNull();
  });

  it("the server says the confirmation expired > one POST only, the shipped words, everything cleared, nothing held", async () => {
    setLineProofPhase("redeeming");
    stubLocation(`${ORIGIN}/auth/line-callback?intent=proof`);
    const liff = stubLiff({ idToken: LINE_ID_TOKEN, isLoggedIn: true });
    seedLiffStorage();
    const fetchMock = stubFetch({
      body: { code: "FRESH_SIGN_IN_REQUIRED" },
      ok: false,
      status: 400,
    });

    render(createElement(CustomerLineProofCallbackScreen));

    await waitFor(() => {
      expect(
        screen.getByText(STEP_UP_ERROR_COPY.FRESH_SIGN_IN_REQUIRED),
      ).toBeTruthy();
    });
    expect(screen.getByText("Start again")).toBeTruthy();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    // No second redirect to LINE, ever, from this page.
    expect(liff.login).not.toHaveBeenCalled();
    expect(window.sessionStorage.getItem(LINE_PROOF_MARKER_KEY)).toBeNull();
    expect(
      window.localStorage.getItem(`LIFF_STORE:${PROOF_LIFF}:IDToken`),
    ).toBeNull();
    expect(getHeldLineProof(KEY)).toBeNull();
    expect(routerState.replace).not.toHaveBeenCalled();
  });

  it("no marker > the sweep runs, nothing else does", async () => {
    window.sessionStorage.clear();
    stubLocation(`${ORIGIN}/auth/line-callback?intent=proof`);
    const liff = stubLiff({ idToken: LINE_ID_TOKEN, isLoggedIn: true });
    seedLiffStorage();
    const fetchMock = stubFetch({ body: {}, ok: true, status: 201 });

    render(createElement(CustomerLineProofCallbackScreen));

    await waitFor(() => {
      expect(
        screen.getByText(STEP_UP_ERROR_COPY.FRESH_SIGN_IN_REQUIRED),
      ).toBeTruthy();
    });
    expect(liff.init).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(
      window.localStorage.getItem(`LIFF_STORE:${PROOF_LIFF}:IDToken`),
    ).toBeNull();
  });
});
