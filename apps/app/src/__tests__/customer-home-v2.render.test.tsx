import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import type { ComponentProps } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  authed: false,
  session: { _id: "user-a", access_token: "user-a-token" },
  post: vi.fn(),
  navigate: vi.fn(),
}));
vi.mock("@mobile/config/env", () => ({
  getMobileEnv: () => ({
    accountDataSource: "backend",
    apiUrl: "https://api.test",
  }),
}));
vi.mock("@mobile/api/sharedClient", () => ({
  getSharedMobileApiClient: async () => ({ get: state.post, post: state.post }),
}));
vi.mock("@mobile/auth/useMobileSessionSnapshot", () => ({
  useMobileSessionSnapshot: () => state.session,
}));
vi.mock("@mobile/auth/useAuthGuardSession", () => ({
  useAuthGuardSession: () => ({ ready: true, isAuthed: state.authed }),
}));
vi.mock("@mobile/i18n/LocaleProvider", () => ({
  useLocale: () => ({ region: "TH" }),
  // The guest slot reads the market's app chrome (Welcome 2.0 is off by default).
  useRegion: () => ({ region: "TH" }),
}));
vi.mock("expo-router", () => ({
  useRouter: () => ({ push: state.navigate, navigate: state.navigate }),
}));
import { usePublicCatalogPullToRefresh } from "@mobile/account/usePublicCatalogPullToRefresh";
import { HomeCashbackSummary } from "@mobile/screens/home/HomeCashbackSummary";

const wallet = (amount: number) => ({
  netAmountTHB: amount,
  totalPayoutTHB: amount,
});
const history = (amount: number) => ({
  allConversions: [],
  withdrawList: [],
  totalsByStatusAndCurrency: [{ status: "pending", totalTHB: amount }],
});
function RefreshHome() {
  const { onRefresh } = usePublicCatalogPullToRefresh({ includeWallet: true });
  return <button onClick={() => void onRefresh()}>Refresh Home</button>;
}
function mount(props: ComponentProps<typeof HomeCashbackSummary> = {}) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const tree = () => (
    <QueryClientProvider client={client}>
      <HomeCashbackSummary {...props} />
      <RefreshHome />
    </QueryClientProvider>
  );
  return { ...render(tree()), tree };
}
beforeEach(() => {
  state.authed = false;
  state.session = { _id: "user-a", access_token: "user-a-token" };
  state.post.mockReset();
  state.navigate.mockReset();
});
describe("Home cashback summary", () => {
  it("shows a skeleton while member balances load without inventing a zero balance", () => {
    state.authed = true;
    state.post.mockImplementation(() => new Promise(() => {}));
    mount();
    expect(screen.getByRole("progressbar", { name: "Loading cashback…" })).toBeTruthy();
    expect(screen.getByTestId("home-cashback-skeleton")).toBeTruthy();
    expect(screen.queryByText(/0\.00 THB/)).toBeNull();
  });
  it("shows guests an auth action without requesting money or painting a demo balance", () => {
    mount();
    fireEvent.click(
      screen.getByRole("button", { name: "Sign in to see your cashback" }),
    );
    expect(state.navigate).toHaveBeenCalledWith(
      expect.stringContaining("callbackUrl=%2Fwallet"),
    );
    expect(state.post).not.toHaveBeenCalled();
    expect(screen.queryByText(/0\.00/)).toBeNull();
  });
  it.each([0, 125.5])(
    "shows the backend net amount %s and separate pending amount",
    async (amount) => {
      state.authed = true;
      state.post.mockImplementation(async (path: string) =>
        path.includes("list-check") ? history(24) : wallet(amount),
      );
      mount();
      expect(await screen.findByText(`${amount.toFixed(2)} THB`)).toBeTruthy();
      expect(screen.getByText("24.00 THB")).toBeTruthy();
    },
  );
  it("shows a brand-new member (real API list-check with data: {}) their 0.00 balance, not an error", async () => {
    state.authed = true;
    state.post.mockImplementation(async (path: string) =>
      path.includes("list-check")
        ? { data: {}, allConversions: [], withdrawList: [] }
        : wallet(0),
    );
    mount();
    // Available and pending are both a truthful 0.00 for a member who never shopped.
    expect((await screen.findAllByText("0.00 THB")).length).toBeGreaterThan(0);
    expect(screen.queryByRole("button", { name: "Retry cashback summary" })).toBeNull();
    expect(screen.queryByText(/unavailable/i)).toBeNull();
  });
  it("does not turn a partial wallet failure into a zero balance and retries", async () => {
    state.authed = true;
    state.post.mockImplementation(async (path: string) =>
      path.includes("list-check")
        ? Promise.reject(new Error("offline"))
        : wallet(125),
    );
    mount();
    await screen.findByRole("button", { name: "Retry cashback summary" });
    expect(screen.queryByText("125.00 THB")).toBeNull();
    state.post.mockImplementation(async (path: string) =>
      path.includes("list-check") ? history(0) : wallet(125),
    );
    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: "Retry cashback summary" }),
      ).toBeTruthy(),
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Retry cashback summary" }),
    );
    expect(await screen.findByText("125.00 THB")).toBeTruthy();
  });
  it("discards a late balance from the previous account", async () => {
    state.authed = true;
    let finishA!: (value: unknown) => void;
    state.post.mockImplementation(async (path: string) =>
      path.includes("list-check")
        ? history(0)
        : new Promise((resolve) => {
            finishA = resolve;
          }),
    );
    const view = mount();
    await waitFor(() => expect(finishA).toBeTypeOf("function"));
    state.session = { _id: "user-b", access_token: "user-b-token" };
    state.post.mockImplementation(async (path: string) =>
      path.includes("list-check") ? history(0) : wallet(10),
    );
    view.rerender(view.tree());
    expect(await screen.findByText("10.00 THB")).toBeTruthy();
    await act(async () => finishA(wallet(999)));
    expect(screen.queryByText("999.00 THB")).toBeNull();
  });
});

