// @vitest-environment happy-dom
import {
  ADMIN_V2_INVITE_CODE_BAD_MESSAGE,
  ADMIN_V2_OUT_OF_SCOPE_MESSAGE,
  type AdminV2InviteCodeJourneysResponse,
} from "@gogocash/contracts";
import { act, cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({ getInviteCodeJourneys: vi.fn() }));

vi.mock("@/lib/api/adminV2BrandsMarketingApi", () => ({
  getInviteCodeJourneys: api.getInviteCodeJourneys,
}));

import { tryMockAdminV2BrandsMarketingRequest } from "@/lib/mockAdminV2BrandsMarketing";
import { renderWithAppQueryClient } from "@/redesign/testing/appQueryClient";

import { formatDateTimeLine } from "../format";
import DetailPanelDock from "../ui/DetailPanelDock";
import JourneyPanel from "./JourneyPanel";
import { INVITE_CODE_JOURNEYS_KEY } from "./useInviteCodeJourneys";

/** The contract mock draws its times back from the request time. */
const NOW = Date.parse("2026-11-03T05:00:00.000Z");
const DAY = 86_400_000;
const MINUTE = 60_000;

/** The mock's three GG7N2K friends (mockAdminV2BrandsMarketing.ts), most recent join first. */
const FRIEND_IPHONE = "665f0c0ffee00000000c0101";
const FRIEND_SAID_NO = "665f0c0ffee00000000c0102";
const FRIEND_MAC = "665f0c0ffee00000000c0103";
const INVITER = "665f0c0ffee00000000c0001";

/** A time the mock draws: `minutes` from a join `daysAgo` days before now. */
function at(daysAgo: number, minutes = 0): string {
  return formatDateTimeLine(
    new Date(NOW - daysAgo * DAY + minutes * MINUTE).toISOString(),
  );
}

/**
 * The contract mock's answer (#4377 slice 4, key `invite-code-journeys`), as
 * the typed client hands it over: the body, or what the axios client rejects
 * with (the response, `status` and `data`).
 */
async function fromMock({
  code,
}: {
  code: string;
}): Promise<AdminV2InviteCodeJourneysResponse> {
  const result = tryMockAdminV2BrandsMarketingRequest({
    method: "GET",
    path: ["admin", "referral-funnel", "journeys"],
    searchParams: new URLSearchParams({ code }),
    body: undefined,
    role: "viewer",
  });
  if (!result) throw new Error("The mock does not answer the journeys read.");
  if (result.status >= 400) {
    return Promise.reject({ status: result.status, data: result.body });
  }
  return result.body as AdminV2InviteCodeJourneysResponse;
}

/** The page's opener and the panel in its dock, as InviteFunnelPage draws them. */
function Harness() {
  const [open, setOpen] = useState(true);
  return (
    <div className="relative">
      <button type="button" onClick={() => setOpen(true)}>
        Search an invite code
      </button>
      <DetailPanelDock>
        <JourneyPanel open={open} onClose={() => setOpen(false)} />
      </DetailPanelDock>
    </div>
  );
}

function renderPanel() {
  const user = userEvent.setup();
  const view = renderWithAppQueryClient(<Harness />);
  return { user, ...view };
}

function panel(): HTMLElement {
  return screen.getByRole("dialog", { name: "One friend's journey" });
}

function box(): HTMLInputElement {
  return within(panel()).getByRole("searchbox", {
    name: "Invite code",
  }) as HTMLInputElement;
}

async function search(user: ReturnType<typeof userEvent.setup>, text: string) {
  await user.clear(box());
  await user.type(box(), text);
  await user.click(within(panel()).getByRole("button", { name: "Search" }));
}

function friendsTable(code: string): HTMLElement {
  return within(panel()).getByRole("table", {
    name: `Friends who joined through ${code}`,
  });
}

/** A KeyValueList block's rows by label, as read: label → value. */
function facts(title: string): Record<string, string> {
  const block = within(panel())
    .getByRole("heading", { name: title })
    .closest("section") as HTMLElement;
  return Object.fromEntries(
    Array.from(block.querySelectorAll("dt")).map((term) => [
      term.textContent ?? "",
      term.nextElementSibling?.textContent ?? "",
    ]),
  );
}

