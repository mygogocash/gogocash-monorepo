import { createElement } from "react";
import {
  act,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/*
 * #3113 decision 17 (founder, 30 Oct 2026: "B, with A's screen first"). Step 1
 * of the delete flow reads GET /withdraw/account-closure-payout beside the
 * GoGoPass check, never waits for it, and shows the balance now and
 * "Withdraw first". Today's page and the design-mix page run the same rules,
 * so every case runs on both.
 */
const nav = vi.hoisted(() => ({ push: vi.fn() }));
const screenSize = vi.hoisted(() => ({ width: 390 }));

vi.mock("expo-localization", () => ({
  getLocales: () => [{ languageTag: "en-US", languageCode: "en" }],
}));

vi.mock("react-native", async () => {
  const actual =
    await vi.importActual<typeof import("react-native")>("react-native");
  return {
    ...actual,
    useWindowDimensions: () => ({
      fontScale: 1,
      height: 844,
      scale: 1,
      width: screenSize.width,
    }),
  };
});

vi.mock("expo-router", async () => {
  const actual = await vi.importActual<Record<string, unknown>>("expo-router");
  return {
    ...actual,
    useFocusEffect: (await import("@mobile/test-support/routeFocusStub"))
      .useFocusEffectStub,
    useRouter: () => ({
      back: vi.fn(),
      canGoBack: () => true,
      navigate: vi.fn(),
      push: nav.push,
      replace: vi.fn(),
    }),
  };
});

vi.mock("@mobile/billing/useGoGoPassPurchase", () => ({
  useGoGoPassPurchase: vi.fn(),
}));

const clientGet = vi.hoisted(() => vi.fn());
const clientPost = vi.hoisted(() => vi.fn());
const clientPatch = vi.hoisted(() => vi.fn());
vi.mock("@mobile/api/sharedClient", () => ({
  getSharedMobileApiClient: async () => ({
    get: clientGet,
    patch: clientPatch,
    post: clientPost,
  }),
  resetSharedMobileApiClientForTests: () => {},
}));

vi.mock("@mobile/push/pushRegistration", () => ({
  peekCurrentPlatformPushPermissionStatus: vi.fn(async () => "granted"),
  requestCurrentPlatformPushRegistration: vi.fn(async () => "registered"),
  unregisterCurrentPlatformPushDevice: vi.fn(async () => true),
}));

const mockLogout = vi.hoisted(() => vi.fn(async () => undefined));
vi.mock("@mobile/auth/useMobileLogout", () => ({
  useMobileLogout: () => ({ logout: mockLogout, pending: false }),
}));

const session = vi.hoisted(() => ({
  _id: "user-a",
  access_token: "backend-user-a",
  email: "seeker@example.com",
}));
vi.mock("@mobile/auth/sharedSessionStore", () => ({
  getSharedSessionStore: async () => ({ getSession: async () => session }),
  resetSharedSessionStoreForTests: () => {},
}));
vi.mock("@mobile/auth/useMobileSessionSnapshot", () => ({
  useMobileSessionSnapshot: () => session,
}));

import { useAccountClosurePayoutStep } from "@mobile/account/useAccountClosurePayoutStep";
import { ToastProvider } from "@mobile/components/Toast";
import { LocaleProvider } from "@mobile/i18n/LocaleProvider";
import { CustomerAccountSettingsScreen } from "@mobile/screens/CustomerAccountSettingsScreen";
import {
  resetRouteFocusForTests,
  setRouteFocusedForTests,
} from "@mobile/test-support/routeFocusStub";
import { ThemeProvider } from "@mobile/theme/ThemeProvider";

const CLOSURE_PATH = "/withdraw/account-closure-payout";
const OWNER = {
  expectedSessionIdentity: {
    accessToken: "backend-user-a",
    accountId: "user-a",
  },
};
const notificationsOff = {
  email: { available: true, comingSoon: false, enabled: false },
  line: { available: false, comingSoon: true, enabled: false },
  marketingInApp: { available: true, comingSoon: false, enabled: false },
  push: { available: true, comingSoon: false, enabled: false },
};
const passInactive = {
  allowedProductIds: ["gogopass_monthly"],
  appUserId: "u",
  enabled: true,
  entitlementId: "gogopass",
  isActive: false,
  status: "none",
};
const PAYABLE = {
  amount: 1234.56,
  currency: "THB",
  min_withdraw: 50,
  payable: true,
  reason: null,
  bank: { bank_name: "KBANK", account_last4: "5678" },
  files_on_delete: true,
};
const FROZEN = {
  amount: 0,
  currency: "THB",
  min_withdraw: null,
  payable: false,
  reason: "wallet_frozen",
  bank: null,
  files_on_delete: false,
};
const NO_BALANCE = {
  amount: 0,
  currency: "THB",
  min_withdraw: 50,
  payable: false,
  reason: "no_balance",
  bank: null,
  files_on_delete: false,
};

/** Every GET the settings page makes; `closure` answers the balance read. */
function serve(closure: () => unknown) {
  clientGet.mockImplementation(async (path: string) => {
    if (path === CLOSURE_PATH) return closure();
    if (path === "/customer-billing/gogopass") return passInactive;
    if (path === "/user/profile") return {};
    return notificationsOff;
  });
}

const closureReads = () =>
  clientGet.mock.calls.filter(([path]) => path === CLOSURE_PATH).length;

/** The same tree every time, so a rerender keeps the page and its state. */
function settingsTree() {
  return createElement(
    ThemeProvider,
    {},
    createElement(
      LocaleProvider,
      {},
      createElement(
        ToastProvider,
        {},
        createElement(CustomerAccountSettingsScreen),
      ),
    ),
  );
}

async function renderSettings() {
  const view = render(settingsTree());
  await act(async () => {});
  return view;
}

type Look = {
  name: string;
  mix: string;
  box: string;
  open: () => Promise<void>;
  deleteButton: () => HTMLElement;
  withdrawFirstOpensWithdraw: () => Promise<void>;
};

const looks: Look[] = [
  {
    name: "today's page",
    mix: "none",
    box: "deletion-closure-payout",
    open: async () => {
      fireEvent.click(screen.getByText("Request account deletion"));
      await screen.findByLabelText("Type DELETE to confirm");
      await act(async () => {});
    },
    deleteButton: () => screen.getByText("Permanently delete my account"),
    withdrawFirstOpensWithdraw: async () => {
      expect(
        screen
          .getByRole("link", { name: "Withdraw first" })
          .getAttribute("href"),
      ).toBe("/withdraw");
    },
  },
  {
    name: "the design-mix page",
    mix: "guideAccountSettings",
    box: "delete-guide-closure-payout",
    open: async () => {
      fireEvent.click(screen.getByRole("button", { name: "Delete account" }));
      await screen.findByTestId("delete-guide-screen");
      await act(async () => {});
    },
    deleteButton: () =>
      screen.getByRole("button", { name: "Delete account permanently" }),
    withdrawFirstOpensWithdraw: async () => {
      await act(async () => {});
      fireEvent.click(screen.getByRole("link", { name: "Withdraw first" }));
      expect(nav.push).toHaveBeenCalledWith("/withdraw");
    },
  },
];

/** Types the word, lets the just-enabled button settle (#2219), then deletes. */
async function deleteWithTheWord(look: Look) {
  fireEvent.change(screen.getByLabelText("Type DELETE to confirm"), {
    target: { value: "DELETE" },
  });
  await act(async () => {});
  fireEvent.click(look.deleteButton());
  await waitFor(() =>
    expect(clientPost).toHaveBeenCalledWith(
      "/user/account-deletion",
      undefined,
      undefined,
      expect.anything(),
    ),
  );
}

/**
 * #3113 review L2: leave the page and come back. With the step open this reads
 * the balance again ("back from Withdraw" below); once the step has closed it
 * must read nothing.
 */
async function refocus() {
  await act(async () => {
    setRouteFocusedForTests(false);
  });
  await act(async () => {
    setRouteFocusedForTests(true);
  });
  // Long enough for a read the focus started to reach the client.
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 50));
  });
}

