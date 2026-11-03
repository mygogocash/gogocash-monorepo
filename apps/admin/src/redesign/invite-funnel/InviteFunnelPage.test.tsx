// @vitest-environment happy-dom
import { ADMIN_V2_OUT_OF_SCOPE_MESSAGE } from "@gogocash/contracts";
import { QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { makeTestQueryClient } from "@/redesign/testing/appQueryClient";
import type { ReferralFunnel } from "@/types/adminModules";

const h = vi.hoisted(() => ({ useInviteFunnel: vi.fn() }));

vi.mock("./useInviteFunnel", () => ({ useInviteFunnel: h.useInviteFunnel }));
// The page reads no role: every admin may read it, and only the server
// refuses (an admin whose markets leave out Thailand). The session is the
// viewer's, analyst@gogocash.co, so a role check added later reads a viewer.
vi.mock("next-auth/react", () => ({
  useSession: () => ({
    data: { user: { email: "analyst@gogocash.co", role: "viewer" } },
    status: "authenticated",
  }),
}));

import { EMPTY_VALUE, formatDateTimeLine } from "../format";
import InviteFunnelPage from "./InviteFunnelPage";
import {
  BOARD_NEXT_DELETION,
  boardFunnel,
  quietFunnel,
} from "./inviteFunnelFixtures";

type HookAnswer = { data?: ReferralFunnel; isError?: boolean; error?: unknown };

/** The data hook's answer for this test only, so loading and error really render. */
function answer(next: HookAnswer) {
  const refetch = vi.fn().mockResolvedValue(undefined);
  h.useInviteFunnel.mockReturnValue({
    data: undefined,
    isError: false,
    error: null,
    refetch,
    ...next,
  });
  return refetch;
}

function axiosError(status: number, message: string) {
  return Object.assign(new Error(message), {
    response: { status, data: { statusCode: status, message } },
  });
}

function renderPage() {
  const client = makeTestQueryClient();
  return render(
    <QueryClientProvider client={client}>
      <InviteFunnelPage />
    </QueryClientProvider>,
  );
}

function steps(): HTMLElement[] {
  return within(
    screen.getByRole("list", { name: "Where they stop" }),
  ).getAllByRole("listitem");
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("Invite funnel, page 46 (#4235)", () => {
  it("1A · the six drawn steps as bars: count and share of everyone who opened, the loss in amber, and Said no to cookies apart", () => {
    answer({ data: boardFunnel() });
    renderPage();
    const items = steps();
    expect(items).toHaveLength(6);
    const bar = (index: number, label: string, figure: string) => {
      expect(within(items[index]).getByText(label)).toBeInTheDocument();
      expect(within(items[index]).getByText(figure)).toBeInTheDocument();
    };
    bar(0, "Opened the link", "1,284 · 100%");
    bar(1, "Link worked", "1,097 · 85%");
    bar(2, "Saw the cookie banner", "1,041 · 81%");
    bar(3, "Accepted", "612 · 48%");
    bar(4, "Started signing up", "548 · 43%");
    bar(5, "Created an account", "431 · 34%");
    expect(within(items[0]).queryByText(/lost/)).toBeNull();
    expect(within(items[1]).getByText("187 lost · 15%")).toBeInTheDocument();
    expect(within(items[2]).getByText("56 lost · 5%")).toBeInTheDocument();
    expect(within(items[3]).getByText("111 lost · 11%")).toBeInTheDocument();
    expect(
      within(items[3]).getByText("318 said no to cookies · 31%"),
    ).toBeInTheDocument();
    expect(within(items[4]).getByText("64 lost · 10%")).toBeInTheDocument();
    expect(within(items[5]).getByText("117 lost · 21%")).toBeInTheDocument();
    expect((items[3].querySelector("[style]") as HTMLElement).style.width).toBe(
      "48%",
    );
    // Neither the refusal nor the steps after an account exists is a bar.
    expect(screen.queryByText("Said no")).toBeNull();
    expect(screen.queryByText("phone_verified")).toBeNull();
    expect(screen.queryByText("first_conversion_approved")).toBeNull();
  });

  it("1A · By device: opened, joined and joined out of opened, in the server's order", () => {
    answer({ data: boardFunnel() });
    renderPage();
    const table = screen.getByRole("table", { name: "By device" });
    const rows = within(table).getAllByRole("row");
    expect(rows).toHaveLength(8);
    expect(
      within(rows[0])
        .getAllByRole("columnheader")
        .map((cell) => cell.textContent),
    ).toEqual(["Device", "Opened", "Joined", "Joined out of opened"]);
    expect(within(rows[1]).getByText("iPhone")).toBeInTheDocument();
    expect(within(rows[1]).getByText("604")).toBeInTheDocument();
    expect(within(rows[1]).getByText("236")).toBeInTheDocument();
    expect(within(rows[1]).getByText("39%")).toBeInTheDocument();
    expect(within(rows[3]).getByText("Other Android")).toBeInTheDocument();
    expect(within(rows[7]).getByText("Unknown")).toBeInTheDocument();
    expect(within(rows[7]).getByText("0%")).toBeInTheDocument();
  });

  it("1A · Links that go nowhere: the invite code in mono with Copy, opened, worked and the problem in amber, and nothing to message the inviter", () => {
    answer({ data: boardFunnel() });
    renderPage();
    const table = screen.getByRole("table", { name: "Links that go nowhere" });
    const rows = within(table).getAllByRole("row");
    expect(rows).toHaveLength(5);
    expect(
      within(rows[0])
        .getAllByRole("columnheader")
        .map((cell) => cell.textContent),
    ).toEqual(["Invite code", "Opened", "Worked", "Problem"]);
    expect(within(rows[1]).getByText("4PLZ8N")).toHaveClass("font-ggc-mono");
    expect(
      within(rows[1]).getByRole("button", { name: "Copy invite code 4PLZ8N" }),
    ).toBeInTheDocument();
    expect(within(rows[1]).getByText("88")).toBeInTheDocument();
    expect(within(rows[1]).getByText("2")).toBeInTheDocument();
    expect(within(rows[1]).getByText("98% went nowhere")).toBeInTheDocument();
    expect(within(rows[2]).getByText("K7M2QX")).toBeInTheDocument();
    expect(within(table).getAllByRole("button")).toHaveLength(4);
  });

  it("1A · What we keep: visitor records held and the next deletion, on one line", () => {
    answer({ data: boardFunnel() });
    renderPage();
    expect(screen.getByText("What we keep").closest("p")?.textContent).toBe(
      `What we keep 2,431 visitor records held. Next deletion ${formatDateTimeLine(BOARD_NEXT_DELETION)}. A record deletes 90 days after the friend's last click.`,
    );
  });

  it("1A · the period: 30D on open, and 7D asks the server for 7d", async () => {
    answer({ data: boardFunnel() });
    const user = userEvent.setup();
    renderPage();
    expect(h.useInviteFunnel).toHaveBeenLastCalledWith("30d");
    expect(
      screen.getAllByRole("radio").map((radio) => radio.textContent),
    ).toEqual(["7D", "30D", "90D"]);
    expect(screen.getByRole("radio", { name: "30D" })).toHaveAttribute(
      "aria-checked",
      "true",
    );
    expect(screen.getByText("Last 30 days · Thailand")).toBeInTheDocument();
    await user.click(screen.getByRole("radio", { name: "7D" }));
    expect(h.useInviteFunnel).toHaveBeenLastCalledWith("7d");
    expect(screen.getByText("Last 7 days · Thailand")).toBeInTheDocument();
  });

  it("1B · Search an invite code opens One friend's journey, greyed with Waiting on the server, and nothing in it can be used", async () => {
    answer({ data: boardFunnel() });
    const user = userEvent.setup();
    renderPage();
    await user.click(
      screen.getByRole("button", { name: "Search an invite code" }),
    );
    const panel = screen.getByRole("dialog", { name: "One friend's journey" });
    expect(
      within(panel).getByText("Waiting on the server"),
    ).toBeInTheDocument();
    const box = within(panel).getByLabelText("Invite code", {
      selector: "input",
    });
    expect(box.closest("[inert]")).not.toBeNull();
    expect(within(panel).queryByRole("searchbox")).toBeNull();
    expect(
      within(panel)
        .getAllByRole("button")
        .map((button) => button.getAttribute("aria-label")),
    ).toEqual(["Close one friend's journey"]);
    // No friend and no time is made up while the server is missing.
    expect(within(panel).queryByText(/\d{2}\/\d{2}\/\d{4}/)).toBeNull();
  });

  it("1B · Escape closes the panel and focus returns to Search an invite code", async () => {
    answer({ data: boardFunnel() });
    const user = userEvent.setup();
    renderPage();
    const opener = screen.getByRole("button", {
      name: "Search an invite code",
    });
    await user.click(opener);
    expect(
      screen.getByRole("dialog", { name: "One friend's journey" }),
    ).toBeInTheDocument();
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(opener);
  });

  it("1C · every count of the period is 0: No visits in this period, and What we keep still shows", () => {
    answer({ data: quietFunnel() });
    renderPage();
    expect(screen.getByText("No visits in this period")).toBeInTheDocument();
    expect(
      screen.getByText("Nobody opened an invite link in the last 30 days."),
    ).toBeInTheDocument();
    expect(screen.queryByRole("list", { name: "Where they stop" })).toBeNull();
    expect(screen.queryByRole("table")).toBeNull();
    expect(
      screen.getByText("What we keep").closest("p")?.textContent,
    ).toContain(`0 visitor records held. Next deletion ${EMPTY_VALUE}.`);
  });

  it("1C · a late first approved purchase is not a visit: No visits in this period, and no bars", () => {
    const quiet = quietFunnel();
    answer({
      data: {
        ...quiet,
        steps: quiet.steps.map((row) =>
          row.step === "first_conversion_approved"
            ? { ...row, reached: 1 }
            : row,
        ),
      },
    });
    renderPage();
    expect(screen.getByText("No visits in this period")).toBeInTheDocument();
    expect(screen.queryByRole("list", { name: "Where they stop" })).toBeNull();
  });

  it("1C · after switching to 7D, the sentence names the last 7 days", async () => {
    answer({ data: quietFunnel() });
    const user = userEvent.setup();
    renderPage();
    await user.click(screen.getByRole("radio", { name: "7D" }));
    expect(
      screen.getByText("Nobody opened an invite link in the last 7 days."),
    ).toBeInTheDocument();
  });

  it("1D · loading: grey rows read as Loading the invite funnel, and no figure", () => {
    answer({});
    renderPage();
    expect(screen.getByText("Loading the invite funnel")).toBeInTheDocument();
    expect(screen.queryByRole("list", { name: "Where they stop" })).toBeNull();
    expect(screen.queryByText("What we keep")).toBeNull();
  });

  it("1E · could not load: the server's words and Try again, which reads again", async () => {
    const refetch = answer({
      isError: true,
      error: axiosError(500, "Funnel store is down"),
    });
    const user = userEvent.setup();
    renderPage();
    const alert = screen.getByRole("alert");
    expect(
      within(alert).getByText("Could not load the invite funnel"),
    ).toBeInTheDocument();
    expect(within(alert).getByText("Funnel store is down")).toBeInTheDocument();
    await user.click(within(alert).getByRole("button", { name: "Try again" }));
    expect(refetch).toHaveBeenCalledTimes(1);
  });
});

describe("permission: a viewer (analyst@gogocash.co)", () => {
  it("reads the whole page and sees no write, decision or message control", () => {
    answer({ data: boardFunnel() });
    renderPage();
    expect(
      screen
        .getAllByRole("button")
        .map(
          (button) =>
            button.getAttribute("aria-label") ?? button.textContent?.trim(),
        ),
    ).toEqual([
      "Search an invite code",
      "Copy invite code 4PLZ8N",
      "Copy invite code K7M2QX",
      "Copy invite code M8XK2P",
      "Copy invite code R2D9WQ",
    ]);
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(screen.queryByRole("checkbox")).toBeNull();
    expect(screen.queryByRole("combobox")).toBeNull();
  });

  it("a refusal shows the server's words (an admin whose markets leave out Thailand)", () => {
    answer({
      isError: true,
      error: axiosError(403, ADMIN_V2_OUT_OF_SCOPE_MESSAGE),
    });
    renderPage();
    const alert = screen.getByRole("alert");
    expect(
      within(alert).getByText(ADMIN_V2_OUT_OF_SCOPE_MESSAGE),
    ).toBeInTheDocument();
  });

  it("every control has an accessible name, the panel's included", async () => {
    answer({ data: boardFunnel() });
    const user = userEvent.setup();
    renderPage();
    await user.click(
      screen.getByRole("button", { name: "Search an invite code" }),
    );
    expect(screen.getByRole("dialog")).toHaveAccessibleName(
      "One friend's journey",
    );
    const controls = [
      ...screen.getAllByRole("button"),
      ...screen.getAllByRole("radio"),
    ];
    expect(controls.length).toBeGreaterThan(0);
    for (const control of controls) expect(control).toHaveAccessibleName();
  });
});
