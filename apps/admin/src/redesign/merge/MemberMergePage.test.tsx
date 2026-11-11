// @vitest-environment happy-dom
import {
  ADMIN_V2_MEMBER_MERGE_ACTIVITY_ACTION,
  ADMIN_V2_MEMBER_MERGE_BOTH_PASS_MESSAGE,
  ADMIN_V2_MEMBER_MERGE_ENTITLEMENT_ID,
  ADMIN_V2_MEMBER_MERGE_ERASED_MESSAGE,
  ADMIN_V2_MEMBER_MERGE_FORBIDDEN_MESSAGE,
  ADMIN_V2_MEMBER_MERGE_MYCASHBACK_HQ_ONLY_CODE,
  ADMIN_V2_MEMBER_MERGE_MYCASHBACK_HQ_ONLY_MESSAGE,
  ADMIN_V2_MEMBER_MERGE_NOT_FOUND_MESSAGE,
  ADMIN_V2_MEMBER_MERGE_OFF_MESSAGE,
  ADMIN_V2_MEMBER_MERGE_PREVIEW_ACTION,
  ADMIN_V2_MEMBER_MERGE_REPLAY_OUT_OF_SCOPE_CODE,
  ADMIN_V2_MEMBER_MERGE_REPLAY_OUT_OF_SCOPE_MESSAGE,
  adminV2MemberMergeFrozenMessage,
  type AdminV2MemberLookupHit,
  type AdminV2MemberLookupResponse,
  type AdminV2MemberMergeAccount,
  type AdminV2MemberMergePreviewResponse,
  type AdminV2MemberMergeRequest,
  type AdminV2MemberMergeResponse,
} from "@gogocash/contracts";
import {
  QueryClient,
  QueryClientProvider,
  useQuery,
} from "@tanstack/react-query";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type MockInstance,
} from "vitest";

import {
  mergeMemberAccounts,
  previewMemberMerge,
} from "@/lib/api/adminV2MemberMergeApi";
import { lookupMember } from "@/lib/api/adminV2SharedApi";
import { makeQueryClient } from "@/lib/query/queryClient";

import { formatDateTimeLine } from "../format";
import { memberLinks } from "../member/memberLinks";

import MemberMergePage from "./MemberMergePage";
import {
  __resetSessionMergeIdsForTest,
  sessionMergeId,
} from "./memberMergeModel";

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
    disabled: false,
    gogopass: null,
    mergedInto: null,
    deletion: "none",
    ...overrides,
  };
}

// The mock's u1 and u4 stories (mockAdminV2MemberMerge.ts), reached through
// the lookup's 24-character id because the lookup takes no `u…` ids. Their
// names are stand-ins: the page shows the API's name as sent. The D3 tests
// below cover the user ID the API sends for an account with no username.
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

let uuid: MockInstance<Crypto["randomUUID"]>;
// The offline test's spy on navigator.onLine. The afterEach restores it, so a
// test that fails before its last line cannot leave the browser offline for
// the tests after it.
let online: MockInstance<() => boolean> | null = null;

beforeEach(() => {
  // Only the timers: the lookup's typing pause and React Query's tick.
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  lookup.mockReset();
  previewCall.mockReset();
  writeCall.mockReset();
  uuid = vi.spyOn(crypto, "randomUUID");
  // The mergeId store lasts for the browser session: start each test empty.
  __resetSessionMergeIdsForTest();
  vi.stubEnv("NEXT_PUBLIC_API_URL", "");
});