const DATE_TIME = /\d{2}\/\d{2}\/\d{4}/;

const COUNT_GG7N2K =
  "3 friends in Thailand joined through GG7N2K in the last 90 days.";

/**
 * The count's live region, always mounted right after the search form, so
 * screen readers hear each answer's count (#5416 review).
 */
function countRegion(): HTMLElement {
  const region = within(panel()).getByRole("search", {
    name: "Invite code search",
  }).nextElementSibling as HTMLElement;
  expect(region).toHaveAttribute("role", "status");
  return region;
}

/**
 * Tailwind is not loaded in tests, so a hiding class never computes to
 * display:none here: pin the classes and attributes that would take the
 * region out of the accessibility tree.
 */
function expectInAccessibilityTree(region: HTMLElement) {
  expect(region).not.toHaveAttribute("hidden");
  expect(region).not.toHaveAttribute("aria-hidden");
  for (const name of region.classList) {
    expect(name).not.toMatch(/(^|:)(hidden|invisible)$/);
  }
}

/** WCAG 2.5.3 (label in name): a button's accessible name holds the words it shows. */
function expectLabelInName(button: HTMLElement) {
  const shown = (button.textContent ?? "").trim();
  expect(shown).not.toBe("");
  expect(button.getAttribute("aria-label") ?? shown).toContain(shown);
}

/** A request the test answers when it chooses. */
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((settle) => {
    resolve = settle;
  });
  return { promise, resolve };
}

beforeEach(() => {
  vi.spyOn(Date, "now").mockReturnValue(NOW);
  // `clearAllMocks` keeps a `mockReturnValueOnce` a failed test never used,
  // which would answer the next test's search.
  api.getInviteCodeJourneys.mockReset();
  api.getInviteCodeJourneys.mockImplementation(fromMock);
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  window.localStorage.clear();
  window.sessionStorage.clear();
});

