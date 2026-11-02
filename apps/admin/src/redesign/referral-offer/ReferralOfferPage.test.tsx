// @vitest-environment happy-dom
/**
 * Referral offer (redesign tab 45, #4234): one render check per drawn board
 * (1A to 1E), the Super Admin gate, and the server's refusal words. The API
 * client is mocked; the kit components are real.
 */
import React from "react";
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
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({
  get: vi.fn(),
  saveReferralProgramme: vi.fn(),
}));

vi.mock("@/lib/api", () => ({ default: api, apiClient: api }));

const perms = vi.hoisted(() => ({
  apiRole: "superadmin" as string | undefined,
  ready: true,
}));

vi.mock("@/hooks/usePermissions", () => ({
  usePermissions: () => ({
    apiRole: perms.apiRole,
    ready: perms.ready,
    can: () => true,
    canAny: () => true,
    canMutateGlobal: true,
    role: perms.apiRole === "superadmin" ? "super_admin" : "viewer",
    rolesLoaded: true,
    isHq: true,
    countrySet: "all",
    scope: { kind: "hq" },
  }),
}));

vi.mock("next/link", () => ({
  default: ({ children, href, ...props }: React.ComponentProps<"a">) => (
    <a href={String(href)} {...props}>
      {children}
    </a>
  ),
}));

import { makeQueryClient } from "@/lib/query/queryClient";
import { REFERRAL_SHIPPED_COPY } from "@/lib/referralProgrammeCopy";

import ReferralOfferPage from "./ReferralOfferPage";

function serverRead(
  copy: Record<string, string> = {},
  errors: unknown[] = [],
  reward: Record<string, unknown> = {},
) {
  const settings = {
    inviter_reward_percent: 15,
    inviter_max_cap: 0,
    inviter_max_conversions: 10,
    friend_purchase_window_days: 90,
    referral_bonus_enabled: true,
    ...reward,
  };
  return {
    referral_bonus_percent: settings.inviter_reward_percent,
    copy,
    reward: settings,
    errors,
  };
}

function renderPage(
  client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  }),
) {
  return render(
    <QueryClientProvider client={client}>
      <ReferralOfferPage />
    </QueryClientProvider>,
  );
}

function line(name: string) {
  return within(screen.getByRole("group", { name }));
}

/** One box of a line: "The key sentence", "English". */
function box(name: string, language: "English" | "Thai") {
  return line(name).getByRole("textbox", { name: language });
}

/** The words in an element, in the order a reader meets them. */
function inReadingOrder(elements: HTMLElement[]) {
  return elements.every(
    (element, index) =>
      index === 0 ||
      Boolean(
        elements[index - 1].compareDocumentPosition(element) &
        Node.DOCUMENT_POSITION_FOLLOWING,
      ),
  );
}

async function loaded() {
  return screen.findByRole("group", { name: "The full explanation" });
}

/** The Save wording under the four lines (the unsaved bar has its own). */
function pageSave() {
  return within(screen.getByRole("region", { name: "Card wording" })).getByRole(
    "button",
    { name: "Save wording" },
  );
}

beforeEach(() => {
  perms.apiRole = "superadmin";
  perms.ready = true;
  api.get.mockReset().mockResolvedValue(serverRead());
  api.saveReferralProgramme
    .mockReset()
    .mockImplementation(async (body: Record<string, string>) =>
      serverRead(
        Object.fromEntries(Object.entries(body).filter(([, text]) => text)),
      ),
    );
});

afterEach(() => {
  cleanup();
});