afterEach(() => {
  cleanup();
  uuid.mockRestore();
  online?.mockRestore();
  online = null;
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

/**
 * The app's own query client by default (`refetchOnMount: false`, a 2 minute
 * `staleTime` and a 30 minute cache), so a revisit or a refetch behaves here
 * as it does in the browser.
 */
function renderPage(
  userId = "u1",
  client: QueryClient = makeQueryClient(),
  profile: { heading?: string; username?: string | null } = {},
) {
  return render(
    <QueryClientProvider client={client}>
      <MemberMergePage
        userId={userId}
        from={null}
        heading={profile.heading ?? "Alice Smith"}
        username={profile.username}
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
    // The last status is the kit line, already mounted and empty while the
    // preview is still coming back. A line drawn only after the error
    // arrives is the miss #5226 names. Ahead of it: the lookup result, the
    // lookup field's own empty status, and the loading block.
    expect(screen.getAllByRole("status").map((el) => el.textContent)).toEqual([
      "Member found by email.",
      "",
      "Loading the two accounts",
      "",
    ]);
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
  it("500 > Could not load, and Try again reads it again", async () => {
    lookup.mockResolvedValue(found(HIT));
    previewCall.mockRejectedValueOnce(refusal(500, "Internal server error"));
    previewCall.mockResolvedValueOnce(sheet(BEN));
    renderPage();
    await find("ben.merge@example.com");
    const box = screen.getByRole("alert");
    expect(box).toHaveTextContent("Could not load the two accounts.");
    expect(box).toHaveTextContent("Could not load. The server had a problem.");
    expect(box.textContent).not.toContain("Internal server error");
    expect(within(box).queryByRole("button", { name: "Try again" })).toBeNull();
    // The find succeeded: a failed compare leaves the other account in place.
    expect(findBox().disabled).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await flush();
    expect(previewCall).toHaveBeenCalledTimes(2);
    expect(compare()).toBeTruthy();
  });

  it("404 > moved or removed, in the server's words, with no Try again", async () => {
    lookup.mockResolvedValue(found(HIT));
    previewCall.mockRejectedValue(
      refusal(404, ADMIN_V2_MEMBER_MERGE_NOT_FOUND_MESSAGE),
    );
    renderPage();
    await find("noname@example.com");
    const box = screen.getByRole("alert");
    expect(box).toHaveTextContent("Could not load the two accounts.");
    expect(box).toHaveTextContent("It was moved or removed.");
    expect(box).toHaveTextContent(ADMIN_V2_MEMBER_MERGE_NOT_FOUND_MESSAGE);
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
    expect(screen.queryByRole("link", { name: "Back to the list" })).toBeNull();
  });

  it("403 > the server's sentence as sent, with no Try again", async () => {
    lookup.mockResolvedValue(found(HIT));
    previewCall.mockRejectedValue(
      refusal(403, ADMIN_V2_MEMBER_MERGE_FORBIDDEN_MESSAGE),
    );
    renderPage();
    await find("ben.merge@example.com");
    const box = screen.getByRole("alert");
    expect(box).toHaveTextContent("Could not load the two accounts.");
    expect(box).toHaveTextContent(ADMIN_V2_MEMBER_MERGE_FORBIDDEN_MESSAGE);
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
  });

  it("408 > no answer came back, and Try again reads it again", async () => {
    lookup.mockResolvedValue(found(HIT));
    previewCall.mockRejectedValueOnce(refusal(408, "Request timed out"));
    previewCall.mockResolvedValueOnce(sheet(BEN));
    renderPage();
    await find("ben.merge@example.com");
    const box = screen.getByRole("alert");
    expect(box).toHaveTextContent("Could not load the two accounts.");
    expect(box).toHaveTextContent("Could not load. No answer came back.");
    expect(box.textContent).not.toContain("Request timed out");
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await flush();
    expect(previewCall).toHaveBeenCalledTimes(2);
    expect(compare()).toBeTruthy();
  });

  it("429 > the kit's wait, the find field stays, and nothing is read again on its own", async () => {
    lookup.mockResolvedValue(found(HIT));
    previewCall.mockRejectedValueOnce(
      refusal(429, "Too many requests. Wait a moment and try again."),
    );
    renderPage();
    await find("ben.merge@example.com");
    expect(screen.getByText("Too many requests right now.")).toBeTruthy();
    expect(screen.getByText("Could not load the two accounts.")).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
    expect(findBox().disabled).toBe(false);
    await flush();
    expect(previewCall).toHaveBeenCalledTimes(1);
  });

  it("network down > no answer, the find field stays, and Try again reads it again", async () => {
    lookup.mockResolvedValue(found(HIT));
    previewCall.mockRejectedValueOnce(new Error("Failed to fetch"));
    previewCall.mockResolvedValueOnce(sheet(BEN));
    renderPage();
    await find("ben.merge@example.com");
    const box = screen.getByRole("alert");
    expect(box).toHaveTextContent("Could not load the two accounts.");
    expect(box).toHaveTextContent("Could not load. No answer came back.");
    expect(findBox().disabled).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await flush();
    expect(previewCall).toHaveBeenCalledTimes(2);
    expect(compare()).toBeTruthy();
  });

  it("offline > You are offline, and the find field stays", async () => {
    online = vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
    lookup.mockResolvedValue(found(HIT));
    previewCall.mockRejectedValueOnce(new Error("Failed to fetch"));
    renderPage();
    await find("ben.merge@example.com");
    expect(screen.getByText("You are offline.")).toBeTruthy();
    expect(screen.getByText("Could not load the two accounts.")).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(findBox().disabled).toBe(false);
    await flush();
    expect(previewCall).toHaveBeenCalledTimes(1);
  });

  it("401 > the session ended, in the kit's words, and the find field stays", async () => {
    lookup.mockResolvedValue(found(HIT));
    previewCall.mockRejectedValue(refusal(401, "jwt expired"));
    renderPage();
    await find("ben.merge@example.com");
    const box = screen.getByRole("alert");
    expect(box).toHaveTextContent("Could not load the two accounts.");
    expect(box).toHaveTextContent("Your session ended.");
    expect(box).toHaveTextContent("Sign in again.");
    expect(box.textContent).not.toContain("jwt expired");
    expect(screen.getByRole("link", { name: /Sign in/ })).toBeTruthy();
    expect(findBox().disabled).toBe(false);
  });

  it("409 > someone changed it, and Reload reads the pair again", async () => {
    lookup.mockResolvedValue(found(HIT));
    previewCall.mockRejectedValueOnce(
      refusal(409, "The accounts changed. Look again."),
    );
    previewCall.mockResolvedValueOnce(sheet(BEN));
    renderPage();
    await find("ben.merge@example.com");
    const box = screen.getByRole("alert");
    expect(box).toHaveTextContent("Someone changed it since you opened it.");
    expect(box).toHaveTextContent("The accounts changed. Look again.");
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Reload" }));
    await flush();
    expect(previewCall).toHaveBeenCalledTimes(2);
    expect(compare()).toBeTruthy();
  });

  it("422 > the server did not accept the read, in its words", async () => {
    lookup.mockResolvedValue(found(HIT));
    previewCall.mockRejectedValue(
      refusal(422, "memberId must be a mongodb id"),
    );
    renderPage();
    await find("ben.merge@example.com");
    const box = screen.getByRole("alert");
    expect(box).toHaveTextContent(
      "Could not load. The server did not accept the request.",
    );
    expect(box).toHaveTextContent("memberId must be a mongodb id");
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
    expect(findBox().disabled).toBe(false);
  });

  it("500 with a reference > Ref sits under the alert", async () => {
    lookup.mockResolvedValue(found(HIT));
    previewCall.mockRejectedValueOnce({
      status: 500,
      data: { statusCode: 500, message: "Internal server error" },
      headers: { "x-request-id": "11111111-1111-4111-8111-111111111111" },
    });
    renderPage();
    await find("ben.merge@example.com");
    const box = screen.getByRole("alert");
    expect(within(box).queryByText(/Ref:/)).toBeNull();
    expect(
      screen.getByText("Ref: 11111111-1111-4111-8111-111111111111"),
    ).toBeTruthy();
  });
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
    // guard-ok: test-query-client this row pins the page's own per-query options on the library defaults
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
  it("find works, the compare sheet and Merge accounts wait on the server, and no preview or write is sent", async () => {
    vi.stubEnv("NEXT_PUBLIC_API_URL", "https://api.example.com");
    lookup.mockResolvedValue(found(HIT));
    renderPage();
    await find("ben.merge@example.com");
    expect(lookup).toHaveBeenCalledWith("ben.merge@example.com");
    expect(screen.getByText("Member found by email.")).toBeTruthy();
    expect(screen.getAllByText("Waiting on the server")).toHaveLength(2);
    expect(
      screen.queryByRole("heading", { name: "After the merge" }),
    ).toBeNull();
    // Drawn greyed inside the waiting block: out of the accessibility tree,
    // and the button can't be pressed.
    expect(screen.queryByRole("button", { name: "Merge accounts" })).toBeNull();
    const greyed = screen.getByText("Merge accounts").closest("button");
    expect(greyed?.disabled).toBe(true);
    expect(greyed?.closest("[inert]")).toBeTruthy();
    fireEvent.click(greyed as HTMLButtonElement);
    await flush();
    expect(previewCall).not.toHaveBeenCalled();
    expect(writeCall).not.toHaveBeenCalled();
  });
});

describe("MemberMergePage > members without a username (D3, #3667)", () => {
  // The merge API names an account with no username by its user ID
  // (memberMergeName in apps/api/src/admin/member-merge/member-merge-facts.ts).
  const NAMELESS = account({
    userId: OTHER_ID,
    name: OTHER_ID,
    email: "nameless@example.com",
    membership: "Basic",
  });
  const NAMELESS_HIT: AdminV2MemberLookupHit = {
    ...HIT,
    name: { displayName: null, source: null },
  };
  const PROFILE_ID = "665f0c0ffee00000000000a9";
  /** The compare sheet's two column heads, the profile member first. */
  const heads = () =>
    Array.from(
      document.querySelectorAll<HTMLElement>(
        `table[aria-label="Compare the two accounts"] th[scope="col"]`,
      ),
    );

  it("10A > an account the API names by its user ID shows that ID once, alone, with Copy user ID; never bold, a placeholder or the email", async () => {
    lookup.mockResolvedValue(found(NAMELESS_HIT));
    previewCall.mockResolvedValue(sheet(NAMELESS));
    renderPage();
    await find("nameless@example.com");
    const [left, right] = heads();
    expect(within(right).getAllByText(OTHER_ID)).toHaveLength(1);
    expect(
      within(right).getByRole("button", { name: "Copy user ID" }),
    ).toBeTruthy();
    expect(
      within(right).queryByRole("button", { name: /^Copy user ID of / }),
    ).toBeNull();
    expect(right.querySelector(".font-bold")).toBeNull();
    expect(within(right).queryByText(/nameless@example\.com/)).toBeNull();
    expect(within(right).queryByText(/username|unknown member/i)).toBeNull();
    // A sentence names the member by the user ID instead.
    expect(keep(OTHER_ID)).toBeTruthy();
    // The other side keeps its username.
    expect(within(left).getByText("Alice Smith")).toBeTruthy();
  });

  it("waiting on the server > a found account with no username shows its user ID once, alone; the profile member by the username the route passes", async () => {
    vi.stubEnv("NEXT_PUBLIC_API_URL", "https://api.example.com");
    lookup.mockResolvedValue(found(NAMELESS_HIT));
    renderPage("u1", makeQueryClient(), { username: "alice.s" });
    await find("nameless@example.com");
    const [left, right] = heads();
    // The username, not the profile heading ("Alice Smith").
    expect(within(left).getByText("alice.s")).toBeTruthy();
    expect(within(left).queryByText("Alice Smith")).toBeNull();
    expect(
      left.querySelector('button[aria-label="Copy user ID of alice.s"]'),
    ).toBeTruthy();
    expect(within(right).getAllByText(OTHER_ID)).toHaveLength(1);
    expect(
      right.querySelector('button[aria-label="Copy user ID"]'),
    ).toBeTruthy();
    expect(right.querySelector(".font-bold")).toBeNull();
    expect(
      right.querySelector(`input[aria-label="Keep this account: ${OTHER_ID}"]`),
    ).toBeTruthy();
    expect(
      screen.getByText("I checked both accounts belong to alice.s"),
    ).toBeTruthy();
  });

  it("waiting on the server > a profile member with no username shows the user ID alone, never the heading's placeholder", async () => {
    vi.stubEnv("NEXT_PUBLIC_API_URL", "https://api.example.com");
    lookup.mockResolvedValue(found(HIT));
    renderPage(PROFILE_ID, makeQueryClient(), {
      heading: "Member",
      username: null,
    });
    await find("ben.merge@example.com");
    const [left] = heads();
    expect(within(left).getAllByText(PROFILE_ID)).toHaveLength(1);
    expect(within(left).queryByText("Member")).toBeNull();
    expect(
      left.querySelector('button[aria-label="Copy user ID"]'),
    ).toBeTruthy();
    expect(
      left.querySelector(
        `input[aria-label="Keep this account: ${PROFILE_ID}"]`,
      ),
    ).toBeTruthy();
    expect(
      screen.getByText(`I checked both accounts belong to ${PROFILE_ID}`),
    ).toBeTruthy();
  });

  it("waiting on the server > a heading that is the user ID is never drawn as a name over that ID", async () => {
    vi.stubEnv("NEXT_PUBLIC_API_URL", "https://api.example.com");
    lookup.mockResolvedValue(found(HIT));
    renderPage(PROFILE_ID, makeQueryClient(), { heading: PROFILE_ID });
    await find("ben.merge@example.com");
    const [left] = heads();
    expect(within(left).getAllByText(PROFILE_ID)).toHaveLength(1);
    expect(left.querySelector(".font-bold")).toBeNull();
  });
});

describe("MemberMergePage > every control has a name", () => {
  it("the find box, both radios, swap, both copy buttons, the reason, pictures, the tick and Merge accounts", async () => {
    lookup.mockResolvedValue(found(HIT));
    previewCall.mockResolvedValue(sheet(BEN));
    renderPage();
    await find("ben.merge@example.com");
    pick(picture("chat.png", "image/png"));
    await flush();
    expect(reasonBox()).toBeTruthy();
    expect(tickBox()).toBeTruthy();
    expect(mergeButton()).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Choose file for pictures" }),
    ).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Remove picture 1" }),
    ).toBeTruthy();
    for (const control of [
      ...screen.getAllByRole("button"),
      ...screen.getAllByRole("radio"),
      ...screen.getAllByRole("textbox"),
      ...screen.getAllByRole("checkbox"),
    ]) {
      expect(
        control.getAttribute("aria-label") ||
          control.textContent?.trim() ||
          (control.id &&
            document.querySelector(`label[for="${control.id}"]`)
              ?.textContent) ||
          // The tick's box sits inside its label.
          control.closest("label")?.textContent?.trim(),
      ).toBeTruthy();
    }
  });
});

/* ---------- PR (b): the confirm and the write (ACs 7, 8, 10, 11, 12) ---------- */

const REASON = "Same person, two phone numbers";

const reasonBox = () =>
  screen.getByRole("textbox", { name: "Why you are merging" });
const tickBox = (name = "Alice Smith") =>
  screen.getByRole("checkbox", {
    name: `I checked both accounts belong to ${name}`,
  });
const mergeButton = () =>
  screen.getByRole("button", { name: "Merge accounts" }) as HTMLButtonElement;
const swapButton = () =>
  screen.getByRole("button", {
    name: "Swap which account to keep",
  }) as HTMLButtonElement;

/** Writes the reason and ticks the box for the kept member. */
function confirmMerge(name = "Alice Smith", reason = REASON) {
  fireEvent.change(reasonBox(), { target: { value: reason } });
  fireEvent.click(tickBox(name));
}

async function pressMerge() {
  fireEvent.click(mergeButton());
  await flush();
}

/** The first bytes that make a file a PNG: "iVBORw0KGgo=" in base64. */
const PNG_BYTES = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const PNG_BASE64 = "iVBORw0KGgo=";
/** The first bytes of a JPEG. */
const JPEG_BYTES = [0xff, 0xd8, 0xff, 0xe0];
/** "GIF89a": what a GIF renamed to .png starts with. */
const GIF_BYTES = [0x47, 0x49, 0x46, 0x38, 0x39, 0x61];

/** A file whose bytes match its type, unless `bytes` says otherwise. */
function picture(
  name: string,
  type: string,
  size?: number,
  bytes: number[] = type === "image/jpeg"
    ? JPEG_BYTES
    : type === "image/png"
      ? PNG_BYTES
      : GIF_BYTES,
): File {
  const file = new File([new Uint8Array(bytes)], name, { type });
  if (size !== undefined) Object.defineProperty(file, "size", { value: size });
  return file;
}

/** A promise the test settles by hand. */
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

/** A PNG whose bytes arrive only when the test says so (a slow disk). */
function slowPicture(name: string) {
  const file = picture(name, "image/png");
  const bytes = deferred<ArrayBuffer>();
  Object.defineProperty(file, "arrayBuffer", { value: () => bytes.promise });
  return {
    file,
    finish: () => bytes.resolve(new Uint8Array(PNG_BYTES).buffer),
  };
}

