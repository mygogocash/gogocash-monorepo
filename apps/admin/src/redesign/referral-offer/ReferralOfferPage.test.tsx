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

import ReferralOfferPage from "./ReferralOfferPage";

function serverRead(copy: Record<string, string> = {}, errors: unknown[] = []) {
  return {
    referral_bonus_percent: 15,
    copy,
    reward: {
      inviter_reward_percent: 15,
      inviter_max_cap: 0,
      inviter_max_conversions: 10,
      friend_purchase_window_days: 90,
      referral_bonus_enabled: true,
    },
    errors,
  };
}

function renderPage() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>
      <ReferralOfferPage />
    </QueryClientProvider>,
  );
}

function line(name: string) {
  return within(screen.getByRole("group", { name }));
}

/** One line's boxes together with the messages under them. */
function lineArea(name: string) {
  const group = screen.getByRole("group", { name });
  return within(group.parentElement ?? group);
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
    await loaded();
    expect(api.get).toHaveBeenCalledWith("/point/admin-referral-programme");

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
    expect(
      screen.queryByRole("region", { name: "Unsaved changes" }),
    ).toBeNull();

    const preview = screen.getByRole("figure", {
      name: "Referral card preview, English",
    });
    expect(within(preview).getByText("15%")).toBeTruthy();
    expect(
      within(preview).getByText("Counts on their first 10 approved purchases."),
    ).toBeTruthy();

    const other = screen.getByRole("region", { name: "Set on other pages" });
    expect(within(other).getByText("15% of a friend's cashback")).toBeTruthy();
    expect(within(other).getByText("10 approved purchases")).toBeTruthy();
    expect(within(other).getByText("90 days from signing up")).toBeTruthy();
    expect(within(other).getByText("On for new sign-ups")).toBeTruthy();
    expect(
      within(other).getByRole("link", { name: "Open Referral program" }),
    ).toHaveAttribute("href", "/referral");
  });

  it("1A the preview switches between English and Thai", async () => {
    const user = userEvent.setup();
    renderPage();
    await loaded();

    await user.click(screen.getByRole("radio", { name: "ไทย" }));

    const preview = screen.getByRole("figure", {
      name: "Referral card preview, Thai",
    });
    expect(
      within(preview).getByText(
        "นับเฉพาะ 10 คำสั่งซื้อแรกที่อนุมัติแล้วของเพื่อน",
      ),
    ).toBeTruthy();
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
    expect(
      line("The full explanation").getByText(/\{percent\} is missing/),
    ).toBeTruthy();
    expect(pageSave()).toBeDisabled();
    expect(
      screen.queryByRole("region", { name: "Unsaved changes" }),
    ).toBeNull();
    expect(screen.getByRole("alert")).toHaveTextContent(
      "1 line needs fixing before the wording can be saved.",
    );
    fireEvent.click(pageSave());
    expect(api.saveReferralProgramme).not.toHaveBeenCalled();

    // Discard puts the saved words back and the problem goes with them.
    fireEvent.click(screen.getByRole("button", { name: "Discard changes" }));
    expect(english).not.toHaveAttribute("aria-invalid");
    expect(pageSave()).toBeDisabled();
  });

  it("1C a rule the boxes cannot see shows on its line, and Save stays off", async () => {
    renderPage();
    await loaded();

    fireEvent.change(
      line("The key sentence").getByRole("textbox", { name: "English" }),
      { target: { value: "of what your friend spends" } },
    );

    expect(
      lineArea("The key sentence").getByText(/^English: .*spends or pays/),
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

    expect(
      lineArea("When it applies").getByText(
        "Thai: This sentence is longer than the card can show.",
      ),
    ).toBeTruthy();

    // Once the box changes, the server's reason no longer describes it.
    fireEvent.change(
      line("When it applies").getByRole("textbox", { name: "Thai" }),
      { target: { value: "ได้ทุกครั้ง" } },
    );
    expect(
      lineArea("When it applies").queryByText(/longer than the card/),
    ).toBeNull();
  });

  it("1D Saved > all eight boxes go in one save, the toast confirms, Save wording turns grey again", async () => {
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
    const body = api.saveReferralProgramme.mock.calls[0][0] as Record<
      string,
      unknown
    >;
    expect(Object.keys(body).sort()).toEqual([
      "cash_body_en",
      "cash_body_th",
      "cash_fine_en",
      "cash_fine_th",
      "cash_lead_en",
      "cash_lead_th",
      "cash_tag_en",
      "cash_tag_th",
    ]);
    expect(body.cash_lead_en).toBe("of what your friend earns back");
    expect(body.cash_lead_th).toBe(
      "ของเงินคืนที่เพื่อนได้รับ ทุกครั้งที่เพื่อนช้อป",
    );
    expect(body.cash_tag_en).toBe("");

    expect(await screen.findByText("Card wording saved")).toBeTruthy();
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
    api.saveReferralProgramme.mockRejectedValue({
      message: "The referral card wording was not saved.",
      status: 400,
      errors: [
        {
          field: "cash_lead_en",
          reason: "cash_lead_en must be shorter than 200 characters.",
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
    expect(
      lineArea("The key sentence").getByText(
        "English: cash_lead_en must be shorter than 200 characters.",
      ),
    ).toBeTruthy();
    expect(screen.queryByText("Card wording saved")).toBeNull();
  });

  it("1E Could not load > the server's reason and Try again", async () => {
    api.get.mockRejectedValue({
      message: "The referral programme could not be read.",
      status: 503,
    });
    renderPage();

    expect(
      await screen.findByText("Could not load the referral offer"),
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