describe("1B · One friend's journey, from GET /admin/referral-funnel/journeys (#5402)", () => {
  it("before a search: the Invite code box and Search, the format hint, and nothing asked", async () => {
    renderPanel();
    expect(within(panel()).queryByText("Waiting on the server")).toBeNull();
    expect(box().closest("[inert]")).toBeNull();
    expect(box().value).toBe("");
    expect(box()).toHaveAccessibleDescription(
      "An invite code such as 4PLZ8N, or the inviter's member ID. Each search is logged as a member read.",
    );
    expect(
      within(panel()).getByText(
        "Search one invite code to see the friends in Thailand who joined through it in the last 90 days, and each friend's steps.",
      ),
    ).toBeInTheDocument();
    expect(
      within(panel()).getByRole("button", { name: "Search" }),
    ).toHaveAttribute("type", "submit");
    await act(async () => {});
    expect(api.getInviteCodeJourneys).not.toHaveBeenCalled();
  });

  it("loading: Searching, busy, and no friend or count yet", async () => {
    api.getInviteCodeJourneys.mockReturnValue(new Promise(() => {}));
    const { user } = renderPanel();
    await search(user, "GG7N2K");
    const status = within(panel()).getByText(
      "Searching for the friends who joined through this code",
    );
    expect(status.closest("[aria-busy='true']")).not.toBeNull();
    expect(within(panel()).queryByRole("table")).toBeNull();
    expect(within(panel()).queryByText(/joined through GG7N2K/)).toBeNull();
  });

  it("GG7N2K: the friends who joined, the latest first, each with the join, device, furthest step and member ID with Copy", async () => {
    const { user } = renderPanel();
    await user.type(box(), "GG7N2K{Enter}");
    expect(await within(panel()).findByText(COUNT_GG7N2K)).toBeInTheDocument();
    expect(within(panel()).queryByText(/Showing the latest/)).toBeNull();
    const rows = within(friendsTable("GG7N2K")).getAllByRole("row");
    expect(rows).toHaveLength(4);
    const first = within(rows[1]);
    expect(first.getByText(`Joined ${at(2)}`)).toBeInTheDocument();
    expect(
      first.getByText("iPhone · Furthest step: First approved purchase"),
    ).toBeInTheDocument();
    expect(first.getByText(FRIEND_IPHONE)).toHaveClass("font-ggc-mono");
    expect(
      first.getByRole("button", { name: `Copy member ID ${FRIEND_IPHONE}` }),
    ).toBeInTheDocument();
    expect(first.queryByText(/cookies/)).toBeNull();
    const second = within(rows[2]);
    expect(second.getByText(`Joined ${at(9)}`)).toBeInTheDocument();
    expect(
      second.getByText("Other Android · Furthest step: Created an account"),
    ).toBeInTheDocument();
    expect(
      second.getByText("Said no to cookies: no times"),
    ).toBeInTheDocument();
    expect(
      within(rows[3]).getByText("Mac · Furthest step: Phone verified"),
    ).toBeInTheDocument();
    expect(api.getInviteCodeJourneys).toHaveBeenCalledTimes(1);
    expect(api.getInviteCodeJourneys).toHaveBeenCalledWith({ code: "GG7N2K" });
  });

  it("View steps: one friend's journey, every step the server sends with its time, and focus on Back", async () => {
    const { user } = renderPanel();
    await search(user, "GG7N2K");
    await user.click(
      await within(panel()).findByRole("button", {
        name: `View steps of ${FRIEND_IPHONE} on iPhone`,
      }),
    );
    const back = within(panel()).getByRole("button", {
      name: "Back to the friends",
    });
    expect(document.activeElement).toBe(back);
    expect(within(panel()).queryByRole("table")).toBeNull();
    expect(facts("Friend")).toEqual({
      "Member ID": FRIEND_IPHONE,
      Joined: at(2),
      Device: "iPhone",
      Link: "Short link",
      Cookies: "Accepted",
      "First opened": at(2, -12),
      "Last seen": at(2, 30 * 60),
    });
    expect(
      within(panel()).getByRole("button", { name: "Copy member ID" }),
    ).toBeInTheDocument();
    expect(facts("Steps")).toEqual({
      "Opened the link": at(2, -12),
      "Link worked": at(2, -12),
      "Saw the cookie banner": at(2, -11),
      "Said no": "Not reached",
      Accepted: at(2, -10),
      "Started signing up": at(2, -8),
      "Created an account": at(2),
      "Phone verified": at(2, 5),
      "First activation": at(2, 20 * 60),
      "First approved purchase": at(2, 30 * 60),
    });
    expect(
      within(panel()).queryByText(/so their steps show no times/),
    ).toBeNull();
    // The steps came in the search's answer: opening a friend asks nothing.
    expect(api.getInviteCodeJourneys).toHaveBeenCalledTimes(1);
  });

  it("a friend who said no to cookies shows no times: every step reached without one, and the reason in words", async () => {
    const { user } = renderPanel();
    await search(user, "GG7N2K");
    await user.click(
      await within(panel()).findByRole("button", {
        name: `View steps of ${FRIEND_SAID_NO} on Other Android`,
      }),
    );
    expect(
      within(panel()).getByText(
        "This friend said no to cookies, so their steps show no times. Joined is when their account was made.",
      ),
    ).toBeInTheDocument();
    const steps = facts("Steps");
    expect(steps["Opened the link"]).toBe("Reached, no time");
    expect(steps["Said no"]).toBe("Reached, no time");
    expect(steps.Accepted).toBe("Not reached");
    expect(steps["Created an account"]).toBe("Reached, no time");
    expect(Object.values(steps).some((value) => DATE_TIME.test(value))).toBe(
      false,
    );
    const friend = facts("Friend");
    expect(friend.Cookies).toBe("Said no");
    expect(friend["First opened"]).toBe("No time");
    expect(friend["Last seen"]).toBe("No time");
    // The join is the account's own record, and the only time drawn.
    expect(friend.Joined).toBe(at(9));
    expect(
      Object.values(friend).filter((value) => DATE_TIME.test(value)),
    ).toEqual([at(9)]);
  });

  it("Back returns to the friends, with focus on the friend that was open", async () => {
    const { user } = renderPanel();
    await search(user, "GG7N2K");
    await user.click(
      await within(panel()).findByRole("button", {
        name: `View steps of ${FRIEND_MAC} on Mac`,
      }),
    );
    await user.click(
      within(panel()).getByRole("button", { name: "Back to the friends" }),
    );
    expect(within(friendsTable("GG7N2K")).getAllByRole("row")).toHaveLength(4);
    expect(document.activeElement).toBe(
      within(panel()).getByRole("button", {
        name: `View steps of ${FRIEND_MAC} on Mac`,
      }),
    );
    expect(api.getInviteCodeJourneys).toHaveBeenCalledTimes(1);
  });

  it("the inviter's member ID (a referral_id link) reads as the same invite", async () => {
    const { user } = renderPanel();
    await search(user, INVITER);
    expect(
      await within(panel()).findByText(
        `3 friends in Thailand joined through ${INVITER} in the last 90 days.`,
      ),
    ).toBeInTheDocument();
    expect(within(friendsTable(INVITER)).getAllByRole("row")).toHaveLength(4);
  });

  it("MANY64: an exact total past one answer reads 50 of N", async () => {
    const { user } = renderPanel();
    await search(user, "MANY64");
    expect(
      await within(panel()).findByText(
        "64 friends in Thailand joined through MANY64 in the last 90 days.",
      ),
    ).toBeInTheDocument();
    expect(
      within(panel()).getByText("Showing the latest 50 of 64."),
    ).toBeInTheDocument();
    expect(within(friendsTable("MANY64")).getAllByRole("row")).toHaveLength(51);
  });

  it("CAPPED: a total past the read limit reads N or more, never as exact", async () => {
    const { user } = renderPanel();
    await search(user, "CAPPED");
    expect(
      await within(panel()).findByText(
        "500 or more friends in Thailand joined through CAPPED in the last 90 days.",
      ),
    ).toBeInTheDocument();
    expect(
      within(panel()).getByText("Showing the latest 50 of 500 or more."),
    ).toBeInTheDocument();
    expect(within(panel()).queryByText(/^500 friends/)).toBeNull();
    expect(within(friendsTable("CAPPED")).getAllByRole("row")).toHaveLength(51);
  });

  it("a capped read with no friend in its latest 500 records says only those were checked, never that nobody joined (#5416 review)", async () => {
    // The server stops at 500 joined records, then drops friends outside
    // Thailand and links opened after joining: a busy code can answer 0.
    api.getInviteCodeJourneys.mockResolvedValue({
      code: "BUSY01",
      window_days: 90,
      since: new Date(NOW - 90 * DAY).toISOString(),
      total: 0,
      total_capped: true,
      journeys: [],
    } satisfies AdminV2InviteCodeJourneysResponse);
    const { user } = renderPanel();
    await search(user, "BUSY01");
    expect(
      await within(panel()).findByText(
        "None of the latest 500 records for BUSY01 is a friend in Thailand who joined in the last 90 days",
      ),
    ).toBeInTheDocument();
    expect(
      within(panel()).getByText(
        "This code has more records than one search reads, so the older ones were not checked. A visitor who never joined is counted on the funnel, never listed.",
      ),
    ).toBeInTheDocument();
    expect(within(panel()).queryByText(/^No friend/)).toBeNull();
    expect(within(panel()).queryByRole("table")).toBeNull();
  });

  it("the count is announced: its live region is in the accessibility tree before the first answer, and that same region holds each count (#5416 review)", async () => {
    const pending = deferred<AdminV2InviteCodeJourneysResponse>();
    api.getInviteCodeJourneys.mockReturnValueOnce(pending.promise);
    const { user } = renderPanel();
    const region = countRegion();
    expect(region).toBeEmptyDOMElement();
    expectInAccessibilityTree(region);
    await search(user, "GG7N2K");
    expect(
      within(panel()).getByText(
        "Searching for the friends who joined through this code",
      ),
    ).toBeInTheDocument();
    expect(countRegion()).toBe(region);
    expect(region).toBeEmptyDOMElement();
    expectInAccessibilityTree(region);
    const answer = await fromMock({ code: "GG7N2K" });
    await act(async () => pending.resolve(answer));
    expect(await within(region).findByText(COUNT_GG7N2K)).toBeInTheDocument();
    expect(countRegion()).toBe(region);
    expectInAccessibilityTree(region);
  });

  it.each([
    ["a code nobody joined through", "", "ZZZZZZ", "ZZZZZZ"],
    ["the empty fixture", "invite-code-journeys:empty", "gg7-n2k", "GG7N2K"],
  ])(
    "no friends for this code (%s): nobody joined in the window, and no list",
    async (_what, state, typed, read) => {
      vi.stubEnv("NEXT_PUBLIC_ADMIN_V2_MOCK", state);
      const { user } = renderPanel();
      await search(user, typed);
      expect(
        await within(panel()).findByText(
          `No friend in Thailand joined through ${read} in the last 90 days`,
        ),
      ).toBeInTheDocument();
      expect(
        within(panel()).getByText(
          "A friend shows here once they create an account after opening this invite. A visitor who never joined is counted on the funnel, never listed.",
        ),
      ).toBeInTheDocument();
      expect(within(panel()).queryByRole("table")).toBeNull();
      expect(within(panel()).queryByRole("alert")).toBeNull();
    },
  );

  it("a code that is not valid: the box says so in the server's words until the code changes", async () => {
    const { user } = renderPanel();
    await search(user, "4PLZ");
    await waitFor(() => expect(box()).toHaveAttribute("aria-invalid", "true"));
    expect(box()).toHaveAccessibleDescription(ADMIN_V2_INVITE_CODE_BAD_MESSAGE);
    expect(within(panel()).queryByRole("table")).toBeNull();
    expect(within(panel()).queryByRole("alert")).toBeNull();
    expect(within(panel()).queryByText(/Could not load/)).toBeNull();
    await user.type(box(), "8N");
    expect(box()).not.toHaveAttribute("aria-invalid");
    expect(box()).toHaveAccessibleDescription(
      "An invite code such as 4PLZ8N, or the inviter's member ID. Each search is logged as a member read.",
    );
  });

  it("the box takes no more than the 64 characters the server accepts", async () => {
    const { user } = renderPanel();
    expect(box()).toHaveAttribute("maxlength", "64");
    await user.type(box(), "A".repeat(70));
    expect(box().value).toHaveLength(64);
  });

  it("refused (outside the admin's countries): the server's words, announced, with no Try again", async () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_V2_MOCK", "invite-code-journeys:refused");
    const { user } = renderPanel();
    await search(user, "GG7N2K");
    const alert = await within(panel()).findByRole("alert");
    expect(alert.textContent).toBe(ADMIN_V2_OUT_OF_SCOPE_MESSAGE);
    expect(
      within(panel()).queryByRole("button", { name: "Try again" }),
    ).toBeNull();
    expect(within(panel()).queryByText(/Could not load/)).toBeNull();
    expect(within(panel()).queryByRole("table")).toBeNull();
    expect(box()).not.toHaveAttribute("aria-invalid");
  });

  it("could not load: the server's words and Try again, which searches once more", async () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_V2_MOCK", "invite-code-journeys:error");
    const { user } = renderPanel();
    await search(user, "GG7N2K");
    const alert = await within(panel()).findByRole("alert");
    expect(
      within(alert).getByText("Could not load the friends for this code"),
    ).toBeInTheDocument();
    expect(
      within(alert).getByText("Internal server error"),
    ).toBeInTheDocument();
    expect(api.getInviteCodeJourneys).toHaveBeenCalledTimes(1);
    vi.stubEnv("NEXT_PUBLIC_ADMIN_V2_MOCK", "");
    await user.click(within(alert).getByRole("button", { name: "Try again" }));
    expect(await within(panel()).findByText(COUNT_GG7N2K)).toBeInTheDocument();
    expect(api.getInviteCodeJourneys).toHaveBeenCalledTimes(2);
  });

  it("Try again shows Searching while it reads, and keeps keyboard focus in the panel, on the box (#5416 review)", async () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_V2_MOCK", "invite-code-journeys:error");
    const { user } = renderPanel();
    await search(user, "GG7N2K");
    const alert = await within(panel()).findByRole("alert");
    vi.stubEnv("NEXT_PUBLIC_ADMIN_V2_MOCK", "");
    const again = deferred<AdminV2InviteCodeJourneysResponse>();
    api.getInviteCodeJourneys.mockReturnValueOnce(again.promise);
    await user.click(within(alert).getByRole("button", { name: "Try again" }));
    expect(
      within(panel()).getByText(
        "Searching for the friends who joined through this code",
      ),
    ).toBeInTheDocument();
    expect(within(panel()).queryByRole("alert")).toBeNull();
    // The Try again button left with the error block; focus must not fall
    // to the page behind the panel.
    expect(document.activeElement).toBe(box());
    const answer = await fromMock({ code: "GG7N2K" });
    await act(async () => again.resolve(answer));
    expect(await within(panel()).findByText(COUNT_GG7N2K)).toBeInTheDocument();
    expect(document.activeElement).toBe(box());
    expect(api.getInviteCodeJourneys).toHaveBeenCalledTimes(2);
  });

  it("Search again on the same code shows Searching while it reads, never the last answer (#5416 review)", async () => {
    const { user } = renderPanel();
    await search(user, "GG7N2K");
    await within(panel()).findByText(COUNT_GG7N2K);
    const again = deferred<AdminV2InviteCodeJourneysResponse>();
    api.getInviteCodeJourneys.mockReturnValueOnce(again.promise);
    await user.click(within(panel()).getByRole("button", { name: "Search" }));
    expect(
      within(panel()).getByText(
        "Searching for the friends who joined through this code",
      ),
    ).toBeInTheDocument();
    expect(within(panel()).queryByRole("table")).toBeNull();
    expect(within(panel()).queryByText(COUNT_GG7N2K)).toBeNull();
    const answer = await fromMock({ code: "GG7N2K" });
    await act(async () => again.resolve(answer));
    expect(await within(panel()).findByText(COUNT_GG7N2K)).toBeInTheDocument();
    expect(api.getInviteCodeJourneys).toHaveBeenCalledTimes(2);
  });

  it("a new search from one friend's steps shows the new code's friends, with focus kept in the box (#5416 review)", async () => {
    const { user } = renderPanel();
    await search(user, "GG7N2K");
    await user.click(
      await within(panel()).findByRole("button", {
        name: `View steps of ${FRIEND_IPHONE} on iPhone`,
      }),
    );
    await user.clear(box());
    await user.type(box(), "MANY64{Enter}");
    expect(
      await within(panel()).findByText(
        "64 friends in Thailand joined through MANY64 in the last 90 days.",
      ),
    ).toBeInTheDocument();
    // The list, never the new code's friend at the place that was open.
    expect(within(friendsTable("MANY64")).getAllByRole("row")).toHaveLength(51);
    expect(
      within(panel()).queryByRole("button", { name: "Back to the friends" }),
    ).toBeNull();
    expect(document.activeElement).toBe(box());
  });

  it("a new search after Back keeps focus in the box, never on a friend in the new list (#5416 review)", async () => {
    const { user } = renderPanel();
    await search(user, "GG7N2K");
    await user.click(
      await within(panel()).findByRole("button", {
        name: `View steps of ${FRIEND_MAC} on Mac`,
      }),
    );
    await user.click(
      within(panel()).getByRole("button", { name: "Back to the friends" }),
    );
    await user.clear(box());
    await user.type(box(), "MANY64{Enter}");
    expect(
      await within(panel()).findByText(
        "64 friends in Thailand joined through MANY64 in the last 90 days.",
      ),
    ).toBeInTheDocument();
    expect(within(friendsTable("MANY64")).getAllByRole("row")).toHaveLength(51);
    expect(document.activeElement).toBe(box());
  });
});