it("updates both available and pending money after an explicit Home refresh", async () => {
  state.authed = true;
  let available = 50;
  let pending = 20;
  state.post.mockImplementation(async (path: string) =>
    path.includes("list-check") ? history(pending) : wallet(available),
  );
  mount();
  expect(await screen.findByText("50.00 THB")).toBeTruthy();
  expect(screen.getByText("20.00 THB")).toBeTruthy();
  available = 75;
  pending = 15;
  fireEvent.click(screen.getByRole("button", { name: "Refresh Home" }));
  expect(await screen.findByText("75.00 THB")).toBeTruthy();
  expect(screen.getByText("15.00 THB")).toBeTruthy();
});

describe("Home v2 cashback card", () => {
  const referral = {
    id: "referral",
    label: "Invite Friends",
    href: "/referral",
    requiresAuth: true,
    state: "available" as const,
  };
  const ready = async (amount: number, props = {}) => {
    state.authed = true;
    state.post.mockImplementation(async (path: string) =>
      path.includes("list-check") ? history(24) : wallet(amount),
    );
    mount(props);
    await screen.findByText(`${amount.toFixed(2)} THB`);
  };

  it("labels the pending amount under the available figure", async () => {
    await ready(125);
    expect(screen.getByText("Available cashback")).toBeTruthy();
    expect(screen.getByText("24.00 THB").parentElement?.textContent).toBe(
      "Pending 24.00 THB",
    );
  });

  it("reads the available and pending figures to screen readers, not just the action", async () => {
    await ready(125);
    const card = screen.getByRole("button", { name: /View cashback activity$/ });
    const name = card.getAttribute("aria-label") ?? "";
    expect(name).toContain("Available cashback");
    expect(name).toContain("125.00 THB");
    expect(name).toContain("Pending 24.00 THB");
    expect(name).toBe(
      "Available cashback, 125.00 THB, Pending 24.00 THB, View cashback activity",
    );
  });

  it("opens Activity from the amount and History, and Withdraw only with a positive balance", async () => {
    await ready(125);
    fireEvent.click(screen.getByRole("button", { name: /View cashback activity$/ }));
    expect(state.navigate).toHaveBeenLastCalledWith("/wallet");
    fireEvent.click(screen.getByRole("button", { name: "Withdraw" }));
    expect(state.navigate).toHaveBeenLastCalledWith("/withdraw");
    fireEvent.click(screen.getByRole("button", { name: "History" }));
    expect(state.navigate).toHaveBeenLastCalledWith("/wallet");
  });

  it("gives a real zero balance no dead-end Withdraw", async () => {
    await ready(0);
    expect(screen.queryByRole("button", { name: "Withdraw" })).toBeNull();
    expect(screen.getByRole("button", { name: "History" })).toBeTruthy();
  });

  it("shows Invite only for the registry's live referral entry", async () => {
    await ready(125);
    expect(screen.queryByRole("button", { name: "Invite" })).toBeNull();
  });

  it("routes Invite to the registry href when referral is live", async () => {
    await ready(125, { referral });
    fireEvent.click(screen.getByRole("button", { name: "Invite" }));
    expect(state.navigate).toHaveBeenLastCalledWith("/referral");
  });

  it("never offers the order-ID claim as a Home quick action", async () => {
    await ready(125, { referral });
    expect(document.body.innerHTML).not.toContain("missing-orders");
    for (const [target] of state.navigate.mock.calls)
      expect(String(target)).not.toContain("missing-orders");
    for (const name of ["Missing order", "Missing orders", "Claim missing order"])
      expect(screen.queryByRole("button", { name })).toBeNull();
  });

  it("gives guests a sign-in prompt with no amount and no quick actions", () => {
    mount({ referral });
    expect(screen.getByRole("button", { name: "Sign in to see your cashback" })).toBeTruthy();
    expect(screen.queryByText(/THB/)).toBeNull();
    expect(screen.queryByRole("button", { name: "Withdraw" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Invite" })).toBeNull();
  });

  it("keeps the summary test id on every state", async () => {
    mount();
    expect(screen.getByTestId("home-cashback-summary")).toBeTruthy();
  });
});
