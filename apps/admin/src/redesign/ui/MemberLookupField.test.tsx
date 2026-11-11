// @vitest-environment happy-dom
import type {
  AdminV2MemberLookupHit,
  AdminV2MemberLookupResponse,
} from "@gogocash/contracts";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { lookupMember } from "@/lib/api/adminV2SharedApi";

import MemberLookupField from "./MemberLookupField";

vi.mock("@/lib/api/adminV2SharedApi", () => ({ lookupMember: vi.fn() }));

const lookup = vi.mocked(lookupMember);

// The admin mock's seeded members (apps/admin/src/lib/mockAdminV2Shared.ts:751-818).
const SOMCHAI: AdminV2MemberLookupHit = {
  userId: "665f0c0ffee00000000000a1",
  name: { displayName: "somchai.k", source: "username" },
  status: "active",
  walletFrozen: false,
  walletFrozenAt: null,
  matchedBy: "email",
};
const NOK: AdminV2MemberLookupHit = {
  userId: "665f0c0ffee00000000000a2",
  name: { displayName: "nok.p", source: "username" },
  status: "active",
  walletFrozen: true,
  // 12:00 UTC reads as 20/10/2026 in Bangkok, UTC and Los Angeles alike; the kit
  // draws an instant in the viewer's own zone (`npm run test:redesign:tz`).
  walletFrozenAt: "2026-10-20T12:00:00.000Z",
  matchedBy: "phone",
};
const NO_NAME: AdminV2MemberLookupHit = {
  userId: "665f0c0ffee00000000000a3",
  name: { displayName: null, source: null },
  status: "disabled",
  walletFrozen: false,
  walletFrozenAt: null,
  matchedBy: "user_id",
};

const HINT =
  "An email, a phone number or a member ID. It is checked when you stop typing.";
const NOT_FOUND =
  "No member with this member ID, email or phone. Check it and try again.";
const FORBIDDEN =
  "You don't have permission for this action. Ask an administrator if you need access.";

const found = (
  member: AdminV2MemberLookupHit,
): AdminV2MemberLookupResponse => ({
  member,
  ambiguous: false,
});
const NONE: AdminV2MemberLookupResponse = { member: null, ambiguous: false };