describe("ReferralOfferPage boards", () => {
  it("1A Referral offer > four lines in English and Thai, locked words, Save wording grey, the card and Set on other pages", async () => {
    renderPage();

    expect(
      screen.getByRole("heading", { name: "Referral offer", level: 1 }),
    ).toBeTruthy();
    expect(
      screen.getByText(
        "The words members read on the referral card in the app, in English and Thai. The numbers come from the Referral program and fill in on their own.",
      ),
    ).toBeTruthy();
    await loaded();
    expect(api.get).toHaveBeenCalledWith("/point/admin-referral-programme");

    // The board's words for the four lines, and what each is for.
    expect(
      screen.getByRole("heading", { name: "Card wording", level: 2 }),
    ).toBeTruthy();
    expect(
      screen.getByText(
        "Leave both boxes of a line empty to use the app's own sentence.",
      ),
    ).toBeTruthy();
    for (const [name, hint] of [
      ["When it applies", "The small tag at the foot of the card."],
      ["The key sentence", "Next to the big percentage."],
      ["The full explanation", "{percent} is filled in for you."],
      ["The condition", "{limit} is filled in for you."],
    ]) {
      expect(screen.getByRole("group", { name })).toHaveAccessibleDescription(
        hint,
      );
    }
    // The board's sizes: one-line boxes, and three rows for the explanation.
    for (const name of [
      "When it applies",
      "The key sentence",
      "The condition",
    ]) {
      expect(box(name, "English").tagName).toBe("INPUT");
      expect(box(name, "Thai").tagName).toBe("INPUT");
    }
    expect(box("The full explanation", "English").tagName).toBe("TEXTAREA");
    expect(box("The full explanation", "English")).toHaveAttribute("rows", "3");
    expect(box("The full explanation", "Thai")).toHaveAttribute("rows", "3");

    for (const name of [
      "When it applies",
      "The key sentence",
      "The full explanation",
      "The condition",
    ]) {
      expect(line(name).getByRole("textbox", { name: "English" })).toBeTruthy();
      expect(line(name).getByRole("textbox", { name: "Thai" })).toBeTruthy();
    }
    // Every box opens on the words members read today.
    expect(
      line("When it applies").getByRole("textbox", { name: "English" }),
    ).toHaveValue("Always earning");
    expect(
      line("When it applies").getByRole("textbox", { name: "Thai" }),
    ).toHaveValue("ได้ตลอด");
    expect(line("The full explanation").getAllByText("{percent}")).toHaveLength(
      2,
    );
    expect(line("The condition").getAllByText("{limit}")).toHaveLength(2);

    expect(pageSave()).toBeDisabled();
    expect(screen.getByText("Save turns on when a line changes.")).toBeTruthy();
    expect(
      screen.queryByRole("region", { name: "Unsaved changes" }),
    ).toBeNull();

    expect(
      screen.getByRole("heading", { name: "How members see it (English)" }),
    ).toBeTruthy();
    const preview = screen.getByRole("figure", {
      name: "Referral card preview, English",
    });
    // The app's order: the number and the key sentence, the explanation, the
    // condition, then the tag at the card's foot. No phone frame or caption.
    expect(
      inReadingOrder([
        within(preview).getByText("15%"),
        within(preview).getByText(REFERRAL_SHIPPED_COPY.cash_lead_en),
        within(preview).getByText(
          /^When a friend you invited earns cashback, you get 15%/,
        ),
        within(preview).getByText(
          "Counts on their first 10 approved purchases.",
        ),
        within(preview).getByText("Always earning"),
      ]),
    ).toBe(true);
    expect(within(preview).queryByText("Invite friends")).toBeNull();

    const other = screen.getByRole("region", { name: "Set on other pages" });
    expect(
      within(other).getByText("15% and the bonus switch: Referral program"),
    ).toBeTruthy();
    expect(
      within(other).getByText(
        "First 10 approved purchases: set in the payout engine",
      ),
    ).toBeTruthy();
    expect(
      within(other).getByRole("link", { name: "Open Referral program" }),
    ).toHaveAttribute("href", "/referral");
    // The switch is on and 15% is payable: members see the card, no notice.
    expect(screen.queryByText(/see this card/)).toBeNull();
  });

  it("1A the preview switches between English and Thai", async () => {
    const user = userEvent.setup();
    renderPage();
    await loaded();

    await user.click(screen.getByRole("radio", { name: "ไทย" }));

    expect(
      screen.getByRole("heading", { name: "How members see it (Thai)" }),
    ).toBeTruthy();
    const preview = screen.getByRole("figure", {
      name: "Referral card preview, Thai",
    });
    const fine = within(preview).getByText(
      "นับเฉพาะ 10 คำสั่งซื้อแรกที่อนุมัติแล้วของเพื่อน",
    );
    // Marked Thai, so a screen reader reads the card in Thai.
    expect(fine.closest("[lang]")).toHaveAttribute("lang", "th");
  });

  it("1B A line changed > the unsaved bar with Save wording, and the card follows", async () => {
    renderPage();
    await loaded();

    fireEvent.change(
      line("The key sentence").getByRole("textbox", { name: "English" }),
      { target: { value: "of what your friend earns back" } },
    );

    const bar = screen.getByRole("region", { name: "Unsaved changes" });
    expect(within(bar).getByText("1 unsaved change")).toBeTruthy();
    expect(within(bar).getByRole("button", { name: "Discard" })).toBeEnabled();
    expect(
      within(bar).getByRole("button", { name: "Save wording" }),
    ).toBeEnabled();
    expect(pageSave()).toBeEnabled();
    expect(screen.queryByText("Save turns on when a line changes.")).toBeNull();

    const preview = screen.getByRole("figure", {
      name: "Referral card preview, English",
    });
    expect(
      within(preview).getByText("of what your friend earns back"),
    ).toBeTruthy();

    fireEvent.click(within(bar).getByRole("button", { name: "Discard" }));
    expect(
      screen.queryByRole("region", { name: "Unsaved changes" }),
    ).toBeNull();
    expect(
      line("The key sentence").getByRole("textbox", { name: "English" }),
    ).toHaveValue("of your friend's cashback, every time they shop");
  });

  it("1B two changed lines read 2 unsaved changes", async () => {
    renderPage();
    await loaded();
    fireEvent.change(box("The key sentence", "English"), {
      target: { value: "of what your friend earns back" },
    });
    fireEvent.change(box("When it applies", "Thai"), {
      target: { value: "ทุกครั้ง" },
    });
    const bar = screen.getByRole("region", { name: "Unsaved changes" });
    expect(within(bar).getByText("2 unsaved changes")).toBeTruthy();
  });

  it("1C A line with a problem > a paste that lost {percent} turns the box red and Save stays off", async () => {
    renderPage();
    await loaded();

    const english = line("The full explanation").getByRole("textbox", {
      name: "English",
    });
    fireEvent.paste(english);
    fireEvent.change(english, {
      target: { value: "You get a share of what your friend earned." },
    });

    expect(english).toHaveAttribute("aria-invalid", "true");
    expect(english).toHaveAccessibleDescription(
      "{percent} (missing) This line needs {percent}. The English line lost {percent}. Put it back where the number belongs; it is filled in from what the engine pays (15% today).",
    );
    expect(
      screen.getByText("Save stays off until every line has its number."),
    ).toBeTruthy();
    expect(pageSave()).toBeDisabled();
    expect(
      screen.queryByRole("region", { name: "Unsaved changes" }),
    ).toBeNull();
    fireEvent.click(pageSave());
    expect(api.saveReferralProgramme).not.toHaveBeenCalled();

    // Discard puts the saved words back and the problem goes with them.
    fireEvent.click(screen.getByRole("button", { name: "Discard changes" }));
    expect(english).not.toHaveAttribute("aria-invalid");
    expect(pageSave()).toBeDisabled();
    expect(
      screen.getByText(
        "Leave both boxes of a line empty to use the app's own sentence.",
      ),
    ).toBeTruthy();
  });

  it("1C a Thai-only paste that lost {percent} keeps Save off and the unsaved bar away", async () => {
    renderPage();
    await loaded();

    const thai = box("The full explanation", "Thai");
    fireEvent.paste(thai);
    fireEvent.change(thai, {
      target: { value: "คุณได้ส่วนแบ่งของเงินคืนเพื่อน" },
    });

    expect(thai).toHaveAttribute("aria-invalid", "true");
    expect(thai).toHaveAccessibleDescription(
      /The Thai line lost \{percent\}\. .*\(15% today\)\.$/,
    );
    expect(box("The full explanation", "English")).not.toHaveAttribute(
      "aria-invalid",
    );
    expect(pageSave()).toBeDisabled();
    expect(
      screen.queryByRole("region", { name: "Unsaved changes" }),
    ).toBeNull();
    fireEvent.click(pageSave());
    expect(api.saveReferralProgramme).not.toHaveBeenCalled();
  });

  it("1C a rule the boxes cannot see shows on its line, and Save stays off", async () => {
    renderPage();
    await loaded();

    fireEvent.change(
      line("The key sentence").getByRole("textbox", { name: "English" }),
      { target: { value: "of what your friend spends" } },
    );

    const english = box("The key sentence", "English");
    expect(english).toHaveAttribute("aria-invalid", "true");
    expect(english).toHaveAccessibleDescription(/spends or pays/);
    expect(
      screen.getByText("Save stays off until every line is fixed."),
    ).toBeTruthy();
    expect(pageSave()).toBeDisabled();
  });

  it("1C a stored line the app refuses to serve shows the server's reason on that line", async () => {
    api.get.mockResolvedValue(
      serverRead({ cash_tag_en: "Always", cash_tag_th: "เสมอ" }, [
        {
          field: "cash_tag_th",
          reason: "This sentence is longer than the card can show.",
        },
      ]),
    );
    renderPage();
    await loaded();

    const thai = box("When it applies", "Thai");
    expect(thai).toHaveAttribute("aria-invalid", "true");
    expect(thai).toHaveAccessibleDescription(
      "This sentence is longer than the card can show.",
    );

    // Once the box changes, the server's reason no longer describes it.
    fireEvent.change(thai, { target: { value: "ได้ทุกครั้ง" } });
    expect(screen.queryByText(/longer than the card/)).toBeNull();
    expect(thai).not.toHaveAttribute("aria-invalid");
  });

  it("1D Saved > the changed line goes in one save, the toast confirms, Save wording turns grey again", async () => {
    renderPage();
    await loaded();

    fireEvent.change(
      line("The key sentence").getByRole("textbox", { name: "English" }),
      { target: { value: "of what your friend earns back" } },
    );
    const bar = screen.getByRole("region", { name: "Unsaved changes" });
    fireEvent.click(within(bar).getByRole("button", { name: "Save wording" }));

    await waitFor(() =>
      expect(api.saveReferralProgramme).toHaveBeenCalledTimes(1),
    );
    // Only the changed line, both languages: the lines nobody touched keep
    // whatever the server holds, even words another admin saved since.
    expect(api.saveReferralProgramme.mock.calls[0][0]).toEqual({
      cash_lead_en: "of what your friend earns back",
      cash_lead_th: "ของเงินคืนที่เพื่อนได้รับ ทุกครั้งที่เพื่อนช้อป",
    });

    expect(await screen.findByText("Wording saved")).toBeTruthy();
    expect(
      screen.getByText(
        "Members read it on the referral screen from their next app open.",
      ),
    ).toBeTruthy();
    await waitFor(() =>
      expect(
        screen.queryByRole("region", { name: "Unsaved changes" }),
      ).toBeNull(),
    );
    expect(pageSave()).toBeDisabled();
    expect(
      line("The key sentence").getByRole("textbox", { name: "English" }),
    ).toHaveValue("of what your friend earns back");
  });

  it("1D a refused save shows the server's words and its reason on the line", async () => {
    // The shape the server sends for a wording rule
    // (`ReferralProgrammeService.save`): a message and one reason per line.
    api.saveReferralProgramme.mockRejectedValue({
      message: "The referral card wording was not saved.",
      status: 400,
      errors: [
        {
          field: "cash_lead_en",
          reason:
            "This describes the bonus as a share of what the shop pays us.",
        },
      ],
    });
    renderPage();
    await loaded();

    fireEvent.change(
      line("The key sentence").getByRole("textbox", { name: "English" }),
      { target: { value: "of what your friend earns back" } },
    );
    fireEvent.click(pageSave());

    expect(
      await screen.findByText("The referral card wording was not saved."),
    ).toBeTruthy();
    // Said at once, and tied to the box it is about.
    expect(
      screen
        .getAllByRole("alert")
        .some(
          (alert) =>
            alert.textContent === "The referral card wording was not saved.",
        ),
    ).toBe(true);
    const english = box("The key sentence", "English");
    expect(english).toHaveAttribute("aria-invalid", "true");
    expect(english).toHaveAccessibleDescription(
      "This describes the bonus as a share of what the shop pays us.",
    );
    expect(screen.queryByText("Wording saved")).toBeNull();
  });

  it("1E Could not load > the board's words when the server gives no reason, and Try again", async () => {
    api.get.mockRejectedValue({ status: 503 });
    renderPage();

    expect(
      await screen.findByText("Could not load the referral wording"),
    ).toBeTruthy();
    expect(
      screen.getByText("The server did not answer. Try again in a moment."),
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
  });

  it.each([400, 404, 503])(
    "1E a read the server answers %i keeps its reason and Try again: only a 403 is a refusal",
    async (status) => {
      api.get.mockRejectedValue({
        message: "The referral programme could not be read.",
        status,
      });
      renderPage();

      expect(
        await screen.findByText("Could not load the referral wording"),
      ).toBeTruthy();
      expect(
        screen.getByText("The referral programme could not be read."),
      ).toBeTruthy();
      expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
    },
  );

  it("1E Could not load > the server's reason and Try again", async () => {
    api.get.mockRejectedValue({
      message: "The referral programme could not be read.",
      status: 503,
    });
    renderPage();

    expect(
      await screen.findByText("Could not load the referral wording"),
    ).toBeTruthy();
    expect(
      screen.getByText("The referral programme could not be read."),
    ).toBeTruthy();
    expect(screen.queryByRole("textbox")).toBeNull();

    api.get.mockResolvedValue(serverRead());
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await loaded()).toBeTruthy();
  });
});