beforeEach(() => {
  screenSize.width = 390;
  clientGet.mockReset();
  clientPost.mockReset();
  clientPost.mockResolvedValue({});
  clientPatch.mockReset();
  clientPatch.mockResolvedValue(notificationsOff);
  nav.push.mockClear();
  mockLogout.mockClear();
  resetRouteFocusForTests();
  // The switch tests sign in as user-b; every test starts as user-a.
  session._id = "user-a";
  session.access_token = "backend-user-a";
});

afterEach(() => {
  process.env.EXPO_PUBLIC_DESIGN_MIX = "none";
});

describe.each(looks)("delete step balance · $name", (look) => {
  beforeEach(() => {
    process.env.EXPO_PUBLIC_DESIGN_MIX = look.mix;
  });

  it("payable with the switch on > the balance now, the bank account ending 5678 with no fee, and Withdraw first opens Withdraw", async () => {
    serve(() => PAYABLE);
    await renderSettings();
    await look.open();
    expect(await screen.findByText("Your balance now: ฿1,234.56")).toBeTruthy();
    expect(
      screen.getByText(
        "If you delete your account, we'll send your balance to your bank account ending 5678, with no fee.",
      ),
    ).toBeTruthy();
    expect(clientGet).toHaveBeenCalledWith(CLOSURE_PATH, OWNER);
    await look.withdrawFirstOpensWithdraw();
  });

  it("payable with the switch off > the balance now and Withdraw first, and no payout on deletion is promised", async () => {
    serve(() => ({ ...PAYABLE, files_on_delete: false }));
    await renderSettings();
    await look.open();
    expect(await screen.findByText("Your balance now: ฿1,234.56")).toBeTruthy();
    expect(
      screen.getByText("Withdraw your balance before you delete your account."),
    ).toBeTruthy();
    expect(screen.getByTestId(look.box).textContent).not.toMatch(
      /no fee|we'll send/,
    );
    await look.withdrawFirstOpensWithdraw();
  });

  it("still reading > says it is checking, shows no figure, and DELETE still deletes", async () => {
    serve(() => new Promise(() => undefined));
    await renderSettings();
    await look.open();
    expect(screen.getByText("Checking your cashback balance…")).toBeTruthy();
    expect(screen.getByTestId(look.box).textContent).not.toContain("฿");
    await deleteWithTheWord(look);
  });

  it("the read fails > claims no balance, offers Withdraw first, and DELETE still deletes", async () => {
    serve(() => Promise.reject(new Error("boom")));
    await renderSettings();
    await look.open();
    expect(
      await screen.findByText("We couldn't check your cashback balance"),
    ).toBeTruthy();
    expect(
      screen.getByText("Withdraw any cashback before you delete your account."),
    ).toBeTruthy();
    expect(screen.getByTestId(look.box).textContent).not.toContain("฿");
    await look.withdrawFirstOpensWithdraw();
    await deleteWithTheWord(look);
  });

  it("a frozen wallet > no figure and no Withdraw first", async () => {
    serve(() => FROZEN);
    await renderSettings();
    await look.open();
    expect(
      await screen.findByText(
        "Your wallet is on hold. Contact support before you delete your account.",
      ),
    ).toBeTruthy();
    expect(screen.getByTestId(look.box).textContent).not.toContain("฿");
    expect(screen.queryByRole("link", { name: "Withdraw first" })).toBeNull();
  });

  it("no balance > no balance box", async () => {
    serve(() => NO_BALANCE);
    await renderSettings();
    await look.open();
    await waitFor(() =>
      expect(clientGet).toHaveBeenCalledWith(CLOSURE_PATH, OWNER),
    );
    await act(async () => {});
    expect(screen.queryByTestId(look.box)).toBeNull();
  });

  it("a bank number longer than 4 digits > it is never shown", async () => {
    serve(() => ({
      ...PAYABLE,
      bank: { bank_name: "KBANK", account_last4: "0012345678" },
    }));
    await renderSettings();
    await look.open();
    expect(
      await screen.findByText(
        "If you delete your account, we'll send your balance to your saved bank account, with no fee.",
      ),
    ).toBeTruthy();
    expect(screen.getByTestId(look.box).textContent).not.toContain("5678");
  });

  it("back from Withdraw > reads the answer again and shows the new balance", async () => {
    let answer: unknown = PAYABLE;
    serve(() => answer);
    await renderSettings();
    await look.open();
    expect(await screen.findByText("Your balance now: ฿1,234.56")).toBeTruthy();
    await look.withdrawFirstOpensWithdraw();
    answer = { ...PAYABLE, amount: 60 };
    await act(async () => {
      setRouteFocusedForTests(false);
    });
    await act(async () => {
      setRouteFocusedForTests(true);
    });
    expect(await screen.findByText("Your balance now: ฿60.00")).toBeTruthy();
    expect(closureReads()).toBe(2);
  });

  it("an account switch while the step is open > the step closes, and a later focus reads nothing and shows no figure (#3113 review L2)", async () => {
    serve(() => PAYABLE);
    const view = await renderSettings();
    await look.open();
    expect(await screen.findByText("Your balance now: ฿1,234.56")).toBeTruthy();
    expect(closureReads()).toBe(1);
    session._id = "user-b";
    session.access_token = "backend-user-b";
    view.rerender(settingsTree());
    await act(async () => {});
    expect(screen.queryByLabelText("Type DELETE to confirm")).toBeNull();
    await refocus();
    expect(closureReads()).toBe(1);
    expect(screen.queryByText("Your balance now: ฿1,234.56")).toBeNull();
    expect(screen.queryByTestId(look.box)).toBeNull();
  });

  it("a deletion that fails > the step closes, and a later focus reads nothing and shows no figure (#3113 review L2)", async () => {
    serve(() => PAYABLE);
    clientPost.mockImplementation(async (path: string) => {
      if (path === "/user/account-deletion") throw new Error("boom");
      return {};
    });
    await renderSettings();
    await look.open();
    expect(await screen.findByText("Your balance now: ฿1,234.56")).toBeTruthy();
    await deleteWithTheWord(look);
    expect(
      await screen.findByText(
        "Could not complete your request. Please try again.",
      ),
    ).toBeTruthy();
    await waitFor(() =>
      expect(screen.queryByLabelText("Type DELETE to confirm")).toBeNull(),
    );
    expect(mockLogout).not.toHaveBeenCalled();
    expect(closureReads()).toBe(1);
    await refocus();
    expect(closureReads()).toBe(1);
    expect(screen.queryByText("Your balance now: ฿1,234.56")).toBeNull();
    expect(screen.queryByTestId(look.box)).toBeNull();
  });
});

