// @vitest-environment happy-dom
/**
 * GoGoPass redesign (#4214): one render test per drawn state 1A–1F, and one
 * per acceptance criterion of the 1 Nov 2026 refined spec (AC 2 to 14).
 *
 * The shared mock reports the `gogopass` switch off, so these tests stub
 * `useFeatureStatus` (pattern FloatingWidgetPage.test.tsx) and the three
 * GoGoPass reads with local fixtures.
 */
import React from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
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
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { makeQueryClient } from "@/lib/query/queryClient";

import { formatDateTimeParts } from "../format";
import {
  FIXTURE_GOGOPASS_MEMBERS,
  FIXTURE_GOGOPASS_MEMBER_U1,
  FIXTURE_GOGOPASS_SUMMARY,
  FIXTURE_GOGOPASS_SUMMARY_EMPTY,
  MEMBER_ID_U1,
  MEMBER_ID_U4,
  MEMBER_ID_U7,
  SERVER_FORBIDDEN_MESSAGE,
  apiFailure,
  membersPage,
} from "./gogopassFixtures";
import { httpFailure, kitActions } from "@/redesign/testing/errorKit";

const api = vi.hoisted(() => ({
  getGoGoPassSummary: vi.fn(),
  getGoGoPassMembers: vi.fn(),
  getGoGoPassMember: vi.fn(),
}));

const http = vi.hoisted(() => ({
  get: vi.fn(),
  post: vi.fn(),
  put: vi.fn(),
  patch: vi.fn(),
  delete: vi.fn(),
}));

type FeatureRow = {
  key: string;
  label: string;
  enabled: boolean;
  whenOff: string;
};

const feature = vi.hoisted(() => ({
  data: undefined as FeatureRow[] | undefined,
  isPending: false,
  isError: false,
  error: null as unknown,
  refetch: vi.fn(),
}));

const perms = vi.hoisted(() => ({ role: "super_admin" as string }));

vi.mock("@/lib/api/adminV2MembersQuestApi", () => ({
  getGoGoPassSummary: api.getGoGoPassSummary,
  getGoGoPassMembers: api.getGoGoPassMembers,
  getGoGoPassMember: api.getGoGoPassMember,
}));

vi.mock("@/lib/axios/client", () => ({ default: http }));

vi.mock("@/lib/api/featureStatusApi", async () => {
  const actual = await vi.importActual<
    typeof import("@/lib/api/featureStatusApi")
  >("@/lib/api/featureStatusApi");
  return {
    ...actual,
    useFeatureStatus: () => ({
      data: feature.data,
      isPending: feature.isPending,
      isLoading: feature.isPending,
      isError: feature.isError,
      error: feature.error,
      refetch: feature.refetch,
    }),
  };
});

// ErrorLine draws "Report this problem", which reads SessionContext (#5790).
vi.mock("next-auth/react", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next-auth/react")>()),
  useSession: () => ({
    data: {
      user: {
        email:
          perms.role === "viewer" ? "analyst@gogocash.co" : "admin@gogocash.co",
        role: perms.role,
        apiRole: perms.role === "viewer" ? "viewer" : "superadmin",
      },
    },
  }),
}));

vi.mock("@/hooks/usePermissions", () => ({
  usePermissions: () => ({
    can: (permission: string) =>
      perms.role !== "viewer" || permission.endsWith(":view"),
    canMutateGlobal: perms.role !== "viewer",
    apiRole: perms.role === "viewer" ? "viewer" : "superadmin",
    role: perms.role,
    countrySet: "all",
  }),
}));

vi.mock("next/link", () => ({
  default: ({ children, href, ...props }: React.ComponentProps<"a">) => (
    <a href={String(href)} {...props}>
      {children}
    </a>
  ),
}));

import {
  PHONE_WIDTH,
  stubViewportWidth,
} from "@/redesign/testing/narrowViewport";
import { stackedCard } from "@/redesign/testing/stackedCards";

import GoGoPassPage from "./GoGoPassPage";

const SWITCH_ON: FeatureRow = {
  key: "gogopass",
  label: "GoGoPass purchases",
  enabled: true,
  whenOff: "Members cannot buy GoGoPass.",
};

let pageClient: QueryClient;

function renderPage(
  client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  }),
) {
  pageClient = client;
  return render(
    <QueryClientProvider client={client}>
      <GoGoPassPage />
    </QueryClientProvider>,
  );
}

function rerenderPage(view: ReturnType<typeof renderPage>) {
  view.rerender(
    <QueryClientProvider client={pageClient}>
      <GoGoPassPage />
    </QueryClientProvider>,
  );
}

function lastMembersQuery(): unknown {
  return api.getGoGoPassMembers.mock.calls.at(-1)?.[0];
}

/** Every list read so far, in order. */
function membersQueries(): unknown[] {
  return api.getGoGoPassMembers.mock.calls.map(([query]) => query);
}

/** Lets real time pass: past the search box's 300 ms typing pause. */
async function settle(ms = 400) {
  await act(async () => {
    await new Promise((done) => setTimeout(done, ms));
  });
}

async function membersTable() {
  return screen.findByRole("table", { name: "Members" });
}

function bodyRows(table: HTMLElement): HTMLElement[] {
  return within(table).getAllByRole("row").slice(1);
}

function frameOf(label: string): HTMLElement {
  const node = screen.getByText(label).parentElement;
  if (!node) throw new Error(`no frame for ${label}`);
  return node;
}

const never = () => new Promise<never>(() => {});

beforeEach(() => {
  perms.role = "super_admin";
  feature.data = [SWITCH_ON];
  feature.isPending = false;
  feature.isError = false;
  feature.error = null;
  api.getGoGoPassSummary.mockResolvedValue(FIXTURE_GOGOPASS_SUMMARY);
  api.getGoGoPassMembers.mockResolvedValue(membersPage());
  api.getGoGoPassMember.mockResolvedValue(FIXTURE_GOGOPASS_MEMBER_U1);
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.unstubAllEnvs();
});

