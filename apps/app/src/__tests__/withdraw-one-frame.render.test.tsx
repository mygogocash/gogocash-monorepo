import { createElement } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

/*
 * Foldable plan, slice 1.4, triage PR 1 (knowledge/surfaces/foldable-dual-pane.md).
 *
 * Withdraw returned AccountPageShell on desktop and ProfileSubPageFrame on a
 * phone. Folding, turning or resizing a window across the desktop line (1024)
 * swapped the element above the form, so React remounted it. The screen's own
 * values survived, but the "Confirm it's you" sheet keeps its step, typed
 * password and code in its own state (AddSignInStepUpSheet), so a member part
 * way through the payout wallet check lost what they had typed and the proof
 * step started again. The page now renders one frame at both widths.
 *
 * The sheet here is a stand-in with that same property: its typed text lives
 * in its own state, and it counts its mounts. The real sheet has its own suite.
 */
// An unfolded Galaxy Z Fold in portrait (884 x 1104 dp); turned on its side it
// is 1104 x 884, which crosses the desktop line.
const FOLD_PORTRAIT = { height: 1104, width: 884 };
const FOLD_LANDSCAPE = { height: 884, width: 1104 };
const windowSize = vi.hoisted(() => ({ height: 1104, width: 884 }));
// Every method of the real API client, so any request is recorded, never a TypeError.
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
const auth = vi.hoisted(() => ({
  getSession: vi.fn(),
  session: {
    _id: "customer-1",
    access_token: "private-backend-jwt",
    // VN is stablecoin-only, so the manual (crypto) rail is the one offered,
    // and that rail is the one that asks for the payout wallet proof.
    market: "VN",
  },
}));
const wallet = vi.hoisted(() => ({ status: "ready" }));
const sheetLife = vi.hoisted(() => ({ mounts: 0, unmounts: 0 }));
const proofRequests = vi.hoisted(() => ({ count: 0 }));

vi.mock("react-native", async () => {
  const actual =
    await vi.importActual<typeof import("react-native")>("react-native");
  return {
    ...actual,
    useWindowDimensions: () => ({
      fontScale: 1,
      height: windowSize.height,
      scale: 1,
      width: windowSize.width,
    }),
  };
});

vi.mock("expo-localization", () => ({
  getLocales: () => [{ languageTag: "en-US", languageCode: "en" }],
}));

vi.mock("expo-router", async () => {
  const actual = await vi.importActual<Record<string, unknown>>("expo-router");
  return {
    ...actual,
    useLocalSearchParams: () => ({}),
    usePathname: () => "/withdraw",
  };
});

// The desktop footer pulls in links, markets and store badges; this suite is
// about which tree the page renders, so it stands in as nothing.
vi.mock("@mobile/components/CustomerDesktopFooter", () => ({
  CustomerDesktopFooter: () => null,
}));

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
  captureHandledException: vi.fn(),
}));

vi.mock("@mobile/analytics/events", () => ({
  trackWithdrawBlocked: vi.fn(),
  trackWithdrawFailed: vi.fn(),
  trackWithdrawFormError: vi.fn(),
  trackWithdrawMethodSelected: vi.fn(),
  trackWithdrawStarted: vi.fn(),
}));

vi.mock("@mobile/account/customerAccountResource", () => ({
  useCustomerAccountResource: () =>
    wallet.status === "ready"
      ? {
          data: {
            fee: { fee_withdraw_thb: 20, minimum_withdraw_thb: 300 },
            netAmount: 3_000,
            netAmountTHB: 3_000,
            totalPayoutTHB: 0,
            totalPayoutUSD: 0,
          },
          status: "ready",
        }
      : {
          data: null,
          error: new Error("Wallet unavailable"),
          retry: () => {},
          status: "error",
        },
}));

