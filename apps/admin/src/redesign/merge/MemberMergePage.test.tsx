// @vitest-environment happy-dom
import {
  ADMIN_V2_MEMBER_MERGE_BOTH_PASS_MESSAGE,
  ADMIN_V2_MEMBER_MERGE_ENTITLEMENT_ID,
  ADMIN_V2_MEMBER_MERGE_ERASED_MESSAGE,
  ADMIN_V2_MEMBER_MERGE_FORBIDDEN_MESSAGE,
  ADMIN_V2_MEMBER_MERGE_NOT_FOUND_MESSAGE,
  ADMIN_V2_MEMBER_MERGE_PREVIEW_ACTION,
  adminV2MemberMergeFrozenMessage,
  type AdminV2MemberLookupHit,
  type AdminV2MemberLookupResponse,
  type AdminV2MemberMergeAccount,
  type AdminV2MemberMergePreviewResponse,
} from "@gogocash/contracts";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  mergeMemberAccounts,
  previewMemberMerge,
} from "@/lib/api/adminV2MemberMergeApi";
import { lookupMember } from "@/lib/api/adminV2SharedApi";
import { makeQueryClient } from "@/lib/query/queryClient";

import { formatDateTimeLine } from "../format";
import { memberLinks } from "../member/memberLinks";

import MemberMergePage from "./MemberMergePage";

vi.mock("@/lib/api/adminV2SharedApi", () => ({ lookupMember: vi.fn() }));
vi.mock("@/lib/api/adminV2MemberMergeApi", () => ({
  previewMemberMerge: vi.fn(),
  mergeMemberAccounts: vi.fn(),
}));

const lookup = vi.mocked(lookupMember);
const previewCall = vi.mocked(previewMemberMerge);
const writeCall = vi.mocked(mergeMemberAccounts);

const NOT_FOUND =
  "No member with this member ID, email or phone. Check it and try again.";
const AMBIGUOUS =
  "More than one member matches this. Search by member ID instead.";

const OTHER_ID = "665f0c0ffee00000000000a1";

const HIT: AdminV2MemberLookupHit = {
  userId: OTHER_ID,
  name: { displayName: "ben.lee", source: "username" },
  status: "active",
  walletFrozen: false,
  walletFrozenAt: null,
  matchedBy: "email",
};

function found(member: AdminV2MemberLookupHit): AdminV2MemberLookupResponse {
  return { member, ambiguous: false };
}

function account(
  overrides: Partial<AdminV2MemberMergeAccount>,
): AdminV2MemberMergeAccount {
  return {
    userId: "u0",
    name: "Member",
    email: null,
    phone: null,
    signInMethods: [],
    memberSince: "2024-01-01T00:00:00.000Z",
    lastLogin: null,
    walletBalance: 0,
    conversions: 0,
    friendsInvited: 0,
    withdrawals: 0,
    pendingWithdrawals: 0,
    questPoints: 0,
    payoutMethods: 0,
    membership: "none",
    creditScore: 0,
    walletFrozen: false,
    walletFrozenBy: null,
    walletFrozenAt: null,
    gogopass: null,
    mergedInto: null,
    deletion: "none",
    ...overrides,
  };
}

// The mock's u1 and u4 stories (mockAdminV2MemberMerge.ts), reached through
// the lookup's 24-character id because the lookup takes no `u…` ids.
const ALICE = account({
  userId: "u1",
  name: "Alice Smith",
  email: "alice.merge@example.com",
  phone: "+66812345001",
  signInMethods: ["email", "google"],
  walletBalance: 1375.5,
  conversions: 4,
  friendsInvited: 2,
  withdrawals: 1,
  questPoints: 120,
  payoutMethods: 1,
  membership: "Basic",
  creditScore: 200,
  gogopass: {
    entitlementId: ADMIN_V2_MEMBER_MERGE_ENTITLEMENT_ID,
    active: true,
    renews: true,
    renewsAt: "2027-01-15T00:00:00.000Z",
    store: "app_store",
  },
});
const BEN = account({
  userId: OTHER_ID,
  name: "Ben Lee",
  email: "ben.merge@example.com",
  phone: "+66812345004",
  signInMethods: ["phone", "line"],
  walletBalance: 10.23,
  conversions: 1,
  friendsInvited: 3,
  withdrawals: 2,
  pendingWithdrawals: 1,
  questPoints: 15,
  payoutMethods: 2,
  membership: "Basic",
  creditScore: 480,
});
const NOK = account({
  userId: OTHER_ID,
  name: "Nok P.",
  walletFrozen: true,
  walletFrozenBy: "krit.n",
  walletFrozenAt: "2026-10-11T04:00:00.000Z",
  membership: "Basic",
});

