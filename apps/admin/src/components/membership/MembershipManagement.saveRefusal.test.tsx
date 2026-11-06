// @vitest-environment happy-dom
/**
 * #5535: the classic Membership page says why the server refused a tier save,
 * in the server's own words, as the delete does since #4367: above all the
 * refusal to turn Off the tier RevenueCat maps (founder, 4 Nov 2026, batch 4
 * item 8). #5547, house rules 3, 8, 9 and 11:
 * - a refusal's words show in the pop-up and take focus;
 * - a refusal with no words offers no retry, unless it is a timeout or a rate limit;
 * - a save with no clear answer may have saved, so the page says so, closes the pop-up and reads the tiers again;
 * - every tier write stays off until that read lands, and an answer never lands on a pop-up opened since.
 * Runs on the app's own query client, with only the retry delay zeroed.
 */
import { QueryClientProvider, type QueryClient } from "@tanstack/react-query";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import {
  ADMIN_V2_MEMBERSHIP_TIER_REVENUECAT_CODE,
  ADMIN_V2_MEMBERSHIP_TIER_REVENUECAT_OFF_MESSAGE,
} from "@gogocash/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({
  getMembershipStats: vi.fn(),
  getMembershipTiers: vi.fn(),
  getMembershipUsers: vi.fn(),
  deleteMembershipTier: vi.fn(),
}));
const tierApi = vi.hoisted(() => ({
  createTier: vi.fn(),
  updateTier: vi.fn(),
}));
const toasts = vi.hoisted(() => ({ error: vi.fn(), success: vi.fn() }));

vi.mock("@/lib/api/adminModulesApi", () => api);
vi.mock("@/redesign/membership/membershipApi", () => tierApi);
// A head-office Super Admin: only one may add, edit or delete a tier (#5547).
vi.mock("@/hooks/usePermissions", () => ({
  usePermissions: () => ({ apiRole: "superadmin", canMutateThbList: true }),
}));
vi.mock("react-hot-toast", () => ({ default: toasts }));

import MembershipManagement from "./MembershipManagement";
import { makeQueryClient } from "@/lib/query/queryClient";

const UNCONFIRMED =
  "We could not confirm the save, so it may have been saved. The list is read again: check the tier before you save it again.";
const REFUSED =
  "Not saved: the server refused it without saying why. Ask an administrator.";
const TRY_AGAIN =
  "Couldn't save the membership tier. Please try again, or contact an administrator if it continues.";

/** A tier as the classic read maps it, with the stored amounts. */
function tier(id: string, name: string, price: number) {
  return {
    id,
    name,
    description: "",
    monthlyPrice: price,
    annualPrice: 0,
    color: "#16a34a",
    icon: "star",
    benefits: [],
    cashbackRate: 0,
    maxCashbackPerMonth: 0,
    isActive: true,
    memberCount: 0,
    storedPrice: price,
    storedCashbackRate: 0,
  };
}

const PLUS = tier("tier-plus", "GoGoPass Plus", 49);
const BASIC = tier("tier-basic", "Basic", 0);

/** House rule 2: the app's own client; only the retry delay is zeroed. */
function testClient(): QueryClient {
  const client = makeQueryClient();
  const defaults = client.getDefaultOptions();
  client.setDefaultOptions({
    ...defaults,
    queries: { ...defaults.queries, retryDelay: 0 },
  });
  return client;
}

function renderScreen() {
  return render(
    <QueryClientProvider client={testClient()}>
      <MembershipManagement />
    </QueryClientProvider>,
  );
}

/** The admin client rejects with the response: `{ status, data }`. */
function refusal(status: number, data: unknown) {
  return {
    status,
    data:
      typeof data === "object" && data !== null
        ? { statusCode: status, ...data }
        : data,
  };
}

/** A promise the test settles by hand. */
function pending<T>() {
  let settle: {
    resolve: (value: T) => void;
    reject: (error: unknown) => void;
  } = { resolve: () => {}, reject: () => {} };
  const promise = new Promise<T>((resolve, reject) => {
    settle = { resolve, reject };
  });
  return { promise, ...settle };
}

function card(name: string): HTMLElement {
  const title = screen.getByRole("heading", { level: 3, name });
  return title.closest("div.rounded-2xl") as HTMLElement;
}

