import { createElement } from "react";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/*
 * "Did a friend invite you?" (owner 2026-09-29): the typed invite code moved
 * off the sign-in screen to after sign-up (You're in) and the Referral page.
 * One card and one hook serve both; the API client and the lookup are
 * injected here, so these cases pin what the member sees for every answer.
 */

vi.mock("expo-localization", () => ({
  getLocales: () => [{ languageTag: "en-US", languageCode: "en" }],
}));

const trackReferralInviterNamed = vi.fn();
vi.mock("@mobile/analytics/events", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  trackReferralInviterNamed: (...args: unknown[]) =>
    trackReferralInviterNamed(...args),
}));

const h = vi.hoisted(() => ({
  guard: { isAuthed: true, ready: true },
  // The signed-in member; the device memory is kept per account.
  session: { _id: "user-a" } as Record<string, unknown> | null,
  // What GET /user/profile answered (the raw user doc), or null for none yet.
  profile: null as Record<string, unknown> | null,
}));

vi.mock("@mobile/auth/useAuthGuardSession", () => ({
  useAuthGuardSession: () => h.guard,
}));

vi.mock("@mobile/auth/useMobileSessionSnapshot", () => ({
  useMobileSessionSnapshot: () => h.session,
}));

vi.mock("@mobile/account/customerAccountResource", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("@mobile/account/customerAccountResource")
    >();
  return {
    ...actual,
    useCustomerAccountResource: ((options) => {
      const result = actual.useCustomerAccountResource(options);
      return options.resourceId === "profile" && h.profile
        ? { ...result, data: h.profile, status: "ready" }
        : result;
    }) as typeof actual.useCustomerAccountResource,
  };
});

// The Referral page mounts the card with production defaults; route both seams.
const clientSubmit = vi.fn();
vi.mock("@mobile/referral/nameInviterClient", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  nameMyInviter: (...args: unknown[]) => clientSubmit(...args),
}));
const clientLookUp = vi.fn();
vi.mock("@mobile/auth/inviterLookup", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  lookUpInviter: (...args: unknown[]) => clientLookUp(...args),
}));

import { ToastProvider } from "@mobile/components/Toast";
import type { NameInviterResult } from "@mobile/referral/nameInviterClient";
import { NameInviterCard } from "@mobile/referral/NameInviterCard";
import {
  readNameInviterMemory,
  resetNameInviterMemoryForTests,
  setNameInviterStoreForTests,
  type NameInviterStore,
} from "@mobile/referral/nameInviterMemory";
import { CustomerReferralScreen } from "@mobile/screens/CustomerReferralScreen";

const LABEL = "Your friend's invite code";

function memoryStore(): NameInviterStore & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return {
    data,
    getItem: (key) => data.get(key) ?? null,
    setItem: (key, value) => {
      data.set(key, value);
    },
  };
}

let store: ReturnType<typeof memoryStore>;

beforeEach(() => {
  store = memoryStore();
  setNameInviterStoreForTests(store);
  resetNameInviterMemoryForTests();
  h.guard = { isAuthed: true, ready: true };
  h.session = { _id: "user-a" };
  h.profile = null;
  trackReferralInviterNamed.mockReset();
  clientSubmit.mockReset();
  clientLookUp.mockReset();
  clientLookUp.mockResolvedValue({ username: "Nok", picture: null });
});

afterEach(() => {
  setNameInviterStoreForTests(null);
});

function renderCard(
  result: NameInviterResult = { kind: "named" },
  inviter: { username: string; picture: string | null } | null = {
    username: "Nok",
    picture: null,
  },
) {
  const submit = vi.fn(async () => result);
  const lookUp = vi.fn(async () => inviter);
  render(
    createElement(NameInviterCard, { lookUp, source: "post_signup", submit }),
  );
  return { lookUp, submit };
}

async function typeCode(code: string) {
  const input = await screen.findByRole("textbox", { name: LABEL });
  fireEvent.change(input, { target: { value: code } });
  return input as HTMLInputElement;
}

function confirmButton() {
  return screen.getByRole("button", { name: "Confirm" });
}