const findBox = () =>
  screen.getByRole("textbox", { name: "Other account" }) as HTMLInputElement;

function pick(file: File) {
  fireEvent.change(screen.getByLabelText("Pictures"), {
    target: { files: [file] },
  });
}

function merged(
  extra: Partial<AdminV2MemberMergeResponse> = {},
): AdminV2MemberMergeResponse {
  return {
    mergeId: "merge-1",
    duplicate: false,
    mergedAt: "2026-11-01T03:04:00.000Z",
    mergedBy: "Super Admin",
    keptUserId: "u1",
    keptName: "Alice Smith",
    closedUserId: OTHER_ID,
    closedLabel: "Merged into Alice Smith",
    reason: REASON,
    pictures: [],
    moved: {
      walletBalance: 1385.73,
      conversions: 5,
      friendsInvited: 5,
      withdrawals: 3,
      pendingWithdrawals: 1,
      questPoints: 135,
      payoutMethods: 2,
      gogopass: "kept",
      signInMethods: ["email", "phone", "line", "google"],
    },
    activityAction: ADMIN_V2_MEMBER_MERGE_ACTIVITY_ACTION,
    ...extra,
  };
}

const sentBodies = () =>
  writeCall.mock.calls.map(([body]) => body as AdminV2MemberMergeRequest);

const doneBox = () =>
  screen
    .getByRole("heading", { level: 2, name: "Accounts merged" })
    .closest("section") as HTMLElement;

const FROZEN = {
  code: "wallet_frozen" as const,
  message: adminV2MemberMergeFrozenMessage("Nok P."),
  userId: OTHER_ID,
};

describe("MemberMergePage > confirm (board 10A, AC 7)", () => {
  it("reason and tick > Merge accounts turns on only with a 1 to 500 character reason and the tick, which unticks freely", async () => {
    lookup.mockResolvedValue(found(HIT));
    previewCall.mockResolvedValue(sheet(BEN));
    renderPage();
    await find("ben.merge@example.com");
    expect(mergeButton().disabled).toBe(true);
    expect((tickBox() as HTMLInputElement).disabled).toBe(true);
    expect(screen.getByText("Required. Up to 500 characters.")).toBeTruthy();

    fireEvent.change(reasonBox(), { target: { value: "    " } });
    expect((tickBox() as HTMLInputElement).disabled).toBe(true);

    fireEvent.change(reasonBox(), { target: { value: "x".repeat(501) } });
    expect(
      screen.getByText("501 of 500 characters. Shorten it to 500 or fewer."),
    ).toBeTruthy();
    expect(reasonBox().getAttribute("aria-invalid")).toBe("true");
    expect((tickBox() as HTMLInputElement).disabled).toBe(true);

    fireEvent.change(reasonBox(), { target: { value: REASON } });
    expect(screen.getByText("30 of 500 characters")).toBeTruthy();
    expect((tickBox() as HTMLInputElement).disabled).toBe(false);
    expect(mergeButton().disabled).toBe(true);

    fireEvent.click(tickBox());
    expect(mergeButton().disabled).toBe(false);
    fireEvent.click(tickBox());
    expect((tickBox() as HTMLInputElement).checked).toBe(false);
    expect(mergeButton().disabled).toBe(true);
    fireEvent.click(tickBox());
    expect(mergeButton().disabled).toBe(false);

    // The tick names the kept member, so a swap asks for it again.
    fireEvent.click(swapButton());
    expect((tickBox("Ben Lee") as HTMLInputElement).checked).toBe(false);
    expect(mergeButton().disabled).toBe(true);
    expect(writeCall).not.toHaveBeenCalled();
  });

  it("pictures > JPG or PNG, 1 MB each, at most 4, shown as 100 × 76 thumbnails; a refused file names the rule", async () => {
    lookup.mockResolvedValue(found(HIT));
    previewCall.mockResolvedValue(sheet(BEN));
    renderPage();
    await find("ben.merge@example.com");
    expect(
      screen.getByText("JPG or PNG, up to 1 MB. Optional, up to 4 pictures."),
    ).toBeTruthy();

    pick(picture("cat.gif", "image/gif"));
    await flush();
    expect(screen.getByRole("alert").textContent).toBe(
      '"cat.gif" is not JPG or PNG. Choose a JPG or PNG image.',
    );
    pick(picture("big.png", "image/png", 2 * 1024 * 1024));
    await flush();
    expect(screen.getByRole("alert").textContent).toBe(
      '"big.png" is 2.0 MB. Choose an image up to 1 MB.',
    );
    expect(screen.queryByRole("button", { name: /^View picture/ })).toBeNull();

    for (const name of ["a.png", "b.jpg", "c.png", "d.png"]) {
      pick(picture(name, name.endsWith(".jpg") ? "image/jpeg" : "image/png"));
      await flush();
    }
    const thumbs = screen.getAllByRole("button", { name: /^View picture/ });
    expect(thumbs).toHaveLength(4);
    expect(thumbs[0].className).toContain("h-[76px]");
    expect(thumbs[0].className).toContain("w-[100px]");
    expect(thumbs[0].querySelector("img")?.getAttribute("src")).toBe(
      `data:image/png;base64,${PNG_BASE64}`,
    );
    expect(
      screen.queryByRole("button", { name: "Choose file for pictures" }),
    ).toBeNull();
    expect(
      screen.getByText(
        "You added 4 pictures, the most a merge takes. Remove one to add another.",
      ),
    ).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Remove picture 2" }));
    expect(
      screen.getAllByRole("button", { name: /^View picture/ }),
    ).toHaveLength(3);
    expect(
      screen.getByRole("button", { name: "Choose file for pictures" }),
    ).toBeTruthy();
  });
});

describe("MemberMergePage > the write (AC 8, AC 12)", () => {
  it("Merge accounts > reads the pair again, then POSTs confirmed true with no pictures key, and 10D shows what moved", async () => {
    uuid.mockReturnValueOnce("7f9c1c2e-3b7d-4f0e-9a51-2a1b3c4d5e6f");
    lookup.mockResolvedValue(found(HIT));
    previewCall.mockResolvedValue(sheet(BEN));
    writeCall.mockResolvedValue(merged());
    renderPage();
    await find("ben.merge@example.com");
    confirmMerge();
    await pressMerge();

    expect(previewCall).toHaveBeenCalledTimes(2);
    expect(writeCall).toHaveBeenCalledTimes(1);
    const [body] = sentBodies();
    expect(body).toEqual({
      keptUserId: "u1",
      closedUserId: OTHER_ID,
      reason: REASON,
      mergeId: "7f9c1c2e-3b7d-4f0e-9a51-2a1b3c4d5e6f",
      confirmed: true,
    });
    expect("pictures" in body).toBe(false);

    const box = doneBox();
    expect(
      within(box).getByText("Everything from Ben Lee moved into Alice Smith."),
    ).toBeTruthy();
    expect(
      within(box).getByText(formatDateTimeLine("2026-11-01T03:04:00.000Z")),
    ).toBeTruthy();
    expect(within(box).getByText("Super Admin")).toBeTruthy();
    expect(within(box).getByText("1,385.73 THB")).toBeTruthy();
    expect(within(box).getByText("2 moved from Ben Lee")).toBeTruthy();
    expect(
      screen
        .getByRole("link", { name: "Back to Alice Smith" })
        .getAttribute("href"),
    ).toBe("/withdraw/u1");
    expect(
      screen
        .getByRole("link", { name: "Open Platform activity" })
        .getAttribute("href"),
    ).toBe("/activity");
    expect(screen.queryByRole("textbox", { name: "Other account" })).toBeNull();
    expect(screen.queryByRole("table")).toBeNull();
  });

  it("pictures > sent as base64 with no data: prefix", async () => {
    lookup.mockResolvedValue(found(HIT));
    previewCall.mockResolvedValue(sheet(BEN));
    writeCall.mockResolvedValue(merged());
    renderPage();
    await find("ben.merge@example.com");
    pick(picture("proof.png", "image/png"));
    await flush();
    confirmMerge();
    await pressMerge();
    expect(sentBodies()[0].pictures).toEqual([
      {
        fileName: "proof.png",
        contentType: "image/png",
        dataBase64: PNG_BASE64,
      },
    ]);
  });

  it("a 201 with duplicate true > 10D, and it says nothing moved again", async () => {
    lookup.mockResolvedValue(found(HIT));
    previewCall.mockResolvedValue(sheet(BEN));
    writeCall.mockResolvedValue(merged({ duplicate: true }));
    renderPage();
    await find("ben.merge@example.com");
    confirmMerge();
    await pressMerge();
    expect(
      within(doneBox()).getByText(
        "This merge was already done, so nothing moved again.",
      ),
    ).toBeTruthy();
  });

  it("Back to <kept name> > the kept hub, even when the admin started on the account that closed", async () => {
    lookup.mockResolvedValue(found(HIT));
    previewCall.mockResolvedValue(sheet(BEN));
    writeCall.mockResolvedValue(
      merged({
        keptUserId: OTHER_ID,
        keptName: "Ben Lee",
        closedUserId: "u1",
        closedLabel: "Merged into Ben Lee",
      }),
    );
    renderPage();
    await find("ben.merge@example.com");
    fireEvent.click(swapButton());
    confirmMerge("Ben Lee");
    await pressMerge();
    expect(sentBodies()[0]).toMatchObject({
      keptUserId: OTHER_ID,
      closedUserId: "u1",
    });
    expect(
      within(doneBox()).getByText(
        "Everything from Alice Smith moved into Ben Lee.",
      ),
    ).toBeTruthy();
    expect(
      screen
        .getByRole("link", { name: "Back to Ben Lee" })
        .getAttribute("href"),
    ).toBe(`/withdraw/${OTHER_ID}`);
  });

  it("one mergeId per pair and kept side for the browser session > leaving and coming back reuses it, a 201 frees it, and a swap gets its own", async () => {
    const ID_A = "aaaaaaaa-0000-4000-8000-000000000001";
    const ID_B = "bbbbbbbb-0000-4000-8000-000000000002";
    const ID_C = "cccccccc-0000-4000-8000-000000000003";
    uuid
      .mockReturnValueOnce(ID_A)
      .mockReturnValueOnce(ID_B)
      .mockReturnValueOnce(ID_C);
    const client = makeQueryClient();
    const offline = () =>
      new Error(
        "Couldn't reach the server. Check your connection and try again.",
      );
    lookup.mockResolvedValue(found(HIT));
    previewCall.mockResolvedValue(sheet(BEN));
    writeCall
      .mockRejectedValueOnce(offline())
      .mockRejectedValueOnce(offline())
      .mockResolvedValue(merged());
    async function visit(swap: boolean) {
      const view = renderPage("u1", client);
      await find("ben.merge@example.com");
      if (swap) fireEvent.click(swapButton());
      confirmMerge(swap ? "Ben Lee" : "Alice Smith");
      await pressMerge();
      view.unmount();
    }
    await visit(false); // A, no answer
    await visit(false); // the same side again: A, no answer
    await visit(false); // A again, and a 201 frees it
    // The other side only now: while A had no answer it was refused (F1).
    await visit(true); // its own id, B
    await visit(false); // a new id, C
    expect(sentBodies().map((body) => body.mergeId)).toEqual([
      ID_A,
      ID_A,
      ID_A,
      ID_B,
      ID_C,
    ]);
    expect(sentBodies()[3]).toMatchObject({
      keptUserId: OTHER_ID,
      closedUserId: "u1",
    });
    expect(uuid).toHaveBeenCalledTimes(3);
  });

  it("after the merge > cached reads of both members are dropped, so their pages load fresh; other reads stay", async () => {
    const client = makeQueryClient();
    client.setQueryData(["getWithdrawDetail", OTHER_ID], { stale: true });
    client.setQueryData(["admin", "wallet", "detail", "u1"], { stale: true });
    client.setQueryData(["admin", "brands"], ["kept"]);
    lookup.mockResolvedValue(found(HIT));
    previewCall.mockResolvedValue(sheet(BEN));
    writeCall.mockResolvedValue(merged());
    renderPage("u1", client);
    await find("ben.merge@example.com");
    confirmMerge();
    await pressMerge();
    expect(doneBox()).toBeTruthy();
    expect(
      client.getQueryData(["getWithdrawDetail", OTHER_ID]),
    ).toBeUndefined();
    expect(
      client.getQueryData(["admin", "wallet", "detail", "u1"]),
    ).toBeUndefined();
    expect(client.getQueryData(["admin", "brands"])).toEqual(["kept"]);
  });
});