/** Edit the tier, once writes are on, untick Active and press Save. */
async function turnTheTierOff() {
  const edit = await screen.findByRole("button", { name: "Edit" });
  await waitFor(() => expect(edit).not.toHaveAttribute("aria-disabled"));
  fireEvent.click(edit);
  fireEvent.click(await screen.findByRole("checkbox", { name: "Active" }));
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  await waitFor(() => expect(tierApi.updateTier).toHaveBeenCalledTimes(1));
  expect(tierApi.updateTier.mock.calls[0]?.[0]).toBe("tier-plus");
  expect(tierApi.updateTier.mock.calls[0]?.[1]).toMatchObject({
    is_active: false,
  });
  expect(tierApi.updateTier.mock.calls[0]?.[1]).not.toHaveProperty("isActive");
}

function heading(): HTMLElement {
  return screen.getByRole("heading", { name: "Membership tiers" });
}

beforeEach(() => {
  api.getMembershipStats.mockResolvedValue({
    totalActiveMembers: 0,
    newThisMonth: 0,
    churnRate: null,
    revenueMtd: null,
  });
  api.getMembershipTiers.mockResolvedValue([PLUS]);
  api.getMembershipUsers.mockResolvedValue({
    data: [],
    page: 1,
    totalPages: 0,
    total: 0,
    limit: 10,
  });
  tierApi.updateTier.mockResolvedValue(undefined);
  tierApi.createTier.mockResolvedValue(undefined);
  vi.stubGlobal(
    "confirm",
    vi.fn(() => true),
  );
});

afterEach(() => {
  cleanup();
  // Reset, not clear: a queued answer a failed test left must not reach the
  // next test.
  vi.resetAllMocks();
  vi.unstubAllGlobals();
});

