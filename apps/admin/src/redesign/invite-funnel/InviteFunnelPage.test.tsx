// @vitest-environment happy-dom
import { ADMIN_V2_OUT_OF_SCOPE_MESSAGE } from "@gogocash/contracts";
import { QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { GENERIC_ERROR_MESSAGE } from "@/lib/getApiErrorMessage";
import { makeTestQueryClient } from "@/redesign/testing/appQueryClient";
import {
  expectOnCardFace,
  moreDetailsColumns,
  stubViewport,
} from "@/redesign/testing/stackedViewport";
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

/**
 * What the admin client rejects with when the server answers: the response
 * itself, with its status on top (`lib/axios/client.ts`), not an axios error.
 */
function clientAnswer(status: number, data: unknown) {
  return { status, data };
}

/**
 * The API's error body on the wire (sanitised-exception.filter.ts): the
 * status, one message, when and where, and no `error` key.
 */
function apiBody(statusCode: number, message: string) {
  return {
    statusCode,
    message,
    timestamp: "2026-11-03T05:00:00.000Z",
    path: "/admin/referral-funnel?range=[redacted]",
  };
}

/** What the admin client throws when no answer comes back at all. */
const NO_ANSWER =
  "Couldn't reach the server. Check your connection and try again.";

function renderPage() {
  const client = makeTestQueryClient();
  const page = () => (
    <QueryClientProvider client={client}>
      <InviteFunnelPage />
    </QueryClientProvider>
  );
  const view = render(page());
  // Draws the page again with the hook's next answer, on the same client.
  return { ...view, redraw: () => view.rerender(page()) };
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

  it("1B · Search an invite code opens One friend's journey with the Invite code box and Search, ready to use and asking nothing yet (#5402)", async () => {
    answer({ data: boardFunnel() });
    const user = userEvent.setup();
    renderPage();
    await user.click(
      screen.getByRole("button", { name: "Search an invite code" }),
    );
    const panel = screen.getByRole("dialog", { name: "One friend's journey" });
    // BE-19 is live (#4971): the panel is no longer greyed.
    expect(within(panel).queryByText("Waiting on the server")).toBeNull();
    const box = within(panel).getByRole("searchbox", { name: "Invite code" });
    expect(box.closest("[inert]")).toBeNull();
    expect(
      within(panel)
        .getAllByRole("button")
        .map(
          (button) =>
            button.getAttribute("aria-label") ?? button.textContent?.trim(),
        ),
    ).toEqual(["Close one friend's journey", "Search"]);
    // No friend and no time is drawn before a search.
    expect(within(panel).queryByRole("table")).toBeNull();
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

  // #5363: only a refusal loses Try again. A 5xx, a timeout at the edge and
  // no answer at all can read differently next time, so they keep it.
  it.each([
    [
      "a 500 in the API's own words",
      clientAnswer(500, apiBody(500, "Internal server error")),
      "Internal server error",
    ],
    [
      "a 504 from the edge (a timeout)",
      clientAnswer(504, ""),
      GENERIC_ERROR_MESSAGE,
    ],
    ["no answer at all (a blocked request)", new Error(NO_ANSWER), NO_ANSWER],
    // A bad request, a missing route and a rate limit are not refusals: the
    // next read can answer differently (the app keeps its retries for 429).
    [
      "a 400 in the API's own words",
      clientAnswer(400, apiBody(400, "range must be one of 7d, 30d, 90d")),
      "range must be one of 7d, 30d, 90d",
    ],
    [
      "a 404 in the API's own words",
      clientAnswer(404, apiBody(404, "Cannot GET /admin/referral-funnel")),
      "Cannot GET /admin/referral-funnel",
    ],
    ["a 429 with no words", clientAnswer(429, ""), GENERIC_ERROR_MESSAGE],
  ])(
    "1E · %s keeps Could not load and Try again, which reads again (#5363)",
    async (_what, error, words) => {
      const refetch = answer({ isError: true, error });
      const user = userEvent.setup();
      renderPage();
      const alert = screen.getByRole("alert");
      expect(
        within(alert).getByText("Could not load the invite funnel"),
      ).toBeInTheDocument();
      expect(within(alert).getByText(words)).toBeInTheDocument();
      await user.click(
        within(alert).getByRole("button", { name: "Try again" }),
      );
      expect(refetch).toHaveBeenCalledTimes(1);
    },
  );
});

describe("Invite funnel, page 46: where focus goes after a refusal (#5363)", () => {
  it("a Try again that comes back refused moves focus to the server's words, never the page body", async () => {
    answer({
      isError: true,
      error: clientAnswer(500, apiBody(500, "Internal server error")),
    });
    const user = userEvent.setup();
    const { redraw } = renderPage();
    await user.click(screen.getByRole("button", { name: "Try again" }));
    // The read comes back 403: the refusal takes the place of Try again.
    answer({
      isError: true,
      error: clientAnswer(403, apiBody(403, ADMIN_V2_OUT_OF_SCOPE_MESSAGE)),
    });
    redraw();
    const alert = screen.getByRole("alert");
    expect(alert.textContent).toBe(ADMIN_V2_OUT_OF_SCOPE_MESSAGE);
    // A browser focuses a line only when it carries tabindex (happy-dom
    // focuses any element, so the attribute is pinned too).
    expect(alert).toHaveAttribute("tabindex", "-1");
    expect(document.activeElement).toBe(alert);
  });

  it("a refusal on the first read takes no focus: nothing was pressed", () => {
    answer({
      isError: true,
      error: clientAnswer(403, apiBody(403, ADMIN_V2_OUT_OF_SCOPE_MESSAGE)),
    });
    renderPage();
    expect(screen.getByRole("alert").textContent).toBe(
      ADMIN_V2_OUT_OF_SCOPE_MESSAGE,
    );
    expect(document.activeElement).toBe(document.body);
  });

  it("a refusal after a Try again leaves focus the admin has moved since where it is", async () => {
    answer({
      isError: true,
      error: clientAnswer(500, apiBody(500, "Internal server error")),
    });
    const user = userEvent.setup();
    const { redraw } = renderPage();
    await user.click(screen.getByRole("button", { name: "Try again" }));
    // The admin moves on to the period before the read answers.
    const period = screen.getByRole("radio", { name: "7D" });
    period.focus();
    answer({
      isError: true,
      error: clientAnswer(403, apiBody(403, ADMIN_V2_OUT_OF_SCOPE_MESSAGE)),
    });
    redraw();
    expect(screen.getByRole("alert").textContent).toBe(
      ADMIN_V2_OUT_OF_SCOPE_MESSAGE,
    );
    expect(document.activeElement).toBe(period);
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

  it.each([
    [
      "the admin client's answer",
      clientAnswer(403, apiBody(403, ADMIN_V2_OUT_OF_SCOPE_MESSAGE)),
    ],
    ["a raw axios error", axiosError(403, ADMIN_V2_OUT_OF_SCOPE_MESSAGE)],
  ])(
    "a refusal (403) as %s: the server's words, announced, with no Try again (an admin whose markets leave out Thailand) (#5363)",
    (_shape, error) => {
      answer({ isError: true, error });
      renderPage();
      expect(screen.getByRole("alert").textContent).toBe(
        ADMIN_V2_OUT_OF_SCOPE_MESSAGE,
      );
      // Trying again cannot change a refusal: no Try again, no Could not
      // load, nothing of the funnel, and the header's button is the only one.
      expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
      expect(screen.queryByText("Could not load the invite funnel")).toBeNull();
      expect(
        screen.queryByRole("list", { name: "Where they stop" }),
      ).toBeNull();
      expect(screen.queryByText("What we keep")).toBeNull();
      expect(
        screen
          .getAllByRole("button")
          .map((button) => button.textContent?.trim()),
      ).toEqual(["Search an invite code"]);
    },
  );

  it("a refusal (403) with no words of its own reads the permission sentence, with no Try again (#5363)", () => {
    answer({ isError: true, error: clientAnswer(403, "") });
    renderPage();
    expect(screen.getByRole("alert").textContent).toBe(
      "You don't have permission to do that. Ask an administrator if you need access.",
    );
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
  });

  it("a refusal (403) is one grey line, as page 47 draws it, never the danger colour of Could not load (#5363)", () => {
    answer({
      isError: true,
      error: clientAnswer(403, apiBody(403, ADMIN_V2_OUT_OF_SCOPE_MESSAGE)),
    });
    renderPage();
    const alert = screen.getByRole("alert");
    expect(alert).toHaveClass("text-ggc-ink-muted");
    expect(alert).not.toHaveClass("text-ggc-danger");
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
      ...screen.getAllByRole("searchbox"),
    ];
    expect(controls.length).toBeGreaterThan(0);
    for (const control of controls) expect(control).toHaveAccessibleName();
  });
});

describe("Invite funnel on a phone, below 768px (#5707)", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("By device and Links that go nowhere are cards, not tables cut off at 390", () => {
    stubViewport(390);
    answer({ data: boardFunnel() });
    renderPage();
    expect(screen.queryByRole("table")).toBeNull();
    const devices = within(
      screen.getByRole("list", { name: "By device" }),
    ).getAllByRole("listitem");
    expect(devices).toHaveLength(7);
    expect(
      within(devices[0]).getByRole("heading", { name: "Device iPhone" }),
    ).toBeInTheDocument();
    for (const figure of ["604", "236", "39%"]) {
      expect(within(devices[0]).getByText(figure)).toBeInTheDocument();
    }
    // Every column is on the card's face, so there is no More details that
    // only repeats the heading (#5707 review round 1, L1 and L5).
    expectOnCardFace(devices[0], {
      device: "iPhone",
      opened: "604",
      joined: "236",
      rate: "39%",
    });
    expect(moreDetailsColumns(devices[0])).toEqual([]);
    // Under the section's h2 "By device", so each card is an h3.
    expect(
      within(devices[0]).getByRole("heading", { level: 3 }),
    ).toHaveTextContent("Device iPhone");
    const dead = within(
      screen.getByRole("list", { name: "Links that go nowhere" }),
    ).getAllByRole("listitem");
    expect(
      within(dead[0]).getByRole("heading", { name: "Invite code 4PLZ8N" }),
    ).toBeInTheDocument();
    // The code stays on the card's face with its Copy button.
    expect(
      within(dead[0])
        .getByRole("button", { name: "Copy invite code 4PLZ8N" })
        .closest("details"),
    ).toBeNull();
    expect(within(dead[0]).getByText("98% went nowhere")).toBeInTheDocument();
    expectOnCardFace(dead[0], {
      code: "4PLZ8N",
      opened: "88",
      worked: "2",
      problem: "98% went nowhere",
    });
    expect(moreDetailsColumns(dead[0])).toEqual([]);
    expect(
      within(dead[0]).getByRole("heading", { level: 3 }),
    ).toHaveTextContent("Invite code 4PLZ8N");
  });

  it("from 768px both are tables again", () => {
    stubViewport(768);
    answer({ data: boardFunnel() });
    renderPage();
    expect(
      screen.getByRole("table", { name: "By device" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("table", { name: "Links that go nowhere" }),
    ).toBeInTheDocument();
  });
});
