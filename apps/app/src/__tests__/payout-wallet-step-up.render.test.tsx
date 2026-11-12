import { inspect } from "node:util";
import { router } from "expo-router";
import { createElement } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

/*
 * #4661 slice 2: the manual MiniPay withdrawal answers the payout wallet
 * codes of #4901. The page's "Confirm it's you" requester is replaced by a
 * spy (the sheet has its own tests), the backend by a mocked POST and Play
 * Integrity by a stub, as in play-integrity-withdraw.render.test.tsx.
 */
// Every method of the real API client (apps/app/src/api/client.ts), so a
// request made with any of them is recorded, never a TypeError.
const backend = vi.hoisted(() => ({
  delete: vi.fn(),
  get: vi.fn(),
  patch: vi.fn(),
  post: vi.fn(),
  postFormData: vi.fn(),
  postFormDataWithProgress: vi.fn(),
  put: vi.fn(),
}));
const integrity = vi.hoisted(() => ({
  getPlayIntegrityHeaders: vi.fn(),
  maybeShowPlayIntegrityRemediation: vi.fn(),
}));
const stepUp = vi.hoisted(() => ({ requestProof: vi.fn() }));
const auth = vi.hoisted(() => ({
  getSession: vi.fn(),
  session: {
    _id: "customer-1",
    access_token: "private-backend-jwt",
    // VN is stablecoin-only, so the manual (crypto) rail is the one offered.
    market: "VN",
  },
}));
const observability = vi.hoisted(() => ({ captureHandledException: vi.fn() }));
const analytics = vi.hoisted(() => ({
  trackWithdrawBlocked: vi.fn(),
  trackWithdrawFailed: vi.fn(),
  trackWithdrawFormError: vi.fn(),
  trackWithdrawMethodSelected: vi.fn(),
  trackWithdrawStarted: vi.fn(),
}));

vi.mock("expo-localization", () => ({
  getLocales: () => [{ languageTag: "en-US", languageCode: "en" }],
}));

vi.mock("expo-router", async () => {
  const actual = await vi.importActual<Record<string, unknown>>("expo-router");
  return { ...actual, useLocalSearchParams: () => ({}) };
});

vi.mock("@mobile/config/env", () => ({
  getMobileEnv: () => ({
    accountDataSource: "backend",
    apiUrl: "https://api.example.com",
  }),
}));

vi.mock("@mobile/api/sharedClient", () => ({
  getSharedMobileApiClient: async () => backend,
}));

vi.mock("@mobile/auth/sharedSessionStore", () => ({
  getSharedSessionStore: async () => ({ getSession: auth.getSession }),
}));

vi.mock("@mobile/auth/useMobileSessionSnapshot", () => ({
  useMobileSessionSnapshot: () => auth.session,
}));

vi.mock("@mobile/observability/client", () => ({
  captureHandledException: observability.captureHandledException,
}));

vi.mock("@mobile/analytics/events", () => analytics);

vi.mock("@mobile/account/customerAccountResource", () => ({
  useCustomerAccountResource: () => ({
    data: {
      fee: { fee_withdraw_thb: 20, minimum_withdraw_thb: 300 },
      netAmount: 3_000,
      netAmountTHB: 3_000,
      totalPayoutTHB: 0,
      totalPayoutUSD: 0,
    },
    status: "ready",
  }),
}));

vi.mock("@mobile/withdraw/usePayoutMethods", () => ({
  usePayoutMethods: () => ({
    findMethodById: vi.fn(),
    methods: [
      {
        accountName: "Ada Lovelace",
        accountNo: "1234567890",
        bankName: "Bangkok Bank",
        id: "bank-1",
        isDefault: true,
        type: "bank" as const,
      },
    ],
    saveMethod: vi.fn(),
    status: "ready",
  }),
}));

