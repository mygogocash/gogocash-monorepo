// @vitest-environment happy-dom
import {
  ADMIN_V2_POINT_GRANT_NO_MEMBER_MESSAGE,
  type AdminV2MemberLookupHit,
  type AdminV2MemberLookupResponse,
  type AdminV2PointGrantRequest,
  type AdminV2PointGrantResponse,
} from "@gogocash/contracts";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const who = vi.hoisted(() => ({
  role: "super_admin" as string | undefined,
  apiRole: "superadmin" as string | undefined,
  isHq: true,
  ready: true,
  perms: [] as string[],
}));

vi.mock("@/hooks/usePermissions", () => ({
  usePermissions: () => ({
    role: who.role,
    apiRole: who.apiRole,
    isHq: who.isHq,
    ready: who.ready,
    can: (permission: string) => who.perms.includes(permission),
  }),
}));

vi.mock("@/lib/api/adminV2SharedApi", () => ({ lookupMember: vi.fn() }));
vi.mock("@/lib/api/adminV2MembersQuestApi", () => ({ grantPoints: vi.fn() }));

import { grantPoints } from "@/lib/api/adminV2MembersQuestApi";
import { lookupMember } from "@/lib/api/adminV2SharedApi";

import { formatDateTimeLine } from "../format";
import GivePointsPage from "./GivePointsPage";

const lookup = vi.mocked(lookupMember);
const grant = vi.mocked(grantPoints);

const MEMBER_ID = "665f0c0ffee00000000000a1";
const SOMCHAI: AdminV2MemberLookupHit = {
  userId: MEMBER_ID,
  name: { displayName: "somchai.k", source: "username" },
  status: "active",
  walletFrozen: false,
  walletFrozenAt: null,
  matchedBy: "email",
};

const NOT_FOUND =
  "No member with this member ID, email or phone. Check it and try again.";
const CLOSED =
  "This member's account is closed or is being deleted. No points were given.";
const FROZEN =
  "This member's wallet is frozen. Unfreeze it before giving points. No points were given.";
const FORBIDDEN =
  "Money approval is limited to the Accountant role. Ask an Accountant to approve this.";
const NO_GIVER =
  "Giving points needs a Super Admin or the Accountant at head office.";
const CHECK = "I checked the member and the points";
const NO_KEY =
  "This browser cannot make a safe request key, so nothing was sent. Use an up-to-date browser.";
const UNCONFIRMED =
  "We could not confirm the result, so they may have been given. Try again: the same form is never given twice.";

function found(member: AdminV2MemberLookupHit): AdminV2MemberLookupResponse {
  return { member, ambiguous: false };
}

function answer(
  body: AdminV2PointGrantRequest,
  duplicate = false,
): AdminV2PointGrantResponse {
  return {
    point_id: "665f0c0ffee0000000000001",
    point_name: body.point_name,
    point: body.point_amount,
    user_id: body.user,
    duplicate,
  };
}

/** What the admin axios client rejects with: the response, `{ status, data }`. */
function refusal(status: number, message: string) {
  return { status, data: { statusCode: status, message } };
}