beforeEach(() => {
  // Only the pause's timers. React's async act flushes with setImmediate,
  // which must stay real or `await act(async () => ...)` never settles.
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  lookup.mockReset();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

function Lookup({
  onMember = () => {},
  frozenNote,
}: {
  onMember?: (member: AdminV2MemberLookupHit | null) => void;
  frozenNote?: string;
}) {
  const [value, setValue] = useState("");
  return (
    <MemberLookupField
      label="Member"
      value={value}
      onValueChange={setValue}
      onMemberChange={onMember}
      frozenNote={frozenNote}
    />
  );
}

/** A page that also sets the text itself, as a Clear button or a picked row does. */
function PageSetsText({
  onMember,
}: {
  onMember: (member: AdminV2MemberLookupHit | null) => void;
}) {
  const [value, setValue] = useState("");
  return (
    <>
      <MemberLookupField
        label="Member"
        value={value}
        onValueChange={setValue}
        onMemberChange={onMember}
      />
      <button type="button" onClick={() => setValue("nobody@example.com")}>
        Use another email
      </button>
      <button type="button" onClick={() => setValue("")}>
        Clear
      </button>
    </>
  );
}

const box = () => screen.getByRole("textbox", { name: "Member" });
/** The helper line: FormField's `role="status"` region, the box's description. */
const helpLine = () =>
  document.getElementById(
    box().getAttribute("aria-describedby") ?? "",
  ) as HTMLElement;
const typeText = (text: string) =>
  fireEvent.change(box(), { target: { value: text } });

/** Lets typing pause for `ms`, then lets a reply that is already there land. */
async function pause(ms = 400) {
  await act(async () => {
    vi.advanceTimersByTime(ms);
  });
  await act(async () => {});
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

describe("redesign MemberLookupField", () => {
  it("given typing > then it waits for the pause and looks up once, with the whole text", async () => {
    lookup.mockResolvedValue(found(SOMCHAI));
    render(<Lookup />);
    typeText("s");
    await pause(100);
    typeText("somchai@example.co");
    await pause(100);
    typeText("somchai@example.com");
    await pause(399);
    expect(lookup).not.toHaveBeenCalled();
    await pause(1);
    expect(lookup).toHaveBeenCalledTimes(1);
    expect(lookup).toHaveBeenCalledWith("somchai@example.com");
  });

  it("given half an email, a short phone number, a name or half an ID > then no lookup is spent and the hint stays", async () => {
    render(<Lookup />);
    for (const text of ["somchai@exa", "0812", "somchai", "665f0c0ffee"]) {
      typeText(text);
      await pause(1000);
    }
    expect(lookup).not.toHaveBeenCalled();
    expect(helpLine().getAttribute("role")).toBe("status");
    expect(helpLine().textContent).toBe(HINT);
  });

  it("given a member found > then the green tick look, what matched, the member as a MemberCell, and the page gets the member", async () => {
    lookup.mockResolvedValue(found(SOMCHAI));
    const onMember = vi.fn();
    render(<Lookup onMember={onMember} />);
    typeText("somchai@example.com");
    await pause();
    expect(box()).toHaveAccessibleDescription("Member found by email.");
    expect(box()).not.toHaveAttribute("aria-invalid");
    expect(box().className).toContain("border-ggc-accent");
    expect(screen.getByText("somchai.k")).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Copy user ID of somchai.k" }),
    ).toBeTruthy();
    expect(onMember).toHaveBeenCalledTimes(1);
    expect(onMember).toHaveBeenLastCalledWith(SOMCHAI);
  });

  it("given a member found > then typing again clears it and tells the page at once", async () => {
    lookup.mockResolvedValue(found(SOMCHAI));
    const onMember = vi.fn();
    render(<Lookup onMember={onMember} />);
    typeText("somchai@example.com");
    await pause();
    typeText("somchai@example.co");
    expect(onMember).toHaveBeenLastCalledWith(null);
    expect(screen.queryByText("somchai.k")).toBeNull();
    expect(box()).toHaveAccessibleDescription(HINT);
  });

  it("given a member found > then text the page sets itself (another email, or empty) also tells the page null, so no action goes to the old member", async () => {
    lookup.mockResolvedValueOnce(found(SOMCHAI)).mockResolvedValue(NONE);
    const onMember = vi.fn();
    render(<PageSetsText onMember={onMember} />);
    typeText("somchai@example.com");
    await pause();
    expect(onMember).toHaveBeenLastCalledWith(SOMCHAI);
    fireEvent.click(screen.getByRole("button", { name: "Use another email" }));
    expect(onMember).toHaveBeenLastCalledWith(null);
    await pause();
    expect(onMember).toHaveBeenCalledTimes(2);
    lookup.mockResolvedValue(found(SOMCHAI));
    typeText("somchai@example.com");
    await pause();
    expect(onMember).toHaveBeenLastCalledWith(SOMCHAI);
    fireEvent.click(screen.getByRole("button", { name: "Clear" }));
    expect(onMember).toHaveBeenLastCalledWith(null);
    expect(onMember).toHaveBeenCalledTimes(4);
    // The box agrees with the page: nothing found is shown for the cleared text.
    expect(screen.queryByText("somchai.k")).toBeNull();
    expect(box()).toHaveAccessibleDescription(HINT);
  });

  it("given a failure that lands after the text changed > then it is dropped, and the lookup for the new text stays busy", async () => {
    let failOld!: (error: unknown) => void;
    const old = new Promise<AdminV2MemberLookupResponse>((_, reject) => {
      failOld = reject;
    });
    const fresh = deferred<AdminV2MemberLookupResponse>();
    lookup.mockReturnValueOnce(old).mockReturnValueOnce(fresh.promise);
    render(<Lookup />);
    typeText("somchai@example.com");
    await pause();
    typeText("nok@example.com");
    await pause();
    const busyArea = () => document.querySelector('[aria-busy="true"]');
    expect(busyArea()).not.toBeNull();
    await act(async () => {
      failOld(Object.assign(new Error("Server error"), { status: 500 }));
    });
    expect(busyArea()).not.toBeNull();
    await act(async () => {
      fresh.resolve(found(NOK));
    });
    expect(screen.getByText("nok.p")).toBeTruthy();
  });

  it("given an answer while the admin is typing > then the box stays the same element and keeps focus, so the next keys land in it", async () => {
    lookup.mockResolvedValueOnce(NONE).mockResolvedValue(found(SOMCHAI));
    render(<Lookup />);
    const input = box() as HTMLInputElement;
    input.focus();
    typeText("nobody@example.com");
    await pause();
    expect(input).toHaveAccessibleDescription(NOT_FOUND);
    expect(box()).toBe(input);
    expect(input).toHaveFocus();
    typeText("somchai@example.com");
    await pause();
    expect(input).toHaveAccessibleDescription("Member found by email.");
    expect(box()).toBe(input);
    expect(input).toHaveFocus();
    typeText("somchai@example.co");
    expect(box()).toBe(input);
    expect(input).toHaveFocus();
  });

  it("given no member > then the red cross look with the Merge board's words, and the page gets nothing", async () => {
    lookup.mockResolvedValue(NONE);
    const onMember = vi.fn();
    render(<Lookup onMember={onMember} />);
    typeText("+66 81 999 0000");
    await pause();
    expect(lookup).toHaveBeenCalledWith("+66 81 999 0000");
    expect(box()).toHaveAccessibleDescription(NOT_FOUND);
    expect(box()).toHaveAttribute("aria-invalid", "true");
    expect(onMember).not.toHaveBeenCalled();
  });

  it("given a frozen wallet > then the Freeze pill, since when, the page's note and the member, and the page still gets the member", async () => {
    lookup.mockResolvedValue(found(NOK));
    const onMember = vi.fn();
    render(<Lookup onMember={onMember} frozenNote="Can't receive rewards." />);
    typeText("+66898765432");
    await pause();
    const help = helpLine().textContent ?? "";
    expect(help).toContain("Freeze");
    expect(help).toContain("Wallet frozen since 20/10/2026");
    expect(help).toContain("Can't receive rewards.");
    expect(box()).toHaveAttribute("aria-invalid", "true");
    expect(screen.getByText("nok.p")).toBeTruthy();
    expect(onMember).toHaveBeenLastCalledWith(NOK);
  });

  it("given more than one account > then it asks for the member ID", async () => {
    lookup.mockResolvedValue({ member: null, ambiguous: true });
    render(<Lookup />);
    typeText("Twin@Example.com");
    await pause();
    expect(box()).toHaveAccessibleDescription(
      "More than one member matches this. Search by member ID instead.",
    );
    expect(box()).toHaveAttribute("aria-invalid", "true");
  });

  it("given a disabled account with no name > then the user ID alone with its copy button, and the account says it is disabled", async () => {
    lookup.mockResolvedValue(found(NO_NAME));
    render(<Lookup />);
    typeText("665f0c0ffee00000000000a3");
    await pause();
    expect(lookup).toHaveBeenCalledWith("665f0c0ffee00000000000a3");
    expect(screen.getByText("665f0c0ffee00000000000a3")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Copy user ID" })).toBeTruthy();
    const help = helpLine().textContent ?? "";
    expect(help).toContain("Disabled");
    expect(help).toContain(
      "Member found by member ID. This account is disabled.",
    );
    expect(box()).not.toHaveAttribute("aria-invalid");
  });

  it("given a refusal (403) > then the API's words as they came, and no Try again", async () => {
    lookup.mockRejectedValue({
      status: 403,
      data: { statusCode: 403, message: FORBIDDEN, error: "Forbidden" },
    });
    render(<Lookup />);
    typeText("somchai@example.com");
    await pause();
    expect(box()).toHaveAccessibleDescription(FORBIDDEN);
    expect(box()).toHaveAttribute("aria-invalid", "true");
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
  });

  it("given a server failure > then Could not look up, and Try again looks up again with focus back in the box", async () => {
    lookup
      .mockRejectedValueOnce({
        status: 500,
        data: { statusCode: 500, message: "Internal server error" },
      })
      .mockResolvedValueOnce(found(SOMCHAI));
    render(<Lookup />);
    typeText("somchai@example.com");
    await pause();
    expect(box()).toHaveAccessibleDescription(
      "Could not look up the member. Internal server error",
    );
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(document.activeElement).toBe(box());
    await pause();
    expect(lookup).toHaveBeenCalledTimes(2);
    expect(box()).toHaveAccessibleDescription("Member found by email.");
  });

  it("given a reply that lands after the text changed > then it is dropped", async () => {
    const late = deferred<AdminV2MemberLookupResponse>();
    lookup.mockReturnValueOnce(late.promise).mockResolvedValueOnce(found(NOK));
    const onMember = vi.fn();
    render(<Lookup onMember={onMember} />);
    typeText("somchai@example.com");
    await pause();
    typeText("nok@example.com");
    await pause();
    await act(async () => {
      late.resolve(found(SOMCHAI));
    });
    expect(screen.queryByText("somchai.k")).toBeNull();
    expect(screen.getByText("nok.p")).toBeTruthy();
    expect(onMember).not.toHaveBeenCalledWith(SOMCHAI);
    expect(onMember).toHaveBeenLastCalledWith(NOK);
  });

  it("given any lookup > then the typed text goes to lookupMember only: no console call carries it and nothing is stored", async () => {
    const spies = (["log", "info", "warn", "error", "debug"] as const).map(
      (name) => vi.spyOn(console, name).mockImplementation(() => {}),
    );
    try {
      lookup.mockResolvedValueOnce(found(SOMCHAI)).mockRejectedValueOnce({
        status: 500,
        data: { statusCode: 500, message: "Internal server error" },
      });
      render(<Lookup />);
      typeText("somchai@example.com");
      await pause();
      typeText("nok@example.com");
      await pause();
      const printed = spies
        .flatMap((spy) => spy.mock.calls.flat())
        .map((arg) => String(arg));
      expect(printed.filter((line) => line.includes("@example.com"))).toEqual(
        [],
      );
      expect(lookup.mock.calls).toEqual([
        ["somchai@example.com"],
        ["nok@example.com"],
      ]);
      expect(localStorage.length).toBe(0);
      expect(sessionStorage.length).toBe(0);
    } finally {
      for (const spy of spies) spy.mockRestore();
    }
  });

  it("given a lookup in flight > then the area under the box is busy and the status line is not (lesson 3)", async () => {
    const reply = deferred<AdminV2MemberLookupResponse>();
    lookup.mockReturnValue(reply.promise);
    render(<Lookup />);
    typeText("somchai@example.com");
    await pause();
    const busy = document.querySelectorAll('[aria-busy="true"]');
    expect(busy).toHaveLength(1);
    const area = busy[0] as HTMLElement;
    expect(area.textContent).toBe("Looking up the member");
    expect(area.getAttribute("role")).toBeNull();
    expect(helpLine().hasAttribute("aria-busy")).toBe(false);
    await act(async () => {
      reply.resolve(found(SOMCHAI));
    });
    expect(area.hasAttribute("aria-busy")).toBe(false);
    expect(area.textContent).toContain("somchai.k");
  });

  it("given the status line > then it is in the page before the first lookup, and each answer is a new node, so the same answer twice is announced twice (lesson 5)", async () => {
    lookup.mockResolvedValue(NONE);
    render(<Lookup />);
    const status = helpLine();
    expect(status.getAttribute("role")).toBe("status");
    expect(status.textContent).toBe(HINT);
    typeText("a@example.com");
    await pause();
    // FormField's own span, then this field's keyed answer inside it.
    const first = status.firstElementChild?.firstElementChild;
    expect(first?.textContent).toBe(NOT_FOUND);
    typeText("b@example.com");
    await pause();
    const second = status.firstElementChild?.firstElementChild;
    expect(second?.textContent).toBe(NOT_FOUND);
    expect(second).not.toBe(first);
    expect(first?.isConnected).toBe(false);
  });

  it("given more than 254 characters > then the contract's words and no lookup", async () => {
    render(<Lookup />);
    typeText(`${"a".repeat(250)}@b.co`);
    await pause(1000);
    expect(lookup).not.toHaveBeenCalled();
    expect(box()).toHaveAccessibleDescription(
      "Enter an email, a phone number or a member ID.",
    );
    expect(box()).toHaveAttribute("aria-invalid", "true");
  });
});