vi.mock("@mobile/account/invalidateCustomerWalletQueries", () => ({
  invalidateCustomerWalletQueries: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("@mobile/withdraw/playIntegrity", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@mobile/withdraw/playIntegrity")>()),
  getPlayIntegrityHeaders: integrity.getPlayIntegrityHeaders,
  maybeShowPlayIntegrityRemediation:
    integrity.maybeShowPlayIntegrityRemediation,
}));

vi.mock("@mobile/screens/guide/profileInfo/useAddSignInStepUp", () => ({
  useAddSignInStepUp: () => ({
    requestProof: stepUp.requestProof,
    requestTelegramAgain: vi.fn(),
    sheet: null,
  }),
}));

import { ApiError } from "@mobile/api/client";
import { CustomerMoneyActionScreen } from "@mobile/screens/CustomerMoneyActionScreen";

const OTHER_WALLET = `0x${"b".repeat(40)}`;
// Obviously fake values; real tokens and proofs never belong in fixtures.
const FAKE_PROOF = "fake-payout-wallet-proof-1";
const INTEGRITY_RESULT = {
  handle: "fake-handle-1",
  headers: {
    "X-Play-Integrity-Nonce": "FAKEnonceFAKEnonceFAKEnonceFAKEnonceFAKEnon",
    "X-Play-Integrity-Token": "fake.integrity.token",
  },
};
const ACCEPTED = {
  data: { _id: "withdraw-manual-1", status: "pending" },
  success: true,
};
const NOT_SIGN_IN_WORDS =
  "You can only withdraw to the MiniPay wallet you sign in with.";
const CONFIRM_FIRST_WORDS =
  "For your security, confirm it's you first, then try again.";
const COOLDOWN_WORDS =
  "For your safety, we wait 72 hours before paying a withdrawal to a different wallet.";

const proofRequired = () =>
  new ApiError(
    "To withdraw to a different wallet, first confirm it is you, then try again.",
    400,
    "PAYOUT_WALLET_PROOF_REQUIRED",
  );
const notSignInWallet = () =>
  new ApiError(
    "This withdrawal can only be paid to the MiniPay wallet you sign in with.",
    403,
    "PAYOUT_WALLET_NOT_SIGN_IN_WALLET",
  );

/** The words inside a banner line ("• {words}") or the success line. */
function containing(words: string): RegExp {
  return new RegExp(words.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
}

function renderScreen() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    createElement(
      QueryClientProvider,
      { client: queryClient },
      createElement(CustomerMoneyActionScreen, { mode: "withdraw" }),
    ),
  );
}

async function submitManualWithdrawal() {
  fireEvent.change(screen.getByPlaceholderText("0.00"), {
    target: { value: "25" },
  });
  fireEvent.change(screen.getByPlaceholderText("0x… MiniPay wallet address"), {
    target: { value: OTHER_WALLET },
  });
  // #2219: let the just-enabled Withdraw button settle before the click.
  await act(async () => {});
  fireEvent.click(screen.getByRole("button", { name: "Withdraw" }));
}

function manualCalls() {
  return backend.post.mock.calls.filter(
    ([path]) => path === "/withdraw/request-manual",
  );
}

/** Answers each manual POST in turn; the last answer repeats. */
function answerManual(...answers: Array<() => Promise<unknown>>) {
  let call = 0;
  backend.post.mockImplementation((path: string) => {
    if (path !== "/withdraw/request-manual") {
      return Promise.reject(new Error(`Unexpected POST ${path}`));
    }
    const answer = answers[Math.min(call, answers.length - 1)];
    call += 1;
    return answer();
  });
}