describe("MemberMergePage > the pair is read again just before the write (review L1)", () => {
  it("a wallet frozen since the compare > the re-read shows 10C and nothing is written", async () => {
    lookup.mockResolvedValue(found(HIT));
    previewCall
      .mockResolvedValueOnce(sheet(BEN))
      .mockResolvedValueOnce(sheet(NOK, { blocked: FROZEN }));
    renderPage();
    await find("ben.merge@example.com");
    confirmMerge();
    await pressMerge();
    expect(previewCall).toHaveBeenCalledTimes(2);
    expect(writeCall).not.toHaveBeenCalled();
    expect(
      screen.getByText("Can't merge: Nok P.'s wallet is frozen."),
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Merge accounts" })).toBeNull();
  });

  it("the accounts changed since the compare > no write, the tick clears and a note asks to check again; the next press writes", async () => {
    const richer = account({ ...BEN, walletBalance: 50 });
    lookup.mockResolvedValue(found(HIT));
    previewCall
      .mockResolvedValueOnce(sheet(BEN))
      .mockResolvedValue(sheet(richer));
    writeCall.mockResolvedValue(merged());
    renderPage();
    await find("ben.merge@example.com");
    confirmMerge();
    await pressMerge();
    expect(writeCall).not.toHaveBeenCalled();
    // Announced: the tick just cleared under the admin's focus.
    expect(screen.getByRole("alert").textContent).toBe(
      "The two accounts changed since you opened them. Check them again, then tick the box.",
    );
    expect(within(afterBox()).getByText("1,425.50 THB")).toBeTruthy();
    expect((tickBox() as HTMLInputElement).checked).toBe(false);
    expect(mergeButton().disabled).toBe(true);

    fireEvent.click(tickBox());
    await pressMerge();
    expect(previewCall).toHaveBeenCalledTimes(3);
    expect(writeCall).toHaveBeenCalledTimes(1);
    expect(doneBox()).toBeTruthy();
  });
});

describe("MemberMergePage > a refused write (AC 10)", () => {
  it.each([
    [
      400,
      "reason should not be empty",
      "Not done: the server did not accept what was sent.",
    ],
    [403, ADMIN_V2_MEMBER_MERGE_OFF_MESSAGE, ADMIN_V2_MEMBER_MERGE_OFF_MESSAGE],
    [404, ADMIN_V2_MEMBER_MERGE_NOT_FOUND_MESSAGE, "It was moved or removed."],
    [
      413,
      "request entity too large",
      "Not done: the server did not accept what was sent.",
    ],
    [
      422,
      "reason must be longer than 1 character",
      "Not done: the server did not accept what was sent.",
    ],
  ])(
    "%i > stays on 10A with the server's sentence, and the tick clears so Merge accounts is off until ticked again",
    async (status, message, title) => {
      lookup.mockResolvedValue(found(HIT));
      previewCall.mockResolvedValue(sheet(BEN));
      writeCall.mockRejectedValueOnce(refusal(status, message));
      writeCall.mockResolvedValueOnce(merged());
      renderPage();
      await find("ben.merge@example.com");
      confirmMerge();
      await pressMerge();

      const box = screen.getByRole("alert");
      expect(box).toHaveTextContent("Could not merge the accounts.");
      expect(box).toHaveTextContent(title);
      expect(box).toHaveTextContent(message);
      expect(compare()).toBeTruthy();
      expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
      const tick = tickBox() as HTMLInputElement;
      expect(tick.checked).toBe(false);
      expect(tick.disabled).toBe(false);
      expect(mergeButton().disabled).toBe(true);
      expect((reasonBox() as HTMLTextAreaElement).value).toBe(REASON);

      fireEvent.click(tickBox());
      await pressMerge();
      const bodies = sentBodies();
      expect(bodies).toHaveLength(2);
      // A refusal is a definite outcome (nothing moved), so the next
      // press gets a new id: a server that claims an id before it checks
      // the body could otherwise answer the old refusal forever.
      expect(bodies[1].mergeId).not.toBe(bodies[0].mergeId);
      expect(doneBox()).toBeTruthy();
    },
  );

  it("409 > the preview is read again, so a block that appeared meanwhile shows as 10C", async () => {
    lookup.mockResolvedValue(found(HIT));
    previewCall
      .mockResolvedValueOnce(sheet(BEN))
      .mockResolvedValueOnce(sheet(BEN))
      .mockResolvedValueOnce(sheet(NOK, { blocked: FROZEN }));
    writeCall.mockRejectedValue(refusal(409, FROZEN.message));
    renderPage();
    await find("ben.merge@example.com");
    confirmMerge();
    await pressMerge();
    expect(writeCall).toHaveBeenCalledTimes(1);
    expect(previewCall).toHaveBeenCalledTimes(3);
    const box = screen.getByRole("alert");
    expect(within(box).getByText(FROZEN.message)).toBeTruthy();
    expect(within(box).getByText("krit.n")).toBeTruthy();
    expect(within(box).getByRole("link", { name: "Open Nok P." })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Merge accounts" })).toBeNull();
    expect(
      screen.queryByRole("heading", { name: "After the merge" }),
    ).toBeNull();
  });
});

describe("MemberMergePage > a write that fails (AC 11)", () => {
  it.each([
    [
      "a network error",
      new Error(
        "Couldn't reach the server. Check your connection and try again.",
      ),
      "No answer came back. It may have been saved.",
    ],
    [
      "a 500",
      refusal(500, "Internal server error"),
      "The server had a problem. It may have been saved.",
    ],
    [
      "a 408",
      refusal(408, "Request timed out"),
      "No answer came back. It may have been saved.",
    ],
    [
      "a 503",
      refusal(503, "The server is busy. Try again in a moment."),
      "The server had a problem. It may have been saved.",
    ],
  ])(
    "%s > the kit's words and Try again, which resends the same body with the same mergeId",
    async (_name, error, title) => {
      uuid.mockReturnValueOnce("cccccccc-0000-4000-8000-000000000003");
      lookup.mockResolvedValue(found(HIT));
      previewCall.mockResolvedValue(sheet(BEN));
      writeCall.mockRejectedValueOnce(error);
      writeCall.mockResolvedValueOnce(merged({ duplicate: true }));
      renderPage();
      await find("ben.merge@example.com");
      pick(picture("proof.png", "image/png"));
      await flush();
      confirmMerge();
      await pressMerge();

      const box = screen.getByRole("alert");
      expect(box).toHaveTextContent("Could not merge the accounts.");
      expect(box).toHaveTextContent(title);
      expect(
        within(box).queryByRole("button", { name: "Try again" }),
      ).toBeNull();
      // What is on screen is what Try again sends: nothing can change it.
      expect(findBox().disabled).toBe(true);
      expect(mergeButton().disabled).toBe(true);
      expect((tickBox() as HTMLInputElement).disabled).toBe(true);
      expect((reasonBox() as HTMLTextAreaElement).disabled).toBe(true);
      expect(swapButton().disabled).toBe(true);
      expect(
        (
          screen.getByRole("button", {
            name: "Remove picture 1",
          }) as HTMLButtonElement
        ).disabled,
      ).toBe(true);

      fireEvent.click(screen.getByRole("button", { name: "Try again" }));
      await flush();
      const bodies = sentBodies();
      expect(bodies).toHaveLength(2);
      expect(bodies[1]).toEqual(bodies[0]);
      expect(bodies[1].mergeId).toBe("cccccccc-0000-4000-8000-000000000003");
      expect(uuid).toHaveBeenCalledTimes(1);
      // A retry is not a new confirm: no second re-read.
      expect(previewCall).toHaveBeenCalledTimes(2);
      expect(
        within(doneBox()).getByText(
          "This merge was already done, so nothing moved again.",
        ),
      ).toBeTruthy();
    },
  );

  it("a 429 > the kit's wait, the form stays locked, and nothing is sent again on its own", async () => {
    uuid.mockReturnValueOnce("cccccccc-0000-4000-8000-000000000003");
    lookup.mockResolvedValue(found(HIT));
    previewCall.mockResolvedValue(sheet(BEN));
    writeCall.mockRejectedValueOnce(
      refusal(429, "Too many requests. Wait a moment and try again."),
    );
    renderPage();
    await find("ben.merge@example.com");
    confirmMerge();
    await pressMerge();

    expect(screen.getByText("Too many requests right now.")).toBeTruthy();
    expect(screen.getByText("Could not merge the accounts.")).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
    expect(findBox().disabled).toBe(true);
    expect((tickBox() as HTMLInputElement).disabled).toBe(true);
    await flush();
    expect(writeCall).toHaveBeenCalledTimes(1);
    expect(sentBodies()[0].mergeId).toBe(
      "cccccccc-0000-4000-8000-000000000003",
    );
  });
});

/* ---------- Review round 1 on #5160 ---------- */

/**
 * What an admin could try while a merge is out: write a reason, tick and
 * press, whatever the page lets them reach.
 */
async function tryToMergeAgain(name = "Alice Smith") {
  const box = screen.queryByRole("checkbox", {
    name: `I checked both accounts belong to ${name}`,
  }) as HTMLInputElement | null;
  if (box && !box.disabled && !box.checked) {
    fireEvent.change(reasonBox(), { target: { value: "Pressed again" } });
    fireEvent.click(box);
  }
  const again = screen.queryByRole("button", {
    name: "Merge accounts",
  }) as HTMLButtonElement | null;
  if (again && !again.disabled) fireEvent.click(again);
  await flush();
}

describe("MemberMergePage > one merge at a time (review M1 on #5160)", () => {
  it("P2: a write in flight > the find field is locked, the pair is held, and finding the same account again starts no second POST", async () => {
    const pending = deferred<AdminV2MemberMergeResponse>();
    lookup.mockResolvedValue(found(HIT));
    previewCall.mockResolvedValue(sheet(BEN));
    writeCall.mockReturnValueOnce(pending.promise);
    writeCall.mockResolvedValue(merged());
    renderPage();
    await find("ben.merge@example.com");
    confirmMerge();
    await pressMerge();
    expect(writeCall).toHaveBeenCalledTimes(1);
    expect(findBox().disabled).toBe(true);

    // The field is disabled, so this stands in for anything that changes
    // the text anyway: the page keeps the pair and its form.
    await find("BEN.merge@example.com");
    expect((reasonBox() as HTMLTextAreaElement).value).toBe(REASON);
    await tryToMergeAgain();
    expect(writeCall).toHaveBeenCalledTimes(1);

    await act(async () => pending.resolve(merged()));
    await flush();
    expect(doneBox()).toBeTruthy();
    expect(writeCall).toHaveBeenCalledTimes(1);
  });

  it("P3: a write in flight > swap stays locked, so no opposite merge goes out beside it", async () => {
    const pending = deferred<AdminV2MemberMergeResponse>();
    lookup.mockResolvedValue(found(HIT));
    previewCall.mockResolvedValue(sheet(BEN));
    writeCall.mockReturnValueOnce(pending.promise);
    writeCall.mockResolvedValue(merged());
    renderPage();
    await find("ben.merge@example.com");
    confirmMerge();
    await pressMerge();
    await find("BEN.merge@example.com");
    expect(swapButton().disabled).toBe(true);
    fireEvent.click(swapButton());
    await tryToMergeAgain("Ben Lee");
    await tryToMergeAgain("Alice Smith");
    expect(sentBodies()).toHaveLength(1);
    expect(sentBodies()[0]).toMatchObject({
      keptUserId: "u1",
      closedUserId: OTHER_ID,
    });
    await act(async () => pending.resolve(merged()));
    await flush();
    expect(sentBodies()).toHaveLength(1);
  });

  it("P9: a network error > the find field stays locked and Try again stays, sending the same body", async () => {
    lookup.mockResolvedValue(found(HIT));
    previewCall.mockResolvedValue(sheet(BEN));
    writeCall.mockRejectedValueOnce(
      new Error(
        "Couldn't reach the server. Check your connection and try again.",
      ),
    );
    writeCall.mockResolvedValueOnce(merged({ duplicate: true }));
    renderPage();
    await find("ben.merge@example.com");
    confirmMerge();
    await pressMerge();
    expect(findBox().disabled).toBe(true);

    await find("BEN.merge@example.com");
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await flush();
    const bodies = sentBodies();
    expect(bodies).toHaveLength(2);
    expect(bodies[1]).toEqual(bodies[0]);
    expect(doneBox()).toBeTruthy();
  });

  it("L1: two quick clicks on Try again > one more POST, not two", async () => {
    const retry = deferred<AdminV2MemberMergeResponse>();
    lookup.mockResolvedValue(found(HIT));
    previewCall.mockResolvedValue(sheet(BEN));
    writeCall.mockRejectedValueOnce(refusal(500, "Internal server error"));
    writeCall.mockReturnValueOnce(retry.promise);
    writeCall.mockResolvedValue(merged());
    renderPage();
    await find("ben.merge@example.com");
    confirmMerge();
    await pressMerge();
    const again = screen.getByRole("button", { name: "Try again" });
    // No timer runs between the two clicks, as with a bouncy mouse.
    fireEvent.click(again);
    fireEvent.click(again);
    await flush();
    expect(writeCall).toHaveBeenCalledTimes(2);
    await act(async () => retry.resolve(merged()));
    await flush();
    expect(doneBox()).toBeTruthy();
    expect(writeCall).toHaveBeenCalledTimes(2);
  });

  it("L8, N3: no random id in this browser > checked before the re-read: what to do, the tick clears, and nothing is read or sent", async () => {
    uuid.mockImplementation(() => {
      throw new Error("crypto.randomUUID needs a secure context");
    });
    lookup.mockResolvedValue(found(HIT));
    previewCall.mockResolvedValue(sheet(BEN));
    renderPage();
    await find("ben.merge@example.com");
    confirmMerge();
    await pressMerge();
    expect(writeCall).not.toHaveBeenCalled();
    // No logged personal-data read is spent on a press that cannot write.
    expect(previewCall).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("alert").textContent).toBe(
      "This browser cannot start the merge. Open the admin over https and try again.",
    );
    const box = tickBox() as HTMLInputElement;
    expect(box.checked).toBe(false);
    expect(box.disabled).toBe(false);
    expect(findBox().disabled).toBe(false);
  });
});

describe("MemberMergePage > pictures (review L2 to L4, L6 on #5160)", () => {
  it("L2: pictures added after a failed re-read get their own keys, so Remove takes only that one", async () => {
    lookup.mockResolvedValue(found(HIT));
    previewCall
      .mockResolvedValueOnce(sheet(BEN))
      .mockRejectedValueOnce(refusal(500, "Internal server error"))
      .mockResolvedValue(sheet(BEN));
    writeCall.mockResolvedValue(merged());
    renderPage();
    await find("ben.merge@example.com");
    pick(picture("one.png", "image/png"));
    await flush();
    pick(picture("two.png", "image/png"));
    await flush();
    confirmMerge();
    await pressMerge();
    // N2: the sheet stays; the failed re-read says so and clears the tick.
    expect(compare()).toBeTruthy();
    const failedRead = screen.getByRole("alert");
    expect(failedRead).toHaveTextContent(
      "Could not check the two accounts again, so nothing was sent.",
    );
    expect(failedRead).toHaveTextContent(
      "Could not load. The server had a problem.",
    );
    expect(failedRead.textContent).not.toContain("Internal server error");
    expect((tickBox() as HTMLInputElement).checked).toBe(false);
    expect(writeCall).not.toHaveBeenCalled();

    pick(picture("three.png", "image/png"));
    await flush();
    expect(
      screen.getAllByRole("button", { name: /^View picture/ }),
    ).toHaveLength(3);
    fireEvent.click(screen.getByRole("button", { name: "Remove picture 3" }));
    expect(
      screen.getAllByRole("button", { name: /^View picture/ }),
    ).toHaveLength(2);

    fireEvent.click(tickBox());
    await pressMerge();
    expect(sentBodies()[0].pictures?.map((item) => item.fileName)).toEqual([
      "one.png",
      "two.png",
    ]);
  });

  it("L3: a picture still being read > Merge accounts waits for it, then sends it", async () => {
    lookup.mockResolvedValue(found(HIT));
    previewCall.mockResolvedValue(sheet(BEN));
    writeCall.mockResolvedValue(merged());
    renderPage();
    await find("ben.merge@example.com");
    fireEvent.change(reasonBox(), { target: { value: REASON } });
    const slow = slowPicture("slow.png");
    pick(slow.file);
    await flush();
    expect(screen.getByText("Reading the picture…")).toBeTruthy();
    expect((tickBox() as HTMLInputElement).disabled).toBe(true);
    expect(mergeButton().disabled).toBe(true);

    await act(async () => slow.finish());
    await flush();
    expect(screen.queryByText("Reading the picture…")).toBeNull();
    fireEvent.click(tickBox());
    await pressMerge();
    expect(sentBodies()[0].pictures).toEqual([
      {
        fileName: "slow.png",
        contentType: "image/png",
        dataBase64: PNG_BASE64,
      },
    ]);
  });

  it("L3: a fourth picture still being read already counts > no fifth can be picked meanwhile", async () => {
    lookup.mockResolvedValue(found(HIT));
    previewCall.mockResolvedValue(sheet(BEN));
    renderPage();
    await find("ben.merge@example.com");
    for (const name of ["a.png", "b.png", "c.png"]) {
      pick(picture(name, "image/png"));
      await flush();
    }
    const slow = slowPicture("d.png");
    pick(slow.file);
    await flush();
    expect(
      screen.queryByRole("button", { name: "Choose file for pictures" }),
    ).toBeNull();
    await act(async () => slow.finish());
    await flush();
    expect(
      screen.getAllByRole("button", { name: /^View picture/ }),
    ).toHaveLength(4);
  });

  it("L4: the bytes decide > a GIF named .png is refused with the rule; a JPEG named .png is sent as image/jpeg", async () => {
    lookup.mockResolvedValue(found(HIT));
    previewCall.mockResolvedValue(sheet(BEN));
    writeCall.mockResolvedValue(merged());
    renderPage();
    await find("ben.merge@example.com");
    pick(picture("fake.png", "image/png", undefined, GIF_BYTES));
    await flush();
    expect(screen.getByRole("alert").textContent).toBe(
      '"fake.png" is not JPG or PNG. Choose a JPG or PNG image.',
    );
    expect(screen.queryByRole("button", { name: /^View picture/ })).toBeNull();

    pick(picture("photo.png", "image/png", undefined, JPEG_BYTES));
    await flush();
    confirmMerge();
    await pressMerge();
    expect(sentBodies()[0].pictures).toEqual([
      {
        fileName: "photo.png",
        contentType: "image/jpeg",
        dataBase64: "/9j/4A==",
      },
    ]);
  });

  it("L6: Remove picture is a 36px control", async () => {
    lookup.mockResolvedValue(found(HIT));
    previewCall.mockResolvedValue(sheet(BEN));
    renderPage();
    await find("ben.merge@example.com");
    pick(picture("one.png", "image/png"));
    await flush();
    const remove = screen.getByRole("button", { name: "Remove picture 1" });
    expect(remove.className).toContain("h-9");
    expect(remove.className).toContain("w-9");
  });
});

describe("MemberMergePage > after the merge (review L5, L7 on #5160)", () => {
  it("L5: focus moves to the Accounts merged heading", async () => {
    lookup.mockResolvedValue(found(HIT));
    previewCall.mockResolvedValue(sheet(BEN));
    writeCall.mockResolvedValue(merged());
    renderPage();
    await find("ben.merge@example.com");
    confirmMerge();
    await pressMerge();
    expect(document.activeElement).toBe(
      screen.getByRole("heading", { level: 2, name: "Accounts merged" }),
    );
  });

  it("L7: a read of either member that is on screen is read again", async () => {
    const client = makeQueryClient();
    const read = vi.fn().mockResolvedValue({ balance: 1 });
    function OnScreen() {
      useQuery({ queryKey: ["getWithdrawDetail", "u1"], queryFn: read });
      return null;
    }
    lookup.mockResolvedValue(found(HIT));
    previewCall.mockResolvedValue(sheet(BEN));
    writeCall.mockResolvedValue(merged());
    render(
      <QueryClientProvider client={client}>
        <OnScreen />
        <MemberMergePage
          userId="u1"
          from={null}
          heading="Alice Smith"
          chip={{ initials: "AS", text: "Alice Smith · alice.s" }}
          links={memberLinks("u1", null, false)}
        />
      </QueryClientProvider>,
    );
    await flush();
    expect(read).toHaveBeenCalledTimes(1);
    await find("ben.merge@example.com");
    confirmMerge();
    await pressMerge();
    expect(doneBox()).toBeTruthy();
    expect(read).toHaveBeenCalledTimes(2);
  });
});

/* ---------- Review round 2 on #5160 ---------- */

const STILL_SENDING =
  "A merge you started is still being sent. Wait for it to finish.";
const OFFLINE =
  "Couldn't reach the server. Check your connection and try again.";

/** Lets only promise callbacks run: no timer, so no React Query notification. */
async function microtasks(until: () => boolean) {
  await act(async () => {
    for (let turn = 0; turn < 200 && !until(); turn += 1) {
      await Promise.resolve();
    }
  });
}

/** One page's controls, when two pages share the screen. */
function pageControls(container: HTMLElement) {
  const scope = within(container);
  return {
    findBox: () =>
      scope.getByRole("textbox", { name: "Other account" }) as HTMLInputElement,
    find: async (text: string) => {
      fireEvent.change(scope.getByRole("textbox", { name: "Other account" }), {
        target: { value: text },
      });
      await flush(400);
    },
    confirm: () => {
      fireEvent.change(
        scope.getByRole("textbox", { name: "Why you are merging" }),
        { target: { value: REASON } },
      );
      fireEvent.click(
        scope.getByRole("checkbox", {
          name: "I checked both accounts belong to Alice Smith",
        }),
      );
    },
    tick: () =>
      scope.getByRole("checkbox", {
        name: "I checked both accounts belong to Alice Smith",
      }) as HTMLInputElement,
    merge: () =>
      scope.getByRole("button", {
        name: "Merge accounts",
      }) as HTMLButtonElement,
  };
}

describe("MemberMergePage > one merge at a time across the app (review N1, N2 on #5160)", () => {
  it("N1 (a): leave mid-write and come back > the new page's field is locked, it says why, and no second POST goes out", async () => {
    const client = makeQueryClient();
    const first = deferred<AdminV2MemberMergeResponse>();
    lookup.mockResolvedValue(found(HIT));
    previewCall.mockResolvedValue(sheet(BEN));
    writeCall.mockReturnValueOnce(first.promise).mockResolvedValue(merged());
    const view = renderPage("u1", client);
    await find("ben.merge@example.com");
    confirmMerge();
    await pressMerge();
    expect(client.isMutating()).toBe(1);
    view.unmount();

    renderPage("u1", client);
    await flush();
    expect(findBox().disabled).toBe(true);
    expect(screen.getByText(STILL_SENDING)).toBeTruthy();
    // The field is disabled, so this stands in for anything that changes the
    // text anyway: no sheet, so nothing to press.
    await find("ben.merge@example.com");
    expect(screen.queryByRole("table")).toBeNull();
    await tryToMergeAgain();
    expect(writeCall).toHaveBeenCalledTimes(1);

    await act(async () => first.resolve(merged()));
    await flush();
    expect(findBox().disabled).toBe(false);
    expect(screen.queryByText(STILL_SENDING)).toBeNull();
    expect(writeCall).toHaveBeenCalledTimes(1);
  });

  it("N1 (b): the first write fails after the admin left > the page opened again sends the same mergeId", async () => {
    const client = makeQueryClient();
    uuid
      .mockReturnValueOnce("aaaaaaaa-0000-4000-8000-00000000000a")
      .mockReturnValueOnce("bbbbbbbb-0000-4000-8000-00000000000b");
    const first = deferred<AdminV2MemberMergeResponse>();
    lookup.mockResolvedValue(found(HIT));
    previewCall.mockResolvedValue(sheet(BEN));
    writeCall
      .mockReturnValueOnce(first.promise)
      .mockResolvedValue(merged({ duplicate: true }));
    const view = renderPage("u1", client);
    await find("ben.merge@example.com");
    confirmMerge();
    await pressMerge();
    view.unmount();

    renderPage("u1", client);
    await act(async () => first.reject(new Error(OFFLINE)));
    await flush();
    expect(findBox().disabled).toBe(false);
    await find("ben.merge@example.com");
    confirmMerge();
    await pressMerge();
    expect(sentBodies().map((body) => body.mergeId)).toEqual([
      "aaaaaaaa-0000-4000-8000-00000000000a",
      "aaaaaaaa-0000-4000-8000-00000000000a",
    ]);
    expect(
      within(doneBox()).getByText(
        "This merge was already done, so nothing moved again.",
      ),
    ).toBeTruthy();
  });

  it("N2: a preview refetch fails mid-write > the sheet, Merging… and the locked tick stay; when the write fails, Try again sends the same body", async () => {
    const client = makeQueryClient();
    lookup.mockResolvedValue(found(HIT));
    previewCall
      .mockResolvedValueOnce(sheet(BEN))
      .mockResolvedValueOnce(sheet(BEN))
      .mockRejectedValueOnce(refusal(500, "Internal server error"))
      .mockResolvedValue(sheet(BEN));
    const first = deferred<AdminV2MemberMergeResponse>();
    writeCall
      .mockReturnValueOnce(first.promise)
      .mockResolvedValue(merged({ duplicate: true }));
    renderPage("u1", client);
    await find("ben.merge@example.com");
    confirmMerge();
    await pressMerge();
    await act(async () => {
      void client.invalidateQueries();
    });
    await flush();
    expect(previewCall).toHaveBeenCalledTimes(3);
    expect(compare()).toBeTruthy();
    expect(screen.queryByText("Could not load the two accounts.")).toBeNull();
    expect(screen.getByRole("button", { name: "Merging…" })).toBeTruthy();
    expect((tickBox() as HTMLInputElement).disabled).toBe(true);

    await act(async () => first.reject(new Error(OFFLINE)));
    await flush();
    expect(findBox().disabled).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await flush();
    const bodies = sentBodies();
    expect(bodies).toHaveLength(2);
    expect(bodies[1]).toEqual(bodies[0]);
    expect(doneBox()).toBeTruthy();
  });

  it("N2: a press on another page before it hears of a merge out > refused at once: no re-read, no POST; once it hears, its field and tick lock", async () => {
    const client = makeQueryClient();
    const first = deferred<AdminV2MemberMergeResponse>();
    lookup.mockResolvedValue(found(HIT));
    previewCall.mockResolvedValue(sheet(BEN));
    writeCall.mockReturnValueOnce(first.promise).mockResolvedValue(merged());
    const a = pageControls(renderPage("u1", client).container);
    const b = pageControls(renderPage("u1", client).container);
    await a.find("ben.merge@example.com");
    await b.find("ben.merge@example.com");
    a.confirm();
    b.confirm();
    const readsBefore = previewCall.mock.calls.length;

    fireEvent.click(a.merge());
    await microtasks(() => client.isMutating() > 0);
    expect(client.isMutating()).toBe(1);
    // B has not been told yet (React Query tells it on the next timer).
    expect(b.merge().disabled).toBe(false);
    fireEvent.click(b.merge());
    await flush();
    expect(previewCall).toHaveBeenCalledTimes(readsBefore + 1);
    expect(writeCall).toHaveBeenCalledTimes(1);
    expect(b.findBox().disabled).toBe(true);
    expect(b.tick().disabled).toBe(true);
    expect(within(document.body).getAllByText(STILL_SENDING)).toHaveLength(1);

    await act(async () => first.resolve(merged()));
    await flush();
    expect(b.findBox().disabled).toBe(false);
    // The refused press left nothing stuck: B's tick is clear and live.
    expect(b.tick().checked).toBe(false);
    expect(b.tick().disabled).toBe(false);
    expect(writeCall).toHaveBeenCalledTimes(1);
  });

  it("N1: two pages pressed in the same moment > both may check, but only one POST goes out", async () => {
    const client = makeQueryClient();
    const first = deferred<AdminV2MemberMergeResponse>();
    lookup.mockResolvedValue(found(HIT));
    previewCall.mockResolvedValue(sheet(BEN));
    writeCall.mockReturnValueOnce(first.promise).mockResolvedValue(merged());
    const a = pageControls(renderPage("u1", client).container);
    const b = pageControls(renderPage("u1", client).container);
    await a.find("ben.merge@example.com");
    await b.find("ben.merge@example.com");
    a.confirm();
    b.confirm();
    fireEvent.click(a.merge());
    fireEvent.click(b.merge());
    await flush();
    expect(writeCall).toHaveBeenCalledTimes(1);
    await act(async () => first.resolve(merged()));
    await flush();
    expect(writeCall).toHaveBeenCalledTimes(1);
    // Either page may win (a newer re-read takes over the older one). One
    // shows 10D; the other's refused send left nothing stuck: its tick is
    // clear and live.
    expect(
      screen.getAllByRole("heading", { level: 2, name: "Accounts merged" }),
    ).toHaveLength(1);
    expect((tickBox() as HTMLInputElement).checked).toBe(false);
    expect((tickBox() as HTMLInputElement).disabled).toBe(false);
  });
});

/* ---------- Review round 3 on #5160 (#5178) ---------- */

/** What the page says while a merge of the pair has no answer (F1). */
function unanswered(name: string) {
  return `A merge that keeps ${name} was sent and got no answer, so it may still go through. To send it again, keep ${name}: it is the same merge, so nothing moves twice.`;
}

/** The lookup hit for Alice, for a merge page opened from Ben's profile. */
const ALICE_HIT: AdminV2MemberLookupHit = {
  ...HIT,
  userId: "u1",
  name: { displayName: "alice.s", source: "username" },
};

describe("MemberMergePage > a merge with no answer, after the admin left (review F1, F2 on #5160)", () => {
  it("F2: leave during the pre-write re-read > the page left sends no POST when the re-read lands; the page opened again writes once", async () => {
    const client = makeQueryClient();
    const reread = deferred<AdminV2MemberMergePreviewResponse>();
    lookup.mockResolvedValue(found(HIT));
    previewCall
      .mockResolvedValueOnce(sheet(BEN))
      .mockReturnValueOnce(reread.promise)
      .mockResolvedValue(sheet(BEN));
    writeCall.mockResolvedValue(merged());
    const view = renderPage("u1", client);
    await find("ben.merge@example.com");
    confirmMerge();
    fireEvent.click(mergeButton());
    await flush();
    expect(previewCall).toHaveBeenCalledTimes(2);
    view.unmount();

    renderPage("u1", client);
    await flush();
    await act(async () => reread.resolve(sheet(BEN)));
    await flush();
    expect(writeCall).not.toHaveBeenCalled();
    expect(client.isMutating()).toBe(0);

    await find("ben.merge@example.com");
    confirmMerge();
    await pressMerge();
    expect(writeCall).toHaveBeenCalledTimes(1);
    expect(doneBox()).toBeTruthy();
  });

  it("F1: a write that ends with no answer after the admin left > the page opened again says so, refuses the other kept side before any read, and the same side sends the same mergeId", async () => {
    const client = makeQueryClient();
    uuid
      .mockReturnValueOnce("aaaaaaaa-0000-4000-8000-00000000000a")
      .mockReturnValueOnce("bbbbbbbb-0000-4000-8000-00000000000b");
    const first = deferred<AdminV2MemberMergeResponse>();
    lookup.mockResolvedValue(found(HIT));
    previewCall.mockResolvedValue(sheet(BEN));
    writeCall
      .mockReturnValueOnce(first.promise)
      .mockResolvedValue(merged({ duplicate: true }));
    const view = renderPage("u1", client);
    await find("ben.merge@example.com");
    confirmMerge();
    await pressMerge();
    // While it is out, "Merging…" says so: no note yet.
    expect(screen.getByRole("button", { name: "Merging…" })).toBeTruthy();
    expect(screen.queryByText(unanswered("Alice Smith"))).toBeNull();
    view.unmount();

    renderPage("u1", client);
    await act(async () => first.reject(new Error(OFFLINE)));
    await flush();
    expect(findBox().disabled).toBe(false);
    await find("ben.merge@example.com");
    expect(screen.getByText(unanswered("Alice Smith"))).toBeTruthy();

    fireEvent.click(swapButton());
    confirmMerge("Ben Lee");
    const reads = previewCall.mock.calls.length;
    await pressMerge();
    expect(writeCall).toHaveBeenCalledTimes(1);
    // Refused before the re-read: no logged personal-data read is spent.
    expect(previewCall).toHaveBeenCalledTimes(reads);
    expect(screen.getByRole("alert").textContent).toBe(
      `Nothing was sent. ${unanswered("Alice Smith")}`,
    );
    expect((tickBox("Ben Lee") as HTMLInputElement).checked).toBe(false);

    fireEvent.click(swapButton());
    confirmMerge("Alice Smith");
    await pressMerge();
    expect(sentBodies().map((body) => body.mergeId)).toEqual([
      "aaaaaaaa-0000-4000-8000-00000000000a",
      "aaaaaaaa-0000-4000-8000-00000000000a",
    ]);
    expect(uuid).toHaveBeenCalledTimes(1);
    expect(
      within(doneBox()).getByText(
        "This merge was already done, so nothing moved again.",
      ),
    ).toBeTruthy();
  });

  it("F1: opened from the other member's profile, where the kept side starts reversed > refused too, until the admin keeps the side that was sent", async () => {
    const client = makeQueryClient();
    const first = deferred<AdminV2MemberMergeResponse>();
    lookup.mockImplementation(async (text: string) =>
      found(text.startsWith("alice") ? ALICE_HIT : HIT),
    );
    previewCall.mockImplementation(async (memberId: string) =>
      memberId === "u1"
        ? sheet(BEN)
        : { ...sheet(BEN), member: BEN, other: ALICE },
    );
    writeCall
      .mockReturnValueOnce(first.promise)
      .mockResolvedValue(merged({ duplicate: true }));
    const view = renderPage("u1", client);
    await find("ben.merge@example.com");
    confirmMerge();
    await pressMerge();
    view.unmount();
    await act(async () => first.reject(refusal(503, "The server is busy.")));
    await flush();

    renderPage(OTHER_ID, client);
    await find("alice.merge@example.com");
    expect((keep("Ben Lee") as HTMLInputElement).checked).toBe(true);
    expect(screen.getByText(unanswered("Alice Smith"))).toBeTruthy();
    confirmMerge("Ben Lee");
    await pressMerge();
    expect(writeCall).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("alert").textContent).toBe(
      `Nothing was sent. ${unanswered("Alice Smith")}`,
    );

    fireEvent.click(keep("Alice Smith"));
    confirmMerge("Alice Smith");
    await pressMerge();
    const bodies = sentBodies();
    expect(bodies).toHaveLength(2);
    expect(bodies[1]).toMatchObject({
      keptUserId: "u1",
      closedUserId: OTHER_ID,
      mergeId: bodies[0].mergeId,
    });
  });

  it("F1: a definite answer after the admin left (here a refusal) frees the pair: no note, and the other kept side gets its own id", async () => {
    const client = makeQueryClient();
    uuid
      .mockReturnValueOnce("aaaaaaaa-0000-4000-8000-00000000000a")
      .mockReturnValueOnce("bbbbbbbb-0000-4000-8000-00000000000b");
    const first = deferred<AdminV2MemberMergeResponse>();
    lookup.mockResolvedValue(found(HIT));
    previewCall.mockResolvedValue(sheet(BEN));
    writeCall.mockReturnValueOnce(first.promise).mockResolvedValue(merged());
    const view = renderPage("u1", client);
    await find("ben.merge@example.com");
    confirmMerge();
    await pressMerge();
    view.unmount();
    await act(async () =>
      first.reject(refusal(400, "Choose two different accounts.")),
    );
    await flush();

    renderPage("u1", client);
    await find("ben.merge@example.com");
    expect(screen.queryByText(unanswered("Alice Smith"))).toBeNull();
    fireEvent.click(swapButton());
    confirmMerge("Ben Lee");
    await pressMerge();
    expect(sentBodies().map((body) => body.mergeId)).toEqual([
      "aaaaaaaa-0000-4000-8000-00000000000a",
      "bbbbbbbb-0000-4000-8000-00000000000b",
    ]);
    expect(doneBox()).toBeTruthy();
  });

  it("F1: the other side's press already past its first check when the first write ends with no answer > still nothing is sent", async () => {
    const client = makeQueryClient();
    const reread = deferred<AdminV2MemberMergePreviewResponse>();
    const first = deferred<AdminV2MemberMergeResponse>();
    lookup.mockImplementation(async (text: string) =>
      found(text.startsWith("alice") ? ALICE_HIT : HIT),
    );
    const fromBen = { ...sheet(BEN), member: BEN, other: ALICE };
    previewCall
      .mockResolvedValueOnce(sheet(BEN)) // A's compare
      .mockResolvedValueOnce(fromBen) // B's compare
      .mockReturnValueOnce(reread.promise) // B's press, held
      .mockResolvedValue(sheet(BEN)); // A's press
    writeCall.mockReturnValueOnce(first.promise).mockResolvedValue(merged());
    const a = pageControls(renderPage("u1", client).container);
    const b = within(renderPage(OTHER_ID, client).container);
    await a.find("ben.merge@example.com");
    fireEvent.change(b.getByRole("textbox", { name: "Other account" }), {
      target: { value: "alice.merge@example.com" },
    });
    await flush(400);
    a.confirm();
    fireEvent.change(b.getByRole("textbox", { name: "Why you are merging" }), {
      target: { value: REASON },
    });
    fireEvent.click(
      b.getByRole("checkbox", {
        name: "I checked both accounts belong to Ben Lee",
      }),
    );

    // B presses first and waits on its re-read; A then presses and sends.
    fireEvent.click(b.getByRole("button", { name: "Merge accounts" }));
    await flush();
    fireEvent.click(a.merge());
    await flush();
    expect(writeCall).toHaveBeenCalledTimes(1);
    await act(async () => first.reject(new Error(OFFLINE)));
    await flush();
    await act(async () => reread.resolve(fromBen));
    await flush();

    expect(writeCall).toHaveBeenCalledTimes(1);
    expect(b.getByRole("alert").textContent).toBe(
      `Nothing was sent. ${unanswered("Alice Smith")}`,
    );
  });
});