function sheet(
  other: AdminV2MemberMergeAccount,
  extra: Partial<AdminV2MemberMergePreviewResponse> = {},
): AdminV2MemberMergePreviewResponse {
  return {
    member: ALICE,
    other,
    same: ["membership"],
    blocked: null,
    readAction: ADMIN_V2_MEMBER_MERGE_PREVIEW_ACTION,
    ...extra,
  };
}

/** What the admin axios client rejects with: the response, `{ status, data }`. */
function refusal(status: number, message: string) {
  return { status, data: { statusCode: status, message } };
}

beforeEach(() => {
  // Only the timers: the lookup's typing pause and React Query's tick.
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  lookup.mockReset();
  previewCall.mockReset();
  writeCall.mockReset();
  vi.stubEnv("NEXT_PUBLIC_API_URL", "");
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

/**
 * The app's own query client by default (`refetchOnMount: false`, a 2 minute
 * `staleTime` and a 30 minute cache), so a revisit or a refetch behaves here
 * as it does in the browser.
 */
function renderPage(userId = "u1", client: QueryClient = makeQueryClient()) {
  return render(
    <QueryClientProvider client={client}>
      <MemberMergePage
        userId={userId}
        from={null}
        heading="Alice Smith"
        chip={{ initials: "AS", text: "Alice Smith · alice.s" }}
        links={memberLinks(userId, null, false)}
      />
    </QueryClientProvider>,
  );
}

/** Lets time pass, then lets every reply that is already there land. */
async function flush(ms = 0) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
  for (let pass = 0; pass < 4; pass += 1) {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10);
    });
  }
}

/** Types into Find and waits out the lookup's 400ms pause. */
async function find(text: string) {
  fireEvent.change(screen.getByRole("textbox", { name: "Other account" }), {
    target: { value: text },
  });
  await flush(400);
}

const compare = () =>
  screen.getByRole("table", { name: "Compare the two accounts" });
const keep = (name: string) =>
  screen.getByRole("radio", { name: `Keep this account: ${name}` });
const afterBox = () =>
  screen
    .getByRole("heading", { level: 2, name: "After the merge" })
    .closest("section") as HTMLElement;

describe("MemberMergePage > board 10A, Merge two accounts", () => {
  it("compare and swap > every fact side by side, Same on both, the profile member kept until Swap", async () => {
    lookup.mockResolvedValue(found(HIT));
    previewCall.mockResolvedValue(sheet(BEN));
    renderPage();
    expect(
      screen.getByRole("heading", { level: 1, name: "Merge two accounts" }),
    ).toBeTruthy();
    await find("ben.merge@example.com");
    expect(previewCall).toHaveBeenCalledTimes(1);
    expect(previewCall).toHaveBeenCalledWith("u1", OTHER_ID);
    const table = compare();
    expect(within(table).getAllByRole("rowheader")).toHaveLength(16);
    expect(within(table).getAllByText("Same on both")).toHaveLength(1);
    expect(
      within(table).getByRole("button", {
        name: "Copy user ID of Alice Smith",
      }),
    ).toBeTruthy();
    expect(
      within(table).getByRole("button", { name: "Copy user ID of Ben Lee" }),
    ).toBeTruthy();
    expect(within(table).getByText(OTHER_ID).className).toContain(
      "font-ggc-mono",
    );
    expect((keep("Alice Smith") as HTMLInputElement).checked).toBe(true);
    expect((keep("Ben Lee") as HTMLInputElement).checked).toBe(false);

    const swap = screen.getByRole("button", {
      name: "Swap which account to keep",
    });
    expect(swap.className).toContain("h-9");
    fireEvent.click(swap);
    expect((keep("Ben Lee") as HTMLInputElement).checked).toBe(true);
    expect(
      within(afterBox()).getByText(
        /^Everything from Alice Smith moves into Ben Lee\./,
      ),
    ).toBeTruthy();

    fireEvent.click(keep("Alice Smith"));
    expect((keep("Alice Smith") as HTMLInputElement).checked).toBe(true);
    expect(previewCall).toHaveBeenCalledTimes(1);
    expect(writeCall).not.toHaveBeenCalled();
  });

  it("After the merge > the green box adds the balance to 1,385.73 THB and says the other account closes", async () => {
    lookup.mockResolvedValue(found(HIT));
    previewCall.mockResolvedValue(sheet(BEN));
    renderPage();
    await find("ben.merge@example.com");
    const box = afterBox();
    expect(box.className).toContain("bg-ggc-accent-tint");
    expect(within(box).getByText("1,385.73 THB")).toBeTruthy();
    expect(within(box).getByText("Email, Phone, LINE, Google")).toBeTruthy();
    expect(
      within(box).getByText("Alice Smith keeps their GoGoPass."),
    ).toBeTruthy();
    expect(
      within(box).getByText(
        "Ben Lee's account closes. Nobody can sign in to it, and its records stay for audit.",
      ),
    ).toBeTruthy();
  });

  it("loading > a StateBlock while the preview loads", async () => {
    lookup.mockResolvedValue(found(HIT));
    previewCall.mockReturnValue(new Promise(() => {}));
    renderPage();
    await find("ben.merge@example.com");
    expect(screen.getByText("Loading the two accounts")).toBeTruthy();
    expect(screen.queryByRole("table")).toBeNull();
  });
});