vi.mock("@mobile/withdraw/usePayoutMethods", () => ({
  usePayoutMethods: () => ({
    findMethodById: vi.fn(),
    methods: [],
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

/*
 * The hook keeps the sheet's open state at the screen root, as the real one
 * does (useAddSignInStepUp.tsx), and hands back the sheet as an element for
 * the form to render. The proof request never settles here: the member is
 * still typing when the window changes.
 */
vi.mock("@mobile/screens/guide/profileInfo/useAddSignInStepUp", async () => {
  const React = await vi.importActual<typeof import("react")>("react");
  const { Text, TextInput, View } =
    await vi.importActual<typeof import("react-native")>("react-native");

  function StandInSheet() {
    const [password, setPassword] = React.useState("");
    React.useEffect(() => {
      sheetLife.mounts += 1;
      return () => {
        sheetLife.unmounts += 1;
      };
    }, []);
    return React.createElement(
      View,
      null,
      React.createElement(Text, null, "Confirm it's you"),
      React.createElement(TextInput, {
        onChangeText: setPassword,
        placeholder: "Your password",
        value: password,
      }),
    );
  }

  return {
    useAddSignInStepUp: () => {
      const [open, setOpen] = React.useState(false);
      const requestProof = React.useCallback(() => {
        proofRequests.count += 1;
        setOpen(true);
        return new Promise<string | null>(() => {});
      }, []);
      return {
        requestProof,
        requestTelegramAgain: () => {},
        sheet: open ? React.createElement(StandInSheet) : null,
      };
    },
  };
});

import { ApiError } from "@mobile/api/client";
import { CustomerMoneyActionScreen } from "@mobile/screens/CustomerMoneyActionScreen";

const OTHER_WALLET = `0x${"b".repeat(40)}`;
const INTEGRITY_RESULT = {
  handle: "fake-handle-1",
  headers: {
    "X-Play-Integrity-Nonce": "FAKEnonceFAKEnonceFAKEnonceFAKEnonceFAKEnon",
    "X-Play-Integrity-Token": "fake.integrity.token",
  },
};

let queryClient: QueryClient;

function tree() {
  return createElement(
    QueryClientProvider,
    { client: queryClient },
    createElement(CustomerMoneyActionScreen, { mode: "withdraw" }),
  );
}

function resize(
  view: ReturnType<typeof render>,
  next: { width: number; height: number },
) {
  windowSize.width = next.width;
  windowSize.height = next.height;
  act(() => {
    view.rerender(tree());
  });
}

const railShown = () => screen.queryByTestId("account-profile-rail") !== null;
const backRowShown = () =>
  screen.queryByRole("button", { name: "Back: Withdraw" }) !== null;
const submitDisabled = () =>
  screen
    .getByRole("button", { name: "Withdraw" })
    .getAttribute("aria-disabled") === "true";

/** Fills the manual form and presses Withdraw; the server asks for the proof. */
async function startManualWithdrawal() {
  fireEvent.change(screen.getByPlaceholderText("0.00"), {
    target: { value: "25" },
  });
  fireEvent.change(screen.getByPlaceholderText("0x… MiniPay wallet address"), {
    target: { value: OTHER_WALLET },
  });
  // #2219: let the just-enabled Withdraw button settle before the click.
  await act(async () => {});
  fireEvent.click(screen.getByRole("button", { name: "Withdraw" }));
  await screen.findByPlaceholderText("Your password");
}

describe("Withdraw keeps one frame across the desktop line (slice 1.4)", () => {
  beforeEach(() => {
    queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    windowSize.width = FOLD_PORTRAIT.width;
    windowSize.height = FOLD_PORTRAIT.height;
    wallet.status = "ready";
    sheetLife.mounts = 0;
    sheetLife.unmounts = 0;
    proofRequests.count = 0;
    for (const spy of Object.values(backend)) spy.mockReset();
    backend.post.mockImplementation((path: string) =>
      path === "/withdraw/request-manual"
        ? Promise.reject(
            new ApiError(
              "To withdraw to a different wallet, first confirm it is you, then try again.",
              400,
              "PAYOUT_WALLET_PROOF_REQUIRED",
            ),
          )
        : Promise.reject(new Error(`Unexpected POST ${path}`)),
    );
    auth.getSession.mockReset();
    auth.getSession.mockResolvedValue(auth.session);
    integrity.getPlayIntegrityHeaders.mockReset();
    integrity.getPlayIntegrityHeaders.mockResolvedValue(INTEGRITY_RESULT);
    integrity.maybeShowPlayIntegrityRemediation.mockReset();
    integrity.maybeShowPlayIntegrityRemediation.mockResolvedValue(false);
    globalThis.localStorage.clear();
  });

  it("given the proof sheet open with a typed password on an unfolded Fold > when it turns past 1024 and back > then the sheet and its text stay, and Withdraw stays disabled", async () => {
    const view = render(tree());
    expect(backRowShown()).toBe(true);

    await startManualWithdrawal();
    fireEvent.change(screen.getByPlaceholderText("Your password"), {
      target: { value: "typed-before-the-fold" },
    });
    expect(proofRequests.count).toBe(1);
    expect(submitDisabled()).toBe(true);

    resize(view, FOLD_LANDSCAPE);
    // The desktop look: the rail navigates, so the back row goes.
    expect(railShown()).toBe(true);
    expect(backRowShown()).toBe(false);
    expect(
      (screen.getByPlaceholderText("Your password") as HTMLInputElement).value,
    ).toBe("typed-before-the-fold");
    expect(submitDisabled()).toBe(true);

    resize(view, FOLD_PORTRAIT);
    expect(backRowShown()).toBe(true);
    expect(
      (screen.getByPlaceholderText("Your password") as HTMLInputElement).value,
    ).toBe("typed-before-the-fold");
    expect(submitDisabled()).toBe(true);

    expect(sheetLife).toEqual({ mounts: 1, unmounts: 0 });
    // Still the one request waiting on the proof: nothing was sent again.
    expect(
      backend.post.mock.calls.filter(
        ([path]) => path === "/withdraw/request-manual",
      ),
    ).toHaveLength(1);
    expect(proofRequests.count).toBe(1);
  });

  it("given the wallet failed to load (the blocked page) > when the window crosses 1024 both ways > then its body stays the same element", () => {
    wallet.status = "error";
    const view = render(tree());
    expect(screen.queryByPlaceholderText("0.00")).toBeNull();
    expect(backRowShown()).toBe(true);
    // A remount would put a new node in its place and detach this one.
    const retry = screen.getByRole("button", { name: "Try again" });

    resize(view, FOLD_LANDSCAPE);
    expect(railShown()).toBe(true);
    expect(backRowShown()).toBe(false);
    expect(retry.isConnected).toBe(true);

    resize(view, FOLD_PORTRAIT);
    expect(backRowShown()).toBe(true);
    expect(retry.isConnected).toBe(true);
    expect(screen.getByRole("button", { name: "Try again" })).toBe(retry);
  });
});