describe("manual MiniPay withdrawal > the payout wallet rule (#4661)", () => {
  beforeEach(() => {
    for (const spy of Object.values(backend)) spy.mockReset();
    auth.getSession.mockReset();
    auth.getSession.mockResolvedValue(auth.session);
    observability.captureHandledException.mockReset();
    integrity.getPlayIntegrityHeaders.mockReset();
    integrity.getPlayIntegrityHeaders.mockResolvedValue(INTEGRITY_RESULT);
    integrity.maybeShowPlayIntegrityRemediation.mockReset();
    integrity.maybeShowPlayIntegrityRemediation.mockResolvedValue(false);
    stepUp.requestProof.mockReset();
    for (const spy of Object.values(analytics)) spy.mockReset();
    globalThis.localStorage.clear();
  });

  it("PIN (#4661): the server accepts the request > one request with no proof, no sheet, no cool-down words", async () => {
    answerManual(() => Promise.resolve(ACCEPTED));

    renderScreen();
    await submitManualWithdrawal();

    expect(
      await screen.findByText(/to MiniPay submitted successfully!/),
    ).toBeTruthy();
    expect(manualCalls()).toHaveLength(1);
    expect(manualCalls()[0][1]).not.toHaveProperty("reauth_proof");
    expect(stepUp.requestProof).not.toHaveBeenCalled();
    expect(screen.queryByText(containing(COOLDOWN_WORDS))).toBeNull();
  });

  it("#4661: PAYOUT_WALLET_PROOF_REQUIRED > opens the sheet with purpose payout_wallet, sends the same request once more with the proof, and says the payout waits 72 hours", async () => {
    answerManual(
      () => Promise.reject(proofRequired()),
      () => Promise.resolve(ACCEPTED),
    );
    stepUp.requestProof.mockResolvedValue(FAKE_PROOF);

    renderScreen();
    await submitManualWithdrawal();

    expect(await screen.findByText(containing(COOLDOWN_WORDS))).toBeTruthy();
    expect(screen.getByText(/to MiniPay submitted successfully!/)).toBeTruthy();
    expect(stepUp.requestProof).toHaveBeenCalledTimes(1);
    expect(stepUp.requestProof).toHaveBeenCalledWith({
      again: false,
      purpose: "payout_wallet",
      support: false,
    });
    expect(manualCalls()).toHaveLength(2);
    const [[, firstBody, firstHeaders], [, retryBody, retryHeaders]] =
      manualCalls();
    expect(firstBody).toEqual({
      address: OTHER_WALLET,
      amount: 25,
      currency: expect.any(String),
    });
    expect(retryBody).toEqual({
      ...(firstBody as object),
      reauth_proof: FAKE_PROOF,
    });
    const key = (firstHeaders as Record<string, string>)["Idempotency-Key"];
    expect(key).toEqual(expect.any(String));
    expect(retryHeaders).toEqual({
      "Idempotency-Key": key,
      ...INTEGRITY_RESULT.headers,
    });
    // A nonce is single use: each attempt gets its own challenge, for the same command key.
    expect(integrity.getPlayIntegrityHeaders).toHaveBeenCalledTimes(2);
    expect(integrity.getPlayIntegrityHeaders).toHaveBeenNthCalledWith(2, {
      action: "withdraw.manual",
      idempotencyKey: key,
      post: expect.any(Function),
    });
  });

  it("#4661: a refused proof > shows the confirm-first words and sends nothing more (one retry only)", async () => {
    answerManual(() => Promise.reject(proofRequired()));
    stepUp.requestProof.mockResolvedValue(FAKE_PROOF);

    renderScreen();
    await submitManualWithdrawal();

    expect(
      await screen.findByText(containing(CONFIRM_FIRST_WORDS)),
    ).toBeTruthy();
    expect(manualCalls()).toHaveLength(2);
    expect(stepUp.requestProof).toHaveBeenCalledTimes(1);
    expect(screen.queryByText(/Could not complete withdrawal/)).toBeNull();
  });

  it("#4661: the sheet closed > sends nothing more and shows the confirm-first words", async () => {
    answerManual(() => Promise.reject(proofRequired()));
    stepUp.requestProof.mockResolvedValue(null);

    renderScreen();
    await submitManualWithdrawal();

    expect(
      await screen.findByText(containing(CONFIRM_FIRST_WORDS)),
    ).toBeTruthy();
    expect(stepUp.requestProof).toHaveBeenCalledTimes(1);
    expect(manualCalls()).toHaveLength(1);
  });

  it("#4661: PAYOUT_WALLET_NOT_SIGN_IN_WALLET (step-up off) > shows the sign-in wallet words and opens no sheet", async () => {
    const refusal = notSignInWallet();
    answerManual(() => Promise.reject(refusal));

    renderScreen();
    await submitManualWithdrawal();

    expect(await screen.findByText(containing(NOT_SIGN_IN_WORDS))).toBeTruthy();
    expect(stepUp.requestProof).not.toHaveBeenCalled();
    expect(manualCalls()).toHaveLength(1);
    expect(screen.queryByText(/Could not complete withdrawal/)).toBeNull();
    // An expected 4xx stays out of error tracking, as today.
    expect(observability.captureHandledException).not.toHaveBeenCalledWith(
      refusal,
      expect.anything(),
    );
  });
});

/*
 * #5155: three mutants of #5151 that no test caught. The merged code is right
 * on each point; these pin it. The fourth (the sheet is drawn on the form) needs
 * the real hook, so it lives in payout-wallet-step-up-sheet.render.test.tsx.
 */