describe("ReferralOfferPage reads", () => {
  it("reads again on every visit, never drawing the read from an earlier one", async () => {
    // The admin's own client: a two-minute staleTime and no refetch on mount.
    const client = makeQueryClient();
    const first = renderPage(client);
    await loaded();
    first.unmount();

    // Meanwhile the rate went to 10% and the bonus off on Referral program,
    // and another admin saved new words for the first line.
    api.get.mockResolvedValue(
      serverRead({ cash_tag_en: "Every time", cash_tag_th: "ทุกครั้ง" }, [], {
        inviter_reward_percent: 10,
        referral_bonus_enabled: false,
      }),
    );
    renderPage(client);
    expect(screen.queryAllByRole("textbox")).toHaveLength(0);
    expect(screen.getByText("Loading the referral offer")).toBeTruthy();

    await loaded();
    expect(api.get).toHaveBeenCalledTimes(2);
    const other = screen.getByRole("region", { name: "Set on other pages" });
    expect(
      within(other).getByText("10% and the bonus switch: Referral program"),
    ).toBeTruthy();
    expect(
      screen.getByText(
        /^Members do not see this card while the Referral bonus is off/,
      ),
    ).toBeTruthy();
    expect(
      line("When it applies").getByRole("textbox", { name: "English" }),
    ).toHaveValue("Every time");
  });
});