describe("1B · the search stays a member read (#5402)", () => {
  it("one Search is one request; typing, an empty box, View steps and Back ask nothing", async () => {
    const { user } = renderPanel();
    await user.click(within(panel()).getByRole("button", { name: "Search" }));
    await user.type(box(), "   ");
    await user.keyboard("{Enter}");
    await user.clear(box());
    await user.type(box(), "  GG7N2K ");
    await act(async () => {});
    expect(api.getInviteCodeJourneys).not.toHaveBeenCalled();
    await user.keyboard("{Enter}");
    await user.click(
      await within(panel()).findByRole("button", {
        name: `View steps of ${FRIEND_IPHONE} on iPhone`,
      }),
    );
    await user.click(
      within(panel()).getByRole("button", { name: "Back to the friends" }),
    );
    expect(api.getInviteCodeJourneys).toHaveBeenCalledTimes(1);
    expect(api.getInviteCodeJourneys).toHaveBeenCalledWith({ code: "GG7N2K" });
  });

  it("Search again on the same code reads again, as the admin asked", async () => {
    const { user } = renderPanel();
    await search(user, "GG7N2K");
    await within(panel()).findByText(COUNT_GG7N2K);
    await user.click(within(panel()).getByRole("button", { name: "Search" }));
    await within(panel()).findByText(COUNT_GG7N2K);
    expect(api.getInviteCodeJourneys).toHaveBeenCalledTimes(2);
  });

  it("a double-click on Search is one read: on the first search, and on the same code again (#5416 review)", async () => {
    // Each request is one more access-log entry. The second click lands
    // while the first read is still on its way, so it joins that read
    // instead of dropping it for a new one.
    const answer = await fromMock({ code: "GG7N2K" });
    const first = deferred<AdminV2InviteCodeJourneysResponse>();
    api.getInviteCodeJourneys.mockReturnValueOnce(first.promise);
    const { user } = renderPanel();
    await user.type(box(), "GG7N2K");
    await user.dblClick(
      within(panel()).getByRole("button", { name: "Search" }),
    );
    await act(async () => first.resolve(answer));
    expect(await within(panel()).findByText(COUNT_GG7N2K)).toBeInTheDocument();
    expect(api.getInviteCodeJourneys).toHaveBeenCalledTimes(1);
    const again = deferred<AdminV2InviteCodeJourneysResponse>();
    api.getInviteCodeJourneys.mockReturnValue(again.promise);
    await user.dblClick(
      within(panel()).getByRole("button", { name: "Search" }),
    );
    await act(async () => again.resolve(answer));
    expect(await within(panel()).findByText(COUNT_GG7N2K)).toBeInTheDocument();
    expect(api.getInviteCodeJourneys).toHaveBeenCalledTimes(2);
  });

  it('a write elsewhere that refreshes every referral read (["admin", "ref"], the inviter repairs) never searches again (#5416 review)', async () => {
    const { user, client } = renderPanel();
    await search(user, "GG7N2K");
    await within(panel()).findByText(COUNT_GG7N2K);
    await act(async () => {
      await client.invalidateQueries({ queryKey: ["admin", "ref"] });
    });
    expect(within(panel()).getByText(COUNT_GG7N2K)).toBeInTheDocument();
    expect(within(friendsTable("GG7N2K")).getAllByRole("row")).toHaveLength(4);
    expect(api.getInviteCodeJourneys).toHaveBeenCalledTimes(1);
  });

  it("the code and the friends' ids never reach the address, storage or the console", async () => {
    const said = (["log", "info", "warn", "error", "debug"] as const).map(
      (method) => vi.spyOn(console, method),
    );
    const before = window.location.href;
    const { user } = renderPanel();
    await search(user, "GG7N2K");
    await user.click(
      await within(panel()).findByRole("button", {
        name: `View steps of ${FRIEND_SAID_NO} on Other Android`,
      }),
    );
    const secrets = ["GG7N2K", FRIEND_IPHONE, FRIEND_SAID_NO, FRIEND_MAC];
    expect(window.location.href).toBe(before);
    const stored = JSON.stringify([
      Object.entries(window.localStorage),
      Object.entries(window.sessionStorage),
    ]);
    for (const secret of secrets) expect(stored).not.toContain(secret);
    const printed = JSON.stringify(said.flatMap((spy) => spy.mock.calls));
    for (const secret of secrets) expect(printed).not.toContain(secret);
  });

  it("closing the panel keeps nothing: the box is empty on reopen and the answer has left the cache", async () => {
    const { user, client } = renderPanel();
    await search(user, "GG7N2K");
    await within(panel()).findByText(COUNT_GG7N2K);
    await user.click(
      within(panel()).getByRole("button", {
        name: "Close one friend's journey",
      }),
    );
    expect(screen.queryByRole("dialog")).toBeNull();
    await waitFor(() =>
      expect(
        client
          .getQueryCache()
          .findAll({ queryKey: [...INVITE_CODE_JOURNEYS_KEY] }),
      ).toHaveLength(0),
    );
    await user.click(
      screen.getByRole("button", { name: "Search an invite code" }),
    );
    expect(box().value).toBe("");
    expect(within(panel()).queryByRole("table")).toBeNull();
    expect(within(panel()).queryByText(/GG7N2K/)).toBeNull();
    expect(
      within(panel()).getByText(
        "Search one invite code to see the friends in Thailand who joined through it in the last 90 days, and each friend's steps.",
      ),
    ).toBeInTheDocument();
    expect(api.getInviteCodeJourneys).toHaveBeenCalledTimes(1);
  });
});