describe("manual MiniPay withdrawal > the retry after Confirm it's you (#5155)", () => {
  beforeEach(() => {
    for (const spy of Object.values(backend)) spy.mockReset();
    auth.getSession.mockReset();
    auth.getSession.mockResolvedValue(auth.session);
    observability.captureHandledException.mockReset();
    integrity.getPlayIntegrityHeaders.mockReset();
    integrity.getPlayIntegrityHeaders.mockResolvedValue(INTEGRITY_RESULT);
    integrity.maybeShowPlayIntegrityRemediation.mockReset();
    integrity.maybeShowPlayIntegrityRemediation.mockResolvedValue(false);
    stepUp.requestProof.mockReset();
    for (const spy of Object.values(analytics)) spy.mockReset();
    globalThis.localStorage.clear();
    globalThis.sessionStorage.clear();
  });

  it("#5155: each attempt asks Play Integrity for its own nonce > the retry carries the second one, never the first attempt's spent one", async () => {
    // A Play Integrity nonce is single use: in enforce mode a retry that
    // carries the first attempt's headers is refused every time.
    const attempt = (n: 1 | 2) => ({
      handle: `fake-handle-${n}`,
      headers: {
        "X-Play-Integrity-Nonce": `FAKEnonce${n}FAKEnonce${n}FAKEnonce${n}FAKEnonce${n}FAKE`,
        "X-Play-Integrity-Token": `fake.integrity.token.${n}`,
      },
    });
    integrity.getPlayIntegrityHeaders
      .mockReset()
      .mockResolvedValueOnce(attempt(1))
      .mockResolvedValueOnce(attempt(2));
    answerManual(
      () => Promise.reject(proofRequired()),
      () => Promise.resolve(ACCEPTED),
    );
    stepUp.requestProof.mockResolvedValue(FAKE_PROOF);

    renderScreen();
    await submitManualWithdrawal();

    expect(await screen.findByText(containing(COOLDOWN_WORDS))).toBeTruthy();
    expect(manualCalls()).toHaveLength(2);
    const [[, , firstHeaders], [, , retryHeaders]] = manualCalls();
    const key = (firstHeaders as Record<string, string>)["Idempotency-Key"];
    // A key that exists, so the equalities below are not undefined against
    // undefined.
    expect(key).toEqual(expect.any(String));
    expect(key).not.toBe("");
    expect(firstHeaders).toEqual({
      "Idempotency-Key": key,
      ...attempt(1).headers,
    });
    // The retry keeps the command's key and carries ITS OWN nonce and token.
    expect(retryHeaders).toEqual({
      "Idempotency-Key": key,
      ...attempt(2).headers,
    });
    expect(
      (retryHeaders as Record<string, string>)["X-Play-Integrity-Nonce"],
    ).not.toBe(attempt(1).headers["X-Play-Integrity-Nonce"]);
  });

  it("#5155: the account changed while the sheet was open > the retry is not sent, and the proof goes nowhere", async () => {
    const otherAccount = {
      _id: "customer-2",
      access_token: "other-backend-jwt",
      market: "VN",
    };
    answerManual(
      () => Promise.reject(proofRequired()),
      () => Promise.resolve(ACCEPTED),
    );
    // The member confirms it is them in the sheet, and meanwhile another
    // account is the signed-in one: every later session read answers with it.
    stepUp.requestProof.mockImplementation(async () => {
      auth.getSession.mockResolvedValue(otherAccount);
      return FAKE_PROOF;
    });

    renderScreen();
    await submitManualWithdrawal();

    expect(
      await screen.findByText(/Could not complete withdrawal/),
    ).toBeTruthy();
    expect(stepUp.requestProof).toHaveBeenCalledTimes(1);
    // Only the first attempt reached the server, and the proof was never sent.
    expect(manualCalls()).toHaveLength(1);
    expect(manualCalls()[0][1]).not.toHaveProperty("reauth_proof");
    expect(
      backend.post.mock.calls.some(
        ([, body]) =>
          typeof body === "object" && body !== null && "reauth_proof" in body,
      ),
    ).toBe(false);
    // Nothing says it succeeded.
    expect(screen.queryByText(/to MiniPay submitted successfully!/)).toBeNull();
  });

  it.each([
    [
      "the retry is accepted",
      () => Promise.resolve(ACCEPTED),
      () => screen.findByText(containing(COOLDOWN_WORDS)),
      false,
    ],
    [
      // The failure path hands the error to the error report: a proof that
      // leaked only into a failing retry would show up there.
      "the retry fails with a 500",
      () =>
        Promise.reject(
          new ApiError("The server could not process the request.", 500),
        ),
      () => screen.findByText(/Could not complete withdrawal/),
      true,
    ],
  ])(
    "#5155: the proof rides on the retry request and on nothing else, when %s > no analytics, no error report, no console, no storage",
    async (_outcome, retryAnswer, settled, reported) => {
      // Every function the console has, not a list of the usual ones: a
      // `console.dir(proof)` writes straight to the stream.
      const consoleMethods = (
        Object.keys(console) as Array<keyof Console>
      ).filter(
        (key) => /^[a-z]/.test(key) && typeof console[key] === "function",
      );
      expect(consoleMethods).toEqual(
        expect.arrayContaining([
          "debug",
          "dir",
          "error",
          "info",
          "log",
          "warn",
        ]),
      );
      // The router stub's methods call through (they do nothing); a proof put
      // in a URL would arrive here, `router.setParams({ proof })` for one. A
      // stub without functions would watch nothing, so the list is pinned too.
      const routerMethods = (
        Object.keys(router) as Array<keyof typeof router>
      ).filter((key) => typeof router[key] === "function");
      expect(routerMethods).toEqual(
        expect.arrayContaining(["back", "push", "replace", "setParams"]),
      );
      const consoleSpies = consoleMethods.map((method) =>
        vi.spyOn(console, method as "log").mockImplementation(() => {}),
      );
      const routerSpies = routerMethods.map((method) =>
        vi.spyOn(router, method as "push"),
      );
      try {
        answerManual(() => Promise.reject(proofRequired()), retryAnswer);
        stepUp.requestProof.mockResolvedValue(FAKE_PROOF);

        renderScreen();
        await submitManualWithdrawal();

        expect(await settled()).toBeTruthy();
        // The failing retry's error really reached the error report, so the
        // check on that sink below reads something.
        if (reported) {
          expect(observability.captureHandledException).toHaveBeenCalled();
        }
        // The probe is not blind: the proof IS in the one place it belongs.
        expect(manualCalls()[1][1]).toHaveProperty("reauth_proof", FAKE_PROOF);
        expect(mentionsProof(backend.post.mock.calls)).toBe(true);

        // In the retry's BODY, and in no other part of any request: not in the
        // first attempt, not in the retry's path or headers, not in any other
        // request or fetch.
        expect(mentionsProof(manualCalls()[0]), "first attempt").toBe(false);
        expect(
          mentionsProof([manualCalls()[1][0], manualCalls()[1][2]]),
          "retry path and headers",
        ).toBe(false);
        // Every other call of the API client, whatever the method or the path.
        const otherRequests = Object.entries(backend).flatMap(
          ([method, spy]) =>
            method === "post"
              ? spy.mock.calls.filter(
                  ([path]) => path !== "/withdraw/request-manual",
                )
              : spy.mock.calls,
        );
        expect(mentionsProof(otherRequests), "other requests").toBe(false);
        // The screen's own fetches (chrome, countries) carry an AbortSignal, and
        // `showHidden` on one walks into the DOM classes, whose `href` getter
        // throws on a prototype: look at everything but the signal.
        expect(
          mentionsProof(
            vi
              .mocked(globalThis.fetch)
              .mock.calls.map(([url, init]) => [
                url,
                { ...init, signal: undefined },
              ]),
          ),
          "fetch",
        ).toBe(false);

        // And in none of these. `inspect` reads an Error's message and stack and
        // every nested value, which JSON.stringify would not.
        for (const [name, spy] of Object.entries(analytics)) {
          expect(mentionsProof(spy.mock.calls), `analytics ${name}`).toBe(
            false,
          );
        }
        expect(
          mentionsProof(observability.captureHandledException.mock.calls),
          "captureHandledException",
        ).toBe(false);
        for (const spy of consoleSpies) {
          expect(mentionsProof(spy.mock.calls), "console").toBe(false);
        }
        for (const spy of routerSpies) {
          expect(mentionsProof(spy.mock.calls), "router").toBe(false);
        }
        expect(
          mentionsProof([window.location.href, window.history.state]),
          "address",
        ).toBe(false);
        for (const storage of [
          globalThis.localStorage,
          globalThis.sessionStorage,
        ]) {
          for (let index = 0; index < storage.length; index += 1) {
            const key = storage.key(index) ?? "";
            expect(`${key}=${storage.getItem(key)}`).not.toContain(FAKE_PROOF);
          }
        }
      } finally {
        for (const spy of consoleSpies) spy.mockRestore();
        for (const spy of routerSpies) spy.mockRestore();
      }
    },
  );
});

/** True when the fake proof appears anywhere in what a spy was called with. */
function mentionsProof(calls: unknown[]): boolean {
  // No depth, array or string limit; getters and hidden properties read too.
  return inspect(calls, {
    depth: null,
    getters: true,
    maxArrayLength: null,
    maxStringLength: null,
    showHidden: true,
  }).includes(FAKE_PROOF);
}
