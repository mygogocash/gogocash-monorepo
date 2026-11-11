// @vitest-environment happy-dom
/**
 * The command palette (#5796, slice 1): a kit Dialog that lists the pages the
 * admin's role can open, narrows them as they type, and opens one from the
 * keyboard alone. The combobox keeps focus and names the active page with
 * `aria-activedescendant`; arrows, Home and End move it; Enter opens it.
 * Typed text that no page matches (an ID, an email, a phone or an order
 * number) goes to Find linked records, as the top search did before (#4354).
 */
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { opsSearchIdHref } from "@/lib/globalDashboardSearch";
import {
  LINKED_SEARCH_PARKED_MAX,
  linkedSearchHref,
  readLinkedSearch,
} from "@/lib/linkedSearchHandoff";
import type { Permission } from "@/lib/rbac";

const push = vi.fn();
const lookup = vi.hoisted(() => ({ post: vi.fn() }));
const session = vi.hoisted(() => ({
  id: "palette-admin" as string | undefined,
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push }),
}));
vi.mock("next-auth/react", () => ({
  useSession: () => ({
    data: {
      user: {
        id: session.id,
        name: "Admin",
        email: "admin@gogocash.co",
      },
    },
  }),
}));
vi.mock("@/lib/axios/client", () => ({
  default: { post: lookup.post },
}));

import CommandPalette from "./CommandPalette";
import { visibleFrameSections, type FrameNavSection } from "./frameNav";
import {
  readRecentRecords,
  rememberRecentRecord,
} from "./recentPaletteRecords";

const ALL = visibleFrameSections(() => true, "superadmin");

type Harness = {
  sections?: readonly FrameNavSection[];
  canFindRecords?: boolean;
  initialQuery?: string;
  onClose?: () => void;
};

/** A page with the button that opens the palette and the page's `main`. */
function Page({
  sections = ALL,
  canFindRecords = true,
  initialQuery,
  onClose,
}: Harness) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>
        Open palette
      </button>
      <main data-testid="page" tabIndex={-1}>
        Page body
      </main>
      {open ? (
        <CommandPalette
          sections={sections}
          canFindRecords={canFindRecords}
          initialQuery={initialQuery}
          onClose={() => {
            onClose?.();
            setOpen(false);
          }}
          pageFocus={() => screen.getByTestId("page")}
        />
      ) : null}
    </>
  );
}

async function openPalette(props: Harness = {}) {
  const user = userEvent.setup();
  render(<Page {...props} />);
  const opener = screen.getByRole("button", { name: "Open palette" });
  await user.click(opener);
  return { user, opener };
}

function palette(): HTMLElement {
  return screen.getByRole("dialog");
}

function box(): HTMLInputElement {
  return within(palette()).getByRole("combobox") as HTMLInputElement;
}

function options(): HTMLElement[] {
  return within(palette()).queryAllByRole("option");
}

function optionNames(): string[] {
  return options().map((option) => {
    const name = option.querySelector("[data-part='label']")?.textContent;
    return name ?? "";
  });
}

/**
 * The one address pushed and the search it holds: an exact ID sits in it as
 * `?q=`, anything else is parked in memory under `?ref=` (#5796 L4).
 */
function pushedSearch(): { pushed: string; q: string; lost: boolean } {
  expect(push).toHaveBeenCalledTimes(1);
  const pushed = String(push.mock.calls[0][0]);
  const held = readLinkedSearch(
    new URL(pushed, "http://admin.test").searchParams,
  );
  return { pushed, ...held };
}

const PARKED = /^\/ops-search\?ref=[0-9a-f]{16}$/;

/** The option the combobox names as active, read the way a screen reader does. */
function active(): HTMLElement | null {
  const id = box().getAttribute("aria-activedescendant");
  return id ? document.getElementById(id) : null;
}

const ADMIN = "palette-admin";
const RECORD_ID = "665f1c2e9b1d4a0012345678";

function pageLabels(sections: readonly FrameNavSection[] = ALL): string[] {
  return sections.flatMap((section) =>
    section.groups.flatMap((group) => group.items.map((item) => item.label)),
  );
}

/** The palette's own live region: the error kit mounts a status region of its own. */
function statusLine(): HTMLElement {
  const line = palette().querySelector<HTMLElement>("[data-part='status']");
  if (!line) throw new Error("the palette's status line is missing");
  return line;
}