describe("MemberMergePage > find (step 1, board 10B)", () => {
  it("10B > no member found: the board's words, and no preview", async () => {
    lookup.mockResolvedValue({ member: null, ambiguous: false });
    renderPage();
    await find("nobody@example.com");
    expect(screen.getByText(NOT_FOUND)).toBeTruthy();
    expect(previewCall).not.toHaveBeenCalled();
    expect(screen.queryByRole("table")).toBeNull();
  });

  it("several hits > search by member ID instead, and no preview", async () => {
    lookup.mockResolvedValue({ member: null, ambiguous: true });
    renderPage();
    await find("Twin@Example.com");
    expect(screen.getByText(AMBIGUOUS)).toBeTruthy();
    expect(previewCall).not.toHaveBeenCalled();
  });

  it("the profile member itself > Choose two different accounts, and no preview", async () => {
    lookup.mockResolvedValue(
      found({ ...HIT, userId: "665F0C0FFEE00000000000A9" }),
    );
    renderPage("665f0c0ffee00000000000a9");
    await find("alice.merge@example.com");
    expect(screen.getByRole("alert").textContent).toBe(
      "Choose two different accounts.",
    );
    expect(previewCall).not.toHaveBeenCalled();
    expect(screen.queryByRole("table")).toBeNull();
  });
});

describe("MemberMergePage > board 10C, blocked", () => {
  it("wallet frozen > Freeze pill on that side, the sentence, who froze it and when, a link to them", async () => {
    lookup.mockResolvedValue(
      found({ ...HIT, name: { displayName: "nok.p", source: "username" } }),
    );
    previewCall.mockResolvedValue(
      sheet(NOK, {
        blocked: {
          code: "wallet_frozen",
          message: adminV2MemberMergeFrozenMessage("Nok P."),
          userId: OTHER_ID,
        },
      }),
    );
    renderPage();
    await find("nok@example.com");
    const frozenRow = within(compare())
      .getByRole("rowheader", { name: "Wallet frozen" })
      .closest("tr") as HTMLElement;
    const cells = within(frozenRow).getAllByRole("cell");
    expect(within(cells[0]).queryByText("Freeze")).toBeNull();
    expect(within(cells[2]).getByText("Freeze")).toBeTruthy();
    const box = screen.getByRole("alert");
    expect(box.className).toContain("bg-ggc-danger-soft");
    expect(
      within(box).getByText("Can't merge: Nok P.'s wallet is frozen."),
    ).toBeTruthy();
    expect(within(box).getByText("krit.n")).toBeTruthy();
    expect(
      within(box).getByText(formatDateTimeLine("2026-10-11T04:00:00.000Z")),
    ).toBeTruthy();
    expect(
      within(box)
        .getByRole("link", { name: "Open Nok P." })
        .getAttribute("href"),
    ).toBe(`/withdraw/${OTHER_ID}`);
    expect(
      screen.queryByRole("heading", { name: "After the merge" }),
    ).toBeNull();
  });

  it("both GoGoPass > the rule's words in the same red box, no After box", async () => {
    lookup.mockResolvedValue(found(HIT));
    previewCall.mockResolvedValue(
      sheet(BEN, {
        blocked: {
          code: "both_gogopass",
          message: ADMIN_V2_MEMBER_MERGE_BOTH_PASS_MESSAGE,
          userId: null,
        },
      }),
    );
    renderPage();
    await find("ben.merge@example.com");
    expect(screen.getByRole("alert").textContent).toBe(
      ADMIN_V2_MEMBER_MERGE_BOTH_PASS_MESSAGE,
    );
    expect(
      screen.queryByRole("heading", { name: "After the merge" }),
    ).toBeNull();
  });

  it("other block codes > blocked.message as sent", async () => {
    lookup.mockResolvedValue(found(HIT));
    previewCall.mockResolvedValue(
      sheet(BEN, {
        blocked: {
          code: "erased",
          message: ADMIN_V2_MEMBER_MERGE_ERASED_MESSAGE,
          userId: OTHER_ID,
        },
      }),
    );
    renderPage();
    await find("ben.merge@example.com");
    expect(screen.getByRole("alert").textContent).toBe(
      ADMIN_V2_MEMBER_MERGE_ERASED_MESSAGE,
    );
    expect(screen.queryByText("Freeze")).toBeNull();
  });
});