describe("ReferralOfferPage the card members see", () => {
  it.each([
    [
      "the Referral bonus is off",
      { referral_bonus_enabled: false },
      "Members do not see this card while the Referral bonus is off. It shows here as they will read it once the bonus is on.",
    ],
    [
      "the read does not carry the switch",
      { referral_bonus_enabled: undefined },
      "The read does not say whether the Referral bonus is on. Members see this card only while it is on.",
    ],
    [
      "the inviter's share is 0%",
      { inviter_reward_percent: 0 },
      "Members do not see this card while the inviter's share is 0%. It shows only above 0% and up to 100%.",
    ],
  ])(
    "says members do not see the card while %s, and keeps the card below as a draft",
    async (_, reward, notice) => {
      api.get.mockResolvedValue(serverRead({}, [], reward));
      renderPage();
      await loaded();
      expect(screen.getByText(notice)).toBeTruthy();
      expect(
        screen.getByRole("figure", { name: "Referral card preview, English" }),
      ).toBeTruthy();
    },
  );

  it("a stored half pair opens its missing half empty and says so there, and the card shows the words members read", async () => {
    api.get.mockResolvedValue(
      serverRead({ cash_tag_en: "Every time" }, [
        {
          field: "cash_tag_th",
          reason:
            "Thai is missing. Editing the English sentence leaves its old Thai unreachable, so this has to be written too.",
        },
      ]),
    );
    renderPage();
    await loaded();

    const thai = line("When it applies").getByRole("textbox", {
      name: "Thai",
    });
    expect(thai).toHaveValue("");
    expect(thai).toHaveAttribute("aria-invalid", "true");
    expect(thai).toHaveAccessibleDescription(/^Write the Thai too/);
    const preview = () =>
      screen.getByRole("figure", { name: "Referral card preview, English" });
    expect(within(preview()).getByText("Always earning")).toBeTruthy();
    expect(within(preview()).queryByText("Every time")).toBeNull();
    expect(
      screen.getByText(
        "Members read the app's own words for When it applies, so the card shows those. The stored words are not served until that line is fixed.",
      ),
    ).toBeTruthy();
    // Nothing changed yet: Save wording stays grey, and says why, with no
    // Discard while there is nothing to discard.
    expect(pageSave()).toBeDisabled();
    expect(
      screen.getByText("Save stays off until every line is fixed."),
    ).toBeTruthy();
    expect(screen.queryByText("Save turns on when a line changes.")).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Discard changes" }),
    ).toBeNull();

    fireEvent.change(thai, { target: { value: "ทุกครั้ง" } });
    expect(within(preview()).getByText("Every time")).toBeTruthy();
    fireEvent.click(pageSave());
    await waitFor(() =>
      expect(api.saveReferralProgramme).toHaveBeenCalledTimes(1),
    );
    expect(api.saveReferralProgramme.mock.calls[0][0]).toEqual({
      cash_tag_en: "Every time",
      cash_tag_th: "ทุกครั้ง",
    });
  });

  it("a stored line the server refuses shows the app's words on the card, as members read them", async () => {
    api.get.mockResolvedValue(
      serverRead(
        { cash_lead_en: "of what they spend", cash_lead_th: "ของยอดใช้จ่าย" },
        [
          { field: "cash_lead_en", reason: "Spend wording." },
          { field: "cash_lead_th", reason: "Spend wording." },
        ],
      ),
    );
    renderPage();
    await loaded();
    const preview = screen.getByRole("figure", {
      name: "Referral card preview, English",
    });
    expect(
      within(preview).getByText(REFERRAL_SHIPPED_COPY.cash_lead_en),
    ).toBeTruthy();
    expect(within(preview).queryByText("of what they spend")).toBeNull();
  });
});

