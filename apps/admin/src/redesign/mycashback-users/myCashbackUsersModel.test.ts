import { describe, expect, it } from "vitest";

import {
  accountBalanceLines,
  accountListBalance,
  accountName,
  accountPageHref,
  accountStatuses,
  accountSubtitle,
  capSearch,
  emptyCopy,
  frameTypes,
  linkedMemberOf,
  listQuery,
  pressedFrame,
  SEARCH_MAX_LENGTH,
  sortCaption,
  summaryQuery,
  type McbFilters,
  type McbRow,
} from "./myCashbackUsersModel";

const ROW: McbRow = {
  _id: "5f7c0e93a1d4b28f6c3e9a17",
  firstName: "Somsak",
  lastName: "Thongdee",
  email: "somsak.t@example.com",
  phoneNumber: "+66895521043",
  banned: false,
  hasLinkedGoGoCashUser: true,
  createdAt: "2020-06-11T11:42:00.000Z",
  balance: [
    { amount: 980, currency: "THB", lastUpdated: "", _id: "b1" },
    { amount: 0, currency: "usd", lastUpdated: "", _id: "b2" },
  ],
};

const NO_FILTERS: McbFilters = { search: "", status: "", sort: "newest" };

describe("accountName", () => {
  it("joins the first and last name", () => {
    expect(accountName(ROW)).toBe("Somsak Thongdee");
  });

  it("falls back to the email, then to the words 'No name'", () => {
    expect(accountName({ ...ROW, firstName: " ", lastName: "" })).toBe(
      "somsak.t@example.com",
    );
    expect(
      accountName({ ...ROW, firstName: "", lastName: "", email: "" }),
    ).toBe("No name");
  });
});

describe("accountStatuses", () => {
  const BANNED = { key: "banned", label: "Banned", tone: "danger" };
  const LINKED = { key: "linked", label: "Linked", tone: "positive" };
  const NOT_LINKED = { key: "unlinked", label: "Not linked", tone: "neutral" };

  it("says Linked only when the server says a member links to it", () => {
    expect(accountStatuses(ROW)).toEqual([LINKED]);
  });

  it("reads a missing link flag as Not linked, never as Linked", () => {
    const { hasLinkedGoGoCashUser: _drop, ...rest } = ROW;
    void _drop;
    expect(accountStatuses(rest as McbRow)).toEqual([NOT_LINKED]);
    expect(accountStatuses({ ...ROW, hasLinkedGoGoCashUser: false })).toEqual([
      NOT_LINKED,
    ]);
  });

  it("puts Banned first and never hides the link: a linked member can still withdraw a banned account's balance", () => {
    expect(accountStatuses({ ...ROW, banned: true })).toEqual([BANNED, LINKED]);
    expect(
      accountStatuses({ ...ROW, banned: true, hasLinkedGoGoCashUser: false }),
    ).toEqual([BANNED, NOT_LINKED]);
  });

  it("names every status in the panel subtitle", () => {
    expect(accountSubtitle(ROW)).toBe(
      "MyCashback account · linked · 980.00 THB",
    );
    expect(accountSubtitle({ ...ROW, banned: true })).toBe(
      "MyCashback account · banned · linked · 980.00 THB",
    );
  });
});

describe("accountPageHref", () => {
  it("opens the account page today's View info opens: the linked member, or the MyCashback account", () => {
    expect(accountPageHref(ROW._id)).toBe(
      "/withdraw/5f7c0e93a1d4b28f6c3e9a17?from=mycashback",
    );
    expect(accountPageHref("a/b c")).toBe(
      "/withdraw/a%2Fb%20c?from=mycashback",
    );
  });
});

describe("linkedMemberOf", () => {
  it("names the member by the username the server sends (it sends no first or last name for a member)", () => {
    // `buildWithdrawUserSummary`'s fields: `_id`, `username`, `email`, `mobile`.
    expect(
      linkedMemberOf({
        user: {
          _id: "64b0c0ffee0000000000a001",
          username: "somsak88",
          email: "somsak88@example.com",
          mobile: "+66895521043",
        },
      }),
    ).toEqual({ id: "64b0c0ffee0000000000a001", name: "somsak88" });
  });

  it("D3 (#3667): with no username the member has no name: never a placeholder, the email or the user ID", () => {
    expect(
      linkedMemberOf({
        user: {
          _id: "64b0c0ffee0000000000a001",
          username: " ",
          email: "somsak88@example.com",
        },
      }),
    ).toEqual({ id: "64b0c0ffee0000000000a001", name: "" });
  });

  it("D3 (#3667): never a first or last name; the admin mock's member summary carries them, the API's does not", () => {
    const named = {
      _id: "64b0c0ffee0000000000a001",
      fullName: "Alice Smith",
      firstName: "Alice",
      lastName: "Smith",
      email: "alice@example.com",
    };
    expect(
      linkedMemberOf({ user: { ...named, username: " alice_smith_1 " } }),
    ).toEqual({ id: "64b0c0ffee0000000000a001", name: "alice_smith_1" });
    expect(linkedMemberOf({ user: named })).toEqual({
      id: "64b0c0ffee0000000000a001",
      name: "",
    });
  });

  it("is no member when the server answers with the MyCashback account alone", () => {
    expect(
      linkedMemberOf({
        myCashbackOnly: true,
        user: { _id: ROW._id, firstName: "Somsak" },
      }),
    ).toBeNull();
    expect(linkedMemberOf({ user: { firstName: "No id" } })).toBeNull();
    expect(linkedMemberOf(undefined)).toBeNull();
  });
});