beforeEach(() => {
  session.id = ADMIN;
  localStorage.clear();
  push.mockReset();
  lookup.post.mockReset();
  // One `client.post` serves two callers: the recents probe posts `{ q: id }`
  // with no config, and the typed lookup posts with a signal (its own tests
  // are in CommandPalette.lookup.test.tsx), so the typed lookup finds nothing
  // here.
  lookup.post.mockImplementation(
    (_path: string, _body: unknown, config?: { signal?: AbortSignal }) =>
      Promise.resolve({
        data: config?.signal
          ? {
              members: [],
              membersMore: false,
              records: [],
              recordsMore: false,
              orderNumbersUnavailable: false,
            }
          : { members: [{ userId: RECORD_ID }], records: [] },
      }),
  );
});

afterEach(() => {
  cleanup();
  localStorage.clear();
});

describe("command palette > opening", () => {
  it("given it opens > then a dialog named for what it finds, focus in its combobox, every page the sections hold, the first one active", async () => {
    await openPalette();
    expect(palette()).toHaveAttribute("aria-modal", "true");
    expect(screen.getByRole("dialog", { name: "Find a page or record" })).toBe(
      palette(),
    );
    expect(document.activeElement).toBe(box());
    expect(box()).toHaveAttribute("aria-expanded", "true");
    expect(box()).toHaveAttribute("aria-autocomplete", "list");
    const list = within(palette()).getByRole("listbox", { name: "Pages" });
    expect(box()).toHaveAttribute("aria-controls", list.id);
    const labels = ALL.flatMap((s) =>
      s.groups.flatMap((g) => g.items.map((i) => i.label)),
    );
    expect(optionNames()).toEqual(labels);
    expect(active()).toBe(options()[0]);
    expect(options()[0]).toHaveAttribute("aria-selected", "true");
    expect(
      options()
        .slice(1)
        .every((option) => option.getAttribute("aria-selected") === "false"),
    ).toBe(true);
  });

  it("given an admin who cannot open Find linked records > then it is named for pages only", async () => {
    await openPalette({ canFindRecords: false });
    expect(screen.getByRole("dialog", { name: "Find a page" })).toBe(palette());
  });

  it("given a page's option > then its name is the page's and its description is its place in the menu", async () => {
    await openPalette();
    const withdraw = within(palette()).getByRole("option", {
      name: "Withdraw requests",
    });
    expect(withdraw).toHaveAccessibleDescription("Money › Money out");
  });

  it("given what was typed in the top search box > then the palette opens with it, narrowed, the caret at its end", async () => {
    await openPalette({ initialQuery: "withdr" });
    expect(box().value).toBe("withdr");
    expect(box().selectionStart).toBe(6);
    expect(box().selectionEnd).toBe(6);
    expect(optionNames()).toEqual([
      "Withdraw requests",
      "Withdraw fee coupons",
      "Find linked records for “withdr”",
    ]);
  });

  it("given a role that opens two pages > then only those two are listed, as the menu lists them", async () => {
    const can = (p: Permission) =>
      p === "withdraw:view" || p === "dashboard:view";
    const sections = visibleFrameSections(can, "viewer");
    await openPalette({ sections, canFindRecords: false });
    const labels = sections.flatMap((s) =>
      s.groups.flatMap((g) => g.items.map((i) => i.label)),
    );
    expect(optionNames()).toEqual(labels);
    expect(optionNames()).toContain("Withdraw requests");
    expect(optionNames()).not.toContain("Admin users");
  });
});