describe("NameInviterCard — post-signup", () => {
  it("asks the question with a labelled field, Confirm (disabled until a code) and Skip", async () => {
    renderCard();
    expect(
      await screen.findByRole("heading", { name: "Did a friend invite you?" }),
    ).toBeTruthy();
    expect(screen.getByRole("textbox", { name: LABEL })).toBeTruthy();
    expect(confirmButton().getAttribute("aria-disabled")).toBe("true");
    expect(screen.getByRole("button", { name: "Skip" })).toBeTruthy();
  });

  it("checks the code live and names the inviter", async () => {
    const { lookUp } = renderCard();
    const input = await typeCode("abc234");
    expect(input.value).toBe("ABC234");
    expect(await screen.findByText("Checking…")).toBeTruthy();
    expect(
      await screen.findByText("Invited by Nok", undefined, { timeout: 2000 }),
    ).toBeTruthy();
    expect(lookUp).toHaveBeenCalledTimes(1);
    expect(lookUp).toHaveBeenCalledWith(
      expect.objectContaining({ code: "ABC234" }),
    );
    expect(confirmButton().getAttribute("aria-disabled")).not.toBe("true");
  });

  it("an unknown code says so", async () => {
    renderCard({ kind: "named" }, null);
    await typeCode("ZZZ999");
    expect(
      await screen.findByText(
        "We don't know that code. Check it with your friend.",
        undefined,
        {
          timeout: 2000,
        },
      ),
    ).toBeTruthy();
  });

  it("a pasted invite link becomes its code", async () => {
    const { lookUp } = renderCard();
    const input = await typeCode("https://gogocash.co/?ref=k7m2qx&utm=line");
    expect(input.value).toBe("K7M2QX");
    await waitFor(() => expect(lookUp).toHaveBeenCalled(), { timeout: 2000 });
  });

  it("Confirm names the inviter, collapses to the thank-you line, and remembers it", async () => {
    const { submit } = renderCard();
    await typeCode("ABC234");
    await screen.findByText("Invited by Nok", undefined, { timeout: 2000 });
    fireEvent.click(confirmButton());

    expect(
      await screen.findByText("Nok will get a bonus when you shop."),
    ).toBeTruthy();
    expect(submit).toHaveBeenCalledWith(
      expect.objectContaining({ code: "ABC234", source: "post_signup" }),
    );
    expect(screen.queryByRole("textbox", { name: LABEL })).toBeNull();
    expect(trackReferralInviterNamed).toHaveBeenCalledWith({
      outcome: "named",
      source: "post_signup",
    });
    // No code or inviter name ever rides the event.
    expect(JSON.stringify(trackReferralInviterNamed.mock.calls)).not.toMatch(
      /ABC234|Nok/,
    );
    await waitFor(() => expect(store.data.size).toBe(1));
    expect(await readNameInviterMemory("user-a")).toEqual({
      resolved: true,
      skipped: false,
    });
  });

  it.each([
    ["not_found", "We don't know that code. Check it with your friend."],
    [
      "self_referral",
      "That's your own code. Enter the code a friend sent you.",
    ],
    [
      "referral_cycle",
      "That person joined through your invite, so they can't be your inviter.",
    ],
  ] as const)(
    "refusal %s keeps the field with its own sentence",
    async (reason, sentence) => {
      renderCard({ kind: "refused", reason });
      await typeCode("ABC234");
      await screen.findByText("Invited by Nok", undefined, { timeout: 2000 });
      fireEvent.click(confirmButton());

      const line = await screen.findByTestId("name-inviter-feedback");
      expect(line.textContent).toBe(sentence);
      expect(screen.getByRole("textbox", { name: LABEL })).toBeTruthy();
      expect(trackReferralInviterNamed).toHaveBeenCalledWith({
        outcome: reason,
        source: "post_signup",
      });
      expect(store.data.size).toBe(0);
    },
  );

  it.each([
    ["already_referred", "Your account already has an inviter."],
    ["window_closed", "The time to add an inviter has passed."],
  ] as const)(
    "refusal %s closes the question and is remembered",
    async (reason, sentence) => {
      renderCard({ kind: "refused", reason });
      await typeCode("ABC234");
      await screen.findByText("Invited by Nok", undefined, { timeout: 2000 });
      fireEvent.click(confirmButton());

      expect(
        (await screen.findByTestId("name-inviter-feedback")).textContent,
      ).toBe(sentence);
      expect(screen.queryByRole("textbox", { name: LABEL })).toBeNull();
      expect(await readNameInviterMemory("user-a")).toEqual({
        resolved: true,
        skipped: false,
      });
    },
  );

  it("an unknown refusal reason gets the generic sentence", async () => {
    renderCard({ kind: "refused", reason: null });
    await typeCode("ABC234");
    await screen.findByText("Invited by Nok", undefined, { timeout: 2000 });
    fireEvent.click(confirmButton());
    expect(
      (await screen.findByTestId("name-inviter-feedback")).textContent,
    ).toBe("We couldn't use that code. Check it with your friend.");
    expect(trackReferralInviterNamed).toHaveBeenCalledWith({
      outcome: "refused",
      source: "post_signup",
    });
  });

  it.each([
    [
      { kind: "rate_limited" } as const,
      "Too many tries. Please try again later.",
      "rate_limited",
    ],
    [
      { kind: "error" } as const,
      "Something went wrong. Please try again.",
      "error",
    ],
  ])(
    "%j leaves Confirm available to retry",
    async (result, sentence, outcome) => {
      const { submit } = renderCard(result);
      await typeCode("ABC234");
      await screen.findByText("Invited by Nok", undefined, { timeout: 2000 });
      fireEvent.click(confirmButton());
      expect(
        (await screen.findByTestId("name-inviter-feedback")).textContent,
      ).toBe(sentence);
      expect(trackReferralInviterNamed).toHaveBeenCalledWith({
        outcome,
        source: "post_signup",
      });

      submit.mockResolvedValueOnce({ kind: "named" });
      fireEvent.click(confirmButton());
      expect(
        await screen.findByText("Nok will get a bonus when you shop."),
      ).toBeTruthy();
      expect(submit).toHaveBeenCalledTimes(2);
    },
  );

  it("Skip hides the card and it stays hidden on the next visit", async () => {
    renderCard();
    fireEvent.click(await screen.findByRole("button", { name: "Skip" }));
    expect(screen.queryByTestId("name-inviter-card")).toBeNull();
    expect(trackReferralInviterNamed).toHaveBeenCalledWith({
      outcome: "skipped",
      source: "post_signup",
    });
    await waitFor(() => expect(store.data.size).toBe(1));

    // A cold start: this session's copy is gone, the device store is not.
    resetNameInviterMemoryForTests();
    renderCard();
    await act(async () => {
      await Promise.resolve();
    });
    expect(screen.queryByTestId("name-inviter-card")).toBeNull();
  });
});