describe("balances", () => {
  it("prints each currency cut to 2 decimals, never rounded", () => {
    const lines = accountBalanceLines({
      ...ROW,
      balance: [
        { amount: 24.958, currency: "thb", lastUpdated: "", _id: "x" },
        { amount: 1240.5, currency: "USD", lastUpdated: "", _id: "y" },
      ],
    });
    // `amount` is the panel's value next to the currency label (board 1B:
    // "THB 980.00"), so the code is never shown twice.
    expect(lines).toEqual([
      { currency: "THB", label: "THB", text: "24.95 THB", amount: "24.95" },
      {
        currency: "USD",
        label: "USD",
        text: "1,240.50 USD",
        amount: "1,240.50",
      },
    ]);
  });

  it("shows a dash for an unreadable amount, never 0", () => {
    const lines = accountBalanceLines({
      ...ROW,
      balance: [
        {
          amount: "abc" as unknown as number,
          currency: "THB",
          lastUpdated: "",
          _id: "x",
        },
      ],
    });
    expect(lines).toEqual([
      { currency: "THB", label: "THB", text: "—", amount: "—" },
    ]);
  });

  it("lists only the currencies that hold money, or the first when none do", () => {
    expect(accountListBalance(ROW)).toEqual(["980.00 THB"]);
    expect(
      accountListBalance({
        ...ROW,
        balance: [
          { amount: 0, currency: "THB", lastUpdated: "", _id: "a" },
          { amount: 0, currency: "USD", lastUpdated: "", _id: "b" },
        ],
      }),
    ).toEqual(["0.00 THB"]);
    expect(accountListBalance({ ...ROW, balance: [] })).toEqual(["—"]);
  });

  it("cuts before it compares: 0.004 holds no money", () => {
    expect(
      accountListBalance({
        ...ROW,
        balance: [
          { amount: 0.004, currency: "THB", lastUpdated: "", _id: "a" },
          { amount: 5, currency: "USD", lastUpdated: "", _id: "b" },
        ],
      }),
    ).toEqual(["5.00 USD"]);
  });

  it("reads a line with no currency as THB, as the server does", () => {
    expect(
      accountBalanceLines({
        ...ROW,
        balance: [{ amount: 10, currency: " ", lastUpdated: "", _id: "a" }],
      }),
    ).toEqual([
      { currency: "THB", label: "THB", text: "10.00 THB", amount: "10.00" },
    ]);
  });

  it("reads an amount the server sends as a decimal string, cut the same way", () => {
    const lines = accountBalanceLines({
      ...ROW,
      balance: [
        {
          amount: " 1240.509 " as unknown as number,
          currency: "THB",
          lastUpdated: "",
          _id: "a",
        },
        {
          amount: "-12.5" as unknown as number,
          currency: "USD",
          lastUpdated: "",
          _id: "b",
        },
      ],
    });
    expect(lines.map((line) => line.text)).toEqual([
      "1,240.50 THB",
      "-12.50 USD",
    ]);
  });

  it("gives a second line in the same currency a label of its own, so no two panel rows share one", () => {
    // A blank currency is THB, so the first three are all THB.
    const lines = accountBalanceLines({
      ...ROW,
      balance: [
        { amount: 10, currency: "THB", lastUpdated: "", _id: "a" },
        { amount: 5, currency: "", lastUpdated: "", _id: "b" },
        { amount: 1, currency: "thb", lastUpdated: "", _id: "c" },
        { amount: 2, currency: "USD", lastUpdated: "", _id: "d" },
      ],
    });
    expect(lines.map((line) => [line.label, line.amount])).toEqual([
      ["THB", "10.00"],
      ["THB (2)", "5.00"],
      ["THB (3)", "1.00"],
      ["USD", "2.00"],
    ]);
  });
});

describe("capSearch", () => {
  it("cuts a search to the server's 100 characters, so it never answers 400", () => {
    expect(SEARCH_MAX_LENGTH).toBe(100);
    expect(capSearch("a".repeat(150))).toBe("a".repeat(100));
    expect(capSearch("somsak")).toBe("somsak");
  });

  it("counts characters as the server does, and never splits one in two", () => {
    // 120 emoji are 240 UTF-16 units; the server counts each as one.
    const cut = capSearch("😀".repeat(120));
    expect(Array.from(cut)).toHaveLength(100);
    expect(cut).toBe("😀".repeat(100));
    // Thai with combining marks: each mark is a character of its own.
    const thai = "สมศักดิ์".repeat(20);
    expect(Array.from(capSearch(thai))).toHaveLength(100);
  });
});