/* ---------- Review L1 on #5671 (#4336): a replay whose result is withheld ---------- */

/** The replay's coded 403, as the admin client rejects it: the merge went through. */
function withheld() {
  return {
    status: 403,
    data: {
      statusCode: 403,
      code: ADMIN_V2_MEMBER_MERGE_REPLAY_OUT_OF_SCOPE_CODE,
      message: ADMIN_V2_MEMBER_MERGE_REPLAY_OUT_OF_SCOPE_MESSAGE,
    },
  };
}

const ID_A = "aaaaaaaa-0000-4000-8000-0000000000a1";
const ID_B = "bbbbbbbb-0000-4000-8000-0000000000b2";

/**
 * Merge, get a 500, then press Try again, which `second` answers; every
 * later write is the 201 replay.
 */
async function failThenTryAgain(
  second: unknown,
  client: QueryClient = makeQueryClient(),
) {
  uuid.mockReturnValueOnce(ID_A).mockReturnValueOnce(ID_B);
  lookup.mockResolvedValue(found(HIT));
  previewCall.mockResolvedValue(sheet(BEN));
  writeCall
    .mockRejectedValueOnce(refusal(500, "Internal server error"))
    .mockRejectedValueOnce(second)
    .mockResolvedValue(merged({ duplicate: true }));
  const view = renderPage("u1", client);
  await find("ben.merge@example.com");
  confirmMerge();
  await pressMerge();
  const tryAgain = screen.getByRole("button", { name: "Try again" });
  tryAgain.focus();
  fireEvent.click(tryAgain);
  await flush();
  return view;
}