describe("command palette > typing narrows the pages", () => {
  it("given typing > then only pages that hold it in their name or their place, the names first, the first one active again", async () => {
    const { user } = await openPalette({ canFindRecords: false });
    await user.keyboard("{ArrowDown}{ArrowDown}");
    expect(active()).toBe(options()[2]);
    await user.type(box(), "referral");
    expect(optionNames()[0]).toBe("Referral payouts");
    expect(
      options().every((option) =>
        /referral/i.test(
          `${option.querySelector("[data-part='label']")?.textContent} ${
            document.getElementById(
              option.getAttribute("aria-describedby") ?? "",
            )?.textContent
          }`,
        ),
      ),
    ).toBe(true);
    // Names that hold the word come before pages found by their place.
    const byName = optionNames().map((name) => /referral/i.test(name));
    expect(byName).toEqual([...byName].sort((a, b) => Number(b) - Number(a)));
    expect(active()).toBe(options()[0]);
  });

  it("given typing > then a status line says how many pages match, for a screen reader", async () => {
    const { user } = await openPalette({ canFindRecords: false });
    const status = statusLine();
    await user.type(box(), "payouts referral");
    expect(status).toHaveTextContent("1 page matches");
    await user.clear(box());
    await user.type(box(), "zzzz");
    expect(status).toHaveTextContent("No page matches");
  });

  it("given nothing matches and no record search > then the empty state, no option, and Enter opens nothing", async () => {
    const { user } = await openPalette({ canFindRecords: false });
    await user.type(box(), "zzzz");
    expect(options()).toEqual([]);
    expect(box()).not.toHaveAttribute("aria-activedescendant");
    expect(within(palette()).getByText("No page matches “zzzz”")).toBeTruthy();
    await user.keyboard("{Enter}");
    expect(push).not.toHaveBeenCalled();
    expect(screen.queryByRole("dialog")).not.toBeNull();
  });
});