describe("MembershipManagement tier save refusals (#5535)", () => {
  it("shows the server's words in the pop-up when it refuses to turn Off the tier RevenueCat maps, focuses them, and keeps the pop-up open", async () => {
    tierApi.updateTier.mockRejectedValueOnce(
      refusal(409, {
        message: ADMIN_V2_MEMBERSHIP_TIER_REVENUECAT_OFF_MESSAGE,
        code: ADMIN_V2_MEMBERSHIP_TIER_REVENUECAT_CODE,
      }),
    );
    renderScreen();
    await turnTheTierOff();

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toBe(
      ADMIN_V2_MEMBERSHIP_TIER_REVENUECAT_OFF_MESSAGE,
    );
    expect(screen.getByRole("dialog", { name: "Tier" }).contains(alert)).toBe(
      true,
    );
    await waitFor(() => expect(document.activeElement).toBe(alert));
    expect(alert).toHaveAttribute("tabindex", "-1");
    expect(toasts.error).not.toHaveBeenCalled();
    expect(toasts.success).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Save" })).toBeTruthy();
    // A refusal saved nothing: the tiers are not read again.
    expect(api.getMembershipTiers).toHaveBeenCalledTimes(1);
  });

  it("shows the server's words for any other refusal below 500", async () => {
    tierApi.updateTier.mockRejectedValueOnce(
      refusal(400, { message: "price must not be less than 0" }),
    );
    renderScreen();
    await turnTheTierOff();

    expect((await screen.findByRole("alert")).textContent).toBe(
      "price must not be less than 0",
    );
  });

  // House rule 11: retrying cannot change a refusal, so one with no words
  // offers no retry; a timeout or a rate limit may pass on another try.
  it.each([
    [
      "an edge page's 403 with no words",
      refusal(403, "<html>Access denied</html>"),
      REFUSED,
    ],
    ["a 400 with no message", refusal(400, {}), REFUSED],
    ["a rate limit with no words", refusal(429, {}), TRY_AGAIN],
    ["a 408 timeout with no words", refusal(408, {}), TRY_AGAIN],
  ])("says what fits for %s", async (_label, rejection, words) => {
    tierApi.updateTier.mockRejectedValueOnce(rejection);
    renderScreen();
    await turnTheTierOff();

    expect((await screen.findByRole("alert")).textContent).toBe(words);
  });

  it("moves focus to the words again when the same refusal comes back after another Save", async () => {
    const off = refusal(409, {
      message: ADMIN_V2_MEMBERSHIP_TIER_REVENUECAT_OFF_MESSAGE,
      code: ADMIN_V2_MEMBERSHIP_TIER_REVENUECAT_CODE,
    });
    tierApi.updateTier.mockRejectedValueOnce(off).mockRejectedValueOnce(off);
    renderScreen();
    await turnTheTierOff();
    const first = await screen.findByRole("alert");
    await waitFor(() => expect(document.activeElement).toBe(first));

    const save = screen.getByRole("button", { name: "Save" });
    save.focus();
    fireEvent.click(save);
    await waitFor(() => expect(tierApi.updateTier).toHaveBeenCalledTimes(2));
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByRole("alert")),
    );
  });

  // The API's filter answers an unexpected failure with this envelope
  // (sanitised-exception.filter.ts): it may have saved (#5547, house rule 9).
  it.each([
    [
      "the API's 500 envelope",
      refusal(500, {
        message: "Internal server error",
        timestamp: "2026-11-05T08:00:00.000Z",
        path: "/admin/membership/tiers/tier-plus",
      }),
    ],
    ["a 500 with no words", refusal(500, {})],
    [
      "a network failure",
      new Error(
        "Couldn't reach the server. Check your connection and try again.",
      ),
    ],
  ])(
    "says %s may have saved, closes the pop-up, reads the tiers again, and moves focus to the tiers heading (#5547)",
    async (_label, rejection) => {
      tierApi.updateTier.mockRejectedValueOnce(rejection);
      renderScreen();
      await turnTheTierOff();

      await waitFor(() =>
        expect(toasts.error).toHaveBeenCalledWith(UNCONFIRMED),
      );
      expect(toasts.error).toHaveBeenCalledTimes(1);
      expect(toasts.success).not.toHaveBeenCalled();
      expect(screen.queryByRole("dialog")).toBeNull();
      await waitFor(() =>
        expect(api.getMembershipTiers).toHaveBeenCalledTimes(2),
      );
      await waitFor(() => expect(document.activeElement).toBe(heading()));
      expect(document.activeElement).not.toBe(document.body);
    },
  );

  it("when the tiers cannot be read again after a 502, the error view takes focus, never <body> (#5547)", async () => {
    tierApi.updateTier.mockRejectedValueOnce(refusal(502, {}));
    renderScreen();
    await screen.findByRole("button", { name: "Edit" });
    // From here on every tiers read fails, the retries included.
    api.getMembershipTiers.mockRejectedValue(refusal(503, {}));
    await turnTheTierOff();

    await waitFor(() => expect(toasts.error).toHaveBeenCalledWith(UNCONFIRMED));
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Could not load membership");
    const view = alert.parentElement!;
    await waitFor(() => expect(document.activeElement).toBe(view));
    expect(view).toHaveAttribute("tabindex", "-1");
  });
});