describe("delete step balance · the design-mix page closed mid-read", () => {
  beforeEach(() => {
    process.env.EXPO_PUBLIC_DESIGN_MIX = "guideAccountSettings";
  });

  it("Cancel while it reads > the late answer never shows in the next step", async () => {
    let release: (value: unknown) => void = () => undefined;
    const first = new Promise<unknown>((resolve) => {
      release = resolve;
    });
    let reads = 0;
    serve(() => {
      reads += 1;
      return reads === 1 ? first : new Promise(() => undefined);
    });
    await renderSettings();
    fireEvent.click(screen.getByRole("button", { name: "Delete account" }));
    await screen.findByTestId("delete-guide-screen");
    await act(async () => {});
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await screen.findByTestId("settings-guide-screen");
    await act(async () => {});
    fireEvent.click(screen.getByRole("button", { name: "Delete account" }));
    await screen.findByTestId("delete-guide-screen");
    await act(async () => {
      release(PAYABLE);
    });
    expect(screen.getByText("Checking your cashback balance…")).toBeTruthy();
    expect(screen.queryByText("Your balance now: ฿1,234.56")).toBeNull();
  });
});

describe("delete step balance · the design-mix page's Cancel (#3113 review L2)", () => {
  beforeEach(() => {
    process.env.EXPO_PUBLIC_DESIGN_MIX = "guideAccountSettings";
  });

  it("Cancel after the answer > a later focus reads nothing and shows no figure", async () => {
    serve(() => PAYABLE);
    await renderSettings();
    fireEvent.click(screen.getByRole("button", { name: "Delete account" }));
    await screen.findByTestId("delete-guide-screen");
    expect(await screen.findByText("Your balance now: ฿1,234.56")).toBeTruthy();
    await act(async () => {});
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await screen.findByTestId("settings-guide-screen");
    await act(async () => {});
    expect(closureReads()).toBe(1);
    await refocus();
    expect(closureReads()).toBe(1);
    expect(screen.queryByText("Your balance now: ฿1,234.56")).toBeNull();
    expect(screen.queryByTestId("delete-guide-closure-payout")).toBeNull();
  });
});

describe("delete step balance · the hook's reset (#3113 review L2)", () => {
  it("reset() while a read is out > its late answer is dropped, the state stays idle, and a later focus reads nothing", async () => {
    let answer: (value: unknown) => void = () => undefined;
    serve(
      () =>
        new Promise<unknown>((resolve) => {
          answer = resolve;
        }),
    );
    const { result } = renderHook(() => useAccountClosurePayoutStep());
    let pending: Promise<void> = Promise.resolve();
    act(() => {
      pending = result.current.read(OWNER.expectedSessionIdentity);
    });
    await waitFor(() => expect(closureReads()).toBe(1));
    expect(result.current.state).toEqual({ kind: "loading" });
    act(() => {
      result.current.reset();
    });
    expect(result.current.state).toEqual({ kind: "idle" });
    await act(async () => {
      answer(PAYABLE);
      await pending;
    });
    expect(result.current.state).toEqual({ kind: "idle" });
    await refocus();
    expect(closureReads()).toBe(1);
  });
});