function renderReferralPage() {
  return render(
    createElement(ToastProvider, {}, createElement(CustomerReferralScreen)),
  );
}

describe("NameInviterCard — Referral page row", () => {
  it("shows a collapsed Have an invite code? row for a signed-in member, and names with source referral_page", async () => {
    clientSubmit.mockResolvedValue({ kind: "named" });
    renderReferralPage();

    const toggle = await screen.findByRole("button", {
      name: "Have an invite code?",
    });
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByRole("textbox", { name: LABEL })).toBeNull();
    fireEvent.click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    // No Skip on the page: collapsing the row is the way out.
    expect(screen.queryByRole("button", { name: "Skip" })).toBeNull();

    await typeCode("ABC234");
    await screen.findByText("Invited by Nok", undefined, { timeout: 2000 });
    fireEvent.click(confirmButton());
    expect(
      await screen.findByText("Nok will get a bonus when you shop."),
    ).toBeTruthy();
    expect(clientSubmit).toHaveBeenCalledWith(
      expect.objectContaining({ code: "ABC234", source: "referral_page" }),
    );
    expect(trackReferralInviterNamed).toHaveBeenCalledWith({
      outcome: "named",
      source: "referral_page",
    });
  });

  it("is absent for a signed-out visitor", async () => {
    h.guard = { isAuthed: false, ready: true };
    renderReferralPage();
    await act(async () => {
      await Promise.resolve();
    });
    expect(
      screen.queryByRole("button", { name: "Have an invite code?" }),
    ).toBeNull();
  });

  it("is absent once the question was answered on this device", async () => {
    await store.setItem(
      "gogocash.nameInviter.v2:user-a",
      JSON.stringify({ resolved: true }),
    );
    renderReferralPage();
    await act(async () => {
      await Promise.resolve();
    });
    expect(screen.queryByTestId("name-inviter-row")).toBeNull();
  });

  it("stays after a post-signup Skip (the page is the later path)", async () => {
    await store.setItem(
      "gogocash.nameInviter.v2:user-a",
      JSON.stringify({ skipped: true }),
    );
    renderReferralPage();
    expect(
      await screen.findByRole("button", { name: "Have an invite code?" }),
    ).toBeTruthy();
  });

  it("hides after already_referred", async () => {
    clientSubmit.mockResolvedValue({
      kind: "refused",
      reason: "already_referred",
    });
    renderReferralPage();
    fireEvent.click(
      await screen.findByRole("button", { name: "Have an invite code?" }),
    );
    await typeCode("ABC234");
    await screen.findByText("Invited by Nok", undefined, { timeout: 2000 });
    fireEvent.click(confirmButton());
    expect(
      await screen.findByText("Your account already has an inviter."),
    ).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: "Have an invite code?" }),
    ).toBeNull();
    expect(await readNameInviterMemory("user-a")).toEqual({
      resolved: true,
      skipped: false,
    });
  });
});

