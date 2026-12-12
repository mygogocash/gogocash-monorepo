import { createElement } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/*
 * D3 (the founder, 12 Dec 2026): "Above the layout switch, keep typing."
 * Personal Information draws design H's page below 1024 wide and today's page
 * from 1024 up. The open edit, which card and what is typed in it, is kept
 * above that switch: a fold, an unfold or a rotation across the line and back
 * keeps it, and switching cards keeps the other card's typing. Each save sends
 * only the fields the member changed. Nothing typed is kept in browser storage,
 * and a new account or a sign-out starts with no open edit.
 */
const screenSize = vi.hoisted(() => ({ width: 390 }));
const harness = vi.hoisted(() => ({
  profileResource: null as unknown,
  put: vi.fn(),
  session: {} as Record<string, unknown>,
}));

vi.mock("expo-localization", () => ({
  getLocales: () => [{ languageTag: "en-US", languageCode: "en" }],
}));

vi.mock("react-native", async () => {
  const actual = await vi.importActual<typeof import("react-native")>("react-native");
  return {
    ...actual,
    useWindowDimensions: () => ({ fontScale: 1, height: 844, scale: 1, width: screenSize.width }),
  };
});

vi.mock("expo-router", async () => {
  const actual = await vi.importActual<Record<string, unknown>>("expo-router");
  return {
    ...actual,
    useRouter: () => ({ back: vi.fn(), canGoBack: () => true, navigate: vi.fn(), push: vi.fn(), replace: vi.fn() }),
  };
});

vi.mock("@mobile/auth/useMobileSessionSnapshot", () => ({
  useMobileSessionSnapshot: () => harness.session,
}));

// The saved profile, as the screen's profile read returns it; every other read keeps the real hook.
vi.mock("@mobile/account/customerAccountResource", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@mobile/account/customerAccountResource")>();
  return {
    ...actual,
    useCustomerAccountResource: (options: Parameters<typeof actual.useCustomerAccountResource>[0]) =>
      options.resourceId === "profile" ? harness.profileResource : actual.useCustomerAccountResource(options),
  };
});

// Each save's request body, as the profile update sends it.
vi.mock("@mobile/api/sharedClient", () => ({
  getSharedMobileApiClient: async () => ({ get: vi.fn(), post: vi.fn(), put: harness.put }),
  resetSharedMobileApiClientForTests: () => {},
}));

// The pop-ups are another test's (profile-info-sheets-desktop-line); here they stay hidden.
vi.mock("@mobile/screens/guide/profileInfo/useProfileInfoPassword", () => ({ useProfileInfoPassword: () => null }));
vi.mock("@mobile/screens/guide/profileInfo/useProfileInfoEmailChange", () => ({ useProfileInfoEmailChange: () => null }));
vi.mock("@mobile/screens/guide/profileInfo/useProfileInfoPhoneChange", () => ({ useProfileInfoPhoneChange: () => null }));

import { FavoriteBrandsProvider } from "@mobile/account/FavoriteBrandsProvider";
import { ToastProvider } from "@mobile/components/Toast";
import { CustomerProfileDetailScreen } from "@mobile/screens/CustomerProfileDetailScreen";

const ACCOUNT_A = { _id: "account-a", access_token: "account-a-token", username: "Somchai Jaidee" };
const ACCOUNT_B = { _id: "account-b", access_token: "account-b-token", username: "Malee Suksan" };

const savedProfile = (account: { _id: string; username: string }) => ({
  _id: account._id,
  birthdate: "1994-05-12",
  city: "Pathum Wan",
  country: "Thailand",
  gender: "female",
  legal_address: "99 Rama 1 Road",
  provider: "phone",
  state: "Bangkok",
  username: account.username,
  zip: "10330",
});

const profileOf = (account: { _id: string; access_token: string; username: string }) => ({
  data: savedProfile(account),
  requestIdentity: { accessToken: account.access_token, accountId: account._id },
  status: "ready",
});

function renderInfo() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const tree = () =>
    createElement(
      QueryClientProvider,
      { client: queryClient },
      createElement(FavoriteBrandsProvider, {}, createElement(ToastProvider, {}, createElement(CustomerProfileDetailScreen, { mode: "info" }))),
    );
  const view = render(tree());
  const redraw = () => {
    act(() => {
      view.rerender(tree());
    });
  };
  return {
    /** A fold, an unfold or a rotation: the window takes this width and the page draws again. */
    resizeTo(width: number) {
      screenSize.width = width;
      redraw();
    },
    /** Another account is signed in now (or none), and the page draws again. */
    signInAs(account: typeof ACCOUNT_A | null) {
      harness.session = account ?? {};
      harness.profileResource = account ? profileOf(account) : { data: null, status: "idle" };
      redraw();
    },
  };
}

/** Settle first: a react-native-web button reads `disabled` from a passive effect (#2219). */
async function press(testID: string) {
  await act(async () => {});
  await act(async () => {
    fireEvent.click(screen.getByTestId(testID));
  });
}

const edit = (card: "My information" | "Registered address") => fireEvent.click(screen.getByRole("button", { name: `Edit ${card}` }));
const type = (testID: string, value: string) => fireEvent.change(screen.getByTestId(testID), { target: { value } });
const valueOf = (testID: string) => (screen.getByTestId(testID) as HTMLInputElement).value;

