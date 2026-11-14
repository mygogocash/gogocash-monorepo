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
  /** The admin's scope: head office, a region lead, or one country. */
  scope: "hq" as "hq" | "region" | "country",
}));

vi.mock("@/hooks/usePermissions", () => ({
  usePermissions: () => ({
    apiRole: perms.apiRole,
    ready: perms.ready,
    can: () => true,
    canAny: () => true,
    // The Fee structure rule (head office or a region lead), which this page
    // does not read, and the head-office rule it does (#5326).
    canMutateGlobal: perms.scope !== "country",
    canChangeGlobalSetting: perms.scope === "hq",
    role: perms.apiRole === "superadmin" ? "super_admin" : "viewer",
    rolesLoaded: true,
    isHq: perms.scope === "hq",
    countrySet: { hq: "all", region: ["TH", "VN"], country: ["TH"] }[
      perms.scope
    ],
    scope: {
      hq: { kind: "hq" },
      region: { kind: "region", regionIds: ["sea"] },
      country: { kind: "country", countryCodes: ["TH"] },
    }[perms.scope],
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

/** A line's tick (M1), named with its line for a screen reader. */
function tick(language: "English" | "Thai", name: string) {
  return screen.getByRole("checkbox", {
    name: `The ${language} still says the same (${name})`,
  });
}

/** A new key sentence in both languages: a whole line, so no tick is asked for. */
function changeKeySentence(
  english = "of what your friend earns back",
  thai = "ของเงินคืนเพื่อน ทุกครั้งที่ซื้อ",
) {
  fireEvent.change(box("The key sentence", "English"), {
    target: { value: english },
  });
  fireEvent.change(box("The key sentence", "Thai"), {
    target: { value: thai },
  });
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
  perms.scope = "hq";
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

    changeKeySentence();

    // Both languages changed: nothing to tick.
    expect(screen.queryByRole("checkbox")).toBeNull();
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
    expect(box("The key sentence", "Thai")).toHaveValue(
      REFERRAL_SHIPPED_COPY.cash_lead_th,
    );
  });

  it("1B two changed lines read 2 unsaved changes", async () => {
    renderPage();
    await loaded();
    changeKeySentence();
    fireEvent.change(box("When it applies", "English"), {
      target: { value: "Every time" },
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

    changeKeySentence();
    const bar = screen.getByRole("region", { name: "Unsaved changes" });
    fireEvent.click(within(bar).getByRole("button", { name: "Save wording" }));

    await waitFor(() =>
      expect(api.saveReferralProgramme).toHaveBeenCalledTimes(1),
    );
    // Only the changed line, both languages: the lines nobody touched keep
    // whatever the server holds, even words another admin saved since.
    expect(api.saveReferralProgramme.mock.calls[0][0]).toEqual({
      cash_lead_en: "of what your friend earns back",
      cash_lead_th: "ของเงินคืนเพื่อน ทุกครั้งที่ซื้อ",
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

  it("1D a refused save shows the server's one message, and no line is marked", async () => {
    // What reaches the page: the API's global filter
    // (SanitisedExceptionFilter) sends one message and drops the service's
    // per-line reasons, and the admin client throws it as an Error with its
    // status.
    api.saveReferralProgramme.mockRejectedValue(
      Object.assign(new Error("The referral card wording was not saved."), {
        status: 400,
      }),
    );
    renderPage();
    await loaded();

    changeKeySentence();
    fireEvent.click(pageSave());

    expect(
      await screen.findByText("The referral card wording was not saved."),
    ).toBeTruthy();
    // Said at once.
    expect(
      screen
        .getAllByRole("alert")
        .some(
          (alert) =>
            alert.textContent === "The referral card wording was not saved.",
        ),
    ).toBe(true);
    for (const textbox of screen.getAllByRole("textbox")) {
      expect(textbox).not.toHaveAttribute("aria-invalid");
    }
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
    // The stored English half was never served: saved as it is, English
    // members move from the app's words to it, so it is named and ticked.
    expect(box("When it applies", "English")).toHaveAccessibleDescription(
      "The English was not changed. English members will read the stored sentence instead of the app's.",
    );
    expect(pageSave()).toBeDisabled();
    fireEvent.click(tick("English", "When it applies"));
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
          cash_lead_th: "ของเงินคืนเพื่อน ทุกครั้งที่ซื้อ",
        }),
      );
    });
    expect(await screen.findByText("Wording saved")).toBeTruthy();
    expect(api.saveReferralProgramme).toHaveBeenCalledTimes(1);
  });

  it("a refused save for a reason that names no box shows the server's message above the lines", async () => {
    api.saveReferralProgramme.mockRejectedValue(
      Object.assign(
        new Error(
          "Referral copy cannot be saved without an identified operator.",
        ),
        { status: 400 },
      ),
    );
    renderPage();
    await loaded();
    changeKeySentence();
    fireEvent.click(pageSave());

    const wording = within(
      screen.getByRole("region", { name: "Card wording" }),
    );
    expect(
      await wording.findByText(
        "Referral copy cannot be saved without an identified operator.",
      ),
    ).toBeTruthy();
    for (const textbox of screen.getAllByRole("textbox")) {
      expect(textbox).not.toHaveAttribute("aria-invalid");
    }
  });

  it("a refused save is one message: no line reason is drawn, even from an errors list the API's filter never sends", async () => {
    // The admin client copies `errors` off the response body; the API's
    // global SanitisedExceptionFilter never sends one. Per-line refusals
    // would need an API contract change first, and this test with it.
    api.saveReferralProgramme.mockRejectedValue(
      Object.assign(new Error("The referral card wording was not saved."), {
        status: 400,
        errors: [
          {
            field: "cash_lead_en",
            reason:
              "This describes the bonus as a share of what the shop pays us.",
          },
        ],
      }),
    );
    renderPage();
    await loaded();
    changeKeySentence();
    fireEvent.click(pageSave());

    expect(
      await screen.findByText("The referral card wording was not saved."),
    ).toBeTruthy();
    expect(screen.queryByText(/what the shop pays us/)).toBeNull();
    expect(box("The key sentence", "English")).not.toHaveAttribute(
      "aria-invalid",
    );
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
    api.saveReferralProgramme.mockRejectedValue(
      Object.assign(new Error("The referral card wording was not saved."), {
        status: 400,
      }),
    );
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
    api.saveReferralProgramme.mockRejectedValueOnce(
      Object.assign(new Error("The referral card wording was not saved."), {
        status: 400,
      }),
    );
    renderPage();
    await loaded();
    changeKeySentence();
    fireEvent.click(pageSave());
    expect(
      await screen.findByText("The referral card wording was not saved."),
    ).toBeTruthy();
    expect(box("The key sentence", "English")).not.toHaveAttribute(
      "aria-invalid",
    );

    // The same words again, and this time the server takes them.
    fireEvent.click(pageSave());
    expect(await screen.findByText("Wording saved")).toBeTruthy();
    expect(
      screen.queryByText("The referral card wording was not saved."),
    ).toBeNull();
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

describe("ReferralOfferPage a line changed in one language (M1)", () => {
  it("an English-only change names the Thai on its box and keeps Save off and the bar away, until the tick lets the line go as it is", async () => {
    renderPage();
    await loaded();
    fireEvent.change(box("The key sentence", "English"), {
      target: { value: "of what your friend earns back" },
    });

    const thai = box("The key sentence", "Thai");
    expect(thai).toHaveValue(REFERRAL_SHIPPED_COPY.cash_lead_th);
    expect(thai).toHaveAttribute("aria-invalid", "true");
    expect(thai).toHaveAccessibleDescription(
      "The Thai was not changed. Thai members will keep reading the app's sentence.",
    );
    expect(box("The key sentence", "English")).not.toHaveAttribute(
      "aria-invalid",
    );
    expect(
      screen.getByText(
        "Save stays off until every changed line is checked in English and Thai.",
      ),
    ).toBeTruthy();
    expect(pageSave()).toBeDisabled();
    expect(
      screen.queryByRole("region", { name: "Unsaved changes" }),
    ).toBeNull();
    expect(
      screen.getByRole("button", { name: "Discard changes" }),
    ).toBeTruthy();
    fireEvent.click(pageSave());
    expect(api.saveReferralProgramme).not.toHaveBeenCalled();

    const check = tick("Thai", "The key sentence");
    expect(check).not.toBeChecked();
    fireEvent.click(check);
    expect(check).toBeChecked();
    expect(thai).not.toHaveAttribute("aria-invalid");
    expect(screen.queryByText(/was not changed/)).toBeNull();
    expect(pageSave()).toBeEnabled();

    const bar = screen.getByRole("region", { name: "Unsaved changes" });
    fireEvent.click(within(bar).getByRole("button", { name: "Save wording" }));
    await waitFor(() =>
      expect(api.saveReferralProgramme).toHaveBeenCalledTimes(1),
    );
    // Ticked, the Thai goes as it opened: the app's own sentence, now stored.
    expect(api.saveReferralProgramme.mock.calls[0][0]).toEqual({
      cash_lead_en: "of what your friend earns back",
      cash_lead_th: REFERRAL_SHIPPED_COPY.cash_lead_th,
    });
    expect(await screen.findByText("Wording saved")).toBeTruthy();
  });

  it("a Thai-only change names the English: the other direction keeps Save off until the tick too", async () => {
    renderPage();
    await loaded();
    fireEvent.change(box("The key sentence", "Thai"), {
      target: { value: "ของเงินคืนเพื่อน ทุกครั้งที่ซื้อ" },
    });

    const english = box("The key sentence", "English");
    expect(english).toHaveAttribute("aria-invalid", "true");
    expect(english).toHaveAccessibleDescription(
      "The English was not changed. English members will keep reading the app's sentence.",
    );
    expect(pageSave()).toBeDisabled();

    fireEvent.click(tick("English", "The key sentence"));
    fireEvent.click(pageSave());
    await waitFor(() =>
      expect(api.saveReferralProgramme).toHaveBeenCalledTimes(1),
    );
    expect(api.saveReferralProgramme.mock.calls[0][0]).toEqual({
      cash_lead_en: REFERRAL_SHIPPED_COPY.cash_lead_en,
      cash_lead_th: "ของเงินคืนเพื่อน ทุกครั้งที่ซื้อ",
    });
    expect(await screen.findByText("Wording saved")).toBeTruthy();
    expect(box("The key sentence", "Thai")).toHaveValue(
      "ของเงินคืนเพื่อน ทุกครั้งที่ซื้อ",
    );
  });

  it("editing the other box instead takes the warning and the tick away and turns Save on", async () => {
    renderPage();
    await loaded();
    fireEvent.change(box("When it applies", "English"), {
      target: { value: "Every time" },
    });
    expect(box("When it applies", "Thai")).toHaveAttribute(
      "aria-invalid",
      "true",
    );
    expect(tick("Thai", "When it applies")).not.toBeChecked();

    fireEvent.change(box("When it applies", "Thai"), {
      target: { value: "ทุกครั้ง" },
    });
    expect(box("When it applies", "Thai")).not.toHaveAttribute("aria-invalid");
    expect(screen.queryByRole("checkbox")).toBeNull();
    expect(screen.queryByText(/was not changed/)).toBeNull();
    expect(pageSave()).toBeEnabled();
    expect(
      screen.getByRole("region", { name: "Unsaved changes" }),
    ).toBeTruthy();
  });

  it("a stored pair: the warning says the other language keeps the stored sentence", async () => {
    api.get.mockResolvedValue(
      serverRead({ cash_tag_en: "Every time", cash_tag_th: "ทุกครั้ง" }),
    );
    renderPage();
    await loaded();
    fireEvent.change(box("When it applies", "English"), {
      target: { value: "Every day" },
    });
    expect(box("When it applies", "Thai")).toHaveAccessibleDescription(
      "The Thai was not changed. Thai members will keep reading the stored sentence.",
    );
    expect(pageSave()).toBeDisabled();
  });

  it("two lines changed in English each ask for their own tick", async () => {
    renderPage();
    await loaded();
    fireEvent.change(box("When it applies", "English"), {
      target: { value: "Every time" },
    });
    fireEvent.change(box("The key sentence", "English"), {
      target: { value: "of what your friend earns back" },
    });

    fireEvent.click(tick("Thai", "When it applies"));
    expect(pageSave()).toBeDisabled();
    expect(box("The key sentence", "Thai")).toHaveAccessibleDescription(
      /^The Thai was not changed\./,
    );

    fireEvent.click(tick("Thai", "The key sentence"));
    expect(pageSave()).toBeEnabled();
    expect(
      within(screen.getByRole("region", { name: "Unsaved changes" })).getByText(
        "2 unsaved changes",
      ),
    ).toBeTruthy();
  });

  it("a tick holds only for the words it was given: changing the line again takes it away", async () => {
    renderPage();
    await loaded();
    const english = box("The key sentence", "English");
    fireEvent.change(english, {
      target: { value: "of what your friend earns back" },
    });
    fireEvent.click(tick("Thai", "The key sentence"));
    expect(pageSave()).toBeEnabled();

    fireEvent.change(english, {
      target: { value: "of what your friend earns back, each time" },
    });
    expect(tick("Thai", "The key sentence")).not.toBeChecked();
    expect(box("The key sentence", "Thai")).toHaveAccessibleDescription(
      /^The Thai was not changed\./,
    );
    expect(pageSave()).toBeDisabled();
  });

  it("a whitespace-only edit of the other box is not a change: the warning stays and Save stays off (#5260 review L1)", async () => {
    renderPage();
    await loaded();
    fireEvent.change(box("The key sentence", "English"), {
      target: { value: "of what your friend earns back" },
    });
    const thai = box("The key sentence", "Thai") as HTMLTextAreaElement;
    fireEvent.change(thai, { target: { value: `${thai.value}  ` } });
    expect(thai).toHaveAccessibleDescription(/^The Thai was not changed\./);
    expect(tick("Thai", "The key sentence")).not.toBeChecked();
    expect(pageSave()).toBeDisabled();
  });

  it("unticking brings the warning back and turns Save off (#5260 review L2)", async () => {
    renderPage();
    await loaded();
    fireEvent.change(box("The key sentence", "English"), {
      target: { value: "of what your friend earns back" },
    });
    fireEvent.click(tick("Thai", "The key sentence"));
    expect(pageSave()).toBeEnabled();

    fireEvent.click(tick("Thai", "The key sentence"));
    expect(tick("Thai", "The key sentence")).not.toBeChecked();
    expect(box("The key sentence", "Thai")).toHaveAccessibleDescription(
      /^The Thai was not changed\./,
    );
    expect(pageSave()).toBeDisabled();
  });

  it("a Thai-only change, a tick, then a Thai rewrite: the tick is taken away (#5260 review L2)", async () => {
    renderPage();
    await loaded();
    const thai = box("The key sentence", "Thai");
    fireEvent.change(thai, {
      target: { value: "ของเงินคืนที่เพื่อนได้รับ" },
    });
    fireEvent.click(tick("English", "The key sentence"));
    expect(pageSave()).toBeEnabled();

    fireEvent.change(thai, {
      target: { value: "ของเงินคืนที่เพื่อนได้รับทุกครั้ง" },
    });
    expect(tick("English", "The key sentence")).not.toBeChecked();
    expect(box("The key sentence", "English")).toHaveAccessibleDescription(
      /^The English was not changed\./,
    );
    expect(pageSave()).toBeDisabled();
  });

  it("Discard takes the ticks away with the changes", async () => {
    renderPage();
    await loaded();
    const english = box("The key sentence", "English");
    fireEvent.change(english, {
      target: { value: "of what your friend earns back" },
    });
    fireEvent.click(tick("Thai", "The key sentence"));
    fireEvent.click(
      within(screen.getByRole("region", { name: "Unsaved changes" })).getByRole(
        "button",
        { name: "Discard" },
      ),
    );
    expect(screen.queryByRole("checkbox")).toBeNull();

    // The same words again ask for the tick again.
    fireEvent.change(english, {
      target: { value: "of what your friend earns back" },
    });
    expect(tick("Thai", "The key sentence")).not.toBeChecked();
    expect(pageSave()).toBeDisabled();
  });

  it("the tick is off while the save runs", async () => {
    let answer: (value: unknown) => void = () => undefined;
    api.saveReferralProgramme.mockImplementation(
      () =>
        new Promise((resolve) => {
          answer = resolve;
        }),
    );
    renderPage();
    await loaded();
    fireEvent.change(box("The key sentence", "English"), {
      target: { value: "of what your friend earns back" },
    });
    fireEvent.click(tick("Thai", "The key sentence"));
    fireEvent.click(pageSave());

    await waitFor(() =>
      expect(tick("Thai", "The key sentence")).toBeDisabled(),
    );
    await act(async () => {
      answer(
        serverRead({
          cash_lead_en: "of what your friend earns back",
          cash_lead_th: REFERRAL_SHIPPED_COPY.cash_lead_th,
        }),
      );
    });
    expect(await screen.findByText("Wording saved")).toBeTruthy();
  });
});

/** The read-only note for a Super Admin who is not head office (#5326). */
const HEAD_OFFICE_NOTE =
  "The card wording is set by head office for every country, so it is read only here.";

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
      expect(screen.queryByText(HEAD_OFFICE_NOTE)).toBeNull();
    },
  );

  // #5326 (founder decision, 2 Nov 2026): the card is one offer for every
  // country, so its wording is head office's. A region lead or a country
  // admin who is a Super Admin reads the card with the note, and gets no box,
  // no Save wording and no bar. The server refuses their save too.
  it.each<[string, "region" | "country"]>([
    ["a region lead", "region"],
    ["a Super Admin assigned to one country", "country"],
  ])(
    "%s sees the card read only with the head-office note",
    async (_label, scope) => {
      perms.scope = scope;
      renderPage();

      expect(await screen.findByText(HEAD_OFFICE_NOTE)).toBeTruthy();
      expect(screen.queryByText(/needs a Super Admin/)).toBeNull();
      expect(screen.queryByRole("textbox")).toBeNull();
      expect(screen.queryByRole("button", { name: "Save wording" })).toBeNull();
      expect(
        screen.queryByRole("region", { name: "Unsaved changes" }),
      ).toBeNull();
      expect(
        screen.getByRole("figure", { name: "Referral card preview, English" }),
      ).toBeTruthy();
      expect(
        screen.getByRole("region", { name: "Set on other pages" }),
      ).toBeTruthy();
      expect(api.saveReferralProgramme).not.toHaveBeenCalled();
    },
  );

  it("a viewer in a region > the Super Admin note, as the role is the reason", async () => {
    perms.apiRole = "viewer";
    perms.scope = "region";
    renderPage();

    expect(
      await screen.findByText(
        "Read only. Changing the card wording needs a Super Admin.",
      ),
    ).toBeTruthy();
    expect(screen.queryByText(HEAD_OFFICE_NOTE)).toBeNull();
  });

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

describe("a save carries the version the page read (#5263)", () => {
  const READ_AT = "2026-11-10T12:00:00.000Z";
  const CHANGED = "This was changed since you opened it. Reload and try again.";

  it("sends the updated_at it read beside the changed line", async () => {
    api.get.mockResolvedValue({ ...serverRead(), updated_at: READ_AT });
    renderPage();
    await loaded();

    changeKeySentence();
    fireEvent.click(pageSave());

    await waitFor(() =>
      expect(api.saveReferralProgramme).toHaveBeenCalledTimes(1),
    );
    expect(api.saveReferralProgramme.mock.calls[0][0]).toEqual({
      cash_lead_en: "of what your friend earns back",
      cash_lead_th: "ของเงินคืนเพื่อน ทุกครั้งที่ซื้อ",
      expected_updated_at: READ_AT,
    });
  });

  it("a save answered 409 shows the server's words and keeps the typed lines", async () => {
    api.get.mockResolvedValue({ ...serverRead(), updated_at: READ_AT });
    api.saveReferralProgramme.mockRejectedValue(
      Object.assign(new Error(CHANGED), { status: 409 }),
    );
    renderPage();
    await loaded();

    changeKeySentence();
    fireEvent.click(pageSave());

    expect(await screen.findByText(CHANGED)).toBeTruthy();
    expect(box("The key sentence", "English")).toHaveValue(
      "of what your friend earns back",
    );
    expect(screen.queryByText("Wording saved")).toBeNull();
  });
});
