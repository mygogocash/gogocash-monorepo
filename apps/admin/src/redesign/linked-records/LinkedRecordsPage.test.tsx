// @vitest-environment happy-dom
/**
 * Find linked records (#4208): one render test per board, 1A to 1E; the
 * address search the top search box and ⌘K send; "click", never "tap"; read
 * only for every role; accessible names and no panel. The fetch is mocked per
 * test, so the loading, error and partial states really render.
 */
import { QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ComponentProps } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { makeTestQueryClient } from "@/redesign/testing/appQueryClient";
import {
  emptyUniversalSearchResult,
  type UniversalSearchResult,
} from "@/lib/api/universalSearchApi";
import { opsSearchHref } from "@/lib/globalDashboardSearch";
import {
  LINKED_SEARCH_NOT_KEPT as SEARCH_NOT_KEPT,
  LINKED_SEARCH_PARKED_MAX,
  linkedSearchHref,
  readLinkedSearch,
} from "@/lib/linkedSearchHandoff";
import {
  LINKED_RECORDS_SAMPLE_1A,
  LINKED_RECORDS_SAMPLE_1E,
  LINKED_RECORDS_SAMPLE_MEMBER_ID,
  LINKED_RECORDS_SAMPLE_PARTIAL_QUERY,
} from "@/lib/mockLinkedRecords";

import { formatDateTimeLine } from "../format";
import LinkedRecordsRoute from "./LinkedRecordsPage";
import {
  KINDS_LINE,
  ORDER_CLAIMS_ONLY,
  ORDER_RULE,
  SEARCH_TOO_LONG,
  SHORTCUT_LINE,
} from "./linkedRecordsModel";

/** Pinned as words, not imported: what the no-result line says the search accepts (#5707). */
const NOT_SEARCHABLE_LINE =
  "The search matches a whole ID, email, phone number or order number, never a name or part of one. Check what you typed.";

const api = vi.hoisted(() => ({ universalSearch: vi.fn() }));
vi.mock("@/lib/api/universalSearchApi", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/universalSearchApi")>()),
  universalSearch: api.universalSearch,
}));

const navigation = vi.hoisted(() => ({ search: "", push: vi.fn() }));
vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams(navigation.search),
  useRouter: () => ({ push: navigation.push }),
}));

// Every test runs as the mock viewer (analyst@gogocash.co). The page reads
// no role today; if a role check is ever added, it reads a viewer here.
vi.mock("@/hooks/usePermissions", () => ({
  usePermissions: () => ({
    role: "viewer",
    apiRole: "viewer",
    countrySet: "all",
    isHq: true,
    can: (permission: string) => permission.endsWith(":view"),
    canAny: (permissions: string[]) =>
      permissions.some((permission) => permission.endsWith(":view")),
  }),
}));

vi.mock("next/link", () => ({
  default: ({ children, href, ...props }: ComponentProps<"a">) => (
    <a href={String(href)} {...props}>
      {children}
    </a>
  ),
}));

const SEARCH_LABEL = "ID, email, phone or order number";
const FORBIDDEN =
  "You don't have permission for this action. Ask an administrator if you need access.";

/** The address the top search box and ⌘K send (FrameTopBar.tsx:65). */
function addressFor(typed: string): string {
  return new URL(opsSearchHref(typed), "http://admin.test").search;
}

function renderAt(search: string) {
  navigation.search = search;
  const client = makeTestQueryClient();
  const tree = () => (
    <QueryClientProvider client={client}>
      <LinkedRecordsRoute />
    </QueryClientProvider>
  );
  const view = render(tree());
  return {
    rerenderAt(next: string) {
      navigation.search = next;
      view.rerender(tree());
    },
  };
}

function searchBox(): HTMLInputElement {
  return screen.getByRole("searchbox", {
    name: SEARCH_LABEL,
  }) as HTMLInputElement;
}

beforeEach(() => {
  api.universalSearch.mockResolvedValue(LINKED_RECORDS_SAMPLE_1A);
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  navigation.search = "";
});