describe("ReferralOfferPage saving", () => {
  function bar() {
    return within(screen.getByRole("region", { name: "Unsaved changes" }));
  }

  function changeKeySentence(value = "of what your friend earns back") {
    fireEvent.change(
      line("The key sentence").getByRole("textbox", { name: "English" }),
      { target: { value } },
    );
  }

  it("English left as the app's and Thai rewritten: the save sends both, the Thai as typed", async () => {
    renderPage();
    await loaded();
    fireEvent.change(
      line("The key sentence").getByRole("textbox", { name: "Thai" }),
      { target: { value: "ของเงินคืนเพื่อน ทุกครั้งที่ซื้อ" } },
    );
    fireEvent.click(pageSave());

    await waitFor(() =>
      expect(api.saveReferralProgramme).toHaveBeenCalledTimes(1),
    );
    const body = api.saveReferralProgramme.mock.calls[0][0] as Record<
      string,
      string
    >;
    expect(body).toEqual({
      cash_lead_en: REFERRAL_SHIPPED_COPY.cash_lead_en,
      cash_lead_th: "ของเงินคืนเพื่อน ทุกครั้งที่ซื้อ",
    });
    expect(await screen.findByText("Wording saved")).toBeTruthy();
    expect(
      line("The key sentence").getByRole("textbox", { name: "Thai" }),
    ).toHaveValue("ของเงินคืนเพื่อน ทุกครั้งที่ซื้อ");
  });

  it("while the save runs, both Saves, Discard and every box are off, and a second click sends nothing", async () => {
    let answer: (value: unknown) => void = () => undefined;
    api.saveReferralProgramme.mockImplementation(
      () =>
        new Promise((resolve) => {
          answer = resolve;
        }),
    );
    renderPage();
    await loaded();
    changeKeySentence();

    // Two clicks before the page redraws: one save.
    const save = pageSave();
    fireEvent.click(save);
    fireEvent.click(save);

    await waitFor(() =>
      expect(screen.getAllByRole("button", { name: "Saving…" })).toHaveLength(
        2,
      ),
    );
    for (const button of screen.getAllByRole("button", { name: "Saving…" })) {
      expect(button).toBeDisabled();
    }
    expect(bar().getByRole("button", { name: "Discard" })).toBeDisabled();
    const boxes = screen.getAllByRole("textbox");
    expect(boxes).toHaveLength(8);
    for (const box of boxes) expect(box).toBeDisabled();
    expect(api.saveReferralProgramme).toHaveBeenCalledTimes(1);

    await act(async () => {
      answer(
        serverRead({
          cash_lead_en: "of what your friend earns back",
          cash_lead_th: REFERRAL_SHIPPED_COPY.cash_lead_th,
        }),
      );
    });
    expect(await screen.findByText("Wording saved")).toBeTruthy();
    expect(api.saveReferralProgramme).toHaveBeenCalledTimes(1);
  });

  it("a refused save's reason for something other than a box shows above the lines", async () => {
    api.saveReferralProgramme.mockRejectedValue({
      message: "Referral copy cannot be saved without an identified operator.",
      status: 400,
      errors: [
        {
          field: "updated_by",
          reason:
            "These words are quoted to members as the terms of a payout, so a change has to carry a name.",
        },
      ],
    });
    renderPage();
    await loaded();
    changeKeySentence();
    fireEvent.click(pageSave());

    const wording = within(
      screen.getByRole("region", { name: "Card wording" }),
    );
    expect(
      await wording.findByText(
        "These words are quoted to members as the terms of a payout, so a change has to carry a name.",
      ),
    ).toBeTruthy();
  });

  it.each([
    [
      "a typed number",
      "When it applies",
      "English",
      "Earn 5 times",
      /^Numbers cannot be typed here/,
    ],
    [
      "a spend sentence in Thai",
      "The key sentence",
      "Thai",
      "ของยอดใช้จ่ายของเพื่อน",
      /spends or pays/,
    ],
    [
      "an overlong box",
      "The condition",
      "English",
      `{limit} ${"a".repeat(302)}`,
      // After the locked-word chip: "{limit} (locked)".
      /Too long for the card: 310 characters, and this line takes at most 300\./,
    ],
  ] as const)(
    "%s turns its box red and the box points at the reason",
    async (_, name, language, value, reason) => {
      renderPage();
      await loaded();
      const target = box(name, language);
      fireEvent.change(target, { target: { value } });
      expect(target).toHaveAttribute("aria-invalid", "true");
      expect(target).toHaveAccessibleDescription(reason);
      expect(pageSave()).toBeDisabled();
    },
  );

  it("a new sentence with its other half emptied turns the empty box red and the box points at the reason", async () => {
    renderPage();
    await loaded();
    fireEvent.change(box("When it applies", "English"), {
      target: { value: "Every time" },
    });
    const thai = box("When it applies", "Thai");
    fireEvent.change(thai, { target: { value: "" } });
    expect(thai).toHaveAttribute("aria-invalid", "true");
    expect(thai).toHaveAccessibleDescription(/^Write the Thai too/);
    expect(pageSave()).toBeDisabled();
  });

  it("Discard takes a refused save's words away with the changes", async () => {
    api.saveReferralProgramme.mockRejectedValue({
      message: "The referral card wording was not saved.",
      status: 400,
      errors: [],
    });
    renderPage();
    await loaded();
    changeKeySentence();
    fireEvent.click(pageSave());
    expect(
      await screen.findByText("The referral card wording was not saved."),
    ).toBeTruthy();

    fireEvent.click(bar().getByRole("button", { name: "Discard" }));
    expect(
      screen.queryByText("The referral card wording was not saved."),
    ).toBeNull();
  });

  it("a save after a refused one takes the refusal away", async () => {
    api.saveReferralProgramme.mockRejectedValueOnce({
      message: "The referral card wording was not saved.",
      status: 400,
      errors: [{ field: "cash_lead_en", reason: "The server's own rule." }],
    });
    renderPage();
    await loaded();
    changeKeySentence();
    fireEvent.click(pageSave());
    expect(await screen.findByText("The server's own rule.")).toBeTruthy();
    expect(box("The key sentence", "English")).toHaveAccessibleDescription(
      "The server's own rule.",
    );

    // The same words again, and this time the server takes them.
    fireEvent.click(pageSave());
    expect(await screen.findByText("Wording saved")).toBeTruthy();
    expect(
      screen.queryByText("The referral card wording was not saved."),
    ).toBeNull();
    expect(screen.queryByText(/The server's own rule/)).toBeNull();
  });

  it("a line's problem is announced: it sits in a polite live region under its box", async () => {
    renderPage();
    await loaded();
    changeKeySentence("of what your friend spends");
    const message = line("The key sentence").getByText(/spends or pays/);
    expect(message.closest('[role="status"]')).not.toBeNull();
  });

  it("a line longer than the server takes says so on that line, and Save stays off", async () => {
    renderPage();
    await loaded();
    fireEvent.change(
      line("When it applies").getByRole("textbox", { name: "English" }),
      { target: { value: "a".repeat(121) } },
    );
    expect(box("When it applies", "English")).toHaveAccessibleDescription(
      "Too long for the card: 121 characters, and this line takes at most 120. Each Thai vowel and tone mark counts as one.",
    );
    expect(pageSave()).toBeDisabled();
  });

  it("the Card wording heading can take focus: a browser does not focus a plain heading", async () => {
    renderPage();
    await loaded();
    expect(
      screen.getByRole("heading", { name: "Card wording" }),
    ).toHaveAttribute("tabindex", "-1");
  });

  it("typing after a save closes the toast, which no longer describes the boxes", async () => {
    renderPage();
    await loaded();
    changeKeySentence();
    fireEvent.click(pageSave());
    expect(await screen.findByText("Wording saved")).toBeTruthy();
    changeKeySentence("of their cashback");
    expect(screen.queryByText("Wording saved")).toBeNull();
  });

  it("after Discard, focus moves to Card wording rather than the page body", async () => {
    renderPage();
    await loaded();
    changeKeySentence();
    const discard = bar().getByRole("button", { name: "Discard" });
    discard.focus();
    fireEvent.click(discard);
    expect(document.activeElement).toBe(
      screen.getByRole("heading", { name: "Card wording" }),
    );
  });

  it("after a save, focus moves to Card wording rather than the page body", async () => {
    renderPage();
    await loaded();
    changeKeySentence();
    const save = bar().getByRole("button", { name: "Save wording" });
    save.focus();
    fireEvent.click(save);
    expect(await screen.findByText("Wording saved")).toBeTruthy();
    await waitFor(() =>
      expect(document.activeElement).toBe(
        screen.getByRole("heading", { name: "Card wording" }),
      ),
    );
  });
});

describe("ReferralOfferPage permissions", () => {
  it("viewer (analyst@gogocash.co) whom the server refuses sees its refusal words, never the boxes or Save wording", async () => {
    perms.apiRole = "viewer";
    api.get.mockRejectedValue({
      message:
        "You don't have permission for this action. Ask an administrator if you need access.",
      status: 403,
    });
    renderPage();

    expect(
      screen.getByRole("heading", { name: "Referral offer", level: 1 }),
    ).toBeTruthy();
    expect(
      await screen.findByText(
        "You don't have permission for this action. Ask an administrator if you need access.",
      ),
    ).toBeTruthy();
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(screen.queryByRole("button", { name: "Save wording" })).toBeNull();
    // A refusal does not change on a retry, so there is no Try again.
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
    expect(screen.queryByText(/^Could not load/)).toBeNull();
  });

  it.each(["support", "approver", "editor", "admin", "accountant"])(
    "%s is below Super Admin: the card read only, no box or Save wording",
    async (role) => {
      perms.apiRole = role;
      renderPage();
      expect(
        await screen.findByText(
          "Read only. Changing the card wording needs a Super Admin.",
        ),
      ).toBeTruthy();
      expect(screen.queryByRole("textbox")).toBeNull();
      expect(screen.queryByRole("button", { name: "Save wording" })).toBeNull();
    },
  );

  it.each(["superadmin", "super_admin"])(
    "%s gets the boxes and Save wording",
    async (role) => {
      perms.apiRole = role;
      renderPage();
      await loaded();
      expect(screen.getAllByRole("textbox")).toHaveLength(8);
      expect(pageSave()).toBeDisabled();
    },
  );

  it("viewer whose read is answered anyway gets the card read only: no box, no Save wording, no bar", async () => {
    perms.apiRole = "viewer";
    renderPage();

    expect(
      await screen.findByText(
        "Read only. Changing the card wording needs a Super Admin.",
      ),
    ).toBeTruthy();
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(screen.queryByRole("button", { name: "Save wording" })).toBeNull();
    expect(
      screen.getByRole("figure", { name: "Referral card preview, English" }),
    ).toBeTruthy();
    expect(
      screen.getByRole("region", { name: "Set on other pages" }),
    ).toBeTruthy();
  });

  it("a custom role is not a Super Admin", async () => {
    perms.apiRole = "marketing_lead";
    renderPage();
    await screen.findByText(
      "Read only. Changing the card wording needs a Super Admin.",
    );
    expect(screen.queryByRole("textbox")).toBeNull();
  });

  it("waits for the role, even once the read is in, before drawing the page", async () => {
    perms.apiRole = undefined;
    perms.ready = false;
    renderPage();
    await waitFor(() => expect(api.get).toHaveBeenCalled());
    // Let the answered read render: the page must still wait for the role,
    // not flash the read-only view a Super Admin would then lose.
    await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(screen.queryByText(/^Read only\./)).toBeNull();
    expect(screen.getByText("Loading the referral offer")).toBeTruthy();
  });
});