describe("command palette > keyboard first", () => {
  it("given arrows > then the active page moves down and up and wraps at either end", async () => {
    const { user } = await openPalette();
    const all = options();
    await user.keyboard("{ArrowDown}");
    expect(active()).toBe(all[1]);
    expect(all[1]).toHaveAttribute("aria-selected", "true");
    expect(all[0]).toHaveAttribute("aria-selected", "false");
    await user.keyboard("{ArrowUp}{ArrowUp}");
    expect(active()).toBe(all[all.length - 1]);
    await user.keyboard("{ArrowDown}");
    expect(active()).toBe(all[0]);
    // Focus never leaves the combobox.
    expect(document.activeElement).toBe(box());
  });

  it("given Home and End > then the first and the last page", async () => {
    const { user } = await openPalette();
    const all = options();
    await user.keyboard("{End}");
    expect(active()).toBe(all[all.length - 1]);
    await user.keyboard("{Home}");
    expect(active()).toBe(all[0]);
  });

  it("given Enter > then the active page opens, the palette closes and focus lands on the page, never the body", async () => {
    const onClose = vi.fn();
    const { user } = await openPalette({ onClose });
    await user.type(box(), "transactions");
    await user.keyboard("{Enter}");
    expect(push).toHaveBeenCalledTimes(1);
    expect(push).toHaveBeenCalledWith("/transactions");
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(screen.getByTestId("page"));
  });

  it("given Enter after moving down > then the page moved to opens, not the first", async () => {
    const { user } = await openPalette();
    await user.keyboard("{ArrowDown}{Enter}");
    expect(push).toHaveBeenCalledWith(
      ALL[0].groups[0].items[1]?.path ?? "missing",
    );
  });

  it("given Enter while a keyboard is still composing (Vietnamese or Japanese input) > then nothing opens", async () => {
    await openPalette();
    fireEvent.keyDown(box(), { key: "Enter", isComposing: true });
    fireEvent.keyDown(box(), { key: "Enter", keyCode: 229 });
    expect(push).not.toHaveBeenCalled();
    expect(screen.queryByRole("dialog")).not.toBeNull();
  });

  it("given a click on a page > then it opens, and the press never takes focus off the combobox first", async () => {
    const { user } = await openPalette();
    const fee = within(palette()).getByRole("option", {
      name: "Fee structure",
    });
    expect(fireEvent.mouseDown(fee)).toBe(false);
    await user.click(fee);
    expect(push).toHaveBeenCalledWith("/fee");
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("given Escape > then it closes with nothing opened, and focus goes back to the button that opened it", async () => {
    const onClose = vi.fn();
    const { user, opener } = await openPalette({ onClose });
    await user.type(box(), "fee");
    await user.keyboard("{Escape}");
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(push).not.toHaveBeenCalled();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(opener);
  });

  it("given Close > then it closes and focus goes back to the opener", async () => {
    const { user, opener } = await openPalette();
    await user.click(within(palette()).getByRole("button", { name: "Close" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(opener);
  });

  it("given Tab > then focus stays inside: the combobox and Close", async () => {
    const { user } = await openPalette();
    await user.tab();
    expect(document.activeElement).toBe(
      within(palette()).getByRole("button", { name: "Close" }),
    );
    await user.tab();
    expect(document.activeElement).toBe(box());
  });
});

describe("command palette > Find linked records stays where it was (#4354)", () => {
  it.each([
    ["an order number", "ORD-123456", null],
    ["an email", "somchai@example.com", null],
    [
      "an ObjectId",
      "665f1c2e9b1d4a0012345678",
      "/ops-search?q=665f1c2e9b1d4a0012345678",
    ],
  ])(
    "given %s and Enter > then Find linked records opens with it, as the top search did; only an exact ID sits in the address (#5796 L4)",
    async (_, query, href) => {
      const { user } = await openPalette();
      await user.type(box(), query);
      expect(options()).toHaveLength(1);
      expect(active()).toHaveAccessibleName(
        `Find linked records for “${query}”`,
      );
      expect(active()).toHaveAccessibleDescription(
        "A whole ID, email, phone number or order number",
      );
      await user.keyboard("{Enter}");
      const { pushed, q, lost } = pushedSearch();
      if (href) expect(pushed).toBe(href);
      else expect(pushed).toMatch(PARKED);
      expect({ q, lost }).toEqual({ q: query, lost: false });
      expect(screen.queryByRole("dialog")).toBeNull();
    },
  );

  it("given a search typed letter by letter > then only the search opened is parked, so an earlier tab's search is still held (#5796 L4)", async () => {
    const earlier = linkedSearchHref("earlier@example.com");
    const typed = "a-much-longer-member-search@example.com";
    expect(typed.length).toBeGreaterThan(LINKED_SEARCH_PARKED_MAX);
    const { user } = await openPalette();
    await user.type(box(), typed);
    await user.keyboard("{Enter}");
    expect(pushedSearch()).toMatchObject({ q: typed, lost: false });
    expect(
      readLinkedSearch(new URL(earlier, "http://admin.test").searchParams),
    ).toEqual({ q: "earlier@example.com", lost: false });
  });

  it("given spaces around what was typed > then they are dropped from the search", async () => {
    const { user } = await openPalette({ initialQuery: "  ORD-123 456  " });
    expect(box().value).toBe("  ORD-123 456  ");
    expect(active()).toHaveAccessibleName(
      "Find linked records for “ORD-123 456”",
    );
    await user.keyboard("{Enter}");
    const { pushed, q } = pushedSearch();
    expect(pushed).toMatch(PARKED);
    expect(q).toBe("ORD-123 456");
  });

  it("given text that matches pages too > then the pages come first and Find linked records is last", async () => {
    const { user } = await openPalette();
    await user.type(box(), "fee");
    const names = options().map((option) => option.getAttribute("id"));
    expect(names.length).toBeGreaterThan(1);
    const last = options()[options().length - 1];
    expect(last).toHaveAccessibleName("Find linked records for “fee”");
    expect(active()).toHaveAccessibleName("Fee structure");
    await user.keyboard("{End}{Enter}");
    const { pushed, q } = pushedSearch();
    expect(pushed).toMatch(PARKED);
    expect(q).toBe("fee");
  });

  it("given nothing typed > then no record search is offered, only the page Find linked records itself", async () => {
    await openPalette();
    expect(
      within(palette()).queryByRole("option", {
        name: /^Find linked records for/,
      }),
    ).toBeNull();
    expect(
      within(palette()).getByRole("option", { name: "Find linked records" }),
    ).toHaveAccessibleDescription("Conversions › All conversions");
  });

  it("ID typed, answer arrived, Enter", async () => {
    const payoutId = "665f0c0ffee00000000000d1";
    const ownerId = "665f0c0ffee00000000000a1";
    lookup.post.mockImplementation(
      (_path: string, _body: unknown, config?: { signal?: AbortSignal }) =>
        Promise.resolve({
          data: config?.signal
            ? {
                members: [],
                membersMore: false,
                records: [
                  {
                    kind: "payout",
                    id: payoutId,
                    userId: ownerId,
                    orderNumber: null,
                    shopName: null,
                    status: "pending",
                    market: "TH",
                    occurredAt: "2026-11-03T12:00:00.000Z",
                    matchedBy: "record_id",
                  },
                ],
                recordsMore: false,
                orderNumbersUnavailable: false,
              }
            : { members: [{ userId: RECORD_ID }], records: [] },
        }),
    );
    const { user } = await openPalette();
    await user.type(box(), payoutId);
    await waitFor(() => {
      expect(optionNames()).toContain(payoutId);
    });
    expect(active()).toHaveAccessibleName(
      `Find linked records for “${payoutId}”`,
    );
    await user.keyboard("{Enter}");
    expect(push).toHaveBeenCalledTimes(1);
    expect(push).toHaveBeenCalledWith(`/ops-search?q=${payoutId}`);
  });

  it("given an admin who cannot open Find linked records > then an ID matches nothing and Enter opens nothing", async () => {
    const { user } = await openPalette({ canFindRecords: false });
    await user.type(box(), "ORD-123456");
    expect(options()).toEqual([]);
    await user.keyboard("{Enter}");
    expect(push).not.toHaveBeenCalled();
  });
});

describe("command palette > recent records (#5796 slice 3)", () => {
  it("given stored record ids and an empty query > then Recent lists those ids ahead of the pages", async () => {
    rememberRecentRecord(ADMIN, RECORD_ID);
    await openPalette();
    expect(within(palette()).getByText("Recent")).toBeTruthy();
    expect(optionNames()).toEqual([RECORD_ID, ...pageLabels()]);
  });

  it("given a typed query > then Recent is hidden", async () => {
    rememberRecentRecord(ADMIN, RECORD_ID);
    const { user } = await openPalette();
    await user.type(box(), "fee");
    expect(within(palette()).queryByText("Recent")).toBeNull();
    expect(optionNames()).not.toContain(RECORD_ID);
  });

  it("given Enter on a recent record > then that record opens", async () => {
    rememberRecentRecord(ADMIN, RECORD_ID);
    const { user } = await openPalette();
    expect(optionNames()[0]).toBe(RECORD_ID);
    await user.keyboard("{Enter}");
    await waitFor(() => {
      expect(push).toHaveBeenCalledWith(opsSearchIdHref(RECORD_ID));
    });
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("given Enter on Find linked records for an id > then that id is stored, and an email is not", async () => {
    const { user } = await openPalette();
    await user.type(box(), RECORD_ID);
    await user.keyboard("{Enter}");
    expect(readRecentRecords(ADMIN)).toEqual([RECORD_ID]);
    expect(storedPaletteText()).not.toContain("ada@example.com");

    push.mockReset();
    await user.click(screen.getByRole("button", { name: "Open palette" }));
    await user.type(box(), "ada@example.com");
    await user.keyboard("{Enter}");
    expect(readRecentRecords(ADMIN)).toEqual([RECORD_ID]);
    expect(storedPaletteText()).not.toContain("ada@example.com");
  });

  it("given a recent record the admin can no longer open > then it leaves the list and the palette stays open", async () => {
    rememberRecentRecord(ADMIN, RECORD_ID);
    lookup.post.mockRejectedValueOnce({ status: 404 });
    const { user } = await openPalette();
    await user.keyboard("{Enter}");
    await waitFor(() => {
      expect(screen.getByRole("alert")).toHaveTextContent(
        "This record is no longer available.",
      );
    });
    expect(push).not.toHaveBeenCalled();
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
    expect(readRecentRecords(ADMIN)).toEqual([]);
    expect(screen.queryByRole("dialog")).not.toBeNull();
    expect(document.activeElement).not.toBe(document.body);
  });

  it("given a recent record the server refuses > then the server's words show, with no Try again, and the id is dropped", async () => {
    rememberRecentRecord(ADMIN, RECORD_ID);
    lookup.post.mockRejectedValueOnce({
      status: 403,
      message: "Outside your markets.",
    });
    const { user } = await openPalette();
    await user.keyboard("{Enter}");
    await waitFor(() => {
      expect(screen.getByRole("alert")).toHaveTextContent(
        "Outside your markets.",
      );
    });
    expect(screen.getByRole("alert").textContent).not.toMatch(/try again/i);
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
    expect(push).not.toHaveBeenCalled();
    expect(readRecentRecords(ADMIN)).toEqual([]);
    expect(document.activeElement).not.toBe(document.body);
  });
});

function storedPaletteText(): string {
  const parts: string[] = [];
  for (let index = 0; index < localStorage.length; index += 1) {
    const key = localStorage.key(index) ?? "";
    parts.push(`${key}=${localStorage.getItem(key) ?? ""}`);
  }
  return parts.join("\n");
}