describe("GoGoPassPage: drawn states (#4214)", () => {
  it("1A GoGoPass > the 3 frames show the API's numbers (AC 3)", async () => {
    renderPage();
    await membersTable();
    expect(
      screen.getByRole("heading", { level: 1, name: "GoGoPass" }),
    ).toBeInTheDocument();
    expect(frameOf("Members in the pilot")).toHaveTextContent(
      "Members in the pilot4of 100",
    );
    expect(
      screen.getByRole("img", { name: "4 of 100 pilot places taken" }),
    ).toBeInTheDocument();
    expect(frameOf("Free withdrawals this month")).toHaveTextContent(
      "Free withdrawals this month3used47.90 THB waived",
    );
    expect(frameOf("Extra Quest points given")).toHaveTextContent(
      "Extra Quest points given38points",
    );
  });

  it("1A GoGoPass > What a member gets, read-only from benefits (AC 4)", async () => {
    renderPage();
    await membersTable();
    const block = screen
      .getByRole("heading", { level: 3, name: "What a member gets" })
      .closest("section");
    if (!block) throw new Error("no benefits block");
    expect(within(block).getByText("20% more Quest points")).toBeVisible();
    expect(
      within(block).getByText(
        "2 free withdrawals a month, up to 20.00 THB each",
      ),
    ).toBeInTheDocument();
    expect(within(block).getByText("Pilot cap")).toBeInTheDocument();
    expect(within(block).getByText("100 members")).toBeInTheDocument();
    expect(within(block).queryByRole("button")).toBeNull();
    expect(within(block).queryByRole("textbox")).toBeNull();
  });

  it("1A GoGoPass > the members table, its columns in API order (AC 5)", async () => {
    renderPage();
    const table = await membersTable();
    const rows = bodyRows(table);
    expect(rows).toHaveLength(5);

    const first = rows[0]!;
    const joined = formatDateTimeParts(FIXTURE_GOGOPASS_MEMBERS[0]!.joinedAt);
    expect(within(first).getByText("mali_srisuk_7")).toBeInTheDocument();
    expect(within(first).getByText(MEMBER_ID_U7)).toBeInTheDocument();
    expect(
      within(first).getByRole("button", {
        name: "Copy user ID of mali_srisuk_7",
      }),
    ).toBeInTheDocument();
    expect(within(first).getByText(joined.date)).toBeInTheDocument();
    expect(within(first).getByText(joined.time)).toBeInTheDocument();
    expect(within(first).getByText("Google Play")).toBeInTheDocument();
    expect(within(first).getByText("Grace period")).toBeInTheDocument();
    expect(within(first).getByText("0")).toBeInTheDocument();
    expect(
      within(first).getByRole("button", { name: "View mali_srisuk_7" }),
    ).toHaveTextContent("View");

    // API order, words for every status and store.
    expect(rows.map((row) => row.textContent)).toEqual([
      expect.stringContaining("mali_srisuk_7"),
      expect.stringContaining(MEMBER_ID_U4),
      expect.stringContaining("niran_chai_2"),
      expect.stringContaining("somchai_dee_1"),
      expect.stringContaining("ploy_wong_8"),
    ]);
    expect(within(rows[1]!).getByText("Payment failed")).toBeInTheDocument();
    expect(within(rows[1]!).getByText("App Store")).toBeInTheDocument();
    expect(within(rows[2]!).getByText("Cancelled")).toBeInTheDocument();
    expect(within(rows[2]!).getByText("2")).toBeInTheDocument();
    expect(within(rows[3]!).getByText("Active")).toBeInTheDocument();
    expect(within(rows[4]!).getByText("Expired")).toBeInTheDocument();
    expect(table).toHaveTextContent("Free withdrawals used");
  });

  it("1A GoGoPass > a member with no username shows the ID alone with Copy user ID, as the kit cell does (D3)", async () => {
    renderPage();
    const table = await membersTable();
    const row = bodyRows(table)[1]!;
    expect(within(row).getAllByText(MEMBER_ID_U4)).toHaveLength(1);
    expect(
      within(row).getByRole("button", { name: "Copy user ID" }),
    ).toBeInTheDocument();
    expect(
      within(row).queryByRole("button", { name: /^Copy user ID ./ }),
    ).toBeNull();
    expect(
      within(row).getByRole("button", { name: `View ${MEMBER_ID_U4}` }),
    ).toBeInTheDocument();
  });

  it("1B One member opened > the 440px panel and the member's facts (AC 7)", async () => {
    const user = userEvent.setup();
    renderPage();
    await membersTable();
    expect(api.getGoGoPassMember).not.toHaveBeenCalled();

    await user.click(
      screen.getByRole("button", { name: "View somchai_dee_1" }),
    );
    const panel = await screen.findByRole("dialog", { name: "somchai_dee_1" });
    expect(api.getGoGoPassMember).toHaveBeenCalledTimes(1);
    expect(api.getGoGoPassMember).toHaveBeenCalledWith(MEMBER_ID_U1);
    expect(panel.className).toContain("w-[440px]");

    await within(panel).findByText("Not recorded yet");
    const joined = formatDateTimeParts(FIXTURE_GOGOPASS_MEMBER_U1.joinedAt);
    const facts = within(panel);
    expect(facts.getByText(MEMBER_ID_U1)).toBeInTheDocument();
    expect(facts.getByText("Joined").nextElementSibling).toHaveTextContent(
      `${joined.date} · ${joined.time}`,
    );
    expect(facts.getByText("Bought in").nextElementSibling).toHaveTextContent(
      "App Store",
    );
    expect(facts.getByText("Renews").nextElementSibling).toHaveTextContent(
      "Not recorded yet",
    );
    expect(facts.getByText("Status").nextElementSibling).toHaveTextContent(
      "Active",
    );
    expect(
      facts.getByText("Free withdrawals used").nextElementSibling,
    ).toHaveTextContent("1");
    expect(facts.getByText("Fees waived").nextElementSibling).toHaveTextContent(
      "15.50 THB",
    );
    expect(
      facts.getByText("Extra Quest points").nextElementSibling,
    ).toHaveTextContent("30");
    expect(
      facts.getByText(
        "Nothing is charged here. Members buy and cancel in the app store.",
      ),
    ).toBeInTheDocument();

    const row = screen
      .getByRole("button", { name: "View somchai_dee_1" })
      .closest("tr");
    expect(row).toHaveAttribute("aria-current", "true");
  });

  it("1B One member opened > Renews shows the date when renewsAt is set (AC 7)", async () => {
    const renewsAt = "2027-01-15T00:00:00.000Z";
    api.getGoGoPassMember.mockResolvedValue({
      ...FIXTURE_GOGOPASS_MEMBER_U1,
      renewalsRecorded: true,
      renewsAt,
    });
    const user = userEvent.setup();
    renderPage();
    await user.click(
      await screen.findByRole("button", { name: "View somchai_dee_1" }),
    );
    const panel = await screen.findByRole("dialog", { name: "somchai_dee_1" });
    const { date, time } = formatDateTimeParts(renewsAt);
    await waitFor(() => {
      expect(
        within(panel).getByText("Renews").nextElementSibling,
      ).toHaveTextContent(`${date} · ${time}`);
    });
  });

  it("1B One member opened > Renews says Will not renew when recorded and null (AC 7)", async () => {
    api.getGoGoPassMember.mockResolvedValue({
      ...FIXTURE_GOGOPASS_MEMBER_U1,
      renewalsRecorded: true,
      renewsAt: null,
    });
    const user = userEvent.setup();
    renderPage();
    await user.click(
      await screen.findByRole("button", { name: "View somchai_dee_1" }),
    );
    const panel = await screen.findByRole("dialog", { name: "somchai_dee_1" });
    expect(await within(panel).findByText("Will not renew")).toBeVisible();
  });

  it("1B One member opened > a 404 shows the server's words: no GoGoPass membership (AC 8)", async () => {
    api.getGoGoPassMember.mockRejectedValue(
      apiFailure(404, "This member has no GoGoPass membership."),
    );
    const user = userEvent.setup();
    renderPage();
    await user.click(
      await screen.findByRole("button", { name: "View somchai_dee_1" }),
    );
    const panel = await screen.findByRole("dialog", { name: "somchai_dee_1" });
    expect(
      await within(panel).findByText("This member has no GoGoPass membership."),
    ).toBeInTheDocument();
    expect(within(panel).getByText("It was moved or removed.")).toBeVisible();
    expect(panel).toHaveTextContent("Could not load this member.");
  });

  it("1B One member opened > a 400 or 404 User not found shows the server's words (AC 8)", async () => {
    api.getGoGoPassMember.mockRejectedValue(apiFailure(400, "User not found"));
    const user = userEvent.setup();
    renderPage();
    await user.click(
      await screen.findByRole("button", { name: `View ${MEMBER_ID_U4}` }),
    );
    const panel = await screen.findByRole("dialog", {
      name: "GoGoPass member",
    });
    expect(await within(panel).findByText("User not found")).toBeVisible();
  });

  it("1B One member opened > a member with no username: the user ID once, with Copy user ID (D3)", async () => {
    const user = userEvent.setup();
    renderPage();
    await user.click(
      await screen.findByRole("button", { name: `View ${MEMBER_ID_U4}` }),
    );
    const panel = await screen.findByRole("dialog", {
      name: "GoGoPass member",
    });
    expect(within(panel).getAllByText(MEMBER_ID_U4)).toHaveLength(1);
    expect(
      within(panel).getByRole("button", { name: "Copy user ID" }),
    ).toBeInTheDocument();
    expect(
      within(panel).queryByRole("button", { name: /^Copy user ID ./ }),
    ).toBeNull();
  });

  it("1C Switched off > the server's label, no counts and no gogopass call (AC 2)", async () => {
    feature.data = [{ ...SWITCH_ON, enabled: false }];
    renderPage();
    expect(
      screen.getByText("Switched off: GoGoPass purchases"),
    ).toBeInTheDocument();
    expect(screen.queryByText("Members in the pilot")).toBeNull();
    expect(screen.queryByRole("table")).toBeNull();
    expect(screen.queryByText("What a member gets")).toBeNull();
    await new Promise((settle) => setTimeout(settle, 0));
    expect(api.getGoGoPassSummary).not.toHaveBeenCalled();
    expect(api.getGoGoPassMembers).not.toHaveBeenCalled();
    expect(api.getGoGoPassMember).not.toHaveBeenCalled();
  });

  it("1C Switched off > a gogopass key missing from an older API is off too (AC 2)", async () => {
    feature.data = [
      {
        key: "floating_widget",
        label: "Floating bubble",
        enabled: true,
        whenOff: "",
      },
    ];
    renderPage();
    expect(
      screen.getByText("Switched off: GoGoPass purchases"),
    ).toBeInTheDocument();
    await new Promise((settle) => setTimeout(settle, 0));
    expect(api.getGoGoPassSummary).not.toHaveBeenCalled();
    expect(api.getGoGoPassMembers).not.toHaveBeenCalled();
  });

  it("1D No members yet > frames at 0, benefits and cap still shown, No members yet (AC 9)", async () => {
    api.getGoGoPassSummary.mockResolvedValue(FIXTURE_GOGOPASS_SUMMARY_EMPTY);
    api.getGoGoPassMembers.mockResolvedValue(membersPage([]));
    renderPage();
    expect(await screen.findByText("No members yet")).toBeInTheDocument();
    expect(frameOf("Members in the pilot")).toHaveTextContent(
      "Members in the pilot0of 100",
    );
    expect(frameOf("Free withdrawals this month")).toHaveTextContent(
      "0used0.00 THB waived",
    );
    expect(frameOf("Extra Quest points given")).toHaveTextContent("0points");
    expect(screen.getByText("20% more Quest points")).toBeInTheDocument();
    expect(screen.getByText("100 members")).toBeInTheDocument();
    expect(screen.queryByRole("table")).toBeNull();
    expect(screen.queryByRole("button", { name: "Clear filters" })).toBeNull();
  });

  it("1D No members yet > a search with no rows says so, with Clear filters (AC 9)", async () => {
    renderPage();
    await membersTable();
    api.getGoGoPassMembers.mockResolvedValue(membersPage([]));
    fireEvent.change(screen.getByRole("combobox", { name: "Status" }), {
      target: { value: "expired" },
    });
    expect(
      await screen.findByText("No members match this search"),
    ).toBeInTheDocument();
    api.getGoGoPassMembers.mockResolvedValue(membersPage());
    fireEvent.click(screen.getByRole("button", { name: "Clear filters" }));
    await membersTable();
    await waitFor(() => {
      expect(lastMembersQuery()).toStrictEqual({ page: 1, limit: 25 });
    });
    expect(screen.getByRole("combobox", { name: "Status" })).toHaveValue("");
  });

  it("1E Loading > frames and rows shapes, aria-busy on the list (AC 10)", async () => {
    api.getGoGoPassSummary.mockImplementation(never);
    api.getGoGoPassMembers.mockImplementation(never);
    const { container } = renderPage();
    await waitFor(() => {
      expect(api.getGoGoPassMembers).toHaveBeenCalled();
    });
    expect(screen.getByText("Loading the GoGoPass pilot")).toBeInTheDocument();
    expect(container.querySelectorAll('[data-block="frame"]')).toHaveLength(3);
    expect(
      container.querySelectorAll('[data-block="row"]').length,
    ).toBeGreaterThan(0);
    expect(
      screen.getByText("Loading GoGoPass members").closest("[aria-busy]"),
    ).toHaveAttribute("aria-busy", "true");
  });

  it("1E Loading > while the switch read is pending (AC 2)", () => {
    feature.data = undefined;
    feature.isPending = true;
    const { container } = renderPage();
    expect(container.querySelectorAll('[data-block="frame"]')).toHaveLength(3);
    expect(
      screen.getByText("Loading GoGoPass members").closest("[aria-busy]"),
    ).toHaveAttribute("aria-busy", "true");
    expect(api.getGoGoPassSummary).not.toHaveBeenCalled();
    expect(api.getGoGoPassMembers).not.toHaveBeenCalled();
  });

  it("1F Could not load > the switch read failed: the server's reason and Try again (AC 2)", () => {
    feature.data = undefined;
    feature.isError = true;
    feature.error = apiFailure(500, "Feature status read timed out.");
    renderPage();
    const alert = screen.getByRole("alert");
    expect(alert).toHaveTextContent("Could not load the GoGoPass switch.");
    expect(alert).toHaveTextContent("Feature status read timed out.");
    fireEvent.click(
      kitActions(alert).getByRole("button", { name: "Try again" }),
    );
    expect(feature.refetch).toHaveBeenCalledTimes(1);
    expect(api.getGoGoPassSummary).not.toHaveBeenCalled();
  });

  it("1F Could not load > a 500 on the summary, for that part only (AC 11)", async () => {
    api.getGoGoPassSummary.mockRejectedValue(
      apiFailure(500, "Summary read failed."),
    );
    renderPage();
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Could not load the GoGoPass pilot.");
    expect(alert).toHaveTextContent("Summary read failed.");
    expect(await membersTable()).toBeInTheDocument();
    api.getGoGoPassSummary.mockResolvedValue(FIXTURE_GOGOPASS_SUMMARY);
    fireEvent.click(
      kitActions(alert).getByRole("button", { name: "Try again" }),
    );
    expect(await screen.findByText("Members in the pilot")).toBeInTheDocument();
    expect(api.getGoGoPassSummary).toHaveBeenCalledTimes(2);
  });

  it("1F Could not load > a 500 on the members list, for that part only (AC 11)", async () => {
    api.getGoGoPassMembers.mockRejectedValue(
      apiFailure(500, "Members read failed."),
    );
    renderPage();
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Could not load GoGoPass members.");
    expect(alert).toHaveTextContent("Members read failed.");
    expect(
      kitActions(alert).getByRole("button", { name: "Try again" }),
    ).toBeVisible();
    expect(screen.getByText("Members in the pilot")).toBeInTheDocument();
    expect(
      screen.getByRole("searchbox", { name: "Search members" }),
    ).toBeVisible();
  });

  it("1F Could not load > a 403 shows the server's words (AC 11)", async () => {
    api.getGoGoPassMembers.mockRejectedValue(
      apiFailure(403, SERVER_FORBIDDEN_MESSAGE),
    );
    renderPage();
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(SERVER_FORBIDDEN_MESSAGE);
  });

  it("Waiting on the server > a 404 on /admin/gogopass greys the frames, never 0 (AC 12)", async () => {
    api.getGoGoPassSummary.mockRejectedValue(
      apiFailure(404, "Cannot GET /admin/gogopass"),
    );
    renderPage();
    expect(await screen.findByText("Waiting on the server")).toBeVisible();
    expect(await membersTable()).toBeInTheDocument();
    const frame = frameOf("Members in the pilot");
    expect(frame.closest('[aria-hidden="true"]')).not.toBeNull();
    expect(frame).not.toHaveTextContent(/\d/);
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.queryByText("Cannot GET /admin/gogopass")).toBeNull();
  });

  it("Waiting on the server > a 404 on /admin/gogopass/members greys the table, never empty (AC 12)", async () => {
    api.getGoGoPassMembers.mockRejectedValue(
      apiFailure(404, "Cannot GET /admin/gogopass/members"),
    );
    renderPage();
    expect(await screen.findByText("Waiting on the server")).toBeVisible();
    expect(screen.queryByRole("table", { name: "Members" })).toBeNull();
    const greyed = screen.getByRole("table", { name: "Members", hidden: true });
    expect(greyed.closest('[aria-hidden="true"]')).not.toBeNull();
    expect(screen.queryByText("No members yet")).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(frameOf("Members in the pilot")).toHaveTextContent("4of 100");
  });
});