describe("LinkedRecordsPage: the boards", () => {
  it("1A Find linked records: the member card and the chain, oldest first", async () => {
    renderAt(addressFor(LINKED_RECORDS_SAMPLE_MEMBER_ID));
    expect(
      await screen.findByRole("heading", { level: 2, name: "somchai.j" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("heading", { level: 1, name: "Find linked records" }),
    ).toBeInTheDocument();
    expect(screen.getByText("1 member found")).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Copy user ID of somchai.j" }),
    ).toBeInTheDocument();
    expect(screen.getByText("s***@example.com")).toBeInTheDocument();
    expect(screen.getByText("***5678")).toBeInTheDocument();
    expect(screen.getByText("Thailand")).toBeInTheDocument();
    expect(screen.getByText("Matched by")).toBeInTheDocument();
    expect(screen.getByText("member")).toBeInTheDocument();
    expect(
      screen.getByRole("link", { name: "Open member somchai.j" }),
    ).toHaveAttribute(
      "href",
      `/users?search=${LINKED_RECORDS_SAMPLE_MEMBER_ID}`,
    );

    const timeline = screen.getByRole("list", {
      name: "Linked records of somchai.j, oldest first",
    });
    const rows = within(timeline).getAllByRole("listitem");
    expect(rows).toHaveLength(5);
    ["Click", "Partner record", "Claim", "Compensation", "Payout"].forEach(
      (label, index) => {
        expect(within(rows[index]).getByText(label)).toBeInTheDocument();
      },
    );
    expect(within(rows[0]).getByText("Link made")).toBeInTheDocument();
    expect(
      within(rows[0]).getByText(
        "Involve · flow affiliate tracking link · offer 5031",
      ),
    ).toBeInTheDocument();
    expect(
      within(rows[0]).getByRole("button", {
        name: "Copy click ID t_66f1c2a9e4b07d3a1c5e8f40",
      }),
    ).toBeInTheDocument();
    expect(within(rows[0]).queryByRole("link")).toBeNull();
    const when = formatDateTimeLine("2026-10-14T12:58:00.000Z");
    expect(when).toMatch(/^\d{2}\/\d{2}\/2026 · \d{2}:\d{2}$/);
    expect(within(rows[0]).getByText(when)).toBeInTheDocument();
    expect(within(rows[1]).getByText("Approved")).toBeInTheDocument();
    expect(
      within(rows[1]).getByRole("link", {
        name: "Open partner record 763322654",
      }),
    ).toHaveAttribute("href", "/conversion?key=conversion_id&search=763322654");
    expect(within(rows[2]).getByText("Submitted")).toBeInTheDocument();
    expect(
      within(rows[2]).getByRole("link", {
        name: "Open claim 66f1c2a9e4b07d3a1c5e8f01",
      }),
    ).toHaveAttribute("href", "/missing-orders?claim=66f1c2a9e4b07d3a1c5e8f01");
    expect(
      within(rows[3]).getByText(
        "50.00 THB · order 1234567890120001 · Shopee TH · Involve",
      ),
    ).toBeInTheDocument();
    expect(within(rows[3]).queryByRole("link")).toBeNull();
    expect(within(rows[4]).getByText("Paid")).toBeInTheDocument();
    expect(within(rows[4]).getByText("Net 1,290.00 THB")).toBeInTheDocument();
    expect(
      within(rows[4]).getByRole("link", {
        name: "Open payout 66f1c2a9e4b07d3a1c5e8f60",
      }),
    ).toHaveAttribute("href", "/withdraw/66f1c2a9e4b07d3a1c5e8f60");
  });

  it("1B Before a search: the box, the kinds of ID and the ⌘K line, nothing asked", () => {
    renderAt("");
    expect(searchBox().value).toBe("");
    expect(screen.getByRole("button", { name: "Find" })).toBeInTheDocument();
    expect(screen.getByText(KINDS_LINE)).toBeInTheDocument();
    expect(screen.getByText(SHORTCUT_LINE)).toBeInTheDocument();
    expect(api.universalSearch).not.toHaveBeenCalled();
  });

  it("1B the ⌘K line also names the phone's search icon, since a phone's top bar shows no box (#5707 review round 1 L7)", () => {
    renderAt("");
    expect(
      screen.getByText(
        "Also opens from the search at the top of every page: the box (⌘K), or the search icon on a phone.",
      ),
    ).toBeInTheDocument();
  });

  it("1C Searching: grey rows while the search runs", () => {
    api.universalSearch.mockReturnValue(new Promise(() => {}));
    renderAt(addressFor("5001"));
    expect(screen.getByRole("status")).toHaveTextContent(
      'Searching for "5001"',
    );
    expect(screen.queryByRole("heading", { level: 2 })).toBeNull();
  });

  it("1D Nothing found: the order-number rule says why", async () => {
    const none: UniversalSearchResult = {
      ...emptyUniversalSearchResult("order_9999"),
      searched_as: ["order_number"],
    };
    api.universalSearch.mockResolvedValue(none);
    renderAt(addressFor("order_9999"));
    expect(
      await screen.findByText('Nothing found for "order_9999"'),
    ).toBeInTheDocument();
    expect(screen.getByText(ORDER_RULE)).toBeInTheDocument();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("1D Nothing found: text the search cannot read says so", async () => {
    api.universalSearch.mockResolvedValue(emptyUniversalSearchResult("Shopee"));
    renderAt(addressFor("Shopee"));
    expect(
      await screen.findByText('Nothing found for "Shopee"'),
    ).toBeInTheDocument();
    expect(screen.getByText(NOT_SEARCHABLE_LINE)).toBeInTheDocument();
  });

  it("1E Could not search: names the part of the chain that could not be read, and still shows the rest", async () => {
    const user = userEvent.setup();
    api.universalSearch.mockResolvedValue(LINKED_RECORDS_SAMPLE_1E);
    renderAt(addressFor(LINKED_RECORDS_SAMPLE_PARTIAL_QUERY));
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Could not load clicks and claims");
    expect(alert).toHaveTextContent(
      "Clicks and claims could not be read just now, so the chain below is missing them. Try again in a moment.",
    );
    // Partial, not a full error and not empty: what was read still shows.
    expect(
      screen.getByRole("heading", { level: 2, name: "mali.t" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("link", { name: "Open partner record 763322688" }),
    ).toBeInTheDocument();
    expect(screen.getByText("1 member found")).toBeInTheDocument();
    expect(screen.getByText(`· ${ORDER_RULE}`)).toBeInTheDocument();
    expect(screen.queryByText(/Nothing found/)).toBeNull();
    await user.click(within(alert).getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(api.universalSearch).toHaveBeenCalledTimes(2));
  });

  it("1E Could not search: a refused search shows the server's words", async () => {
    api.universalSearch.mockRejectedValue({
      status: 403,
      data: { message: FORBIDDEN },
    });
    renderAt(addressFor("5001"));
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Could not load linked records");
    expect(alert).toHaveTextContent(FORBIDDEN);
    expect(screen.queryByRole("heading", { level: 2 })).toBeNull();
  });
});

describe("LinkedRecordsPage: a member is named by username (D3, #3667)", () => {
  const NO_NAME_ID = "66f1c2a9e4b07d3a1c5e8f2a";
  const BARE_ID = "66f1c2a9e4b07d3a1c5e8f2c";

  /** 1A's chain for a member with no username, then one with no username or email. */
  function withoutUsernames(): UniversalSearchResult {
    const whole = LINKED_RECORDS_SAMPLE_1A.chains[0];
    return {
      ...LINKED_RECORDS_SAMPLE_1A,
      chains: [
        {
          ...whole,
          member: {
            _id: NO_NAME_ID,
            email: "a***@example.com",
            mobile: "***1234",
            market: "TH",
          },
        },
        {
          ...whole,
          member: { _id: BARE_ID },
          taps: [],
          conversions: [],
          claims: [],
          payouts: [],
          compensations: [],
        },
      ],
    };
  }

  it("a member with no username shows the user ID once with Copy user ID; the masked email stays a contact", async () => {
    api.universalSearch.mockResolvedValue(withoutUsernames());
    renderAt(addressFor(NO_NAME_ID));
    const card = await screen.findByRole("region", { name: NO_NAME_ID });
    expect(
      within(card).getByRole("heading", { level: 2, name: NO_NAME_ID }),
    ).toBeInTheDocument();
    expect(within(card).getAllByText(NO_NAME_ID)).toHaveLength(1);
    expect(
      within(card).getByRole("button", { name: "Copy user ID" }),
    ).toBeInTheDocument();
    expect(
      within(card).queryByRole("button", { name: /^Copy user ID of / }),
    ).toBeNull();
    // The masked email is the Email fact, never the name.
    expect(
      screen.queryByRole("heading", { name: "a***@example.com" }),
    ).toBeNull();
    expect(within(card).getAllByText("a***@example.com")).toHaveLength(1);
    // Sentences name the member by the user ID.
    expect(
      within(card).getByRole("link", { name: `Open member ${NO_NAME_ID}` }),
    ).toBeInTheDocument();
    expect(
      within(card).getByRole("list", {
        name: `Linked records of ${NO_NAME_ID}, oldest first`,
      }),
    ).toBeInTheDocument();
  });

  it("never a placeholder name: a member with no username or email is named by the user ID", async () => {
    api.universalSearch.mockResolvedValue(withoutUsernames());
    renderAt(addressFor(NO_NAME_ID));
    const card = await screen.findByRole("region", { name: BARE_ID });
    expect(within(card).getAllByText(BARE_ID)).toHaveLength(1);
    expect(
      within(card).getByRole("button", { name: "Copy user ID" }),
    ).toBeInTheDocument();
    expect(
      within(card).getByRole("link", { name: `Open member ${BARE_ID}` }),
    ).toBeInTheDocument();
    expect(screen.queryByText("Unknown member")).toBeNull();
  });

  it("a member with a username keeps the username over the ID, with Copy user ID of the username", async () => {
    renderAt(addressFor(LINKED_RECORDS_SAMPLE_MEMBER_ID));
    const card = await screen.findByRole("region", { name: "somchai.j" });
    expect(
      within(card).getAllByText(LINKED_RECORDS_SAMPLE_MEMBER_ID),
    ).toHaveLength(1);
    expect(
      within(card).queryByRole("button", { name: "Copy user ID" }),
    ).toBeNull();
    expect(
      within(card).getByRole("button", { name: "Copy user ID of somchai.j" }),
    ).toBeInTheDocument();
  });
});

describe("LinkedRecordsPage: partial reads, notes and the order-number line (#5214)", () => {
  it("given a partial read with no member found > then it names what could not be read, never Nothing found", async () => {
    api.universalSearch.mockResolvedValue({
      ...emptyUniversalSearchResult("5001"),
      searched_as: ["partner_record"],
      claims_unavailable: true,
    });
    renderAt(addressFor("5001"));
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Could not load claims");
    expect(alert).toHaveTextContent(
      "Claims could not be read just now, so the search may have missed records. Try again in a moment.",
    );
    expect(screen.queryByText(/Nothing found/)).toBeNull();
  });

  it("given a partial read and a member with no linked rows > then the card names what could not be read, never linked yet", async () => {
    api.universalSearch.mockResolvedValue({
      ...LINKED_RECORDS_SAMPLE_1E,
      chains: [{ ...LINKED_RECORDS_SAMPLE_1E.chains[0], conversions: [] }],
    });
    renderAt(addressFor(LINKED_RECORDS_SAMPLE_PARTIAL_QUERY));
    expect(
      await screen.findByRole("heading", { level: 2, name: "mali.t" }),
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        "No linked records were found. Clicks and claims could not be read just now, so some may be missing.",
      ),
    ).toBeInTheDocument();
    expect(screen.queryByText(/linked yet/)).toBeNull();
  });

  it("given hidden compensations and a cut list > then both notes show", async () => {
    api.universalSearch.mockResolvedValue({
      ...LINKED_RECORDS_SAMPLE_1A,
      compensations_hidden: true,
      truncated: true,
    });
    renderAt(addressFor(LINKED_RECORDS_SAMPLE_MEMBER_ID));
    await screen.findByRole("heading", { level: 2, name: "somchai.j" });
    expect(
      screen.getByText(
        "Compensations are not shown: your role cannot open the Rewards and compensation history.",
      ),
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        "Only the most recent linked records are shown. Open a record's screen for the full list.",
      ),
    ).toBeInTheDocument();
  });

  it("given order_key_unavailable and a member found > then the found line says claims only, with no failure and no Try again", async () => {
    api.universalSearch.mockResolvedValue({
      ...LINKED_RECORDS_SAMPLE_1E,
      taps_unavailable: false,
      claims_unavailable: false,
      order_key_unavailable: true,
    });
    renderAt(addressFor(LINKED_RECORDS_SAMPLE_PARTIAL_QUERY));
    expect(await screen.findByText("1 member found")).toBeInTheDocument();
    expect(screen.getByText(`· ${ORDER_CLAIMS_ONLY}`)).toBeInTheDocument();
    expect(screen.queryByText(`· ${ORDER_RULE}`)).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
  });

  it("given order_key_unavailable and nothing found > then Nothing found says claims only", async () => {
    api.universalSearch.mockResolvedValue({
      ...emptyUniversalSearchResult("SHP-1"),
      searched_as: ["order_number"],
      order_key_unavailable: true,
    });
    renderAt(addressFor("SHP-1"));
    expect(
      await screen.findByText('Nothing found for "SHP-1"'),
    ).toBeInTheDocument();
    expect(screen.getByText(ORDER_CLAIMS_ONLY)).toBeInTheDocument();
    expect(screen.queryByRole("alert")).toBeNull();
  });
});

describe("LinkedRecordsPage: the 120-character limit (#5214)", () => {
  it("given a 121-character search in the address > then nothing is sent and the page says so", async () => {
    renderAt(addressFor("1".repeat(121)));
    expect(screen.getByText("This search is too long")).toBeInTheDocument();
    expect(screen.getByText(SEARCH_TOO_LONG)).toBeInTheDocument();
    expect(searchBox()).toHaveAttribute("maxlength", "120");
    // A sent search would reach the mock within this tick.
    await act(async () => {});
    expect(api.universalSearch).not.toHaveBeenCalled();
  });

  it("given a 121-character search in the address > then Find sends nothing either", async () => {
    renderAt(addressFor("1".repeat(121)));
    // happy-dom will not submit a box holding more than its maxlength; a
    // browser does, because the page set the value, so submit the form itself.
    fireEvent.submit(
      screen.getByRole("search", { name: "Linked records search" }),
    );
    await act(async () => {});
    expect(api.universalSearch).not.toHaveBeenCalled();
    expect(navigation.push).not.toHaveBeenCalled();
  });

  it("given a 120-character search > then it runs", async () => {
    const edge = "1".repeat(120);
    renderAt(addressFor(edge));
    await waitFor(() =>
      expect(api.universalSearch).toHaveBeenCalledWith(edge, { limit: 10 }),
    );
    expect(screen.queryByText("This search is too long")).toBeNull();
  });
});

describe("LinkedRecordsPage: the address is the search", () => {
  it("runs the search from the address at once, as ⌘K sends it", async () => {
    const typed = "somchai+th@example.com";
    // The address names the search; the email itself stays in memory (#5796 L4).
    expect(addressFor(typed)).not.toContain("somchai");
    renderAt(addressFor(typed));
    await waitFor(() =>
      expect(api.universalSearch).toHaveBeenCalledWith(typed, { limit: 10 }),
    );
    expect(api.universalSearch).toHaveBeenCalledTimes(1);
    expect(searchBox().value).toBe(typed);
    expect(
      await screen.findByRole("heading", { level: 2, name: "somchai.j" }),
    ).toBeInTheDocument();
  });

  it("a new address from the top search box runs that search and fills the box", async () => {
    const page = renderAt(addressFor(LINKED_RECORDS_SAMPLE_MEMBER_ID));
    await screen.findByRole("heading", { level: 2, name: "somchai.j" });
    api.universalSearch.mockResolvedValue(LINKED_RECORDS_SAMPLE_1E);
    page.rerenderAt(addressFor(LINKED_RECORDS_SAMPLE_PARTIAL_QUERY));
    expect(
      await screen.findByRole("heading", { level: 2, name: "mali.t" }),
    ).toBeInTheDocument();
    expect(api.universalSearch).toHaveBeenLastCalledWith(
      LINKED_RECORDS_SAMPLE_PARTIAL_QUERY,
      { limit: 10 },
    );
    expect(searchBox().value).toBe(LINKED_RECORDS_SAMPLE_PARTIAL_QUERY);
  });

  it("Find hands a typed search to the page without putting it in the address (#5796 L4)", async () => {
    const user = userEvent.setup();
    const page = renderAt("");
    await user.type(searchBox(), "  somchai+th@example.com ");
    await user.click(screen.getByRole("button", { name: "Find" }));
    expect(navigation.push).toHaveBeenCalledTimes(1);
    const pushed = String(navigation.push.mock.calls[0][0]);
    expect(pushed).toMatch(/^\/ops-search\?ref=[0-9a-f]{16}$/);
    expect(pushed).not.toContain("somchai");
    expect(api.universalSearch).not.toHaveBeenCalled();
    page.rerenderAt(new URL(pushed, "http://admin.test").search);
    await waitFor(() =>
      expect(api.universalSearch).toHaveBeenCalledWith(
        "somchai+th@example.com",
        { limit: 10 },
      ),
    );
    expect(searchBox().value).toBe("somchai+th@example.com");
  });

  it("Find puts digits in memory too, since a record ID and a phone look alike", async () => {
    const user = userEvent.setup();
    renderAt("");
    await user.type(searchBox(), "  5001 ");
    await user.click(screen.getByRole("button", { name: "Find" }));
    expect(String(navigation.push.mock.calls[0][0])).toMatch(
      /^\/ops-search\?ref=[0-9a-f]{16}$/,
    );
  });

  it("Find keeps an exact ID in the address, so the link can be shared", async () => {
    const user = userEvent.setup();
    renderAt("");
    await user.type(searchBox(), LINKED_RECORDS_SAMPLE_MEMBER_ID);
    await user.click(screen.getByRole("button", { name: "Find" }));
    expect(navigation.push).toHaveBeenCalledWith(
      `/ops-search?q=${LINKED_RECORDS_SAMPLE_MEMBER_ID}`,
    );
  });

  // #5862 review L2: the tab keeps only the last LINKED_SEARCH_PARKED_MAX
  // typed searches, so typing in the top search box can drop the one this
  // page opened with while it is still on screen.
  it("keeps the handed-over search when the top search drops it from memory", async () => {
    const address = addressFor(LINKED_RECORDS_SAMPLE_PARTIAL_QUERY);
    api.universalSearch.mockResolvedValue(LINKED_RECORDS_SAMPLE_1E);
    const page = renderAt(address);
    await waitFor(() => expect(api.universalSearch).toHaveBeenCalledTimes(1));

    for (let n = 0; n < LINKED_SEARCH_PARKED_MAX; n += 1) {
      linkedSearchHref(`typed${n}@example.com`);
    }
    expect(readLinkedSearch(new URLSearchParams(address)).lost).toBe(true);

    page.rerenderAt(address);
    expect(searchBox().value).toBe(LINKED_RECORDS_SAMPLE_PARTIAL_QUERY);
    expect(screen.queryByText(SEARCH_NOT_KEPT)).toBeNull();
    expect(api.universalSearch).toHaveBeenCalledTimes(1);
  });

  it("a search this tab no longer holds (a reload, a new tab) says so and asks nothing", async () => {
    renderAt("?ref=0123456789abcdef");
    expect(screen.getByText(SEARCH_NOT_KEPT)).toBeInTheDocument();
    expect(screen.queryByText(SHORTCUT_LINE)).toBeNull();
    expect(searchBox().value).toBe("");
    await act(async () => {});
    expect(api.universalSearch).not.toHaveBeenCalled();
  });

  it("Find with the same search asks the server again", async () => {
    const user = userEvent.setup();
    renderAt(addressFor(LINKED_RECORDS_SAMPLE_MEMBER_ID));
    await screen.findByRole("heading", { level: 2, name: "somchai.j" });
    await user.click(screen.getByRole("button", { name: "Find" }));
    await waitFor(() => expect(api.universalSearch).toHaveBeenCalledTimes(2));
    expect(navigation.push).not.toHaveBeenCalled();
  });

  it("an empty box does nothing", async () => {
    const user = userEvent.setup();
    renderAt("");
    await user.click(screen.getByRole("button", { name: "Find" }));
    expect(navigation.push).not.toHaveBeenCalled();
    expect(api.universalSearch).not.toHaveBeenCalled();
  });
});

describe("LinkedRecordsPage: words", () => {
  it('says "click" everywhere, never "tap"', async () => {
    const seen: string[] = [];
    const collect = () => {
      // Each text node on its own: body.textContent runs neighbouring
      // labels together ("Matched bymemberClick"), which hides word edges.
      const walker = document.createTreeWalker(document.body, 4); // SHOW_TEXT
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        seen.push(node.textContent ?? "");
      }
      for (const element of Array.from(
        document.querySelectorAll("[aria-label], [title], [placeholder]"),
      )) {
        for (const name of ["aria-label", "title", "placeholder"]) {
          seen.push(element.getAttribute(name) ?? "");
        }
      }
    };
    renderAt(addressFor(LINKED_RECORDS_SAMPLE_MEMBER_ID));
    await screen.findByRole("heading", { level: 2, name: "somchai.j" });
    collect();
    cleanup();
    api.universalSearch.mockResolvedValue(LINKED_RECORDS_SAMPLE_1E);
    renderAt(addressFor(LINKED_RECORDS_SAMPLE_PARTIAL_QUERY));
    await screen.findByRole("alert");
    collect();
    cleanup();
    renderAt("");
    collect();
    const all = seen.join("\n");
    expect(all).toMatch(/\bClick\b/);
    expect(all).toMatch(/\bclicks\b/);
    expect(all).not.toMatch(/\btap/i);
  });
});

describe("LinkedRecordsPage: read only for every role", () => {
  it("viewer analyst@gogocash.co: no edit or decision control, only Find, Copy, Try again and Open", async () => {
    api.universalSearch.mockResolvedValue(LINKED_RECORDS_SAMPLE_1E);
    renderAt(addressFor(LINKED_RECORDS_SAMPLE_PARTIAL_QUERY));
    await screen.findByRole("alert");
    for (const button of screen.getAllByRole("button")) {
      expect(button).toHaveAccessibleName(/^(Find|Try again|Copy .+)$/);
    }
    for (const link of screen.getAllByRole("link")) {
      expect(link).toHaveAccessibleName(/^Open /);
    }
  });
});

describe("LinkedRecordsPage: accessibility", () => {
  it("names every control", async () => {
    renderAt(addressFor(LINKED_RECORDS_SAMPLE_MEMBER_ID));
    await screen.findByRole("heading", { level: 2, name: "somchai.j" });
    const controls = [
      ...screen.getAllByRole("button"),
      ...screen.getAllByRole("link"),
      searchBox(),
    ];
    for (const control of controls) {
      expect(control).toHaveAccessibleName();
    }
  });

  it("opens no panel or dialog, so Escape leaves focus where it was", async () => {
    const user = userEvent.setup();
    renderAt(addressFor(LINKED_RECORDS_SAMPLE_MEMBER_ID));
    await screen.findByRole("heading", { level: 2, name: "somchai.j" });
    const box = searchBox();
    await user.click(box);
    await user.keyboard("{Escape}");
    expect(box).toHaveFocus();
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});
