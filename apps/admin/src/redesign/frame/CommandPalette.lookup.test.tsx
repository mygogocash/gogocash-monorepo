// @vitest-environment happy-dom
/**
 * The command palette's member and record lookup (#5796, slice 2b): the
 * palette lists the server's masked rows after the pages and before Find
 * linked records, opens a member at the hub and a record on its own screen by
 * id alone, draws loading, empty, failed and rate-limited states with the
 * error kit's real words, and asks nothing of a role whose menu lacks a
 * screen a result opens. Nothing a person typed, and nothing a result shows,
 * is kept anywhere.
 *
 * Fake timers drive the debounce, so every interaction is a synchronous
 * `fireEvent`: Testing Library's async wrapper (what `user-event` runs in)
 * waits on a real `setTimeout(0)` and never returns under a faked one.
 */
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { createContext, useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type {
  AdminV2LookupMember,
  AdminV2LookupRecord,
  AdminV2LookupResponse,
} from "@gogocash/contracts";

import type { Permission } from "@/lib/rbac";

import { httpFailure } from "../testing/errorKit";

const push = vi.fn();
const api = vi.hoisted(() => ({ lookup: vi.fn() }));
const probe = vi.hoisted(() => ({ post: vi.fn() }));
const session = vi.hoisted(() => ({
  id: "palette-admin" as string | undefined,
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push }),
}));
vi.mock("next-auth/react", () => ({
  useSession: () => ({
    data: {
      user: { id: session.id, name: "Admin", email: "admin@gogocash.co" },
    },
  }),
  // The error kit's "Report this problem" reads the session context.
  SessionContext: createContext<unknown>(undefined),
}));
vi.mock("@/lib/api/adminV2SharedApi", () => ({
  lookupMembersAndRecords: api.lookup,
}));
vi.mock("@/lib/axios/client", () => ({ default: { post: probe.post } }));

import CommandPalette from "./CommandPalette";
import { visibleFrameSections, type FrameNavSection } from "./frameNav";
import { PALETTE_LOOKUP_DEBOUNCE_MS } from "./paletteLookupModel";
import { readRecentRecords } from "./recentPaletteRecords";

const ALL = visibleFrameSections(() => true, "superadmin");
const ADMIN = "palette-admin";
const MEMBER_ID = "665f0c0ffee00000000000a1";
const PAYOUT_ID = "665f0c0ffee00000000000d1";
const CLAIM_ID = "665f0c0ffee00000000000e1";
const CONVERSION_ID = "763322654";
/** Noon UTC: the same calendar day in Bangkok, UTC and Los Angeles. */
const NOON = "2026-11-03T12:00:00.000Z";

const MEMBER: AdminV2LookupMember = {
  userId: MEMBER_ID,
  name: { displayName: "somchai.k", source: "username" },
  maskedEmail: "s***@example.com",
  maskedPhone: "***5678",
  market: "TH",
  status: "active",
  matchedBy: "name",
};
const CONVERSION: AdminV2LookupRecord = {
  kind: "partner_record",
  id: CONVERSION_ID,
  userId: MEMBER_ID,
  orderNumber: "LZD-555",
  shopName: "Lazada TH",
  status: "approved",
  market: "TH",
  occurredAt: NOON,
  matchedBy: "order_number",
};
const PAYOUT: AdminV2LookupRecord = {
  kind: "payout",
  id: PAYOUT_ID,
  userId: MEMBER_ID,
  orderNumber: null,
  shopName: null,
  status: "pending",
  market: "TH",
  occurredAt: NOON,
  matchedBy: "record_id",
};
const CLAIM: AdminV2LookupRecord = {
  kind: "claim",
  id: CLAIM_ID,
  userId: null,
  orderNumber: "SHP-777",
  shopName: "Shopee TH",
  status: "pending",
  market: "TH",
  occurredAt: NOON,
  matchedBy: "record_id",
};

function answer(
  members: AdminV2LookupMember[],
  records: AdminV2LookupRecord[],
  extra: Partial<AdminV2LookupResponse> = {},
): AdminV2LookupResponse {
  return {
    members,
    membersMore: false,
    records,
    recordsMore: false,
    orderNumbersUnavailable: false,
    ...extra,
  };
}