describe("frames", () => {
  it("draws the served counts with the drawn words", () => {
    const types = frameTypes({ linked: 9840, unlinked: 1400655, banned: 1 });
    expect(types.map((type) => [type.key, type.label, type.value])).toEqual([
      ["linked", "Linked to a GoGoCash member", "9,840"],
      ["unlinked", "Not linked", "1,400,655"],
      ["banned", "Banned", "1"],
    ]);
    expect(types[2].unit).toBe("account");
    expect(types[0].unit).toBe("accounts");
    expect(types[0].sub).toBe("The member can withdraw in GoGoCash");
    // What the server enforces on a ban: a claim never links the account.
    // It does not stop a linked member withdrawing its balance.
    expect(types[2].sub).toBe("Cannot be claimed by a member");
    expect(types.map((type) => type.title)).toEqual([
      "Show only linked accounts",
      "Show only accounts not linked",
      "Show only banned accounts",
    ]);
    expect(types[1].pressedTitle).toBe("Show every account");
  });

  it("draws a dash, never 0, while the counts are not there", () => {
    expect(frameTypes(null).map((type) => type.value)).toEqual(["—", "—", "—"]);
  });

  it("presses the frame of the status filter only", () => {
    expect(pressedFrame("linked")).toBe("linked");
    expect(pressedFrame("banned")).toBe("banned");
    expect(pressedFrame("")).toBeNull();
  });
});

describe("queries", () => {
  it("asks the list for the page, the sort and only the filters that are set", () => {
    expect(listQuery(NO_FILTERS, 1, 10)).toEqual({
      page: 1,
      limit: 10,
      search: "",
      sort: "newest",
    });
    expect(
      listQuery(
        { search: "somchai", status: "unlinked", sort: "balance" },
        3,
        20,
      ),
    ).toEqual({
      page: 3,
      limit: 20,
      search: "somchai",
      sort: "balance",
      status: "unlinked",
    });
  });

  it("asks the counts for the search alone: a frame never zeroes the others", () => {
    expect(summaryQuery(NO_FILTERS)).toEqual({});
    expect(
      summaryQuery({ search: "somchai", status: "banned", sort: "balance" }),
    ).toEqual({ search: "somchai" });
  });

  it("names the sort under the list title", () => {
    expect(sortCaption("newest")).toBe("Newest first.");
    expect(sortCaption("balance")).toBe("Biggest balance first.");
  });
});

describe("emptyCopy", () => {
  it("1C: a search that matches nothing names the search", () => {
    expect(emptyCopy({ ...NO_FILTERS, search: "somchai.j@" })).toEqual({
      title: "No MyCashback account matches",
      text: 'Nothing for "somchai.j@" in name, email, phone or MyCashback ID.',
      // Board 1C's way out: "Clear search".
      clear: "search",
      showEveryStatus: false,
    });
  });

  it("a search under a pressed frame names both, and offers every status beside Clear search", () => {
    // The search can match accounts outside the frame: the frames' counts
    // show it, so the words must not say the search found nothing at all.
    expect(
      emptyCopy({ ...NO_FILTERS, search: "gmail", status: "linked" }),
    ).toEqual({
      title: "No MyCashback account matches",
      text: 'Nothing for "gmail" among linked accounts. Show every status to search every account.',
      clear: "search",
      showEveryStatus: true,
    });
    expect(
      emptyCopy({ ...NO_FILTERS, search: "gmail", status: "unlinked" }).text,
    ).toBe(
      'Nothing for "gmail" among accounts not linked. Show every status to search every account.',
    );
    expect(
      emptyCopy({ ...NO_FILTERS, search: "gmail", status: "banned" }).text,
    ).toBe(
      'Nothing for "gmail" among banned accounts. Show every status to search every account.',
    );
  });

  it("a frame with no accounts says so", () => {
    expect(emptyCopy({ ...NO_FILTERS, status: "banned" })).toEqual({
      title: "No MyCashback account matches",
      text: "No account is banned. Clear the filters to see every account.",
      clear: "filters",
      showEveryStatus: false,
    });
    expect(emptyCopy({ ...NO_FILTERS, status: "linked" }).text).toBe(
      "No account is linked to a GoGoCash member. Clear the filters to see every account.",
    );
    expect(emptyCopy({ ...NO_FILTERS, status: "unlinked" }).text).toBe(
      "Every account is linked to a GoGoCash member. Clear the filters to see every account.",
    );
  });

  it("no filters and no rows: nothing to show yet", () => {
    expect(emptyCopy(NO_FILTERS)).toEqual({
      title: "No MyCashback accounts yet",
      text: "Accounts from the old MyCashback app show here.",
      clear: null,
      showEveryStatus: false,
    });
  });
});