/*
 * One phone, two members (P2): what member A answered must never decide what
 * member B is asked. The memory is kept per signed-in account; the old
 * device-wide value is applied to nobody.
 */
describe("NameInviterCard — per-account memory", () => {
  it("member A's Skip does not hide the post-signup card from member B", async () => {
    renderCard();
    fireEvent.click(await screen.findByRole("button", { name: "Skip" }));
    await waitFor(() => expect(store.data.size).toBe(1));
    cleanup();

    // Cold start, member B signs in on the same device.
    resetNameInviterMemoryForTests();
    h.session = { _id: "user-b" };
    renderCard();
    expect(await screen.findByTestId("name-inviter-card")).toBeTruthy();
  });

  it("member A's Skip survives the same session when member B signs in (in-memory copy is per account too)", async () => {
    renderCard();
    fireEvent.click(await screen.findByRole("button", { name: "Skip" }));
    cleanup();

    h.session = { _id: "user-b" };
    renderCard();
    expect(await screen.findByTestId("name-inviter-card")).toBeTruthy();
  });

  it("member A's answer does not hide the Referral page row from member B", async () => {
    await store.setItem(
      "gogocash.nameInviter.v2:user-a",
      JSON.stringify({ resolved: true }),
    );
    h.session = { _id: "user-b" };
    renderReferralPage();
    expect(
      await screen.findByRole("button", { name: "Have an invite code?" }),
    ).toBeTruthy();
  });

  it("already_referred for member A is remembered for member A only", async () => {
    renderCard({ kind: "refused", reason: "already_referred" });
    await typeCode("ABC234");
    await screen.findByText("Invited by Nok", undefined, { timeout: 2000 });
    fireEvent.click(confirmButton());
    await screen.findByTestId("name-inviter-feedback");
    await waitFor(() =>
      expect([...store.data.keys()]).toEqual([
        "gogocash.nameInviter.v2:user-a",
      ]),
    );
    expect(await readNameInviterMemory("user-b")).toEqual({
      resolved: false,
      skipped: false,
    });
  });

  it("the old device-wide value is applied to nobody", async () => {
    await store.setItem(
      "gogocash.nameInviter.v1",
      JSON.stringify({ resolved: true, skipped: true }),
    );
    renderCard();
    expect(await screen.findByTestId("name-inviter-card")).toBeTruthy();
    cleanup();
    renderReferralPage();
    expect(
      await screen.findByRole("button", { name: "Have an invite code?" }),
    ).toBeTruthy();
  });

  it("with no account id nothing is written to the device; this session still remembers", async () => {
    h.session = { username: "Nok" };
    renderCard();
    fireEvent.click(await screen.findByRole("button", { name: "Skip" }));
    expect(screen.queryByTestId("name-inviter-card")).toBeNull();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(store.data.size).toBe(0);
    expect(await readNameInviterMemory(null)).toEqual({
      resolved: false,
      skipped: true,
    });
  });
});

/*
 * P3: the Referral page row is hidden when the profile already says the
 * question cannot be answered: the account has an inviter, or its 30 days
 * (the API's REFERRAL_NAME_INVITER_WINDOW_DAYS) are over.
 */
describe("NameInviterCard — Referral page row and the profile", () => {
  const DAY_MS = 86_400_000;

  it("is absent when the profile already has an inviter", async () => {
    h.profile = {
      _id: "user-a",
      createdAt: new Date().toISOString(),
      provider: "phone",
      referred_by: "64b000000000000000000001",
    };
    renderReferralPage();
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    expect(screen.queryByTestId("name-inviter-row")).toBeNull();
  });

  it("is absent once 30 days have passed since the account was created", async () => {
    h.profile = {
      _id: "user-a",
      createdAt: new Date(Date.now() - 31 * DAY_MS).toISOString(),
      provider: "phone",
    };
    renderReferralPage();
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    expect(screen.queryByTestId("name-inviter-row")).toBeNull();
  });

  it("shows inside the window with no inviter yet", async () => {
    h.profile = {
      _id: "user-a",
      createdAt: new Date(Date.now() - 29 * DAY_MS).toISOString(),
      provider: "phone",
      referred_by: "",
    };
    renderReferralPage();
    expect(
      await screen.findByRole("button", { name: "Have an invite code?" }),
    ).toBeTruthy();
  });
});