type Deferred<T> = {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (error: unknown) => void;
};

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

type Call = {
  q: string;
  signal: AbortSignal;
  answer: Deferred<AdminV2LookupResponse>;
};
let calls: Call[] = [];

beforeEach(() => {
  vi.useFakeTimers({
    toFake: [
      "setTimeout",
      "clearTimeout",
      "setInterval",
      "clearInterval",
      "Date",
    ],
  });
  session.id = ADMIN;
  localStorage.clear();
  sessionStorage.clear();
  push.mockReset();
  probe.post.mockReset();
  calls = [];
  api.lookup.mockReset();
  api.lookup.mockImplementation(
    (q: string, options: { signal: AbortSignal }) => {
      const reply = deferred<AdminV2LookupResponse>();
      calls.push({ q, signal: options.signal, answer: reply });
      return reply.promise;
    },
  );
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.useRealTimers();
  // The leak test gives `navigator` a beacon spy of its own.
  Reflect.deleteProperty(navigator, "sendBeacon");
  localStorage.clear();
  sessionStorage.clear();
});

type Harness = {
  sections?: readonly FrameNavSection[];
  initialQuery?: string;
};

/** A page with the button that opens the palette and the page's `main`. */
function Page({ sections = ALL, initialQuery }: Harness) {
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
          canFindRecords
          initialQuery={initialQuery}
          onClose={() => setOpen(false)}
          pageFocus={() => screen.getByTestId("page")}
        />
      ) : null}
    </>
  );
}

/** The opener has focus first, as a click gives it, so focus can return to it. */
function openPalette(props: Harness = {}) {
  render(<Page {...props} />);
  const opener = screen.getByRole("button", { name: "Open palette" });
  act(() => opener.focus());
  fireEvent.click(opener);
  return opener;
}

async function advance(ms: number) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

/** The debounce has run: the request is out. */
async function rest() {
  await advance(PALETTE_LOOKUP_DEBOUNCE_MS);
}

async function reply(index: number, value: AdminV2LookupResponse) {
  await act(async () => {
    calls[index].answer.resolve(value);
  });
}

async function fail(index: number, error: unknown) {
  await act(async () => {
    calls[index].answer.reject(error);
  });
}

function palette(): HTMLElement {
  return screen.getByRole("dialog");
}

function box(): HTMLInputElement {
  return within(palette()).getByRole("combobox") as HTMLInputElement;
}

function press(key: string) {
  fireEvent.keyDown(box(), { key });
}

/** The whole text in the box becomes `value`, as typing on does. */
function typeInto(value: string) {
  fireEvent.change(box(), { target: { value } });
}

function options(): HTMLElement[] {
  return within(palette()).queryAllByRole("option");
}

function names(): string[] {
  return options().map(
    (option) => option.querySelector("[data-part='label']")?.textContent ?? "",
  );
}

function describedBy(option: HTMLElement): string {
  return (
    document.getElementById(option.getAttribute("aria-describedby") ?? "")
      ?.textContent ?? ""
  );
}

function active(): HTMLElement | null {
  const id = box().getAttribute("aria-activedescendant");
  return id ? document.getElementById(id) : null;
}

/** The palette's own live region (the error kit and the loading block draw others). */
function statusLine(): HTMLElement {
  const line = palette().querySelector<HTMLElement>("[data-part='status']");
  if (!line) throw new Error("the palette's status line is missing");
  return line;
}

