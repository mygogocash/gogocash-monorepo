// @vitest-environment happy-dom
/**
 * Platform activity redesign (#3959): one render test per drawn state 1A–1H,
 * plus the viewer permission gate.
 */
import React from "react";
import { QueryClientProvider } from "@tanstack/react-query";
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

import type { AdminV2ActivityListResponse } from "@gogocash/contracts";

const api = vi.hoisted(() => ({
  getPlatformActivity: vi.fn(),
  exportPlatformActivityCsv: vi.fn(),
  downloadPlatformActivityCsv: vi.fn(),
  getWithdraws: vi.fn(),
}));

const perms = vi.hoisted(() => ({
  role: "admin" as string,
  denied: new Set<string>(),
}));

vi.mock("@/lib/api/adminV2SharedApi", () => ({
  getPlatformActivity: api.getPlatformActivity,
}));

vi.mock("./exportActivity", () => ({
  exportPlatformActivityCsv: api.exportPlatformActivityCsv,
  downloadPlatformActivityCsv: api.downloadPlatformActivityCsv,
}));

vi.mock("@/lib/api", () => ({
  apiClient: { getWithdraws: api.getWithdraws },
}));

vi.mock("next-auth/react", () => ({
  useSession: () => ({
    data: {
      user: {
        email:
          perms.role === "viewer" ? "analyst@gogocash.co" : "admin@gogocash.co",
        role: perms.role,
        apiRole: perms.role === "viewer" ? "viewer" : "approver",
      },
    },
  }),
}));

vi.mock("@/hooks/usePermissions", () => ({
  usePermissions: () => ({
    can: (permission: string) => !perms.denied.has(permission),
    apiRole: perms.role === "viewer" ? "viewer" : "approver",
    role: perms.role,
  }),
}));

vi.mock("next/link", () => ({
  default: ({ children, href, ...props }: React.ComponentProps<"a">) => (
    <a href={String(href)} {...props}>
      {children}
    </a>
  ),
}));

vi.mock("@/utils/helper", () => ({
  pathImage: (src: string) => `/media/${src}`,
}));

// A viewer in Manila (review M1 on #5806): every time on this page is on the
// Bangkok clock, so its note says Bangkok time for this viewer too.
vi.mock("../viewerClock", () => ({
  readViewerClock: () => ({ zone: "Asia/Manila", offsetMinutes: -480 }),
}));

import { BANGKOK_TIME_NOTE } from "../format";
import { MANILA_NOTE } from "../testing/viewerZone";
import PlatformActivityPage, {
  PERSONAL_DATA_TAB_PERMISSION,
} from "./PlatformActivityPage";
import {
  FIXTURE_AGENT_READ,
  FIXTURE_BRAND_GROUP,
  FIXTURE_LIST,
  FIXTURE_PARTNER_REFRESH,
  FIXTURE_READ,
  FIXTURE_TIER_DELETED,
  FIXTURE_TOP_BRANDS,
  FIXTURE_TX_VIEWED_CONVERSION,
  FIXTURE_TX_VIEWED_WITHDRAWAL,
  FIXTURE_WAITING_CHANGES,
  FIXTURE_WITHDRAW,
  FIXTURE_WITHDRAW_ROW,
} from "./activityFixtures";

import { makeTestQueryClient } from "@/redesign/testing/appQueryClient";

function reply(
  data: AdminV2ActivityListResponse["data"],
): AdminV2ActivityListResponse {
  return { data, total: data.length, page: 1, limit: 25 };
}

function renderPage() {
  const client = makeTestQueryClient();
  return render(
    <QueryClientProvider client={client}>
      <PlatformActivityPage />
    </QueryClientProvider>,
  );
}

async function loaded() {
  await waitFor(() => {
    expect(api.getPlatformActivity).toHaveBeenCalled();
  });
  await act(async () => {});
}