beforeEach(() => {
  // Only the timers: the lookup's typing pause.
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  lookup.mockReset();
  grant.mockReset();
  who.role = "super_admin";
  who.apiRole = "superadmin";
  who.isHq = true;
  who.ready = true;
  who.perms = [];
  vi.stubEnv("NEXT_PUBLIC_API_URL", "");
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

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

const memberBox = () =>
  screen.getByRole("textbox", { name: "Member email or phone" });
const nameBox = () => screen.getByRole("textbox", { name: "Points name" });
const pointsBox = () => screen.getByRole("textbox", { name: "Points" });
const tick = () => screen.getByRole("checkbox", { name: CHECK });
const giveButton = (label = "Give 200 points") =>
  screen.getByRole("button", { name: label });

/** Types the member and waits out the lookup's 400ms pause. */
async function findMember(text: string) {
  fireEvent.change(memberBox(), { target: { value: text } });
  await flush(400);
}

/** Board 1A's form, filled for somchai.k. */
async function fillForm(points = "200", name = "Quest bonus 2026-10") {
  lookup.mockResolvedValue(found(SOMCHAI));
  render(<GivePointsPage />);
  await findMember("somchai@example.com");
  fireEvent.change(nameBox(), { target: { value: name } });
  fireEvent.change(pointsBox(), { target: { value: points } });
}

async function tickAndGive(label = "Give 200 points") {
  fireEvent.click(tick());
  fireEvent.click(giveButton(label));
  await flush();
}

describe("GivePointsPage > board 1A, Give points", () => {
  it("the page > the header, the rule, the form and Give now", async () => {
    render(<GivePointsPage />);
    expect(
      screen.getByRole("heading", { level: 1, name: "Give points" }),
    ).toBeTruthy();
    expect(
      screen.getByText(
        "Give quest points (GGQ) to one member, for example to fix a missed task.",
      ),
    ).toBeTruthy();
    // Mock mode: the dashed Sample data chip.
    expect(screen.getByText("Sample data")).toBeTruthy();
    expect(
      screen.getByRole("heading", { level: 2, name: "Member and points" }),
    ).toBeTruthy();
    expect(memberBox()).toBeTruthy();
    expect(nameBox()).toBeTruthy();
    expect(pointsBox()).toBeTruthy();
    const when = screen.getByRole("radiogroup", { name: "When" });
    expect(
      within(when)
        .getByRole("radio", { name: "Give now" })
        .getAttribute("aria-checked"),
    ).toBe("true");
    expect(giveButton("Give points")).toHaveProperty("disabled", true);
    // L7: the API gates this grant as money, so the page never says it is not.
    expect(screen.queryByText(/not money/)).toBeNull();
  });

  it("the field help lines are live from the first render, so a problem is read out (L3)", async () => {
    await fillForm("200", "Quest bonus 2026-10");
    const helpOf = (box: HTMLElement) => {
      const ids = (box.getAttribute("aria-describedby") ?? "").split(" ");
      return document.getElementById(ids[ids.length - 1]);
    };
    const nameHelp = helpOf(nameBox());
    const pointsHelp = helpOf(pointsBox());
    expect(nameHelp?.getAttribute("role")).toBe("status");
    expect(pointsHelp?.getAttribute("role")).toBe("status");
    fireEvent.change(pointsBox(), { target: { value: "1.5" } });
    expect(helpOf(pointsBox())).toBe(pointsHelp);
    expect(pointsHelp?.textContent).toBe(
      "Points must be a whole number from 1 to 10,000,000.",
    );
  });

  it("the name shows before the button turns on", async () => {
    lookup.mockResolvedValue(found(SOMCHAI));
    render(<GivePointsPage />);
    fireEvent.change(nameBox(), { target: { value: "Quest bonus 2026-10" } });
    fireEvent.change(pointsBox(), { target: { value: "200" } });
    // No member yet: the tick and the button stay off.
    expect(tick()).toHaveProperty("disabled", true);
    expect(giveButton()).toHaveProperty("disabled", true);

    await findMember("somchai@example.com");
    expect(lookup).toHaveBeenCalledWith("somchai@example.com");
    expect(screen.getByText("somchai.k")).toBeTruthy();
    expect(screen.getByText(MEMBER_ID)).toBeTruthy();
    expect(screen.getByText("Member found by email.")).toBeTruthy();
    expect(tick()).toHaveProperty("disabled", false);
    expect(giveButton()).toHaveProperty("disabled", true);

    fireEvent.click(tick());
    expect(giveButton()).toHaveProperty("disabled", false);
  });

  it("points > the button says the amount, and a bad amount says the rule", async () => {
    await fillForm("1");
    expect(giveButton("Give 1 point")).toBeTruthy();
    fireEvent.change(pointsBox(), { target: { value: "1500" } });
    expect(giveButton("Give 1,500 points")).toBeTruthy();
    fireEvent.change(pointsBox(), { target: { value: "1.5" } });
    expect(
      screen.getByText("Points must be a whole number from 1 to 10,000,000."),
    ).toBeTruthy();
    expect(giveButton("Give points")).toHaveProperty("disabled", true);
    expect(tick()).toHaveProperty("disabled", true);
  });

  it("a points name over 120 characters > the rule, and the button stays off", async () => {
    await fillForm("200", "a".repeat(121));
    expect(screen.getByText("Use 120 characters or fewer.")).toBeTruthy();
    expect(tick()).toHaveProperty("disabled", true);
  });

  it("any change after the tick > the tick goes off again", async () => {
    await fillForm();
    fireEvent.click(tick());
    expect(giveButton()).toHaveProperty("disabled", false);
    fireEvent.change(pointsBox(), { target: { value: "300" } });
    expect((tick() as HTMLInputElement).checked).toBe(false);
    expect(giveButton("Give 300 points")).toHaveProperty("disabled", true);
  });

  it("the list of points given > drawn greyed, Waiting on the server, never faked", async () => {
    render(<GivePointsPage />);
    expect(
      screen.getByRole("heading", {
        level: 2,
        name: "Points given from this page",
      }),
    ).toBeTruthy();
    const header = screen.getByText("Made");
    const waiting = header.closest("[aria-hidden='true']");
    expect(waiting).not.toBeNull();
    expect(waiting?.hasAttribute("inert")).toBe(true);
    for (const column of ["Points name", "Member", "Status", "Given"]) {
      expect(within(waiting as HTMLElement).getByText(column)).toBeTruthy();
    }
    // Header only: no sample row is drawn as if it were real.
    expect(waiting?.querySelectorAll("tbody tr")).toHaveLength(0);
    // L2: paging is drawn greyed too, never hidden.
    expect(
      within(waiting as HTMLElement).getByRole("navigation", {
        name: "Points given pages",
        hidden: true,
      }),
    ).toBeTruthy();
    expect(screen.getAllByText("Waiting on the server").length).toBeGreaterThan(
      0,
    );
  });
});

describe("GivePointsPage > board 1B, Give later with a date", () => {
  it("Wait for approval, Give later and its date > greyed Waiting on the server, never usable", async () => {
    await fillForm();
    for (const words of ["Wait for approval", "Give later"]) {
      const option = screen.getByText(words);
      expect(option.closest("[aria-hidden='true']")).not.toBeNull();
      expect(option.closest("[inert]")).not.toBeNull();
      expect(screen.queryByRole("radio", { name: words })).toBeNull();
    }
    const date = screen.getByText("Give on");
    expect(date.closest("[inert]")).not.toBeNull();
    expect(screen.queryByRole("textbox", { name: "Give on" })).toBeNull();
    // Only Give now can be picked, so the button never names a date.
    fireEvent.click(tick());
    expect(giveButton()).toBeTruthy();
    expect(screen.queryByRole("button", { name: /points on/ })).toBeNull();
  });
});

describe("GivePointsPage > board 1C, No account found", () => {
  it("no member has that email or phone > the kit's words, and the button stays off", async () => {
    lookup.mockResolvedValue({ member: null, ambiguous: false });
    render(<GivePointsPage />);
    await findMember("somchai.j@example.co");
    fireEvent.change(nameBox(), { target: { value: "Quest 202610 fix" } });
    fireEvent.change(pointsBox(), { target: { value: "50" } });
    expect(screen.getByText(NOT_FOUND)).toBeTruthy();
    expect(tick()).toHaveProperty("disabled", true);
    const give = giveButton("Give 50 points");
    expect(give).toHaveProperty("disabled", true);
    fireEvent.click(give);
    await flush();
    expect(grant).not.toHaveBeenCalled();
  });

  it("more than one member matches > the button stays off", async () => {
    lookup.mockResolvedValue({ member: null, ambiguous: true });
    render(<GivePointsPage />);
    await findMember("twin@example.com");
    fireEvent.change(nameBox(), { target: { value: "Quest 202610 fix" } });
    fireEvent.change(pointsBox(), { target: { value: "50" } });
    expect(
      screen.getByText(
        "More than one member matches this. Search by member ID instead.",
      ),
    ).toBeTruthy();
    expect(tick()).toHaveProperty("disabled", true);
  });

  it("a frozen wallet (decision A, #5137) > says why, and the button stays off", async () => {
    lookup.mockResolvedValue(
      found({
        ...SOMCHAI,
        walletFrozen: true,
        walletFrozenAt: "2026-10-20T04:00:00.000Z",
      }),
    );
    render(<GivePointsPage />);
    await findMember("nok@example.com");
    fireEvent.change(nameBox(), { target: { value: "Quest 202610 fix" } });
    fireEvent.change(pointsBox(), { target: { value: "50" } });
    expect(
      screen.getByText(
        `Wallet frozen since ${formatDateTimeLine("2026-10-20T04:00:00.000Z")}. Unfreeze it before giving points.`,
      ),
    ).toBeTruthy();
    expect(tick()).toHaveProperty("disabled", true);
    expect(giveButton("Give 50 points")).toHaveProperty("disabled", true);
    expect(grant).not.toHaveBeenCalled();
  });

  it("the text changes after a member was found > the member is dropped and the button goes off", async () => {
    await fillForm();
    fireEvent.click(tick());
    expect(giveButton()).toHaveProperty("disabled", false);
    fireEvent.change(memberBox(), { target: { value: "somchai@example.co" } });
    expect(giveButton()).toHaveProperty("disabled", true);
    expect(tick()).toHaveProperty("disabled", true);
  });
});

describe("GivePointsPage > board 1D, Given", () => {
  it("Give > one grant to the member shown, by ID, with a key; the toast; a fresh form", async () => {
    grant.mockImplementation(async (body) => answer(body));
    await fillForm();
    await tickAndGive();

    expect(grant).toHaveBeenCalledTimes(1);
    const [body, key] = grant.mock.calls[0];
    expect(body).toEqual({
      point_name: "Quest bonus 2026-10",
      point_amount: 200,
      user: MEMBER_ID,
    });
    expect(key).toMatch(/^give-points:v1:[0-9a-f]{64}$/);

    const toast = screen.getByText("200 points given to somchai.k");
    expect(toast.closest("[role='status']")).not.toBeNull();
    expect(
      screen.getByText(/^Quest bonus 2026-10 · \d{2}\/\d{2}\/\d{4}/),
    ).toBeTruthy();

    // A fresh form: the next grant starts from nothing.
    expect((memberBox() as HTMLInputElement).value).toBe("");
    expect((nameBox() as HTMLInputElement).value).toBe("");
    expect((pointsBox() as HTMLInputElement).value).toBe("");
    expect(document.activeElement).toBe(memberBox());
  });

  it("a member with no username > the toast names the user ID (D3), never an email", async () => {
    grant.mockImplementation(async (body) => answer(body));
    lookup.mockResolvedValue(
      found({ ...SOMCHAI, name: { displayName: null, source: null } }),
    );
    render(<GivePointsPage />);
    await findMember("somchai@example.com");
    fireEvent.change(nameBox(), { target: { value: "Quest bonus 2026-10" } });
    fireEvent.change(pointsBox(), { target: { value: "200" } });
    await tickAndGive();
    expect(screen.getByText(`200 points given to ${MEMBER_ID}`)).toBeTruthy();
    expect(screen.queryByText(/somchai@example\.com/)).toBeNull();
  });

  it("a disabled account > the kit says so, and the points can still be given, as the API allows (L4)", async () => {
    grant.mockImplementation(async (body) => answer(body));
    lookup.mockResolvedValue(found({ ...SOMCHAI, status: "disabled" }));
    render(<GivePointsPage />);
    await findMember("somchai@example.com");
    fireEvent.change(nameBox(), { target: { value: "Quest bonus 2026-10" } });
    fireEvent.change(pointsBox(), { target: { value: "200" } });
    expect(
      screen.getByText("Member found by email. This account is disabled."),
    ).toBeTruthy();
    expect(tick()).toHaveProperty("disabled", false);
    await tickAndGive();
    expect(grant).toHaveBeenCalledTimes(1);
    expect(screen.getByText("200 points given to somchai.k")).toBeTruthy();
  });

  it("a double click > the points are given once", async () => {
    let settle: (value: AdminV2PointGrantResponse) => void = () => undefined;
    grant.mockImplementation(
      (body) =>
        new Promise((resolve) => {
          settle = () => resolve(answer(body));
        }),
    );
    await fillForm();
    fireEvent.click(tick());
    const give = giveButton();
    fireEvent.click(give);
    fireEvent.click(give);
    fireEvent.click(give);
    await flush();
    expect(grant).toHaveBeenCalledTimes(1);
    // While it is on its way, nothing in the form can change.
    expect(memberBox()).toHaveProperty("disabled", true);
    expect(nameBox()).toHaveProperty("disabled", true);
    expect(pointsBox()).toHaveProperty("disabled", true);
    await act(async () => settle(answer(grant.mock.calls[0][0])));
    await flush();
    expect(grant).toHaveBeenCalledTimes(1);
    expect(screen.getByText("200 points given to somchai.k")).toBeTruthy();
  });

  it("the API replays an earlier grant > says it was already given, nothing added", async () => {
    grant.mockImplementation(async (body) => answer(body, true));
    await fillForm();
    await tickAndGive();
    expect(
      screen.getByText("These points were already given to somchai.k"),
    ).toBeTruthy();
    expect(
      screen.getByText(
        "Quest bonus 2026-10 · 200 points. Nothing was added this time. To give them again on purpose, use another points name.",
      ),
    ).toBeTruthy();
  });
});

describe("GivePointsPage > board 1E, Could not give", () => {
  it("a closed account > the dialog, the server's words, nothing added", async () => {
    grant.mockRejectedValue(refusal(403, CLOSED));
    await fillForm();
    await tickAndGive();
    const dialog = screen.getByRole("dialog", {
      name: "The points were not given",
    });
    expect(within(dialog).getByText("Nothing was added.")).toBeTruthy();
    expect(within(dialog).getByRole("alert").textContent).toBe(CLOSED);
    expect(
      within(dialog).getByRole("button", { name: "Try again" }),
    ).toBeTruthy();
    expect(screen.queryByText(/points given to/)).toBeNull();
  });

  it("the wallet froze after the lookup > the API's frozen words", async () => {
    grant.mockRejectedValue(refusal(403, FROZEN));
    await fillForm();
    await tickAndGive();
    const dialog = screen.getByRole("dialog", {
      name: "The points were not given",
    });
    expect(within(dialog).getByRole("alert").textContent).toBe(FROZEN);
  });

  it("the member is gone > the contract's words as they came", async () => {
    grant.mockRejectedValue(
      refusal(400, ADMIN_V2_POINT_GRANT_NO_MEMBER_MESSAGE),
    );
    await fillForm();
    await tickAndGive();
    expect(screen.getByRole("alert").textContent).toBe(
      ADMIN_V2_POINT_GRANT_NO_MEMBER_MESSAGE,
    );
  });

  it("Try again > the same form, the same key: the points are given once", async () => {
    grant
      .mockRejectedValueOnce(
        new Error(
          "Couldn't reach the server. Check your connection and try again.",
        ),
      )
      .mockImplementation(async (body) => answer(body, true));
    await fillForm();
    await tickAndGive();
    const dialog = screen.getByRole("dialog", {
      name: "The points may not have been given",
    });
    expect(within(dialog).getByText(UNCONFIRMED)).toBeTruthy();
    fireEvent.click(within(dialog).getByRole("button", { name: "Try again" }));
    await flush();
    expect(grant).toHaveBeenCalledTimes(2);
    expect(grant.mock.calls[1]).toEqual(grant.mock.calls[0]);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(
      screen.getByText("These points were already given to somchai.k"),
    ).toBeTruthy();
  });

  it("Cancel, tick again and give > the same key again; a changed form > a new key", async () => {
    grant
      .mockRejectedValueOnce(refusal(503, "Service unavailable"))
      .mockRejectedValueOnce(refusal(503, "Service unavailable"))
      .mockImplementation(async (body) => answer(body));
    await fillForm();
    await tickAndGive();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await flush();
    expect(screen.queryByRole("dialog")).toBeNull();
    // The tick is off again, and focus is on it, ready to send once more.
    expect((tick() as HTMLInputElement).checked).toBe(false);
    expect(document.activeElement).toBe(tick());
    await tickAndGive();
    expect(grant.mock.calls[1][1]).toBe(grant.mock.calls[0][1]);

    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await flush();
    fireEvent.change(pointsBox(), { target: { value: "250" } });
    await tickAndGive("Give 250 points");
    expect(grant).toHaveBeenCalledTimes(3);
    expect(grant.mock.calls[2][1]).not.toBe(grant.mock.calls[0][1]);
    expect(screen.getByText("250 points given to somchai.k")).toBeTruthy();
  });

  it("a server failure that answered (503) > never says the server did not answer (L6)", async () => {
    grant.mockRejectedValue(refusal(503, "Service unavailable"));
    await fillForm();
    await tickAndGive();
    const dialog = screen.getByRole("dialog", {
      name: "The points may not have been given",
    });
    expect(within(dialog).getByText(UNCONFIRMED)).toBeTruthy();
    expect(within(dialog).queryByText(/did not answer/)).toBeNull();
  });

  it("while Try again is on its way > Try again and Cancel are off, and Escape does nothing", async () => {
    let settle: (value: AdminV2PointGrantResponse) => void = () => undefined;
    grant
      .mockRejectedValueOnce(refusal(502, "Bad gateway"))
      .mockImplementationOnce(
        (body) =>
          new Promise((resolve) => {
            settle = () => resolve(answer(body, true));
          }),
      );
    await fillForm();
    await tickAndGive();
    const dialog = screen.getByRole("dialog", {
      name: "The points may not have been given",
    });
    fireEvent.click(within(dialog).getByRole("button", { name: "Try again" }));
    await flush();
    expect(grant).toHaveBeenCalledTimes(2);
    expect(
      within(dialog).getByRole("button", { name: "Try again" }),
    ).toHaveProperty("disabled", true);
    expect(
      within(dialog).getByRole("button", { name: "Cancel" }),
    ).toHaveProperty("disabled", true);
    fireEvent.keyDown(document, { key: "Escape" });
    await flush();
    expect(screen.getByRole("dialog")).toBeTruthy();
    await act(async () => settle(answer(grant.mock.calls[1][0], true)));
    await flush();
    expect(grant).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(
      screen.getByText("These points were already given to somchai.k"),
    ).toBeTruthy();
  });

  it("a browser that cannot make a safe key > nothing is sent, the refusal says why, and Try again makes the key again", async () => {
    grant.mockImplementation(async (body) => answer(body));
    vi.spyOn(globalThis.crypto.subtle, "digest").mockRejectedValueOnce(
      new Error("not available"),
    );
    await fillForm();
    await tickAndGive();
    const dialog = screen.getByRole("dialog", {
      name: "The points were not given",
    });
    expect(within(dialog).getByText("Nothing was added.")).toBeTruthy();
    expect(within(dialog).getByRole("alert").textContent).toBe(NO_KEY);
    expect(grant).not.toHaveBeenCalled();

    fireEvent.click(within(dialog).getByRole("button", { name: "Try again" }));
    await flush();
    expect(grant).toHaveBeenCalledTimes(1);
    expect(grant.mock.calls[0][1]).toMatch(/^give-points:v1:[0-9a-f]{64}$/);
    expect(screen.getByText("200 points given to somchai.k")).toBeTruthy();
  });

  it("Escape > the dialog closes and focus comes back to the form", async () => {
    grant.mockRejectedValue(refusal(403, CLOSED));
    await fillForm();
    await tickAndGive();
    expect(screen.getByRole("dialog")).toBeTruthy();
    fireEvent.keyDown(document, { key: "Escape" });
    await flush();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(tick());
  });
});

describe("GivePointsPage > who may give", () => {
  it.each([
    ["a viewer", "viewer", "viewer", true],
    ["an Admin", "admin", "approver", true],
    ["an Editor", "editor", "support", true],
    [
      "a Super Admin scoped to some countries",
      "super_admin",
      "superadmin",
      false,
    ],
  ])(
    "given %s > no give control, and the page still loads",
    async (_who, role, apiRole, isHq) => {
      who.role = role;
      who.apiRole = apiRole;
      who.isHq = isHq;
      render(<GivePointsPage />);
      expect(
        screen.getByRole("heading", { level: 1, name: "Give points" }),
      ).toBeTruthy();
      expect(screen.getByText(NO_GIVER)).toBeTruthy();
      expect(screen.queryByRole("textbox")).toBeNull();
      expect(screen.queryByRole("checkbox")).toBeNull();
      expect(screen.queryByRole("button", { name: /^Give/ })).toBeNull();
      expect(
        screen.getByRole("heading", {
          level: 2,
          name: "Points given from this page",
        }),
      ).toBeTruthy();
      expect(lookup).not.toHaveBeenCalled();
    },
  );

  it("given a custom role holding withdraw:approve at head office > the form (L5)", async () => {
    who.role = "finance_ops";
    who.apiRole = "finance_ops";
    who.perms = ["withdraw:approve"];
    render(<GivePointsPage />);
    expect(memberBox()).toBeTruthy();
    expect(screen.queryByText(NO_GIVER)).toBeNull();
  });

  it("given a custom role holding withdraw:approve scoped to some countries > the rule", async () => {
    who.role = "finance_ops";
    who.apiRole = "finance_ops";
    who.perms = ["withdraw:approve"];
    who.isHq = false;
    render(<GivePointsPage />);
    expect(screen.getByText(NO_GIVER)).toBeTruthy();
    expect(screen.queryByRole("textbox")).toBeNull();
  });

  it("given the Accountant > the form", async () => {
    who.role = "accountant";
    who.apiRole = "accountant";
    render(<GivePointsPage />);
    expect(memberBox()).toBeTruthy();
    expect(screen.queryByText(NO_GIVER)).toBeNull();
  });

  it("a server refusal (money approval held to the Accountant) > its own words", async () => {
    grant.mockRejectedValue(refusal(403, FORBIDDEN));
    await fillForm();
    await tickAndGive();
    expect(screen.getByRole("alert").textContent).toBe(FORBIDDEN);
  });

  it("while the session and roles load > a loading block, no form yet", () => {
    who.ready = false;
    render(<GivePointsPage />);
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(screen.queryByText(NO_GIVER)).toBeNull();
    expect(screen.getByText("Loading who may give points")).toBeTruthy();
  });
});