describe("palette lookup > who may ask", () => {
  it("given a menu that holds every screen a result opens > then typing three characters asks the server once, after the text rests", async () => {
    openPalette({ initialQuery: "somchai" });
    expect(api.lookup).not.toHaveBeenCalled();
    await rest();
    expect(api.lookup).toHaveBeenCalledTimes(1);
    expect(calls[0].q).toBe("somchai");
    expect(calls[0].signal.aborted).toBe(false);
  });

  it.each([
    ["users:view", "GoGoCash users"],
    ["conversion:view", "Conversion lists"],
    ["withdraw:view", "Withdraw requests"],
    ["brands:view", "Missing conversions"],
  ] as [Permission, string][])(
    "given a role without %s, so a menu without a screen a result opens (%s) > then nothing is asked, however much is typed",
    async (permission) => {
      const sections = visibleFrameSections((p) => p !== permission, "custom");
      openPalette({ sections, initialQuery: "somchai" });
      typeInto("somchai.k");
      await advance(10 * PALETTE_LOOKUP_DEBOUNCE_MS);
      expect(api.lookup).not.toHaveBeenCalled();
      // No loading block and no busy list: the palette lists pages only.
      expect(
        within(palette()).queryByText("Searching members and records"),
      ).toBeNull();
      expect(palette().querySelector("[aria-busy='true']")).toBeNull();
    },
  );

  it("given a word still being composed > then the lookup asks only once the word is committed", async () => {
    openPalette();
    fireEvent.compositionStart(box());
    fireEvent.change(box(), { target: { value: "som" } });
    await advance(10 * PALETTE_LOOKUP_DEBOUNCE_MS);
    expect(api.lookup).not.toHaveBeenCalled();
    fireEvent.change(box(), { target: { value: "สมชาย" } });
    await advance(10 * PALETTE_LOOKUP_DEBOUNCE_MS);
    expect(api.lookup).not.toHaveBeenCalled();
    fireEvent.compositionEnd(box());
    await rest();
    expect(calls.map((call) => call.q)).toEqual(["สมชาย"]);
  });

  it("given fewer than three characters > then nothing is asked, and the third character asks", async () => {
    openPalette({ initialQuery: "so" });
    await advance(10 * PALETTE_LOOKUP_DEBOUNCE_MS);
    expect(api.lookup).not.toHaveBeenCalled();
    typeInto("som");
    await rest();
    expect(calls.map((call) => call.q)).toEqual(["som"]);
  });
});

describe("palette lookup > the rows", () => {
  async function withRows(initialQuery = "withdraw") {
    openPalette({ initialQuery });
    await rest();
    await reply(0, answer([MEMBER], [CONVERSION, PAYOUT]));
  }

  it("given an answer > then pages come first, then members, then records, then Find linked records last", async () => {
    await withRows();
    expect(names()).toEqual([
      "Withdraw requests",
      "Withdraw fee coupons",
      "somchai.k",
      "LZD-555",
      PAYOUT_ID,
      "Find linked records for “withdraw”",
    ]);
  });

  it("given a row > then its name is the name or the id and its description holds what the server sent, masked as it came", async () => {
    await withRows();
    const [member, conversion, payout] = options().slice(2, 5);
    expect(member).toHaveAccessibleName("somchai.k");
    expect(describedBy(member)).toBe(
      "Member · s***@example.com · ***5678 · TH · Active",
    );
    expect(describedBy(conversion)).toMatch(
      /^Conversion · Lazada TH · approved · TH · 03\/11\/2026 · \d\d:\d\d$/,
    );
    expect(describedBy(payout)).toMatch(
      /^Withdrawal · pending · TH · 03\/11\/2026 · \d\d:\d\d$/,
    );
  });

  it("given an answer that carries a field the contract does not > then it is never drawn: nothing is unmasked, nothing is added", async () => {
    openPalette({ initialQuery: "somchai" });
    await rest();
    const sneaky = {
      ...MEMBER,
      email: "somchai.full@example.com",
      phone: "+66812345678",
      firstName: "Somchai",
    } as unknown as AdminV2LookupMember;
    await reply(0, answer([sneaky], []));
    const drawn = palette().textContent ?? "";
    expect(drawn).toContain("s***@example.com");
    expect(drawn).toContain("***5678");
    for (const hidden of [
      "somchai.full@example.com",
      "+66812345678",
      "Somchai",
    ]) {
      expect(drawn).not.toContain(hidden);
    }
  });

  it("given a name, a masked email and phone and an order number > then each is marked personal for Copy for AI, and an id is not", async () => {
    await withRows();
    const marked = [...palette().querySelectorAll("[data-personal]")].map(
      (node) => node.textContent,
    );
    expect(marked).toEqual(
      expect.arrayContaining([
        "somchai.k",
        "s***@example.com",
        "***5678",
        "LZD-555",
      ]),
    );
    expect(marked).not.toContain(PAYOUT_ID);
    expect(marked).not.toContain("Member");
    // What is typed is personal too: the combobox is marked.
    expect(box()).toHaveAttribute("data-personal");
  });

  it("given the answer lands > then the combobox keeps focus", async () => {
    await withRows();
    expect(document.activeElement).toBe(box());
  });
});