/** Every value in browser storage, as one string. */
function everythingStored() {
  const values: string[] = [];
  for (const store of [window.localStorage, window.sessionStorage]) {
    for (let index = 0; index < store.length; index += 1) {
      const key = store.key(index) ?? "";
      values.push(key, store.getItem(key) ?? "");
    }
  }
  return values.join("\n");
}

beforeEach(() => {
  process.env.EXPO_PUBLIC_DESIGN_MIX = "guideProfileInfo";
  vi.stubEnv("EXPO_PUBLIC_ACCOUNT_DATA_SOURCE", "fixtures");
  screenSize.width = 390;
  harness.session = ACCOUNT_A;
  harness.profileResource = profileOf(ACCOUNT_A);
  harness.put.mockReset().mockImplementation(async (_path: string, body: Record<string, unknown>) => ({ ...savedProfile(ACCOUNT_A), ...body }));
});

afterEach(() => {
  process.env.EXPO_PUBLIC_DESIGN_MIX = "none";
  vi.unstubAllEnvs();
});

describe("Personal Information · the open edit across the desktop line (D3)", () => {
  it("phone > given My info open with a new name typed > 1280 wide and back keeps the card open with the name", () => {
    const page = renderInfo();
    edit("My information");
    type("profile-info-name-input", "Somchai J.");

    page.resizeTo(1280);
    expect(screen.queryByTestId("profile-info-guide-screen")).toBeNull();

    page.resizeTo(390);
    expect(screen.getByTestId("profile-info-my-info-edit")).toBeTruthy();
    expect(valueOf("profile-info-name-input")).toBe("Somchai J.");
  });

  it("phone > given a name typed, then the wide page and back > Save sends the name and nothing else", async () => {
    const page = renderInfo();
    edit("My information");
    type("profile-info-name-input", "Somchai J.");
    page.resizeTo(1280);
    page.resizeTo(390);

    await press("profile-info-my-info-save");

    await waitFor(() => expect(harness.put).toHaveBeenCalledTimes(1));
    expect(harness.put.mock.calls[0][0]).toBe("/user/profile");
    expect(harness.put.mock.calls[0][1]).toEqual({ username: "Somchai J." });
    await waitFor(() => expect(screen.queryByTestId("profile-info-my-info-edit")).toBeNull());
  });

  it("cards > given a name typed and Address opened instead > the name comes back when My info opens again", () => {
    renderInfo();
    edit("My information");
    type("profile-info-name-input", "Somchai J.");

    edit("Registered address");
    expect(screen.getByTestId("profile-info-address-edit")).toBeTruthy();
    expect(within(screen.getByTestId("profile-info-my-info")).getByText("Somchai Jaidee")).toBeTruthy();

    edit("My information");
    expect(valueOf("profile-info-name-input")).toBe("Somchai J.");
  });

  it("cards > given typing in both cards > saving Address sends only the street, then My info opens with its typing", async () => {
    renderInfo();
    edit("My information");
    type("profile-info-name-input", "Somchai J.");
    edit("Registered address");
    type("profile-info-street-input", "1 New Road");

    await press("profile-info-address-save");

    await waitFor(() => expect(harness.put).toHaveBeenCalledTimes(1));
    expect(harness.put.mock.calls[0][1]).toEqual({ legal_address: "1 New Road" });
    await waitFor(() => expect(screen.getByTestId("profile-info-my-info-edit")).toBeTruthy());
    expect(valueOf("profile-info-name-input")).toBe("Somchai J.");
    expect(screen.queryByTestId("profile-info-address-edit")).toBeNull();
  });

  it("cards > given Cancel > nothing is sent, and My info opens again with the saved name", async () => {
    renderInfo();
    edit("My information");
    type("profile-info-name-input", "Someone else");

    await press("profile-info-my-info-cancel");
    expect(screen.queryByTestId("profile-info-my-info-edit")).toBeNull();

    edit("My information");
    expect(valueOf("profile-info-name-input")).toBe("Somchai Jaidee");
    expect(harness.put).not.toHaveBeenCalled();
  });

  it("account > given typing for one account, then another signs in > no card is open, none of the typing shows, and none comes back for the first", () => {
    const page = renderInfo();
    edit("My information");
    type("profile-info-name-input", "Somchai J.");

    page.signInAs(ACCOUNT_B);
    expect(screen.queryByTestId("profile-info-my-info-edit")).toBeNull();
    edit("My information");
    expect(valueOf("profile-info-name-input")).toBe("Malee Suksan");

    page.signInAs(ACCOUNT_A);
    expect(screen.queryByTestId("profile-info-my-info-edit")).toBeNull();
  });

  it("account > given typing, then a sign-out and the same account back > no card is open", () => {
    const page = renderInfo();
    edit("Registered address");
    type("profile-info-street-input", "1 New Road");

    page.signInAs(null);
    page.signInAs(ACCOUNT_A);

    expect(screen.queryByTestId("profile-info-address-edit")).toBeNull();
    edit("Registered address");
    expect(valueOf("profile-info-street-input")).toBe("99 Rama 1 Road");
  });

  it("storage > given a name typed and a crossing > the name is in no browser storage", () => {
    window.localStorage.clear();
    window.sessionStorage.clear();
    const page = renderInfo();
    edit("My information");
    type("profile-info-name-input", "Typed Only Here");
    page.resizeTo(1280);
    page.resizeTo(390);

    expect(valueOf("profile-info-name-input")).toBe("Typed Only Here");
    expect(everythingStored()).not.toContain("Typed Only Here");
  });
});