describe("GoGoPassPage: search, status and pager (AC 6)", () => {
  it("search sends q after a typing pause, trimmed; left out when empty", async () => {
    renderPage();
    await membersTable();
    expect(lastMembersQuery()).toStrictEqual({ page: 1, limit: 25 });
    fireEvent.change(
      screen.getByRole("searchbox", { name: "Search members" }),
      {
        target: { value: "  somchai  " },
      },
    );
    // Not on every key: nothing new until the pause.
    expect(lastMembersQuery()).toStrictEqual({ page: 1, limit: 25 });
    await waitFor(() => {
      expect(lastMembersQuery()).toStrictEqual({
        q: "somchai",
        page: 1,
        limit: 25,
      });
    });
  });

  it("status sends status, All statuses leaves it out, and both go back to page 1", async () => {
    api.getGoGoPassMembers.mockResolvedValue(
      membersPage(undefined, { total: 45 }),
    );
    renderPage();
    await membersTable();
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    await waitFor(() => {
      expect(lastMembersQuery()).toStrictEqual({ page: 2, limit: 25 });
    });
    const status = screen.getByRole("combobox", { name: "Status" });
    fireEvent.change(status, { target: { value: "cancelled" } });
    await waitFor(() => {
      expect(lastMembersQuery()).toStrictEqual({
        status: "cancelled",
        page: 1,
        limit: 25,
      });
    });
    fireEvent.change(status, { target: { value: "" } });
    await waitFor(() => {
      expect(lastMembersQuery()).toStrictEqual({ page: 1, limit: 25 });
    });
  });

  it("Show on page 1 reads page 1 again at the size picked, and from page 2 goes back to page 1 (#5812 review M2)", async () => {
    api.getGoGoPassMembers.mockResolvedValue(
      membersPage(undefined, { total: 120 }),
    );
    renderPage();
    await membersTable();
    expect(lastMembersQuery()).toStrictEqual({ page: 1, limit: 25 });
    fireEvent.change(screen.getByLabelText("Show"), {
      target: { value: "50" },
    });
    await waitFor(() => {
      expect(lastMembersQuery()).toStrictEqual({ page: 1, limit: 50 });
    });
    await membersTable();
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    await waitFor(() => {
      expect(lastMembersQuery()).toStrictEqual({ page: 2, limit: 50 });
    });
    await membersTable();
    fireEvent.change(screen.getByLabelText("Show"), {
      target: { value: "10" },
    });
    await waitFor(() => {
      expect(lastMembersQuery()).toStrictEqual({ page: 1, limit: 10 });
    });
  });

  it("the pager sends page and limit 25; a new search goes back to page 1", async () => {
    api.getGoGoPassMembers.mockResolvedValue(
      membersPage(undefined, { total: 45 }),
    );
    renderPage();
    await membersTable();
    expect(
      screen.getByText("Showing 1 to 25 of 45 results"),
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    await waitFor(() => {
      expect(lastMembersQuery()).toStrictEqual({ page: 2, limit: 25 });
    });
    fireEvent.change(
      screen.getByRole("searchbox", { name: "Search members" }),
      {
        target: { value: "niran" },
      },
    );
    await waitFor(() => {
      expect(lastMembersQuery()).toStrictEqual({
        q: "niran",
        page: 1,
        limit: 25,
      });
    });
  });

  it("a 400 shows the server's words", async () => {
    renderPage();
    await membersTable();
    api.getGoGoPassMembers.mockRejectedValue(
      apiFailure(
        400,
        "Search by a username or a member id, up to 80 characters.",
      ),
    );
    fireEvent.change(
      screen.getByRole("searchbox", { name: "Search members" }),
      {
        target: { value: "x".repeat(81) },
      },
    );
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(
      "Search by a username or a member id, up to 80 characters.",
    );
    // The search box stays, so the admin can fix the search.
    expect(
      screen.getByRole("searchbox", { name: "Search members" }),
    ).toBeVisible();
  });
});

/**
 * On the app's own query client (`makeQueryClient`: a 2 minute `staleTime`,
 * no refetch on mount), so a list page already read comes from the cache, as
 * in the browser. Each test asserts every list read, not only the last one:
 * each read is a logged personal-data read (`gogopass.members_viewed`).
 */
describe("GoGoPassPage: filters and paging, every list read (#5178, review L1, L2, L6 on #5134)", () => {
  const statusBox = () => screen.getByRole("combobox", { name: "Status" });
  const searchBox = () =>
    screen.getByRole("searchbox", { name: "Search members" });

  it.each([
    [
      "a status",
      () => fireEvent.change(statusBox(), { target: { value: "cancelled" } }),
      { status: "cancelled", page: 1, limit: 25 },
    ],
    [
      "a search",
      () => fireEvent.change(searchBox(), { target: { value: "niran" } }),
      { q: "niran", page: 1, limit: 25 },
    ],
  ])(
    "L6: %s picked on page 2 reads page 1 of the new filter only, never its page 2",
    async (_name, pick, expected) => {
      api.getGoGoPassMembers.mockResolvedValue(
        membersPage(undefined, { total: 45 }),
      );
      renderPage(makeQueryClient());
      await membersTable();
      fireEvent.click(screen.getByRole("button", { name: "Next" }));
      await waitFor(() => {
        expect(lastMembersQuery()).toStrictEqual({ page: 2, limit: 25 });
      });
      const before = membersQueries().length;

      pick();
      await waitFor(() => {
        expect(lastMembersQuery()).toStrictEqual(expected);
      });
      await settle();
      expect(membersQueries().slice(before)).toStrictEqual([expected]);
    },
  );

  it("L1, L6: Clear filters with a search and a status clears both at once, with no read of the old search", async () => {
    api.getGoGoPassMembers.mockImplementation(
      async (query: { q?: string; status?: string }) =>
        query.q || query.status ? membersPage([]) : membersPage(),
    );
    renderPage(makeQueryClient());
    await membersTable();
    fireEvent.change(statusBox(), { target: { value: "expired" } });
    await screen.findByText("No members match this search");
    fireEvent.change(searchBox(), { target: { value: "somchai" } });
    await waitFor(() => {
      expect(lastMembersQuery()).toStrictEqual({
        q: "somchai",
        status: "expired",
        page: 1,
        limit: 25,
      });
    });
    await screen.findByText("No members match this search");
    const before = membersQueries().length;

    fireEvent.click(screen.getByRole("button", { name: "Clear filters" }));
    // The unfiltered first page is still in the cache, so nothing is read:
    // above all, no read with the old search and no status.
    expect(await membersTable()).toBeInTheDocument();
    expect(searchBox()).toHaveValue("");
    expect(statusBox()).toHaveValue("");
    await settle();
    expect(membersQueries().slice(before)).toStrictEqual([]);
    expect(await membersTable()).toBeInTheDocument();
  });

  // The list keeps the last answer while the next loads. Once the app's cache
  // has let the unfiltered list go (30 minutes on, or another size), the last
  // answer after Clear filters is the filtered, empty one: not this list's
  // (#5812 review r3, M1).
  it("Clear filters when the unfiltered list is no longer cached > the loading rows while it reads, never No members yet (#5812 review r3, M1)", async () => {
    let held = false;
    let unfiltered: (value: ReturnType<typeof membersPage>) => void = () => {};
    api.getGoGoPassMembers.mockImplementation((query: { status?: string }) =>
      query.status
        ? Promise.resolve(membersPage([]))
        : held
          ? new Promise((resolve) => {
              unfiltered = resolve;
            })
          : Promise.resolve(membersPage()),
    );
    const client = makeQueryClient();
    renderPage(client);
    await membersTable();
    fireEvent.change(statusBox(), { target: { value: "expired" } });
    await screen.findByText("No members match this search");
    client.removeQueries({
      predicate: (query) => {
        const key = JSON.stringify(query.queryKey);
        return key.includes('"members"') && !key.includes("expired");
      },
    });
    held = true;
    fireEvent.click(screen.getByRole("button", { name: "Clear filters" }));
    await waitFor(() =>
      expect(lastMembersQuery()).toStrictEqual({ page: 1, limit: 25 }),
    );
    expect(screen.queryByText("No members yet")).toBeNull();
    expect(screen.queryByText("No members match this search")).toBeNull();
    expect(screen.getByText("Loading GoGoPass members")).toBeInTheDocument();
    expect(document.activeElement).not.toBe(document.body);
    await act(async () => unfiltered(membersPage()));
    expect(await membersTable()).toBeInTheDocument();
  });

  it("L2: a page past the end (the list shrank after Next) goes back to page 1 and reads it again: never No members yet", async () => {
    let total = 45;
    api.getGoGoPassMembers.mockImplementation(
      async (query: { page: number }) =>
        query.page === 1
          ? membersPage(undefined, { total })
          : membersPage([], { total, page: query.page }),
    );
    renderPage(makeQueryClient());
    await membersTable();
    expect(
      screen.getByText("Showing 1 to 25 of 45 results"),
    ).toBeInTheDocument();
    const before = membersQueries().length;

    // Members expire or are anonymized between the two reads.
    total = 20;
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    expect(
      await screen.findByText("Showing 1 to 20 of 20 results"),
    ).toBeInTheDocument();
    expect(screen.queryByText("No members yet")).toBeNull();
    // Page 1 is read again: the cached one still says 45.
    expect(membersQueries().slice(before)).toStrictEqual([
      { page: 2, limit: 25 },
      { page: 1, limit: 25 },
    ]);
    expect(
      (screen.getByRole("button", { name: "Next" }) as HTMLButtonElement)
        .disabled,
    ).toBe(true);
    await settle();
    expect(membersQueries().slice(before)).toHaveLength(2);
  });

  it("L2: the empty state is decided on meta.total: no rows on page 1 but a total above 0 keeps the table and its pager", async () => {
    api.getGoGoPassMembers.mockResolvedValue(membersPage([], { total: 3 }));
    renderPage(makeQueryClient());
    expect(await membersTable()).toBeInTheDocument();
    expect(screen.queryByText("No members yet")).toBeNull();
    expect(screen.getByText("Showing 1 to 3 of 3 results")).toBeInTheDocument();
    await settle();
    expect(membersQueries()).toStrictEqual([{ page: 1, limit: 25 }]);
  });
});

describe("GoGoPassPage: permissions and accessibility", () => {
  it("a viewer (analyst@gogocash.co) loads the page: read controls only, no write call (AC 13)", async () => {
    perms.role = "viewer";
    const user = userEvent.setup();
    renderPage();
    await membersTable();
    await user.click(
      screen.getByRole("button", { name: "View somchai_dee_1" }),
    );
    await screen.findByText("Not recorded yet");
    const allowed =
      /^(View .+|Copy user ID|Copy user ID of .+|Previous|Next|Close member)$/;
    for (const button of screen.getAllByRole("button")) {
      const name = button.getAttribute("aria-label") ?? button.textContent;
      expect(name).toMatch(allowed);
    }
    expect(http.post).not.toHaveBeenCalled();
    expect(http.put).not.toHaveBeenCalled();
    expect(http.patch).not.toHaveBeenCalled();
    expect(http.delete).not.toHaveBeenCalled();
  });

  it("every control has an accessible name (AC 14)", async () => {
    renderPage();
    await membersTable();
    for (const button of screen.getAllByRole("button")) {
      const name =
        button.getAttribute("aria-label") ?? button.textContent?.trim() ?? "";
      expect(name.length).toBeGreaterThan(0);
    }
    expect(
      screen.getByRole("searchbox", { name: "Search members" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("combobox", { name: "Status" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("navigation", { name: "Members pages" }),
    ).toBeInTheDocument();
  });

  it("Esc closes the panel and focus returns to its View button (AC 14)", async () => {
    const user = userEvent.setup();
    renderPage();
    await membersTable();
    const view = screen.getByRole("button", { name: "View somchai_dee_1" });
    await user.click(view);
    await screen.findByRole("dialog", { name: "somchai_dee_1" });
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(view);
  });

  it("shows the Sample data chip while the admin talks to the mock, as WithdrawPage", async () => {
    vi.stubEnv("NEXT_PUBLIC_API_URL", "");
    renderPage();
    await membersTable();
    expect(screen.getByText("Sample data")).toBeInTheDocument();
    cleanup();
    vi.stubEnv("NEXT_PUBLIC_API_URL", "https://api.example.test");
    renderPage();
    await membersTable();
    expect(screen.queryByText("Sample data")).toBeNull();
  });
});

describe("GoGoPassPage below 768px (#5707 S12)", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("draws one card per member with the status in its head, the dates and store, and View in its action group", async () => {
    stubViewportWidth(PHONE_WIDTH);
    renderPage();

    const list = await screen.findByRole("list", { name: "Members" });
    expect(screen.queryByRole("table")).toBeNull();
    expect(within(list).getAllByRole("listitem")).toHaveLength(
      FIXTURE_GOGOPASS_MEMBERS.length,
    );

    const card = stackedCard(list, "GoGoPass member mali_srisuk_7");
    const joined = formatDateTimeParts(FIXTURE_GOGOPASS_MEMBERS[0]!.joinedAt);
    expect(card.status().textContent).toContain("Grace period");
    expect(card.fact("store").textContent).toContain("Google Play");
    expect(card.fact("joined").textContent).toContain(joined.date);
    expect(
      within(card.actions()).getByRole("button", {
        name: "View mali_srisuk_7",
      }),
    ).toBeInTheDocument();
  });

  it("opens the member's panel from the card's View", async () => {
    stubViewportWidth(PHONE_WIDTH);
    renderPage();
    const user = userEvent.setup();
    const list = await screen.findByRole("list", { name: "Members" });
    await user.click(
      within(
        stackedCard(list, "GoGoPass member mali_srisuk_7").actions(),
      ).getByRole("button", { name: "View mali_srisuk_7" }),
    );
    await waitFor(() => expect(api.getGoGoPassMember).toHaveBeenCalledTimes(1));
  });

  it("keeps the greyed Waiting on the server table at 390, so its column heads still show what will appear", async () => {
    stubViewportWidth(PHONE_WIDTH);
    api.getGoGoPassMembers.mockRejectedValue(
      apiFailure(404, "Cannot GET /admin/gogopass/members"),
    );
    renderPage();
    expect(await screen.findByText("Waiting on the server")).toBeVisible();
    const greyed = screen.getByRole("table", { name: "Members", hidden: true });
    expect(greyed.closest('[aria-hidden="true"]')).not.toBeNull();
    expect(
      within(greyed).getAllByRole("columnheader", { hidden: true }).length,
    ).toBeGreaterThan(2);
    expect(
      screen.queryByRole("list", { name: "Members", hidden: true }),
    ).toBeNull();
  });

  it("keeps the table from 768px", async () => {
    stubViewportWidth(768);
    renderPage();
    expect(await membersTable()).toBeInTheDocument();
    expect(screen.queryByRole("list", { name: "Members" })).toBeNull();
  });
});

const REF_ID = "11111111-1111-4111-8111-111111111111";
const LIST_HREF = "/gogopass";

/** The kit's buttons sit beside the alert, not inside it. */
function switchDown(
  status: number,
  message: string,
  headers?: Record<string, string>,
) {
  feature.data = undefined;
  feature.isPending = false;
  feature.isError = true;
  feature.error = httpFailure(status, message, headers);
}

describe("GoGoPass error kit (#5710 E5)", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it.each([
    [403, "GoGoPass is closed to you.", "GoGoPass is closed to you."],
    [401, "jwt expired", "Your session ended."],
    [404, "That switch is gone", "It was moved or removed."],
    [409, "The switch changed", "Someone changed it since you opened it."],
    [
      422,
      "key must be a string",
      "Could not load. The server did not accept the request.",
    ],
  ] as const)(
    "the switch read draws a %s with the kit",
    (status, message, title) => {
      switchDown(status, message);
      renderPage();
      const alert = screen.getByRole("alert");
      expect(alert).toHaveTextContent("Could not load the GoGoPass switch.");
      expect(alert).toHaveTextContent(title);
      expect(document.activeElement).not.toBe(document.body);
      expect(api.getGoGoPassSummary).not.toHaveBeenCalled();
      if (status === 403) {
        expect(alert).toHaveClass("text-ggc-ink-muted");
        expect(
          kitActions(alert).queryByRole("button", { name: "Try again" }),
        ).toBeNull();
      }
      if (status === 401) {
        expect(alert).toHaveTextContent("Sign in again.");
        expect(alert).not.toHaveTextContent("jwt expired");
        expect(
          kitActions(alert).getByRole("link", { name: /Sign in/ }),
        ).toBeTruthy();
      }
      if (status === 404) {
        expect(
          kitActions(alert).getByRole("link", { name: "Back to the list" }),
        ).toHaveAttribute("href", LIST_HREF);
      }
      if (status === 422) {
        expect(alert).toHaveTextContent("key must be a string");
      }
    },
  );

  it("a 5xx on the switch shows the server's words and the Ref outside the alert", () => {
    switchDown(500, "Feature status is down", { "x-request-id": REF_ID });
    renderPage();
    const alert = screen.getByRole("alert");
    expect(alert).toHaveTextContent(
      "Could not load. The server had a problem.",
    );
    expect(alert).toHaveTextContent("Feature status is down");
    expect(alert.textContent).not.toContain(REF_ID);
    expect(document.body.textContent).toContain(`Ref: ${REF_ID}`);
    expect(document.activeElement).not.toBe(document.body);
  });

  it("an offline switch read says you are offline and is not an alert", () => {
    vi.stubGlobal("navigator", { ...navigator, onLine: false });
    feature.data = undefined;
    feature.isPending = false;
    feature.isError = true;
    feature.error = new Error("offline");
    renderPage();
    expect(screen.getByText("You are offline.")).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(document.activeElement).not.toBe(document.body);
  });

  it("a 429 on the switch says to wait and keeps the status from the load", () => {
    feature.data = undefined;
    feature.isPending = true;
    feature.isError = false;
    const view = renderPage();
    // PageLoading's statuses carry the loading words. The kit's status is the
    // empty one, and that node stays when the load becomes a wait.
    const status = screen
      .getAllByRole("status")
      .find((node) => node.textContent?.trim() === "");
    expect(status).toBeTruthy();
    feature.isPending = false;
    feature.isError = true;
    feature.error = httpFailure(429, "Slow down", { "retry-after": "3" });
    rerenderPage(view);
    expect(screen.getByText("Too many requests right now.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
    expect(document.activeElement).not.toBe(document.body);
    expect(status?.isConnected).toBe(true);
  });

  it.each([
    [403, "The pilot is closed to you.", "The pilot is closed to you."],
    [401, "jwt expired", "Your session ended."],
    [409, "The pilot changed", "Someone changed it since you opened it."],
    [
      422,
      "market must be a string",
      "Could not load. The server did not accept the request.",
    ],
  ] as const)(
    "the pilot read draws a %s with the kit and leaves the members up",
    async (status, message, title) => {
      api.getGoGoPassSummary.mockRejectedValue(httpFailure(status, message));
      renderPage();
      const alert = await screen.findByRole("alert");
      expect(alert).toHaveTextContent("Could not load the GoGoPass pilot.");
      expect(alert).toHaveTextContent(title);
      expect(await membersTable()).toBeInTheDocument();
      expect(document.activeElement).not.toBe(document.body);
      if (status === 403) {
        expect(alert).toHaveClass("text-ggc-ink-muted");
        expect(
          kitActions(alert).queryByRole("button", { name: "Try again" }),
        ).toBeNull();
      }
    },
  );

  it("a 5xx on the pilot shows the Ref and keeps the member list", async () => {
    api.getGoGoPassSummary.mockRejectedValue(
      httpFailure(500, "Summary store is down", { "x-request-id": REF_ID }),
    );
    renderPage();
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(
      "Could not load. The server had a problem.",
    );
    expect(alert).toHaveTextContent("Summary store is down");
    expect(alert.textContent).not.toContain(REF_ID);
    expect(document.body.textContent).toContain(`Ref: ${REF_ID}`);
    expect(await membersTable()).toBeInTheDocument();
  });

  it.each([
    [403, "Members are closed to you.", "Members are closed to you."],
    [401, "jwt expired", "Your session ended."],
    [409, "The member list changed", "Someone changed it since you opened it."],
    [
      422,
      "page must be a number",
      "Could not load. The server did not accept the request.",
    ],
  ] as const)(
    "the member list draws a %s with the kit and leaves the pilot up",
    async (status, message, title) => {
      api.getGoGoPassMembers.mockRejectedValue(httpFailure(status, message));
      renderPage();
      expect(
        await screen.findByText("Members in the pilot"),
      ).toBeInTheDocument();
      const alert = await screen.findByRole("alert");
      expect(alert).toHaveTextContent("Could not load GoGoPass members.");
      expect(alert).toHaveTextContent(title);
      expect(screen.queryByRole("table", { name: "Members" })).toBeNull();
      if (status === 403) {
        expect(alert).toHaveClass("text-ggc-ink-muted");
        expect(
          kitActions(alert).queryByRole("button", { name: "Try again" }),
        ).toBeNull();
      }
    },
  );

  it("a 5xx on the member list shows the Ref and keeps the pilot frames", async () => {
    api.getGoGoPassMembers.mockRejectedValue(
      httpFailure(500, "Member store is down", { "x-request-id": REF_ID }),
    );
    renderPage();
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(
      "Could not load. The server had a problem.",
    );
    expect(alert.textContent).not.toContain(REF_ID);
    expect(document.body.textContent).toContain(`Ref: ${REF_ID}`);
    expect(screen.getByText("Members in the pilot")).toBeInTheDocument();
  });

  it("a 429 on the member list says to wait inside the status that was already there", async () => {
    let rejectList: (error: unknown) => void = () => {};
    api.getGoGoPassMembers.mockImplementation(
      () =>
        new Promise((_resolve, reject) => {
          rejectList = reject;
        }),
    );
    renderPage();
    expect(await screen.findByText("Loading GoGoPass members")).toBeTruthy();
    const search = screen.getByRole("searchbox", { name: "Search members" });
    const section = search.closest("section");
    if (!section) throw new Error("no members section");
    // RowsLoading owns the status that says "Loading…". The kit's status is
    // the empty one, and the wait's words arrive in that same node.
    const status = within(section)
      .getAllByRole("status")
      .find((node) => node.textContent?.trim() === "");
    expect(status).toBeTruthy();
    search.focus();
    rejectList(httpFailure(429, "Slow down", { "retry-after": "3" }));
    await waitFor(() =>
      expect(status).toHaveTextContent("Too many requests right now."),
    );
    expect(status?.isConnected).toBe(true);
    expect(document.activeElement).toBe(search);
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
  });

  it("an offline member list says you are offline and keeps the pilot", async () => {
    vi.stubGlobal("navigator", { ...navigator, onLine: false });
    api.getGoGoPassMembers.mockRejectedValue(new Error("Network Error"));
    renderPage();
    expect(await screen.findByText("You are offline.")).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByText("Members in the pilot")).toBeInTheDocument();
  });

  it.each([
    [403, "This member is closed to you.", "This member is closed to you."],
    [401, "jwt expired", "Your session ended."],
    [
      404,
      "This member has no GoGoPass membership.",
      "It was moved or removed.",
    ],
    [409, "This member changed", "Someone changed it since you opened it."],
    [
      400,
      "User not found",
      "Could not load. The server did not accept the request.",
    ],
  ] as const)(
    "one member's read draws a %s with the kit",
    async (status, message, title) => {
      api.getGoGoPassMember.mockRejectedValue(httpFailure(status, message));
      const user = userEvent.setup();
      renderPage();
      await user.click(
        await screen.findByRole("button", { name: "View somchai_dee_1" }),
      );
      const panel = await screen.findByRole("dialog", {
        name: "somchai_dee_1",
      });
      const alert = await within(panel).findByRole("alert");
      expect(alert).toHaveTextContent("Could not load this member.");
      expect(alert).toHaveTextContent(title);
      expect(alert).toHaveTextContent(
        message === "jwt expired" ? "Sign in again." : message,
      );
      expect(document.activeElement).not.toBe(document.body);
      if (status === 403) {
        expect(alert).toHaveClass("text-ggc-ink-muted");
        expect(
          kitActions(alert).queryByRole("button", { name: "Try again" }),
        ).toBeNull();
      }
      if (status === 404) {
        expect(
          kitActions(alert).getByRole("link", { name: "Back to the list" }),
        ).toHaveAttribute("href", LIST_HREF);
      }
    },
  );

  it("a 5xx on one member shows the Ref inside the panel", async () => {
    api.getGoGoPassMember.mockRejectedValue(
      httpFailure(500, "Member store is down", { "x-request-id": REF_ID }),
    );
    const user = userEvent.setup();
    renderPage();
    await user.click(
      await screen.findByRole("button", { name: "View somchai_dee_1" }),
    );
    const panel = await screen.findByRole("dialog", { name: "somchai_dee_1" });
    const alert = await within(panel).findByRole("alert");
    expect(alert).toHaveTextContent(
      "Could not load. The server had a problem.",
    );
    expect(alert.textContent).not.toContain(REF_ID);
    expect(panel.textContent).toContain(`Ref: ${REF_ID}`);
  });
});