/** The sheet drawn after the replay's coded 403 (review L1 on #5694). */
const withheldBox = () =>
  screen
    .getByRole("heading", { level: 2, name: "Accounts merged" })
    .closest("section") as HTMLElement;

describe("MemberMergePage > a replay whose result is withheld (review L1 on #5671, L1 on #5694)", () => {
  it("Try again meets the replay's coded 403 > drawn like a 201: no compare sheet, After box, confirm or Merge accounts; the server's sentence under 'Accounts merged', which takes focus", async () => {
    await failThenTryAgain(withheld());

    const box = withheldBox();
    expect(
      within(box).getByText(ADMIN_V2_MEMBER_MERGE_REPLAY_OUT_OF_SCOPE_MESSAGE),
    ).toBeTruthy();
    // The pre-merge sheet is gone: it would show balances from before the
    // merge and offer the merge again.
    expect(
      screen.queryByRole("table", { name: "Compare the two accounts" }),
    ).toBeNull();
    expect(
      screen.queryByRole("heading", { name: "After the merge" }),
    ).toBeNull();
    expect(screen.queryByRole("button", { name: "Merge accounts" })).toBeNull();
    expect(screen.queryByRole("checkbox")).toBeNull();
    expect(
      screen.queryByRole("textbox", { name: "Why you are merging" }),
    ).toBeNull();
    expect(screen.queryByRole("textbox", { name: "Other account" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
    // Try again is gone: focus lands on the heading, which a browser can
    // focus only with tabindex -1 (review L4 on #5694).
    const heading = within(box).getByRole("heading", {
      name: "Accounts merged",
    });
    expect(heading.getAttribute("tabindex")).toBe("-1");
    expect(document.activeElement).toBe(heading);
    // The merge under this id went through, so the id stays (contract rule
    // 3): a send of this pair and side replays it.
    expect(sessionMergeId("u1", OTHER_ID)).toBe(ID_A);
    expect(uuid).toHaveBeenCalledTimes(1);
    expect(writeCall).toHaveBeenCalledTimes(2);
  });

  it("the coded 403 drops both members' cached reads, as a 201 does; other reads stay", async () => {
    const client = makeQueryClient();
    client.setQueryData(["getWithdrawDetail", OTHER_ID], { stale: true });
    client.setQueryData(["admin", "wallet", "detail", "u1"], { stale: true });
    client.setQueryData(["admin", "brands"], ["kept"]);

    await failThenTryAgain(withheld(), client);

    expect(withheldBox()).toBeTruthy();
    expect(
      client.getQueryData(["getWithdrawDetail", OTHER_ID]),
    ).toBeUndefined();
    expect(
      client.getQueryData(["admin", "wallet", "detail", "u1"]),
    ).toBeUndefined();
    expect(client.getQueryData(["admin", "brands"])).toEqual(["kept"]);
  });

  it("a reply that is not the coded 403 keeps the sheet > a plain 403 never draws 'Accounts merged'", async () => {
    await failThenTryAgain(refusal(403, "No access."));
    expect(
      screen.queryByRole("heading", { name: "Accounts merged" }),
    ).toBeNull();
    expect(compare()).toBeTruthy();
  });

  it("the coded 403 is a definite answer > on the next visit the other kept side is not held back as 'no answer'", async () => {
    const client = makeQueryClient();
    const view = await failThenTryAgain(withheld(), client);
    view.unmount();

    renderPage("u1", client);
    await find("ben.merge@example.com");
    expect(screen.queryByText(unanswered("Alice Smith"))).toBeNull();
    fireEvent.click(swapButton());
    confirmMerge("Ben Lee");
    await pressMerge();
    expect(sentBodies().map((body) => body.mergeId)).toEqual([
      ID_A,
      ID_A,
      ID_B,
    ]);
    expect(sentBodies()[2]).toMatchObject({
      keptUserId: OTHER_ID,
      closedUserId: "u1",
    });
  });

  // Review round 1 L1 on #5717: after the coded 403 the mark is cleared, so
  // the next visit's press of the same side is a first press, not a resend.
  // The coded 403 still means "this id merged the pair": the id stays.
  it("the coded 403 again on a first press of a later visit > drawn the same, and the id stays for this pair and side", async () => {
    const client = makeQueryClient();
    const view = await failThenTryAgain(withheld(), client);
    view.unmount();
    writeCall.mockRejectedValueOnce(withheld());

    renderPage("u1", client);
    await find("ben.merge@example.com");
    confirmMerge();
    await pressMerge();

    expect(
      within(withheldBox()).getByText(
        ADMIN_V2_MEMBER_MERGE_REPLAY_OUT_OF_SCOPE_MESSAGE,
      ),
    ).toBeTruthy();
    expect(sentBodies().map((body) => body.mergeId)).toEqual([
      ID_A,
      ID_A,
      ID_A,
    ]);
    // Contract rule 3: the merge under this id went through, so a refusal's
    // "new id next time" never applies to it.
    expect(sessionMergeId("u1", OTHER_ID)).toBe(ID_A);
    expect(uuid).toHaveBeenCalledTimes(1);
  });
});

/* ---------- Review L2 and L4 on #5694 (#4336): a refusal on Try again ---------- */

describe("MemberMergePage > a refusal on Try again of a send that got no answer (review L2 on #5694)", () => {
  it.each([
    ["the switch off", refusal(403, ADMIN_V2_MEMBER_MERGE_OFF_MESSAGE)],
    ["the role removed", refusal(403, ADMIN_V2_MEMBER_MERGE_FORBIDDEN_MESSAGE)],
    ["a 400", refusal(400, "reason should not be empty")],
    ["a 413", refusal(413, "request entity too large")],
  ])(
    "%s may answer before the mergeId lookup > the 'sent with no answer' mark stays and the page says so; this side sends the same id, the other side is refused",
    async (_label, refused) => {
      await failThenTryAgain(refused);

      const box = screen.getByRole("alert");
      // Try again is gone: focus moves to the refusal, which a browser can
      // focus only with tabindex -1 (review L4 on #5694).
      expect(box.getAttribute("tabindex")).toBe("-1");
      expect(document.activeElement).toBe(box);
      // The first send may still have merged: the page says so inside the
      // focused alert, so a screen reader reads it with the server's words,
      // not "switched off" alone (review round 1 L2 on #5717).
      expect(box).toHaveTextContent(refused.data.message);
      expect(box).toHaveTextContent(unanswered("Alice Smith"));
      expect(
        screen.getAllByText(unanswered("Alice Smith"), { exact: false }),
      ).toHaveLength(1);
      expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
      expect((tickBox() as HTMLInputElement).checked).toBe(false);
      expect(findBox().disabled).toBe(false);

      // The other kept side would go out with its own new id: refused.
      fireEvent.click(swapButton());
      confirmMerge("Ben Lee");
      await pressMerge();
      expect(writeCall).toHaveBeenCalledTimes(2);
      expect(screen.getByRole("alert").textContent).toBe(
        `Nothing was sent. ${unanswered("Alice Smith")}`,
      );

      // This side sends the same id: if the first send merged, the server
      // replays it, and nothing moves twice.
      fireEvent.click(swapButton());
      confirmMerge("Alice Smith");
      await pressMerge();
      expect(sentBodies().map((body) => body.mergeId)).toEqual([
        ID_A,
        ID_A,
        ID_A,
      ]);
      expect(uuid).toHaveBeenCalledTimes(1);
      expect(doneBox()).toBeTruthy();
    },
  );

  it.each([
    ["a 404", refusal(404, ADMIN_V2_MEMBER_MERGE_NOT_FOUND_MESSAGE)],
    ["a 409", refusal(409, ADMIN_V2_MEMBER_MERGE_ERASED_MESSAGE)],
    [
      "the head-office-only 403",
      {
        status: 403,
        data: {
          statusCode: 403,
          code: ADMIN_V2_MEMBER_MERGE_MYCASHBACK_HQ_ONLY_CODE,
          message: ADMIN_V2_MEMBER_MERGE_MYCASHBACK_HQ_ONLY_MESSAGE,
        },
      },
    ],
  ])(
    "%s answers only after the lookup found no finished merge > the earlier send is settled: no note, and the next press gets a new id",
    async (_label, refused) => {
      await failThenTryAgain(refused);

      const box = screen.getByRole("alert");
      expect(box).toHaveTextContent("Could not merge the accounts.");
      expect(box).toHaveTextContent(refused.data.message);
      expect(box.getAttribute("tabindex")).toBe("-1");
      expect(document.activeElement).toBe(box);
      expect(screen.queryByText(unanswered("Alice Smith"))).toBeNull();

      fireEvent.click(tickBox());
      await pressMerge();
      expect(sentBodies().map((body) => body.mergeId)).toEqual([
        ID_A,
        ID_A,
        ID_B,
      ]);
    },
  );
});