describe("MemberMergePage > a preview the server refuses or fails", () => {
  it("500 > Could not load, the reason, and Try again reads it again", async () => {
    lookup.mockResolvedValue(found(HIT));
    previewCall.mockRejectedValueOnce(refusal(500, "Internal server error"));
    previewCall.mockResolvedValueOnce(sheet(BEN));
    renderPage();
    await find("ben.merge@example.com");
    const box = screen.getByRole("alert");
    expect(
      within(box).getByText("Could not load the two accounts"),
    ).toBeTruthy();
    expect(within(box).getByText("Internal server error")).toBeTruthy();
    fireEvent.click(within(box).getByRole("button", { name: "Try again" }));
    await flush();
    expect(previewCall).toHaveBeenCalledTimes(2);
    expect(compare()).toBeTruthy();
  });

  it("404 > its message as sent", async () => {
    lookup.mockResolvedValue(found(HIT));
    previewCall.mockRejectedValue(
      refusal(404, ADMIN_V2_MEMBER_MERGE_NOT_FOUND_MESSAGE),
    );
    renderPage();
    await find("noname@example.com");
    expect(screen.getByRole("alert").textContent).toBe(
      ADMIN_V2_MEMBER_MERGE_NOT_FOUND_MESSAGE,
    );
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
  });

  it("403 > the server's sentence as sent", async () => {
    lookup.mockResolvedValue(found(HIT));
    previewCall.mockRejectedValue(
      refusal(403, ADMIN_V2_MEMBER_MERGE_FORBIDDEN_MESSAGE),
    );
    renderPage();
    await find("ben.merge@example.com");
    expect(screen.getByRole("alert").textContent).toBe(
      ADMIN_V2_MEMBER_MERGE_FORBIDDEN_MESSAGE,
    );
  });

  it.each([
    [408, "Request timed out"],
    [429, "Too many requests. Wait a moment and try again."],
  ])(
    "%i > it clears on its own, so Could not load with Try again",
    async (status, message) => {
      lookup.mockResolvedValue(found(HIT));
      previewCall.mockRejectedValueOnce(refusal(status, message));
      previewCall.mockResolvedValueOnce(sheet(BEN));
      renderPage();
      await find("ben.merge@example.com");
      const box = screen.getByRole("alert");
      expect(
        within(box).getByText("Could not load the two accounts"),
      ).toBeTruthy();
      expect(within(box).getByText(message)).toBeTruthy();
      fireEvent.click(within(box).getByRole("button", { name: "Try again" }));
      await flush();
      expect(previewCall).toHaveBeenCalledTimes(2);
      expect(compare()).toBeTruthy();
    },
  );
});

