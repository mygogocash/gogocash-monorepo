// @vitest-environment happy-dom
import {
  ADMIN_V2_MEMBER_MERGE_ACTIVITY_ACTION,
  ADMIN_V2_MEMBER_MERGE_BOTH_PASS_MESSAGE,
  ADMIN_V2_MEMBER_MERGE_ENTITLEMENT_ID,
  ADMIN_V2_MEMBER_MERGE_ERASED_MESSAGE,
  ADMIN_V2_MEMBER_MERGE_FORBIDDEN_MESSAGE,
  ADMIN_V2_MEMBER_MERGE_NOT_FOUND_MESSAGE,
  ADMIN_V2_MEMBER_MERGE_OFF_MESSAGE,
  ADMIN_V2_MEMBER_MERGE_PREVIEW_ACTION,
  adminV2MemberMergeFrozenMessage,
  type AdminV2MemberLookupHit,
  type AdminV2MemberLookupResponse,
  type AdminV2MemberMergeAccount,
  type AdminV2MemberMergePreviewResponse,
  type AdminV2MemberMergeRequest,
  type AdminV2MemberMergeResponse,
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

let uuid: MockInstance<Crypto["randomUUID"]>;

beforeEach(() => {
  // Only the timers: the lookup's typing pause and React Query's tick.
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  lookup.mockReset();
  previewCall.mockReset();
  writeCall.mockReset();
  uuid = vi.spyOn(crypto, "randomUUID");
  vi.stubEnv("NEXT_PUBLIC_API_URL", "");
});

afterEach(() => {
  cleanup();
  uuid.mockRestore();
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

/** Four bytes of a PNG header: "iVBORw==" in base64. */
function picture(name: string, type: string, size?: number): File {
  const file = new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], name, {
    type,
  });
  if (size !== undefined) Object.defineProperty(file, "size", { value: size });
  return file;
}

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
      "data:image/png;base64,iVBORw==",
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
        dataBase64: "iVBORw==",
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

  it("one mergeId per pair and kept side > a swap gets its own id, and swapping back reuses the first", async () => {
    uuid
      .mockReturnValueOnce("aaaaaaaa-0000-4000-8000-000000000001")
      .mockReturnValueOnce("bbbbbbbb-0000-4000-8000-000000000002");
    lookup.mockResolvedValue(found(HIT));
    previewCall.mockResolvedValue(sheet(BEN));
    writeCall.mockRejectedValue(refusal(400, "reason should not be empty"));
    renderPage();
    await find("ben.merge@example.com");
    confirmMerge();
    await pressMerge();
    fireEvent.click(swapButton());
    fireEvent.click(tickBox("Ben Lee"));
    await pressMerge();
    fireEvent.click(swapButton());
    fireEvent.click(tickBox("Alice Smith"));
    await pressMerge();

    const bodies = sentBodies();
    expect(bodies).toHaveLength(3);
    expect(bodies[0]).toMatchObject({
      keptUserId: "u1",
      closedUserId: OTHER_ID,
      mergeId: "aaaaaaaa-0000-4000-8000-000000000001",
    });
    expect(bodies[1]).toMatchObject({
      keptUserId: OTHER_ID,
      closedUserId: "u1",
      mergeId: "bbbbbbbb-0000-4000-8000-000000000002",
    });
    expect(bodies[2]).toMatchObject({
      keptUserId: "u1",
      closedUserId: OTHER_ID,
      mergeId: "aaaaaaaa-0000-4000-8000-000000000001",
    });
    expect(uuid).toHaveBeenCalledTimes(2);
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
    expect(
      screen.getByText(
        "The two accounts changed since you opened them. Check them again, then tick the box.",
      ),
    ).toBeTruthy();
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
    [400, "reason should not be empty"],
    [403, ADMIN_V2_MEMBER_MERGE_OFF_MESSAGE],
    [404, ADMIN_V2_MEMBER_MERGE_NOT_FOUND_MESSAGE],
    [413, "request entity too large"],
  ])(
    "%i > stays on 10A with the server's sentence, and the tick clears so Merge accounts is off until ticked again",
    async (status, message) => {
      lookup.mockResolvedValue(found(HIT));
      previewCall.mockResolvedValue(sheet(BEN));
      writeCall.mockRejectedValueOnce(refusal(status, message));
      writeCall.mockResolvedValueOnce(merged());
      renderPage();
      await find("ben.merge@example.com");
      confirmMerge();
      await pressMerge();

      expect(screen.getByRole("alert").textContent).toBe(message);
      expect(compare()).toBeTruthy();
      expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
      const box = tickBox() as HTMLInputElement;
      expect(box.checked).toBe(false);
      expect(box.disabled).toBe(false);
      expect(mergeButton().disabled).toBe(true);
      expect((reasonBox() as HTMLTextAreaElement).value).toBe(REASON);

      fireEvent.click(tickBox());
      await pressMerge();
      const bodies = sentBodies();
      expect(bodies).toHaveLength(2);
      expect(bodies[1].mergeId).toBe(bodies[0].mergeId);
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
      "Couldn't reach the server. Check your connection and try again.",
    ],
    ["a 500", refusal(500, "Internal server error"), "Internal server error"],
  ])(
    "%s > the message and Try again, which resends the same body with the same mergeId",
    async (_name, error, message) => {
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
      expect(within(box).getByText(message)).toBeTruthy();
      // What is on screen is what Try again sends: nothing can change it.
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

      fireEvent.click(within(box).getByRole("button", { name: "Try again" }));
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
});
