import { describe, expect, it } from "vitest";

import {
  accountBalanceLines,
  accountListBalance,
  accountName,
  accountPageHref,
  accountStatuses,
  accountSubtitle,
  emptyCopy,
  frameTypes,
  linkedMemberOf,
  listQuery,
  pressedFrame,
  sortCaption,
  summaryQuery,
  type McbFilters,
  type McbRow,
} from "./myCashbackUsersModel";

const ROW: McbRow = {
  _id: "5f7c0e93a1d4b28f6c3e9a17",
  firstName: "Somsak",
  lastName: "Thongdee",
  email: "somsak.t@hotmail.com",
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
      "somsak.t@hotmail.com",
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
  it("names the member the server resolved from the link, as the member page heads it", () => {
    expect(
      linkedMemberOf({
        user: {
          _id: "64b0c0ffee0000000000a001",
          firstName: "Somsak",
          lastName: "T.",
          username: "somsak88",
        },
      }),
    ).toEqual({ id: "64b0c0ffee0000000000a001", name: "Somsak T." });
    expect(
      linkedMemberOf({
        user: { _id: "64b0c0ffee0000000000a001", username: "somsak88" },
      }),
    ).toEqual({ id: "64b0c0ffee0000000000a001", name: "somsak88" });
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
    expect(lines).toEqual([
      { currency: "THB", text: "24.95 THB" },
      { currency: "USD", text: "1,240.50 USD" },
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
    expect(lines).toEqual([{ currency: "THB", text: "—" }]);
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
    ).toEqual([{ currency: "THB", text: "10.00 THB" }]);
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
    expect(types[1].title).toBe("Show only accounts not linked");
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
      filtered: true,
    });
  });

  it("a frame with no accounts says so", () => {
    expect(emptyCopy({ ...NO_FILTERS, status: "banned" })).toEqual({
      title: "No MyCashback account matches",
      text: "No account is banned. Clear the filters to see every account.",
      filtered: true,
    });
  });

  it("no filters and no rows: nothing to show yet", () => {
    expect(emptyCopy(NO_FILTERS)).toEqual({
      title: "No MyCashback accounts yet",
      text: "Accounts from the old MyCashback app show here.",
      filtered: false,
    });
  });
});