describe("MemberMergePage > one read per pair per visit (a logged personal-data read)", () => {
  const UNFROZEN = account({
    ...NOK,
    walletFrozen: false,
    walletFrozenBy: null,
    walletFrozenAt: null,
  });
  const FROZEN_BLOCK = {
    code: "wallet_frozen" as const,
    message: adminV2MemberMergeFrozenMessage("Nok P."),
    userId: OTHER_ID,
  };

  it("a second visit reads the preview again, so an unfreeze since the first shows", async () => {
    const client = makeQueryClient();
    lookup.mockResolvedValue(found(HIT));
    previewCall.mockResolvedValueOnce(sheet(NOK, { blocked: FROZEN_BLOCK }));
    const first = renderPage("u1", client);
    await find("nok@example.com");
    expect(
      screen.getByText("Can't merge: Nok P.'s wallet is frozen."),
    ).toBeTruthy();
    first.unmount();

    previewCall.mockResolvedValueOnce(sheet(UNFROZEN));
    renderPage("u1", client);
    await find("nok@example.com");
    expect(previewCall).toHaveBeenCalledTimes(2);
    expect(
      screen.queryByText("Can't merge: Nok P.'s wallet is frozen."),
    ).toBeNull();
    expect(
      within(afterBox()).getByText(
        /^Everything from Nok P\. moves into Alice Smith\./,
      ),
    ).toBeTruthy();
  });

  it("a second visit after a new freeze > the 10C block shows", async () => {
    const client = makeQueryClient();
    lookup.mockResolvedValue(found(HIT));
    previewCall.mockResolvedValueOnce(sheet(UNFROZEN));
    const first = renderPage("u1", client);
    await find("nok@example.com");
    expect(afterBox()).toBeTruthy();
    first.unmount();

    previewCall.mockResolvedValueOnce(sheet(NOK, { blocked: FROZEN_BLOCK }));
    renderPage("u1", client);
    await find("nok@example.com");
    expect(previewCall).toHaveBeenCalledTimes(2);
    expect(
      screen.getByText("Can't merge: Nok P.'s wallet is frozen."),
    ).toBeTruthy();
  });

  it.each([
    ["the app's query client", makeQueryClient],
    ["the library's defaults", () => new QueryClient()],
  ])(
    "within one visit, %s > swap, a radio, focus, reconnect and finding the pair again send no second read",
    async (_name, makeClient) => {
      lookup.mockResolvedValue(found(HIT));
      previewCall.mockResolvedValue(sheet(BEN));
      renderPage("u1", makeClient());
      await find("ben.merge@example.com");
      fireEvent.click(
        screen.getByRole("button", { name: "Swap which account to keep" }),
      );
      fireEvent.click(keep("Alice Smith"));
      await act(async () => {
        window.dispatchEvent(new Event("visibilitychange"));
        window.dispatchEvent(new Event("focus"));
        window.dispatchEvent(new Event("offline"));
        window.dispatchEvent(new Event("online"));
      });
      await flush(5 * 60 * 1000);
      await find("ben");
      expect(screen.queryByRole("table")).toBeNull();
      await find("ben.merge@example.com");
      expect(compare()).toBeTruthy();
      expect(previewCall).toHaveBeenCalledTimes(1);
    },
  );
});

describe("MemberMergePage > a new account found", () => {
  it("keep starts again on the profile member for the new pair", async () => {
    const CAROL_ID = "665f0c0ffee00000000000c3";
    const carol = account({ userId: CAROL_ID, name: "Carol Tan" });
    lookup.mockImplementation(async (q: string) =>
      q.startsWith("carol")
        ? found({
            ...HIT,
            userId: CAROL_ID,
            name: { displayName: "carol.t", source: "username" },
          })
        : found(HIT),
    );
    previewCall.mockImplementation(
      async (_userId: string, otherUserId: string) =>
        otherUserId === CAROL_ID ? sheet(carol) : sheet(BEN),
    );
    renderPage();
    await find("ben.merge@example.com");
    fireEvent.click(
      screen.getByRole("button", { name: "Swap which account to keep" }),
    );
    expect((keep("Ben Lee") as HTMLInputElement).checked).toBe(true);
    await find("carol@example.com");
    expect((keep("Alice Smith") as HTMLInputElement).checked).toBe(true);
    expect((keep("Carol Tan") as HTMLInputElement).checked).toBe(false);
    expect(
      within(afterBox()).getByText(
        /^Everything from Carol Tan moves into Alice Smith\./,
      ),
    ).toBeTruthy();
  });
});

describe("MemberMergePage > a real API before #4336", () => {
  it("find works, the compare sheet waits on the server, and no preview or write is sent", async () => {
    vi.stubEnv("NEXT_PUBLIC_API_URL", "https://api.example.com");
    lookup.mockResolvedValue(found(HIT));
    renderPage();
    await find("ben.merge@example.com");
    expect(lookup).toHaveBeenCalledWith("ben.merge@example.com");
    expect(screen.getByText("Member found by email.")).toBeTruthy();
    expect(screen.getByText("Waiting on the server")).toBeTruthy();
    expect(previewCall).not.toHaveBeenCalled();
    expect(writeCall).not.toHaveBeenCalled();
    expect(
      screen.queryByRole("heading", { name: "After the merge" }),
    ).toBeNull();
  });
});

describe("MemberMergePage > every control has a name", () => {
  it("the find box, both radios, swap and both copy buttons", async () => {
    lookup.mockResolvedValue(found(HIT));
    previewCall.mockResolvedValue(sheet(BEN));
    renderPage();
    await find("ben.merge@example.com");
    for (const control of [
      ...screen.getAllByRole("button"),
      ...screen.getAllByRole("radio"),
      ...screen.getAllByRole("textbox"),
    ]) {
      expect(
        control.getAttribute("aria-label") ||
          control.textContent?.trim() ||
          (control.id &&
            document.querySelector(`label[for="${control.id}"]`)?.textContent),
      ).toBeTruthy();
    }
  });
});