describe("MembershipManagement tier write lock (#5547, house rule 3)", () => {
  it("after a 502, keeps Add, Edit and Delete off until the held read lands, and ignores a press", async () => {
    renderScreen();
    const reread = pending<(typeof PLUS)[]>();
    tierApi.updateTier.mockRejectedValueOnce(refusal(502, {}));
    // The read after the failed save is held; it brings the landed price.
    await screen.findByRole("button", { name: "Edit" });
    api.getMembershipTiers.mockImplementationOnce(() => reread.promise);
    await turnTheTierOff();

    await waitFor(() => expect(toasts.error).toHaveBeenCalledWith(UNCONFIRMED));
    await waitFor(() =>
      expect(api.getMembershipTiers).toHaveBeenCalledTimes(2),
    );
    for (const name of ["+ Add tier", "Edit", "Delete"]) {
      expect(screen.getByRole("button", { name }), name).toHaveAttribute(
        "aria-disabled",
        "true",
      );
    }
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    fireEvent.click(screen.getByRole("button", { name: "+ Add tier" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Delete" }));
    expect(confirm).not.toHaveBeenCalled();
    expect(api.deleteMembershipTier).not.toHaveBeenCalled();

    await act(async () => {
      reread.resolve([{ ...PLUS, isActive: false }]);
    });
    const edit = screen.getByRole("button", { name: "Edit" });
    await waitFor(() => expect(edit).not.toHaveAttribute("aria-disabled"));
    fireEvent.click(edit);
    // Opened from the read that landed.
    expect(screen.getByRole("checkbox", { name: "Active" })).not.toBeChecked();
  });

  it("a double click on Save sends one write", async () => {
    const answer = pending<undefined>();
    tierApi.updateTier.mockImplementationOnce(() => answer.promise);
    renderScreen();
    const edit = await screen.findByRole("button", { name: "Edit" });
    await waitFor(() => expect(edit).not.toHaveAttribute("aria-disabled"));
    fireEvent.click(edit);
    fireEvent.change(screen.getByLabelText("Monthly THB"), {
      target: { value: "59" },
    });
    const save = screen.getByRole("button", { name: "Save" });
    fireEvent.click(save);
    fireEvent.click(save);
    await waitFor(() => expect(save).toHaveAttribute("aria-disabled", "true"));
    fireEvent.click(save);

    await act(async () => {
      answer.resolve(undefined);
    });
    await waitFor(() => expect(toasts.success).toHaveBeenCalledWith("Saved"));
    expect(tierApi.updateTier).toHaveBeenCalledTimes(1);
  });

  it("open A, save, open B, resolve A: B is unchanged", async () => {
    api.getMembershipTiers.mockResolvedValue([PLUS, BASIC]);
    const answer = pending<undefined>();
    tierApi.updateTier.mockImplementationOnce(() => answer.promise);
    renderScreen();
    const editA = await within(
      await waitFor(() => card("GoGoPass Plus")),
    ).findByRole("button", { name: "Edit" });
    await waitFor(() => expect(editA).not.toHaveAttribute("aria-disabled"));
    fireEvent.click(editA);
    fireEvent.change(screen.getByLabelText("Monthly THB"), {
      target: { value: "59" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(tierApi.updateTier).toHaveBeenCalledTimes(1));

    // A's pop-up is closed while its save runs, and B is pressed: writes
    // are off, so B does not open.
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    const editB = within(card("Basic")).getByRole("button", { name: "Edit" });
    expect(editB).toHaveAttribute("aria-disabled", "true");
    fireEvent.click(editB);
    expect(screen.queryByRole("dialog")).toBeNull();

    // A's answer comes back: it opens, closes and fills no pop-up.
    await act(async () => {
      answer.resolve(undefined);
    });
    await waitFor(() => expect(toasts.success).toHaveBeenCalledWith("Saved"));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(tierApi.updateTier).toHaveBeenCalledTimes(1);
    expect(tierApi.updateTier.mock.calls[0]?.[0]).toBe("tier-plus");

    // Once the read lands, B opens with its own values.
    await waitFor(() => expect(editB).not.toHaveAttribute("aria-disabled"));
    fireEvent.click(editB);
    expect(screen.getByLabelText("Name")).toHaveValue("Basic");
    expect(screen.getByLabelText("Monthly THB")).toHaveValue("0");
  });

  it("a refusal that comes back after its pop-up closed shows as a toast", async () => {
    const answer = pending<undefined>();
    tierApi.updateTier.mockImplementationOnce(() => answer.promise);
    renderScreen();
    const edit = await screen.findByRole("button", { name: "Edit" });
    await waitFor(() => expect(edit).not.toHaveAttribute("aria-disabled"));
    fireEvent.click(edit);
    fireEvent.click(screen.getByRole("checkbox", { name: "Active" }));
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(tierApi.updateTier).toHaveBeenCalledTimes(1));
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

    await act(async () => {
      answer.reject(
        refusal(409, {
          message: ADMIN_V2_MEMBERSHIP_TIER_REVENUECAT_OFF_MESSAGE,
          code: ADMIN_V2_MEMBERSHIP_TIER_REVENUECAT_CODE,
        }),
      );
    });
    await waitFor(() =>
      expect(toasts.error).toHaveBeenCalledWith(
        ADMIN_V2_MEMBERSHIP_TIER_REVENUECAT_OFF_MESSAGE,
      ),
    );
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
  });
});