describe("palette lookup > keyboard order", () => {
  it("given arrows > then the active option walks the pages, then the results, then Find linked records, and wraps", async () => {
    openPalette({ initialQuery: "withdraw" });
    await rest();
    await reply(0, answer([MEMBER], [CONVERSION]));
    const labels: string[] = [];
    for (let step = 0; step < 6; step += 1) {
      labels.push(
        active()?.querySelector("[data-part='label']")?.textContent ?? "",
      );
      press("ArrowDown");
    }
    expect(labels).toEqual([
      "Withdraw requests",
      "Withdraw fee coupons",
      "somchai.k",
      "LZD-555",
      "Find linked records for “withdraw”",
      "Withdraw requests",
    ]);
    press("End");
    expect(active()).toHaveTextContent(/^Find linked records for/);
  });

  it("given the admin moved to Find linked records > then it stays the active option when results land above it", async () => {
    openPalette({ initialQuery: "withdraw" });
    await rest();
    press("End");
    expect(active()).toHaveTextContent(/^Find linked records for/);
    await reply(0, answer([MEMBER], [CONVERSION, PAYOUT]));
    expect(active()).toHaveTextContent(/^Find linked records for/);
    press("Enter");
    expect(push).toHaveBeenCalledTimes(1);
    expect(String(push.mock.calls[0][0])).toMatch(/^\/ops-search/);
  });

  it("given nothing moved and no page matches > then the first result is active once it lands, and Enter opens it", async () => {
    openPalette({ initialQuery: "somchai" });
    await rest();
    // Before the answer the only option is Find linked records.
    expect(names()).toEqual(["Find linked records for “somchai”"]);
    await reply(0, answer([MEMBER], []));
    expect(active()).toHaveAccessibleName("somchai.k");
    press("Enter");
    expect(push).toHaveBeenCalledWith(`/withdraw/${MEMBER_ID}`);
  });
});

describe("palette lookup > opening a row", () => {
  it("given Enter on a member > then the member hub opens by id, the palette closes and focus lands on the page", async () => {
    openPalette({ initialQuery: "somchai" });
    await rest();
    await reply(0, answer([MEMBER], []));
    press("Enter");
    expect(push).toHaveBeenCalledTimes(1);
    expect(push.mock.calls[0]).toEqual([`/withdraw/${MEMBER_ID}`]);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(screen.getByTestId("page"));
  });

  it.each([
    [
      "a partner record",
      CONVERSION,
      `/conversion?key=conversion_id&search=${CONVERSION_ID}`,
    ],
    ["a payout", PAYOUT, `/withdraw/${MEMBER_ID}?section=withdrawals`],
    ["a claim", CLAIM, `/missing-orders?claim=${CLAIM_ID}`],
  ] as [string, AdminV2LookupRecord, string][])(
    "given Enter on %s > then its own screen opens by its id",
    async (_name, record, href) => {
      openPalette({ initialQuery: "somchai" });
      await rest();
      await reply(0, answer([], [record]));
      press("Enter");
      expect(push.mock.calls).toEqual([[href]]);
      expect(screen.queryByRole("dialog")).toBeNull();
    },
  );

  it("given a click on a row > then it opens as Enter does", async () => {
    openPalette({ initialQuery: "somchai" });
    await rest();
    await reply(0, answer([MEMBER], []));
    fireEvent.click(
      within(palette()).getByRole("option", { name: "somchai.k" }),
    );
    expect(push).toHaveBeenCalledWith(`/withdraw/${MEMBER_ID}`);
  });

  it("given a member opened > then only its id is remembered; a record id that is digits is not", async () => {
    openPalette({ initialQuery: "somchai" });
    await rest();
    await reply(0, answer([MEMBER], [CONVERSION]));
    press("Enter");
    expect(readRecentRecords(ADMIN)).toEqual([MEMBER_ID]);

    cleanup();
    push.mockReset();
    calls = [];
    openPalette({ initialQuery: "lzd-555" });
    await rest();
    await reply(0, answer([], [CONVERSION]));
    press("Enter");
    expect(push).toHaveBeenCalledTimes(1);
    // The partner record's id is digits, which may be a phone: never stored.
    expect(readRecentRecords(ADMIN)).toEqual([MEMBER_ID]);
  });
});