beforeEach(() => {
  perms.role = "admin";
  perms.denied.clear();
  api.getPlatformActivity.mockResolvedValue(reply(FIXTURE_LIST));
  api.exportPlatformActivityCsv.mockResolvedValue("id,summary\n");
  api.getWithdraws.mockResolvedValue({
    data: [FIXTURE_WITHDRAW_ROW],
    total: 1,
  });
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("PlatformActivityPage: drawn states", () => {
  it("1A Platform activity, day by day", async () => {
    renderPage();
    await waitFor(() => {
      expect(screen.getByText("Changed the withdrawal fee")).toBeTruthy();
    });
    expect(
      screen.getByRole("heading", { level: 1, name: "Platform activity" }),
    ).toBeTruthy();
    expect(screen.getByText("Approved a withdrawal")).toBeTruthy();
    expect(screen.getAllByRole("heading", { level: 3 }).length).toBeGreaterThan(
      0,
    );
    // One zone note in the header; a row carries its time of day only, since
    // the day header above it already names the date.
    expect(screen.getAllByText(BANGKOK_TIME_NOTE)).toHaveLength(1);
    expect(screen.queryByText(MANILA_NOTE)).toBeNull();
    const rows = screen.getAllByRole("button", { name: /^Open / });
    expect(rows.length).toBeGreaterThan(0);
    for (const row of rows) {
      expect(row.textContent).not.toMatch(/\d{2}\/\d{2}\/\d{4}/);
      expect(row.textContent).toMatch(/\d{2}:\d{2}/);
    }
  });

  it("1B One change opened", async () => {
    const user = userEvent.setup();
    renderPage();
    await waitFor(() => {
      expect(
        screen.getByRole("button", { name: /Open Fee rate changed/i }),
      ).toBeTruthy();
    });
    await user.click(
      screen.getByRole("button", { name: /Open Fee rate changed/i }),
    );
    const panel = screen.getByRole("dialog", { name: "Fee rate changed" });
    expect(within(panel).getByText("system · TH: 5 % → 6 %")).toBeTruthy();
    expect(
      within(panel).getByRole("button", { name: "Close change" }),
    ).toBeTruthy();
  });

  it("1B the opened panel's Filed stamp is on the row's Bangkok clock, in every viewer zone (review M2 on #5806)", async () => {
    const user = userEvent.setup();
    renderPage();
    const row = await screen.findByRole("button", {
      name: /Open Fee rate changed/i,
    });
    // Occurred 10:15 UTC on 28/10: 17:15 in Bangkok, under the Bangkok day.
    expect(row.textContent).toContain("17:15");
    await user.click(row);
    const panel = screen.getByRole("dialog", { name: "Fee rate changed" });
    expect(within(panel).getByText("Filed 28/10/2026 · 17:15")).toBeTruthy();
  });

  it("1C Loading", () => {
    api.getPlatformActivity.mockReturnValue(new Promise(() => {}));
    renderPage();
    expect(screen.getByText("Loading platform activity")).toBeTruthy();
  });

  it("1D No changes for these filters, and Clear filters reads every change again", async () => {
    api.getPlatformActivity.mockImplementation(
      async (query: { q?: string; search?: string }) =>
        query.q || query.search ? reply([]) : reply(FIXTURE_LIST),
    );
    renderPage();
    await screen.findByText("Changed the withdrawal fee");
    const box = screen.getByRole("searchbox", { name: "Search activity" });
    fireEvent.change(box, { target: { value: "nothing like this" } });
    const clear = await screen.findByRole("button", { name: "Clear filters" });
    expect(screen.getByText("No changes for these filters")).toBeTruthy();
    clear.focus();
    fireEvent.click(clear);
    expect(box).toHaveValue("");
    expect(await screen.findByText("Changed the withdrawal fee")).toBeTruthy();
    expect(document.activeElement).not.toBe(document.body);
  });

  it("1D every filter set > Clear filters puts the search, Action, From, To, Person and Record ID back, and no read after it carries one (#5812 review r2, M1)", async () => {
    api.getPlatformActivity.mockImplementation(
      async (query: Record<string, unknown>) =>
        query.search ||
        query.action ||
        query.actor_id ||
        query.entity_id ||
        query.from ||
        query.to
          ? reply([])
          : reply(FIXTURE_LIST),
    );
    renderPage();
    await screen.findByText("Changed the withdrawal fee");
    fireEvent.click(screen.getByRole("button", { name: "More filters" }));
    const action = screen.getByRole("combobox", {
      name: "Action",
    }) as HTMLSelectElement;
    const firstAction = [...action.options].find((o) => o.value)?.value ?? "";
    expect(firstAction).not.toBe("");
    const fields = {
      search: screen.getByRole("searchbox", { name: "Search activity" }),
      from: screen.getByLabelText("From date"),
      to: screen.getByLabelText("To date"),
      person: screen.getByLabelText("Person who did it"),
      record: screen.getByLabelText("Record ID"),
    };
    fireEvent.change(action, { target: { value: firstAction } });
    fireEvent.change(fields.from, { target: { value: "2026-10-01" } });
    fireEvent.change(fields.to, { target: { value: "2026-10-31" } });
    fireEvent.change(fields.person, { target: { value: "admin-7" } });
    fireEvent.change(fields.record, { target: { value: "rec-9" } });
    fireEvent.change(fields.search, { target: { value: "fee" } });
    await waitFor(() =>
      expect(api.getPlatformActivity).toHaveBeenLastCalledWith(
        expect.objectContaining({
          search: "fee",
          action: firstAction,
          actor_id: "admin-7",
          entity_id: "rec-9",
          // #6547: the whole of each Bangkok day, never midnight UTC.
          from: "2026-09-30T17:00:00.000Z",
          to: "2026-10-31T16:59:59.999Z",
        }),
      ),
    );
    const clear = await screen.findByRole("button", { name: "Clear filters" });
    const readsBefore = api.getPlatformActivity.mock.calls.length;
    fireEvent.click(clear);
    expect(action).toHaveValue("");
    for (const field of Object.values(fields)) expect(field).toHaveValue("");
    expect(await screen.findByText("Changed the withdrawal fee")).toBeTruthy();
    // The unfiltered list may come from the cache; no read after the click
    // carries a filter, not even after the search's typing pause.
    await new Promise((resolve) => setTimeout(resolve, 400));
    for (const [query] of api.getPlatformActivity.mock.calls.slice(
      readsBefore,
    )) {
      expect(query).toEqual({ page: 1, limit: 25 });
    }
  });

  // One filter at a time: each one makes the list filtered, so the words say
  // so and Clear filters is offered (#5812 review r2, M1).
  it.each([
    ["the search", "Search activity", "fee"],
    ["Action", "Action", null],
    ["From", "From date", "2026-10-01"],
    ["To", "To date", "2026-10-31"],
    ["Person", "Person who did it", "admin-7"],
    ["Record ID", "Record ID", "rec-9"],
  ] as const)(
    "1D only %s set and nothing found > No changes for these filters, with Clear filters",
    async (_label, name, value) => {
      api.getPlatformActivity.mockResolvedValue(reply([]));
      renderPage();
      await screen.findByText("Nothing recorded yet");
      fireEvent.click(screen.getByRole("button", { name: "More filters" }));
      const field = (
        name === "Search activity"
          ? screen.getByRole("searchbox", { name })
          : screen.getByLabelText(name)
      ) as HTMLInputElement | HTMLSelectElement;
      const next =
        value ??
        [...(field as HTMLSelectElement).options].find((o) => o.value)?.value;
      fireEvent.change(field, { target: { value: next } });
      expect(
        await screen.findByText("No changes for these filters"),
      ).toBeTruthy();
      expect(screen.queryByText("Nothing recorded yet")).toBeNull();
      expect(
        screen.getByRole("button", { name: "Clear filters" }),
      ).toBeTruthy();
    },
  );

  it("1D with nothing filtered > says nothing is recorded yet, with no Clear filters that would change nothing (#5812 review M4)", async () => {
    api.getPlatformActivity.mockResolvedValue(reply([]));
    renderPage();
    expect(await screen.findByText("Nothing recorded yet")).toBeTruthy();
    expect(screen.queryByText("No changes for these filters")).toBeNull();
    expect(screen.queryByRole("button", { name: "Clear filters" })).toBeNull();
  });

  it("1E Could not load", async () => {
    api.getPlatformActivity.mockRejectedValue({
      response: { data: { message: "Activity store timed out" } },
    });
    renderPage();
    await waitFor(() => {
      expect(
        screen.getByText(/Could not load platform activity/i),
      ).toBeTruthy();
    });
    expect(screen.getByText("Activity store timed out")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
  });

  it("1F Views of personal data", async () => {
    const user = userEvent.setup();
    api.getPlatformActivity.mockImplementation(
      async (query: { include_reads?: boolean }) =>
        reply(
          query.include_reads
            ? [FIXTURE_READ]
            : FIXTURE_LIST.filter((e) => e.access_kind !== "read"),
        ),
    );
    renderPage();
    await waitFor(() => {
      expect(screen.getByText("Changed the withdrawal fee")).toBeTruthy();
    });
    await user.click(
      screen.getByRole("button", { name: "Views of personal data" }),
    );
    await waitFor(() => {
      expect(screen.getByText("Viewed a member's activity")).toBeTruthy();
    });
    expect(api.getPlatformActivity).toHaveBeenCalledWith(
      expect.objectContaining({ include_reads: true }),
    );
  });

  // The list keeps the last answer while the next loads. On a new tab that
  // answer is the other tab's, so its rows (none of them reads) are not this
  // tab's, and the page waits instead of saying nothing is recorded (#5812
  // review r3, M1).
  it("1F while Views of personal data reads > the loading rows, never 'Nothing recorded yet' from the Changes answer (#5812 review r3, M1)", async () => {
    let answer: (value: AdminV2ActivityListResponse) => void = () => {};
    api.getPlatformActivity.mockImplementation(
      (query: { include_reads?: boolean }) =>
        query.include_reads
          ? new Promise<AdminV2ActivityListResponse>((resolve) => {
              answer = resolve;
            })
          : Promise.resolve(
              reply(FIXTURE_LIST.filter((e) => e.access_kind !== "read")),
            ),
    );
    renderPage();
    await screen.findByText("Changed the withdrawal fee");
    fireEvent.click(
      screen.getByRole("button", { name: "Views of personal data" }),
    );
    await waitFor(() =>
      expect(api.getPlatformActivity).toHaveBeenLastCalledWith(
        expect.objectContaining({ include_reads: true }),
      ),
    );
    expect(screen.queryByText("Nothing recorded yet")).toBeNull();
    expect(screen.getByText("Loading platform activity")).toBeTruthy();
    await act(async () => answer(reply([FIXTURE_READ])));
    expect(await screen.findByText("Viewed a member's activity")).toBeTruthy();
    expect(screen.queryByText("Loading platform activity")).toBeNull();
  });

  it("1D Clear filters after a size picked while filtered > the loading rows while the unfiltered read is out, never 'Nothing recorded yet' (#5812 review r3, M1)", async () => {
    let answer: (value: AdminV2ActivityListResponse) => void = () => {};
    api.getPlatformActivity.mockImplementation(
      (query: { action?: string; search?: string; limit: number }) => {
        if (query.search) return Promise.resolve(reply([]));
        if (!query.action && query.limit === 50) {
          return new Promise<AdminV2ActivityListResponse>((resolve) => {
            answer = resolve;
          });
        }
        return Promise.resolve({
          ...reply(FIXTURE_LIST.filter((e) => e.access_kind !== "read")),
          total: 80,
          limit: query.limit,
        });
      },
    );
    renderPage();
    await screen.findByText("Changed the withdrawal fee");
    const actionBox = screen.getByRole("combobox", {
      name: "Action",
    }) as HTMLSelectElement;
    const ACTION_OPTION =
      [...actionBox.options].find((option) => option.value)?.value ?? "";
    expect(ACTION_OPTION).not.toBe("");
    fireEvent.change(actionBox, { target: { value: ACTION_OPTION } });
    await waitFor(() =>
      expect(api.getPlatformActivity).toHaveBeenLastCalledWith(
        expect.objectContaining({ action: ACTION_OPTION }),
      ),
    );
    const nav = await screen.findByRole("navigation", {
      name: "Platform activity pages",
    });
    fireEvent.change(within(nav).getByLabelText("Show"), {
      target: { value: "50" },
    });
    await waitFor(() =>
      expect(api.getPlatformActivity).toHaveBeenLastCalledWith(
        expect.objectContaining({ action: ACTION_OPTION, limit: 50 }),
      ),
    );
    fireEvent.change(
      screen.getByRole("searchbox", { name: "Search activity" }),
      {
        target: { value: "nothing like this" },
      },
    );
    fireEvent.click(
      await screen.findByRole("button", { name: "Clear filters" }),
    );
    await waitFor(() =>
      expect(api.getPlatformActivity).toHaveBeenLastCalledWith(
        expect.objectContaining({ action: undefined, limit: 50 }),
      ),
    );
    expect(screen.queryByText("Nothing recorded yet")).toBeNull();
    expect(screen.queryByText("No changes for these filters")).toBeNull();
    expect(screen.getByText("Loading platform activity")).toBeTruthy();
    expect(document.activeElement).not.toBe(document.body);
    await act(async () =>
      answer(reply(FIXTURE_LIST.filter((e) => e.access_kind !== "read"))),
    );
    expect(await screen.findByText("Changed the withdrawal fee")).toBeTruthy();
  });

  it("1F a read the browser agent made says via browser agent; a page's read does not (#5706 S17)", async () => {
    const user = userEvent.setup();
    api.getPlatformActivity.mockResolvedValue(
      reply([FIXTURE_AGENT_READ, FIXTURE_READ]),
    );
    renderPage();
    await loaded();
    await user.click(
      screen.getByRole("button", { name: "Views of personal data" }),
    );

    // The row's accessible name carries "via browser agent" too, so a screen
    // reader hears it, not only a sighted operator (#5706 review r1 L5).
    const agentRow = await screen.findByRole("button", {
      name: "Open Viewed the member list, via browser agent",
    });
    const pageRow = screen.getByRole("button", {
      name: "Open Viewed a member's activity",
    });
    expect(within(agentRow).getByText("via browser agent")).toBeTruthy();
    expect(within(pageRow).queryByText(/browser agent/i)).toBeNull();

    await user.click(agentRow);
    const agentPanel = await screen.findByRole("dialog", {
      name: "Viewed the member list",
    });
    expect(
      within(agentPanel).getByText("By admin@gogocash.co · via browser agent"),
    ).toBeTruthy();
    await user.click(
      within(agentPanel).getByRole("button", { name: "Close change" }),
    );

    await user.click(pageRow);
    const pagePanel = await screen.findByRole("dialog", {
      name: "Viewed a member's activity",
    });
    expect(within(pagePanel).getByText("By admin@gogocash.co")).toBeTruthy();
    expect(within(pagePanel).queryByText(/browser agent/i)).toBeNull();
  });

  it.each([
    [
      "the withdrawal it opened and its member",
      FIXTURE_TX_VIEWED_WITHDRAWAL,
      [
        ["Withdrawal ID", "Copy withdrawal ID 665f0c0ffee0000000000d01"],
        ["Member User ID", "Copy member User ID 665f0c0ffee0000000000003"],
      ],
    ],
    [
      "the conversion it opened and the people it names",
      FIXTURE_TX_VIEWED_CONVERSION,
      [
        ["Conversion ID", "Copy conversion ID 665f0c0ffee0000000000c02"],
        ["Person 1", "Copy person 1 ID 665f0c0ffee0000000000003"],
        ["Person 2", "Copy person 2 ID 665f0c0ffee0000000000a01"],
        ["Person 3", "Copy person 3 ID 665f0c0ffee0000000000005"],
      ],
    ],
  ] as const)(
    "1F an opened transaction's read shows %s (#5536)",
    async (_label, event, rows) => {
      const user = userEvent.setup();
      api.getPlatformActivity.mockResolvedValue(reply([event]));
      renderPage();
      await loaded();
      await user.click(
        screen.getByRole("button", { name: "Views of personal data" }),
      );
      await user.click(
        await screen.findByRole("button", { name: `Open ${event.summary}` }),
      );
      const panel = await screen.findByRole("dialog");
      expect(
        within(panel).getByRole("heading", { name: "Record opened" }),
      ).toBeTruthy();
      for (const [label, copy] of rows) {
        expect(within(panel).getByText(label)).toBeTruthy();
        expect(within(panel).getByRole("button", { name: copy })).toBeTruthy();
      }
      // The member is one of the record's people, not a block of its own.
      expect(
        within(panel).queryByRole("heading", { name: "Member" }),
      ).toBeNull();
    },
  );

  it("1G Brands linked to a group, opened", async () => {
    const user = userEvent.setup();
    api.getPlatformActivity.mockResolvedValue(reply([FIXTURE_BRAND_GROUP]));
    renderPage();
    await waitFor(() => {
      expect(
        screen.getByRole("button", { name: /Open Brands linked to a group/i }),
      ).toBeTruthy();
    });
    await user.click(
      screen.getByRole("button", { name: /Open Brands linked to a group/i }),
    );
    const panel = screen.getByRole("dialog");
    expect(
      within(panel).getByRole("heading", {
        level: 2,
        name: "Brands linked to a group",
      }),
    ).toBeTruthy();
    expect(within(panel).getByText("o-shopee-a")).toBeTruthy();
    expect(within(panel).getByText("TH")).toBeTruthy();
  });

  it("1H Top brands saved", async () => {
    const user = userEvent.setup();
    api.getPlatformActivity.mockResolvedValue(reply([FIXTURE_TOP_BRANDS]));
    renderPage();
    await waitFor(() => {
      expect(
        screen.getByRole("button", { name: /Open Top brands saved/i }),
      ).toBeTruthy();
    });
    await user.click(
      screen.getByRole("button", { name: /Open Top brands saved/i }),
    );
    const panel = screen.getByRole("dialog");
    expect(
      within(panel).getByRole("heading", {
        level: 2,
        name: "Top brands saved",
      }),
    ).toBeTruthy();
    expect(within(panel).getByRole("link", { name: "Shopee TH" })).toBeTruthy();
    expect(within(panel).getByRole("link", { name: "Lazada TH" })).toBeTruthy();
  });

  it("Esc closes the panel and returns focus to the opener", async () => {
    const user = userEvent.setup();
    renderPage();
    await waitFor(() => {
      expect(
        screen.getByRole("button", { name: /Open Fee rate changed/i }),
      ).toBeTruthy();
    });
    const opener = screen.getByRole("button", {
      name: /Open Fee rate changed/i,
    });
    await user.click(opener);
    expect(screen.getByRole("dialog")).toBeTruthy();
    await user.keyboard("{Escape}");
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });
    expect(document.activeElement).toBe(opener);
  });

  it("opens a withdrawal with amount calculation, User ID copy and slip", async () => {
    const user = userEvent.setup();
    api.getPlatformActivity.mockResolvedValue(reply([FIXTURE_WITHDRAW]));
    renderPage();
    await waitFor(() => {
      expect(
        screen.getByRole("button", {
          name: /Open Withdrawal status changed/i,
        }),
      ).toBeTruthy();
    });
    await user.click(
      screen.getByRole("button", { name: /Open Withdrawal status changed/i }),
    );
    const panel = await screen.findByRole("dialog");
    await waitFor(() => {
      expect(within(panel).getByText("Requested")).toBeTruthy();
    });
    expect(within(panel).getByText("To send")).toBeTruthy();
    expect(
      within(panel).getByRole("button", {
        name: /Copy member User ID 665f0c0ffee00000000000a1/,
      }),
    ).toBeTruthy();
    expect(within(panel).getByAltText("Payment slip")).toBeTruthy();
    expect(
      within(panel).getByRole("button", { name: "Save slip" }),
    ).toBeTruthy();
  });

  it("greys before/after when the server has not shipped changes[]", async () => {
    const user = userEvent.setup();
    api.getPlatformActivity.mockResolvedValue(reply([FIXTURE_WAITING_CHANGES]));
    renderPage();
    await waitFor(() => {
      expect(
        screen.getByRole("button", { name: /Open Category created/i }),
      ).toBeTruthy();
    });
    await user.click(
      screen.getByRole("button", { name: /Open Category created/i }),
    );
    expect(screen.getAllByText("Waiting on the server").length).toBeGreaterThan(
      0,
    );
  });
});

describe("PlatformActivityPage: the kit pager (#5707)", () => {
  it("reads 25 a page, shows the kit Pager with Show, and re-reads from page 1 at the size picked", async () => {
    api.getPlatformActivity.mockResolvedValue({
      ...reply(FIXTURE_LIST),
      total: 80,
    });
    renderPage();
    await loaded();
    expect(api.getPlatformActivity).toHaveBeenLastCalledWith(
      expect.objectContaining({ page: 1, limit: 25 }),
    );
    // The pager is drawn once the first read lands.
    const nav = await screen.findByRole("navigation", {
      name: "Platform activity pages",
    });
    expect(within(nav).getByText("Showing 1 to 25 of 80 results")).toBeTruthy();
    fireEvent.click(within(nav).getByRole("button", { name: "Next" }));
    await waitFor(() =>
      expect(api.getPlatformActivity).toHaveBeenLastCalledWith(
        expect.objectContaining({ page: 2, limit: 25 }),
      ),
    );
    fireEvent.change(within(nav).getByLabelText("Show"), {
      target: { value: "50" },
    });
    await waitFor(() =>
      expect(api.getPlatformActivity).toHaveBeenLastCalledWith(
        expect.objectContaining({ page: 1, limit: 50 }),
      ),
    );
  });

  it("re-reads at the size picked on page 1, where the list opens (#5812 review, H1)", async () => {
    api.getPlatformActivity.mockResolvedValue({
      ...reply(FIXTURE_LIST),
      total: 80,
    });
    renderPage();
    await loaded();
    expect(api.getPlatformActivity).toHaveBeenLastCalledWith(
      expect.objectContaining({ page: 1, limit: 25 }),
    );
    // The pager is drawn once the first read lands.
    const nav = await screen.findByRole("navigation", {
      name: "Platform activity pages",
    });
    fireEvent.change(within(nav).getByLabelText("Show"), {
      target: { value: "50" },
    });
    await waitFor(() =>
      expect(api.getPlatformActivity).toHaveBeenLastCalledWith(
        expect.objectContaining({ page: 1, limit: 50 }),
      ),
    );
    fireEvent.change(within(nav).getByLabelText("Show"), {
      target: { value: "10" },
    });
    await waitFor(() =>
      expect(api.getPlatformActivity).toHaveBeenLastCalledWith(
        expect.objectContaining({ page: 1, limit: 10 }),
      ),
    );
  });
});

describe("PlatformActivityPage: the pager after a bigger size (#5812 review r2, L4)", () => {
  it("Show 50 that leaves one page keeps the pager, so 10 or 25 can be picked again", async () => {
    api.getPlatformActivity.mockImplementation(
      async (query: { limit: number }) => ({
        ...reply(FIXTURE_LIST),
        total: 30,
        limit: query.limit,
      }),
    );
    renderPage();
    await loaded();
    // The pager is drawn once the first read lands.
    const nav = await screen.findByRole("navigation", {
      name: "Platform activity pages",
    });
    fireEvent.change(within(nav).getByLabelText("Show"), {
      target: { value: "50" },
    });
    await waitFor(() =>
      expect(api.getPlatformActivity).toHaveBeenLastCalledWith(
        expect.objectContaining({ page: 1, limit: 50 }),
      ),
    );
    const after = await screen.findByRole("navigation", {
      name: "Platform activity pages",
    });
    expect(
      within(after).getByText("Showing 1 to 30 of 30 results"),
    ).toBeTruthy();
    fireEvent.change(within(after).getByLabelText("Show"), {
      target: { value: "10" },
    });
    await waitFor(() =>
      expect(api.getPlatformActivity).toHaveBeenLastCalledWith(
        expect.objectContaining({ page: 1, limit: 10 }),
      ),
    );
  });
});

describe("PlatformActivityPage: placeholders (#5705)", () => {
  it("draws no line about change types that do not exist yet", async () => {
    api.getPlatformActivity.mockResolvedValue(reply([FIXTURE_WAITING_CHANGES]));
    renderPage();
    await waitFor(() => {
      expect(
        screen.getByRole("button", { name: /Open Category created/i }),
      ).toBeTruthy();
    });
    expect(screen.queryByText(/Extra change types/)).toBeNull();
  });
});

describe("PlatformActivityPage: permissions", () => {
  it("viewer (analyst@gogocash.co) loads with no Export, and personal tab follows users:view", async () => {
    perms.role = "viewer";
    renderPage();
    await waitFor(() => {
      expect(
        screen.getByRole("heading", { level: 1, name: "Platform activity" }),
      ).toBeTruthy();
    });
    expect(screen.queryByRole("button", { name: "Export" })).toBeNull();
    expect(
      screen.getByRole("button", { name: "Views of personal data" }),
    ).toBeTruthy();
  });

  it("hides Views of personal data without users:view", async () => {
    perms.denied.add(PERSONAL_DATA_TAB_PERMISSION);
    expect(PERSONAL_DATA_TAB_PERMISSION).toBe("users:view");
    renderPage();
    await loaded();
    expect(
      screen.queryByRole("button", { name: "Views of personal data" }),
    ).toBeNull();
  });

  it("shows the server's refusal words on a 403", async () => {
    api.getPlatformActivity.mockRejectedValue({
      response: {
        status: 403,
        data: { message: "This record is outside your assigned markets." },
      },
    });
    renderPage();
    await waitFor(() => {
      expect(
        screen.getByText("This record is outside your assigned markets."),
      ).toBeTruthy();
    });
  });

  it("Export calls GET /admin/activity/export for support+", async () => {
    const user = userEvent.setup();
    renderPage();
    await waitFor(() => {
      expect(screen.getByRole("button", { name: "Export" })).toBeTruthy();
    });
    await user.click(screen.getByRole("button", { name: "Export" }));
    await waitFor(() => {
      expect(api.exportPlatformActivityCsv).toHaveBeenCalled();
      expect(api.downloadPlatformActivityCsv).toHaveBeenCalled();
    });
  });

  it("hides the slip when withdraw:view is refused", async () => {
    perms.denied.add("withdraw:view");
    const user = userEvent.setup();
    api.getPlatformActivity.mockResolvedValue(reply([FIXTURE_WITHDRAW]));
    renderPage();
    await waitFor(() => {
      expect(
        screen.getByRole("button", {
          name: /Open Withdrawal status changed/i,
        }),
      ).toBeTruthy();
    });
    await user.click(
      screen.getByRole("button", { name: /Open Withdrawal status changed/i }),
    );
    await screen.findByRole("dialog");
    expect(api.getWithdraws).not.toHaveBeenCalled();
    expect(screen.queryByAltText("Payment slip")).toBeNull();
  });
});

describe("PlatformActivityPage: membership tier deletes (#4367)", () => {
  it("filters to deleted tiers and names the row under Members", async () => {
    const user = userEvent.setup();
    api.getPlatformActivity.mockImplementation(
      async (query: { action?: string }) =>
        reply(
          query.action === "membership_tier.deleted"
            ? [FIXTURE_TIER_DELETED]
            : FIXTURE_LIST,
        ),
    );
    renderPage();
    await loaded();

    await user.selectOptions(
      screen.getByRole("combobox", { name: "Action" }),
      "Members: Membership tier deleted",
    );

    await waitFor(() => {
      expect(api.getPlatformActivity).toHaveBeenLastCalledWith(
        expect.objectContaining({ action: "membership_tier.deleted", page: 1 }),
      );
    });
    const row = await screen.findByRole("button", {
      name: "Open Membership tier deleted",
    });
    expect(
      within(row).getByText('Deleted membership tier "Gold"'),
    ).toBeTruthy();
    expect(row.querySelector("[title]")?.getAttribute("title")).toBe("Members");
    expect(
      screen.queryByRole("button", { name: /Open Fee rate changed/i }),
    ).toBeNull();
  });
});

describe("PlatformActivityPage: Refresh from partner entries (#5211)", () => {
  it("filters to the partner re-reads' entries, files them under Money, and keeps each entry's own words", async () => {
    const user = userEvent.setup();
    api.getPlatformActivity.mockImplementation(
      async (query: { action?: string }) =>
        reply(
          query.action === "conversion.partner_refresh"
            ? [FIXTURE_PARTNER_REFRESH]
            : FIXTURE_LIST,
        ),
    );
    renderPage();
    await loaded();

    await user.selectOptions(
      screen.getByRole("combobox", { name: "Action" }),
      "Money: Refresh from partner",
    );

    await waitFor(() => {
      expect(api.getPlatformActivity).toHaveBeenLastCalledWith(
        expect.objectContaining({
          action: "conversion.partner_refresh",
          page: 1,
        }),
      );
    });
    // The month, the IDs and the outcome are in each entry's summary, so the
    // row and its name keep it rather than one label for every entry.
    const row = await screen.findByRole("button", {
      name: "Open Refreshing Involve conversions for 2026-09",
    });
    expect(
      within(row).getByText("Refreshing Involve conversions for 2026-09"),
    ).toBeTruthy();
    expect(row.querySelector("[title]")?.getAttribute("title")).toBe("Money");
    expect(
      screen.queryByRole("button", { name: /Open Fee rate changed/i }),
    ).toBeNull();
  });
});

describe("PlatformActivityPage: a11y names", () => {
  it("names search, action filter and more filters", async () => {
    renderPage();
    await loaded();
    expect(
      screen.getByRole("search", { name: "Search activity" }),
    ).toBeTruthy();
    expect(
      screen.getByRole("searchbox", { name: "Search activity" }),
    ).toBeTruthy();
    expect(screen.getByText("Action")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "More filters" }));
    expect(screen.getByLabelText("From date")).toBeTruthy();
    expect(screen.getByLabelText("Person who did it")).toBeTruthy();
    expect(screen.getByLabelText("Record ID")).toBeTruthy();
  });
});