describe("1B · permission: a viewer (analyst@gogocash.co)", () => {
  it("searches and reads, and sees no write, decision or message control", async () => {
    const { user } = renderPanel();
    await search(user, "GG7N2K");
    await within(panel()).findByText(COUNT_GG7N2K);
    const allowed = [
      /^Close one friend's journey$/,
      /^Search$/,
      /^Copy member ID [0-9a-f]{24}$/,
      /^View steps of [0-9a-f]{24} on .+$/,
    ];
    const names = within(panel())
      .getAllByRole("button")
      .map(
        (button) =>
          button.getAttribute("aria-label") ?? button.textContent?.trim() ?? "",
      );
    expect(names).toHaveLength(8);
    for (const name of names) {
      expect(allowed.some((pattern) => pattern.test(name))).toBe(true);
    }
    expect(within(panel()).queryByRole("checkbox")).toBeNull();
    expect(within(panel()).queryByRole("combobox")).toBeNull();
    expect(within(panel()).getAllByRole("searchbox")).toHaveLength(1);
  });

  it("every control in the panel has an accessible name, in the list and in one friend's steps", async () => {
    const { user } = renderPanel();
    await search(user, "GG7N2K");
    const controls = async () => [
      ...within(panel()).getAllByRole("button"),
      ...within(panel()).getAllByRole("searchbox"),
    ];
    await within(panel()).findByRole("table");
    for (const control of await controls()) {
      expect(control).toHaveAccessibleName();
    }
    await user.click(
      within(panel()).getByRole("button", {
        name: `View steps of ${FRIEND_IPHONE} on iPhone`,
      }),
    );
    for (const control of await controls()) {
      expect(control).toHaveAccessibleName();
    }
  });

  it("each button's accessible name holds the words it shows, so a voice command reaches it (WCAG 2.5.3, label in name)", async () => {
    const { user } = renderPanel();
    await search(user, "GG7N2K");
    await within(panel()).findByRole("table");
    const steps = within(panel()).getAllByRole("button", {
      name: /^View steps of /,
    });
    expect(steps).toHaveLength(3);
    for (const button of steps) {
      expect(button).toHaveTextContent(/^View steps$/);
      expectLabelInName(button);
    }
    // Every other button with words: Search, and Back in one friend's steps.
    // The icon-only Close and Copy buttons show no words.
    const worded = () =>
      within(panel())
        .getAllByRole("button")
        .filter((button) => (button.textContent ?? "").trim() !== "");
    for (const button of worded()) expectLabelInName(button);
    await user.click(steps[0]);
    for (const button of worded()) expectLabelInName(button);
  });
});