describe("palette lookup > states", () => {
  it("given the text has not been answered yet > then a loading block says so, the page list is not busy, and no row is drawn", async () => {
    openPalette({ initialQuery: "somchai" });
    // The label is sr-only inside role="status". The listbox also holds the
    // pages, which stay usable, so it is not busy.
    expect(
      within(palette())
        .getByText("Searching members and records")
        .closest('[role="status"]'),
    ).toBeTruthy();
    expect(within(palette()).getByRole("listbox")).not.toHaveAttribute(
      "aria-busy",
    );
    await rest();
    expect(
      within(palette()).getByText("Searching members and records"),
    ).toBeTruthy();
    await reply(0, answer([MEMBER], []));
    expect(
      within(palette()).queryByText("Searching members and records"),
    ).toBeNull();
    expect(within(palette()).getByRole("listbox")).not.toHaveAttribute(
      "aria-busy",
    );
  });

  it("given nothing matches > then the empty line says so and the pages and Find linked records stay", async () => {
    openPalette({ initialQuery: "withdraw" });
    await rest();
    await reply(0, answer([], []));
    expect(
      within(palette()).getByText("No member or record matches."),
    ).toBeTruthy();
    expect(names()).toEqual([
      "Withdraw requests",
      "Withdraw fee coupons",
      "Find linked records for “withdraw”",
    ]);
  });

  it("given more match than are shown, or order numbers cannot be searched > then each is said, under the list", async () => {
    openPalette({ initialQuery: "somchai" });
    await rest();
    await reply(
      0,
      answer([MEMBER], [], {
        membersMore: true,
        orderNumbersUnavailable: true,
      }),
    );
    expect(
      within(palette()).getByText(
        "More match than are shown. Type more to narrow the list.",
      ),
    ).toBeTruthy();
    expect(
      within(palette()).getByText(
        "Order numbers cannot be searched right now.",
      ),
    ).toBeTruthy();
  });

  it("given a failure > then the error kit's line shows the server's own words and Try again, the pages stay, and focus stays in the combobox", async () => {
    openPalette({ initialQuery: "withdraw" });
    await rest();
    await fail(0, httpFailure(500, "Lookup backend unavailable"));
    const alert = within(palette()).getByRole("alert");
    expect(alert).toHaveTextContent(
      "Could not load. The server had a problem.",
    );
    expect(alert).toHaveTextContent("Lookup backend unavailable");
    expect(alert).toHaveTextContent("HTTP 500");
    expect(names()).toEqual([
      "Withdraw requests",
      "Withdraw fee coupons",
      "Find linked records for “withdraw”",
    ]);
    expect(document.activeElement).toBe(box());
    // The line is drawn in the palette, where the admin is typing.
    expect(palette().contains(alert)).toBe(true);

    fireEvent.click(
      within(palette()).getByRole("button", { name: "Try again" }),
    );
    await rest();
    expect(calls.map((call) => call.q)).toEqual(["withdraw", "withdraw"]);
    await reply(1, answer([MEMBER], []));
    expect(within(palette()).queryByRole("alert")).toBeNull();
    expect(names()).toContain("somchai.k");
  });

  it("given Try again while its button has focus > then focus returns to the combobox before the line goes, and typing goes on", async () => {
    openPalette({ initialQuery: "withdraw" });
    await rest();
    await fail(0, httpFailure(500, "Lookup backend unavailable"));
    const again = within(palette()).getByRole("button", { name: "Try again" });
    act(() => {
      again.focus();
    });
    expect(document.activeElement).toBe(again);
    fireEvent.click(again);
    expect(document.activeElement).toBe(box());
    expect(within(palette()).queryByRole("alert")).toBeNull();
    fireEvent.change(document.activeElement as HTMLElement, {
      target: { value: "withdraws" },
    });
    expect(box().value).toBe("withdraws");
    await rest();
    expect(calls.map((call) => call.q)).toEqual(["withdraw", "withdraws"]);
  });

  it("given a refusal > then the server's words show with no Try again, and typing on asks nothing more", async () => {
    openPalette({ initialQuery: "withdraw" });
    await rest();
    await fail(0, httpFailure(403, "Your role cannot look members up"));
    expect(within(palette()).getByRole("alert")).toHaveTextContent(
      "Your role cannot look members up",
    );
    expect(
      within(palette()).queryByRole("button", { name: "Try again" }),
    ).toBeNull();
    typeInto("withdraws");
    await advance(10 * PALETTE_LOOKUP_DEBOUNCE_MS);
    expect(calls).toHaveLength(1);
    expect(within(palette()).getByRole("alert")).toHaveTextContent(
      "Your role cannot look members up",
    );
  });

  it("given a rate limit > then the kit counts the wait down, nothing more is asked meanwhile, and the text then typed is asked for when it ends", async () => {
    openPalette({ initialQuery: "withdraw" });
    await rest();
    await fail(0, httpFailure(429, "Too many lookups", { "retry-after": "5" }));
    expect(
      within(palette()).getByText("Too many requests right now."),
    ).toBeTruthy();
    expect(within(palette()).getByText("Trying again in 5 s")).toBeTruthy();

    typeInto("withdraw fee");
    await advance(2000);
    expect(calls).toHaveLength(1);

    await advance(3000);
    await rest();
    expect(calls.map((call) => call.q)).toEqual(["withdraw", "withdraw fee"]);
  });

  it("given Close has focus during a rate-limit countdown > then the countdown's own retry leaves focus on Close and asks for the same text again", async () => {
    openPalette({ initialQuery: "withdraw" });
    await rest();
    await fail(0, httpFailure(429, "Too many lookups", { "retry-after": "5" }));
    const close = within(palette()).getByRole("button", { name: "Close" });
    act(() => {
      close.focus();
    });
    expect(document.activeElement).toBe(close);
    expect(api.lookup).toHaveBeenCalledTimes(1);

    await advance(5000);
    expect(document.activeElement).toBe(close);
    // The retry is sent after the lookup's own debounce, with the same text
    // the first POST put in its body.
    await advance(PALETTE_LOOKUP_DEBOUNCE_MS);
    expect(api.lookup).toHaveBeenCalledTimes(2);
    expect(api.lookup).toHaveBeenNthCalledWith(
      2,
      "withdraw",
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
    expect(calls.map((call) => call.q)).toEqual(["withdraw", "withdraw"]);
    expect(calls[1].signal.aborted).toBe(false);
    expect(document.activeElement).toBe(close);
  });

  it("given the palette is parked, hidden but still mounted, during a rate-limit countdown > then the countdown's retry does not focus the combobox", async () => {
    openPalette({ initialQuery: "withdraw" });
    await rest();
    await fail(0, httpFailure(429, "Too many lookups", { "retry-after": "5" }));
    const input = box();
    const scrim = input.closest("[role='dialog']")?.parentElement;
    expect(scrim).toBeInstanceOf(HTMLElement);
    act(() => {
      (document.activeElement as HTMLElement | null)?.blur();
    });
    expect(document.activeElement).toBe(document.body);
    // A leaving dialog stays mounted with these marks (#5709 M2).
    scrim?.setAttribute("hidden", "");
    scrim?.setAttribute("aria-hidden", "true");
    scrim?.setAttribute("inert", "");
    const focus = vi.spyOn(input, "focus");

    await advance(5000);
    expect(focus).not.toHaveBeenCalled();
    expect(document.activeElement).not.toBe(input);
    await advance(PALETTE_LOOKUP_DEBOUNCE_MS);
    expect(api.lookup).toHaveBeenNthCalledWith(
      2,
      "withdraw",
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
  });

  it("given the combobox is disabled during a rate-limit countdown > then the countdown's retry does not focus it", async () => {
    openPalette({ initialQuery: "withdraw" });
    await rest();
    await fail(0, httpFailure(429, "Too many lookups", { "retry-after": "5" }));
    const input = box();
    input.disabled = true;
    act(() => {
      (document.activeElement as HTMLElement | null)?.blur();
    });
    expect(document.activeElement).toBe(document.body);
    const focus = vi.spyOn(input, "focus").mockImplementation(() => {
      throw new DOMException(
        "The element is not focusable.",
        "InvalidStateError",
      );
    });

    await expect(advance(5000)).resolves.toBeUndefined();
    expect(focus).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(document.body);
    await advance(PALETTE_LOOKUP_DEBOUNCE_MS);
    expect(api.lookup).toHaveBeenNthCalledWith(
      2,
      "withdraw",
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
  });

  it("given focus has fallen to the body during a rate-limit countdown > then the countdown's retry puts focus back in the combobox", async () => {
    openPalette({ initialQuery: "withdraw" });
    await rest();
    await fail(0, httpFailure(429, "Too many lookups", { "retry-after": "5" }));
    act(() => {
      (document.activeElement as HTMLElement | null)?.blur();
    });
    expect(document.activeElement).toBe(document.body);

    await advance(5000);
    expect(document.activeElement).toBe(box());
  });
});

describe("palette lookup > closing and live announcements", () => {
  it("given Escape while a lookup is out > then it is cancelled, and focus goes back to the opener", async () => {
    const opener = openPalette({ initialQuery: "somchai" });
    await rest();
    expect(calls[0].signal.aborted).toBe(false);
    press("Escape");
    expect(calls[0].signal.aborted).toBe(true);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(opener);
  });

  it("given typing on > then the request in flight is cancelled and only the answer for the text now typed is drawn", async () => {
    openPalette({ initialQuery: "somc" });
    await rest();
    typeInto("somch");
    expect(calls[0].signal.aborted).toBe(true);
    await rest();
    expect(calls.map((call) => call.q)).toEqual(["somc", "somch"]);
    await reply(1, answer([MEMBER], []));
    await reply(0, answer([], [PAYOUT]));
    expect(names()).toContain("somchai.k");
    expect(names()).not.toContain(PAYOUT_ID);
  });

  it("given the answer > then a polite live region announces how many pages, members and records, and says Find linked records is last", async () => {
    openPalette({ initialQuery: "withdraw" });
    expect(statusLine()).toHaveAttribute("aria-live", "polite");
    expect(statusLine()).toHaveAttribute("role", "status");
    expect(statusLine()).toHaveTextContent(
      "2 pages match. Find linked records is last.",
    );
    await rest();
    await reply(0, answer([MEMBER], [CONVERSION, PAYOUT]));
    expect(statusLine()).toHaveTextContent(
      "2 pages match. 1 member and 2 records found. Find linked records is last.",
    );
  });

  it("given nothing is found > then the live region says so", async () => {
    openPalette({ initialQuery: "withdraw" });
    await rest();
    await reply(0, answer([], []));
    expect(statusLine()).toHaveTextContent(
      "2 pages match. No members or records match. Find linked records is last.",
    );
  });
});

describe("palette lookup > nothing a person typed or a result shows is kept", () => {
  const TYPED = "plant.person@leak.test";
  const PLANTED = [
    TYPED,
    "plant.person",
    "Plantedname",
    "Leakington",
    "pl***@leak.test",
    "***0042",
    "ORD-LEAK-123",
    "Leakshop",
  ];
  const LEAKY = answer(
    [
      {
        ...MEMBER,
        name: { displayName: "Plantedname Leakington", source: "username" },
        maskedEmail: "pl***@leak.test",
        maskedPhone: "***0042",
      },
    ],
    [
      { ...CONVERSION, orderNumber: "ORD-LEAK-123", shopName: "Leakshop" },
      { ...PAYOUT, shopName: "Leakshop" },
      { ...CLAIM, orderNumber: "ORD-LEAK-123", shopName: "Leakshop" },
    ],
  );

  function leaks(haystack: string): string[] {
    const lower = haystack.toLowerCase();
    return PLANTED.filter((planted) => lower.includes(planted.toLowerCase()));
  }

  function stored(store: Storage): string {
    const entries: string[] = [];
    for (let index = 0; index < store.length; index += 1) {
      const key = store.key(index) ?? "";
      entries.push(`${key}=${store.getItem(key)}`);
    }
    return entries.join("\n");
  }

  it.each([
    ["a member", 0, `/withdraw/${MEMBER_ID}`],
    [
      "a partner record",
      1,
      `/conversion?key=conversion_id&search=${CONVERSION_ID}`,
    ],
    ["a payout", 2, `/withdraw/${MEMBER_ID}?section=withdrawals`],
    ["a claim", 3, `/missing-orders?claim=${CLAIM_ID}`],
  ] as [string, number, string][])(
    "given %s opened after an email was typed > then no address, history entry, storage, cookie or console line holds any of it",
    async (_name, index, href) => {
      const consoles = (["log", "info", "warn", "error", "debug"] as const).map(
        (level) => vi.spyOn(console, level).mockImplementation(() => {}),
      );
      // Nothing else leaves the page either: no beacon, no fetch, no request
      // of its own (the lookup itself is the mocked client function).
      const sendBeacon = vi.fn(() => true);
      Object.defineProperty(navigator, "sendBeacon", {
        value: sendBeacon,
        configurable: true,
        writable: true,
      });
      const fetched = vi
        .spyOn(globalThis, "fetch")
        .mockRejectedValue(new Error("no network in this test"));
      const xhrSend = vi
        .spyOn(XMLHttpRequest.prototype, "send")
        .mockImplementation(() => {});
      const historyBefore = JSON.stringify(window.history.state);
      openPalette({ initialQuery: TYPED });
      await rest();
      await reply(0, LEAKY);
      for (let step = 0; step < index; step += 1) press("ArrowDown");
      press("Enter");
      expect(sendBeacon).not.toHaveBeenCalled();
      expect(fetched).not.toHaveBeenCalled();
      expect(xhrSend).not.toHaveBeenCalled();

      // The one address, with no state beside it.
      expect(push.mock.calls).toEqual([[href]]);
      expect(leaks(String(push.mock.calls[0][0]))).toEqual([]);
      expect(leaks(JSON.stringify(window.history.state))).toEqual([]);
      expect(JSON.stringify(window.history.state)).toBe(historyBefore);
      expect(leaks(window.location.href)).toEqual([]);
      expect(leaks(stored(localStorage))).toEqual([]);
      expect(leaks(stored(sessionStorage))).toEqual([]);
      expect(leaks(document.cookie)).toEqual([]);
      for (const spy of consoles) {
        expect(leaks(JSON.stringify(spy.mock.calls))).toEqual([]);
      }
      // The browser keeps ids and nothing else.
      for (const entry of stored(localStorage).split("\n").filter(Boolean)) {
        expect(entry).toMatch(
          /^gogocash\.admin\.palette\.recent\.[^=]+=\["[0-9a-f]{24}"\]$/,
        );
      }
    },
  );

  it("given Find linked records opened for the typed email > then the address holds no part of it either", async () => {
    openPalette({ initialQuery: TYPED });
    await rest();
    await reply(0, answer([], []));
    press("Enter");
    expect(push).toHaveBeenCalledTimes(1);
    expect(String(push.mock.calls[0][0])).toMatch(
      /^\/ops-search\?ref=[0-9a-f]{16}$/,
    );
    expect(leaks(String(push.mock.calls[0][0]))).toEqual([]);
    expect(leaks(stored(localStorage))).toEqual([]);
  });

  it("given the palette closes > then the typed text and the rows are gone from the page", async () => {
    openPalette({ initialQuery: TYPED });
    await rest();
    await reply(0, LEAKY);
    expect(leaks(palette().textContent ?? "").length).toBeGreaterThan(0);
    press("Escape");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(leaks(document.body.textContent ?? "")).toEqual([]);
    expect(leaks(document.body.innerHTML)).toEqual([]);
  });
});
