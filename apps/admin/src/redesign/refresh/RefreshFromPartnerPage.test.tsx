// @vitest-environment happy-dom
/**
 * Page 22 · Refresh from partner (#4207): one render test per drawn state
 * 1A to 1F, plus who may do what, the switch that turns Apply off, the month
 * guard and "Refresh these conversion IDs".
 *
 * The preview, the apply and the switch read are mocked per test, so each
 * board's state really renders.
 */
import React from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  FIXTURE_APPLY_DONE,
  FIXTURE_PREVIEW,
  FIXTURE_PREVIEW_NOTHING,
  FIXTURE_SUMMARY,
  apiFailure,
} from "./refreshFixtures";

const api = vi.hoisted(() => ({
  previewPartnerRefresh: vi.fn(),
  applyPartnerRefresh: vi.fn(),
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
}));

const perms = vi.hoisted(() => ({
  apiRole: "superadmin" as string,
  role: "super_admin" as string,
  isHq: true,
  denied: new Set<string>(),
}));

vi.mock("@/lib/api/moneyOperationsApi", async () => {
  const actual = await vi.importActual<
    typeof import("@/lib/api/moneyOperationsApi")
  >("@/lib/api/moneyOperationsApi");
  return {
    ...actual,
    previewPartnerRefresh: api.previewPartnerRefresh,
    applyPartnerRefresh: api.applyPartnerRefresh,
  };
});

vi.mock("@/lib/axios/client", () => ({ default: http }));

vi.mock("@/lib/api/featureStatusApi", async () => {
  const actual = await vi.importActual<
    typeof import("@/lib/api/featureStatusApi")
  >("@/lib/api/featureStatusApi");
  return {
    ...actual,
    useFeatureStatus: () => ({
      data: feature.data,
      isPending: false,
      isError: false,
      error: null,
      refetch: vi.fn(),
    }),
  };
});

vi.mock("@/hooks/usePermissions", () => ({
  usePermissions: () => ({
    can: (permission: string) => !perms.denied.has(permission),
    canMutateGlobal: perms.isHq,
    isHq: perms.isHq,
    apiRole: perms.apiRole,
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

import RefreshFromPartnerPage from "./RefreshFromPartnerPage";

const REASON = "Involve fixed the October approvals (ticket IA-88213).";

function renderPage() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>
      <RefreshFromPartnerPage />
    </QueryClientProvider>,
  );
}

/** Step 1 with October 2026 picked, then Preview changes. */
async function previewOctober(user: ReturnType<typeof userEvent.setup>) {
  await user.selectOptions(
    screen.getByRole("combobox", { name: "Month" }),
    "2026-10",
  );
  await user.click(screen.getByRole("button", { name: "Preview changes" }));
}

async function openConfirm(user: ReturnType<typeof userEvent.setup>) {
  await previewOctober(user);
  await user.click(
    await screen.findByRole("button", {
      name: "Apply refresh for October 2026",
    }),
  );
  return screen.findByRole("dialog");
}

beforeEach(() => {
  // 1 Nov 2026 12:00 in Bangkok. Only Date is faked, so userEvent still runs.
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-11-01T05:00:00.000Z"));
  perms.apiRole = "superadmin";
  perms.role = "super_admin";
  perms.isHq = true;
  perms.denied.clear();
  feature.data = [
    {
      key: "partner_reread",
      label: "Nightly partner re-read",
      enabled: true,
      whenOff:
        "Partner changes are not read again at night until it is back on.",
    },
  ];
  api.previewPartnerRefresh.mockResolvedValue(FIXTURE_PREVIEW);
  api.applyPartnerRefresh.mockResolvedValue(FIXTURE_APPLY_DONE);
  http.patch.mockResolvedValue({ data: { fetched: 1 } });
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.useRealTimers();
});

describe("RefreshFromPartnerPage: drawn states (#4207)", () => {
  it("before a preview > then step 1 is current and nothing can be applied yet", () => {
    renderPage();
    expect(
      screen.getByRole("heading", { level: 1, name: "Refresh from partner" }),
    ).toBeTruthy();
    const steps = screen.getByRole("list", {
      name: "Refresh from partner, steps",
    });
    expect(
      within(steps).getByRole("heading", { name: /Pick a month/ }),
    ).toBeTruthy();
    expect(
      within(steps).getByText(
        "The preview only reads from the partner. Nothing changes until you apply.",
      ),
    ).toBeTruthy();
    const partner = screen.getByRole("combobox", { name: "Partner" });
    expect(
      within(partner)
        .getAllByRole("option")
        .map((o) => o.textContent),
    ).toEqual(["Involve Asia"]);
    // The newest month is the server's own (UTC) month.
    expect(
      (screen.getByRole("combobox", { name: "Month" }) as HTMLSelectElement)
        .value,
    ).toBe("2026-11");
    expect(screen.queryByRole("button", { name: /Apply refresh/ })).toBeNull();
  });

  it("1A Refresh from partner", async () => {
    const user = userEvent.setup();
    renderPage();
    await previewOctober(user);

    expect(api.previewPartnerRefresh).toHaveBeenCalledWith("2026-10");
    expect(
      await screen.findByRole("heading", {
        name: /What Involve Asia reports now · October 2026/,
      }),
    ).toBeTruthy();
    const frame = (label: string) =>
      screen.getByText(label).parentElement?.textContent;
    expect(frame("Will become approved")).toBe(
      "Will become approved312conversionsCommission 14,880.40 THB; members can withdraw their share at once",
    );
    expect(frame("Other changes")).toBe(
      "Other changes53conversionsRejected or newly found",
    );
    expect(frame("Read from the partner")).toMatch(
      /^Read from the partner18,417rowsRead \d{2}\/\d{2}\/\d{4} · \d{2}:\d{2}$/,
    );

    const table = screen.getByRole("table", { name: "Changes" });
    const rows = within(table).getAllByRole("row");
    expect(rows.map((row) => row.textContent)).toEqual([
      "ChangeConversionsCommission",
      "Pending to Approved31214,880.40 THB",
      "Pending to Rejected411,920.00 THB",
      "NewNot stored yet12—",
    ]);
    expect(screen.getByText("Unchanged: 18,044")).toBeTruthy();
    expect(screen.getByText("Held, our checks decide: 5")).toBeTruthy();
    expect(
      screen.getByText("Skipped, would move a final status back: 3"),
    ).toBeTruthy();

    expect(
      screen.getByRole("button", { name: "Apply refresh for October 2026" }),
    ).toBeTruthy();
    expect(
      screen.getByText(
        "Statuses only move forward. In a month older than 4 months, only orders still open are touched.",
      ),
    ).toBeTruthy();
    expect(
      screen.getByRole("heading", { name: "Refresh these conversion IDs" }),
    ).toBeTruthy();
    // Step 3 is the current step once the preview is in.
    const current = screen
      .getByRole("list", { name: "Refresh from partner, steps" })
      .querySelector('[aria-current="step"]');
    expect(current?.textContent).toContain("Apply");
  });

  it("1B Confirm with a reason", async () => {
    const user = userEvent.setup();
    renderPage();
    const dialog = await openConfirm(user);

    expect(
      within(dialog).getByRole("heading", {
        name: "Apply the refresh for October 2026?",
      }),
    ).toBeTruthy();
    expect(
      within(dialog).getByText(
        "312 conversions become approved, with 14,880.40 THB commission; members can withdraw their share at once. 53 other changes. Partner: Involve Asia. Statuses move forward only, and members see the change at once.",
      ),
    ).toBeTruthy();
    expect(within(dialog).getByText("Saved to Platform activity")).toBeTruthy();
    const apply = within(dialog).getByRole("button", { name: "Apply refresh" });
    expect((apply as HTMLButtonElement).disabled).toBe(true);
    await user.type(within(dialog).getByRole("textbox"), REASON);
    expect((apply as HTMLButtonElement).disabled).toBe(false);
  });

  it("1B > given a reason under 10 characters > then it says so and sends nothing", async () => {
    const user = userEvent.setup();
    renderPage();
    const dialog = await openConfirm(user);
    await user.type(within(dialog).getByRole("textbox"), "checked");
    await user.click(
      within(dialog).getByRole("button", { name: "Apply refresh" }),
    );
    expect(within(dialog).getByRole("alert").textContent).toBe(
      "Write at least 10 characters, so Platform activity says what you checked.",
    );
    expect(api.applyPartnerRefresh).not.toHaveBeenCalled();
  });

  it("1C Applied", async () => {
    const user = userEvent.setup();
    renderPage();
    const dialog = await openConfirm(user);
    await user.type(within(dialog).getByRole("textbox"), REASON);
    await user.click(
      within(dialog).getByRole("button", { name: "Apply refresh" }),
    );

    await waitFor(() => {
      expect(screen.getByText("October 2026 refreshed")).toBeTruthy();
    });
    expect(api.applyPartnerRefresh).toHaveBeenCalledTimes(1);
    const body = api.applyPartnerRefresh.mock.calls[0][0];
    expect(body).toMatchObject({
      cohort: "2026-10",
      preview_token: "preview-oct-2026",
      reason: REASON,
      confirm: true,
    });
    expect(typeof body.idempotency_key).toBe("string");
    expect(body.idempotency_key.length).toBeGreaterThan(8);
    expect(
      screen.getByText(
        "18,417 rows read again, 3 skipped, would move a final status back. Saved in Platform activity.",
      ),
    ).toBeTruthy();
    expect(screen.queryByRole("dialog")).toBeNull();
    // The preview was used: Apply cannot run twice on it.
    expect(screen.queryByRole("button", { name: /Apply refresh/ })).toBeNull();
  });

  it("1C > given the server refuses > then its words show in the dialog, which stays open", async () => {
    api.applyPartnerRefresh.mockRejectedValue(
      apiFailure("That preview has expired. Preview the change again.", 409),
    );
    const user = userEvent.setup();
    renderPage();
    const dialog = await openConfirm(user);
    await user.type(within(dialog).getByRole("textbox"), REASON);
    await user.click(
      within(dialog).getByRole("button", { name: "Apply refresh" }),
    );
    await waitFor(() => {
      expect(within(dialog).getByRole("alert").textContent).toBe(
        "That preview has expired. Preview the change again.",
      );
    });
    expect(screen.getByRole("dialog")).toBeTruthy();
  });

  it("1C > given the server answered, a second try > then a new request id; given no answer > then the same one", async () => {
    api.applyPartnerRefresh
      .mockRejectedValueOnce(apiFailure("Try again in a moment.", 409))
      .mockRejectedValueOnce(new Error("Network Error"))
      .mockResolvedValueOnce(FIXTURE_APPLY_DONE);
    const user = userEvent.setup();
    renderPage();
    const dialog = await openConfirm(user);
    await user.type(within(dialog).getByRole("textbox"), REASON);
    const apply = within(dialog).getByRole("button", { name: "Apply refresh" });
    await user.click(apply);
    await within(dialog).findByText("Try again in a moment.");
    await user.click(apply);
    await within(dialog).findByText("Network Error");
    await user.click(apply);
    await screen.findByText("October 2026 refreshed");

    const keys = api.applyPartnerRefresh.mock.calls.map(
      ([body]) => body.idempotency_key,
    );
    expect(keys[1]).not.toBe(keys[0]);
    expect(keys[2]).toBe(keys[1]);
  });

  it("1C > given the partner could not be read during the apply > then a notice, not a success toast", async () => {
    api.applyPartnerRefresh.mockResolvedValue({
      ...FIXTURE_APPLY_DONE,
      ingested: 0,
      skipped_backwards: 0,
      partner_read_failed: true,
    });
    const user = userEvent.setup();
    renderPage();
    const dialog = await openConfirm(user);
    await user.type(within(dialog).getByRole("textbox"), REASON);
    await user.click(
      within(dialog).getByRole("button", { name: "Apply refresh" }),
    );
    expect(
      await screen.findByText("October 2026 refreshed in part"),
    ).toBeTruthy();
    expect(screen.queryByText("October 2026 refreshed")).toBeNull();
  });

  it("1D Reading the partner", async () => {
    api.previewPartnerRefresh.mockReturnValue(new Promise(() => {}));
    const user = userEvent.setup();
    renderPage();
    await previewOctober(user);

    expect(await screen.findByText("Reading the partner")).toBeTruthy();
    expect(
      screen.getByText(
        "Reading Involve Asia for October 2026. This takes about a minute.",
      ),
    ).toBeTruthy();
    expect(screen.getAllByRole("status").length).toBeGreaterThan(0);
    expect(screen.queryByRole("button", { name: /Apply refresh/ })).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Preview changes" }),
    ).toBeNull();
  });

  it("1E Nothing would change", async () => {
    api.previewPartnerRefresh.mockResolvedValue(FIXTURE_PREVIEW_NOTHING);
    const user = userEvent.setup();
    renderPage();
    await previewOctober(user);

    expect(await screen.findByText("Nothing would change")).toBeTruthy();
    expect(
      screen.getByText(
        "Involve Asia reports the same statuses we have for October 2026. 18,417 rows read.",
      ),
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Apply refresh/ })).toBeNull();

    await user.click(
      screen.getByRole("button", { name: "Pick another month" }),
    );
    expect(
      screen.getByRole("button", { name: "Preview changes" }),
    ).toBeTruthy();
    expect(screen.queryByText("Nothing would change")).toBeNull();
  });

  it("1F Partner could not be read", async () => {
    api.previewPartnerRefresh.mockRejectedValue(
      apiFailure("Involve did not answer in time.", 502),
    );
    const user = userEvent.setup();
    renderPage();
    await previewOctober(user);

    const alert = await screen.findByRole("alert");
    expect(within(alert).getByText("Could not load Involve Asia")).toBeTruthy();
    expect(
      within(alert).getByText(
        "Involve did not answer in time. Nothing was changed for October 2026.",
      ),
    ).toBeTruthy();

    api.previewPartnerRefresh.mockResolvedValue(FIXTURE_PREVIEW);
    await user.click(within(alert).getByRole("button", { name: "Try again" }));
    expect(api.previewPartnerRefresh).toHaveBeenLastCalledWith("2026-10");
    expect(
      await screen.findByRole("button", {
        name: "Apply refresh for October 2026",
      }),
    ).toBeTruthy();
  });
});

describe("RefreshFromPartnerPage: who may do what (#4207)", () => {
  it("a viewer (analyst@gogocash.co) > then the page loads with no edit or decision control", () => {
    perms.apiRole = "viewer";
    perms.role = "viewer";
    perms.denied.add("conversion:manage");
    renderPage();

    expect(
      screen.getByRole("heading", { level: 1, name: "Refresh from partner" }),
    ).toBeTruthy();
    expect(
      screen.getByRole("list", { name: "Refresh from partner, steps" }),
    ).toBeTruthy();
    expect(
      screen.getByText(
        "Reading the partner again needs head office access and permission to manage conversions.",
      ),
    ).toBeTruthy();
    expect(screen.queryAllByRole("button")).toHaveLength(0);
    expect(screen.queryAllByRole("combobox")).toHaveLength(0);
    expect(screen.queryAllByRole("textbox")).toHaveLength(0);
  });

  it("an approver > then preview, but Apply only for a Super Admin", async () => {
    perms.apiRole = "approver";
    perms.role = "admin";
    const user = userEvent.setup();
    renderPage();
    await previewOctober(user);

    expect(
      await screen.findByText("Only a Super Admin can apply."),
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Apply refresh/ })).toBeNull();
  });

  it("a Super Admin > then Apply, with who may apply said under it", async () => {
    const user = userEvent.setup();
    renderPage();
    await previewOctober(user);
    expect(
      await screen.findByText(
        "Only a Super Admin can apply. You give a reason first; it goes into Platform activity.",
      ),
    ).toBeTruthy();
  });

  it("given the preview is refused > then the server's words show", async () => {
    api.previewPartnerRefresh.mockRejectedValue(
      apiFailure("Insufficient role", 403),
    );
    const user = userEvent.setup();
    renderPage();
    await previewOctober(user);
    expect(
      await screen.findByText(
        "Insufficient role. Nothing was changed for October 2026.",
      ),
    ).toBeTruthy();
  });
});

describe("RefreshFromPartnerPage: Involve reconciliation off (#4207)", () => {
  it("given the preview says the switch is off > then the reason shows instead of Apply", async () => {
    api.previewPartnerRefresh.mockResolvedValue({
      ...FIXTURE_PREVIEW,
      summary: { ...FIXTURE_SUMMARY, enabled: false },
    });
    feature.data = [
      {
        key: "partner_reread",
        label: "Nightly partner re-read",
        enabled: false,
        whenOff:
          "Partner changes are not read again at night until it is back on.",
      },
    ];
    const user = userEvent.setup();
    renderPage();
    await previewOctober(user);

    expect(
      await screen.findByText("Switched off: Nightly partner re-read"),
    ).toBeTruthy();
    expect(
      screen.getByText(
        "Partner changes are not read again at night until it is back on. Apply waits until it is back on.",
      ),
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Apply refresh/ })).toBeNull();
  });

  it("given only the switch read says off > then Apply still hides", async () => {
    feature.data = [
      {
        key: "partner_reread",
        label: "Nightly partner re-read",
        enabled: false,
        whenOff: "",
      },
    ];
    const user = userEvent.setup();
    renderPage();
    await previewOctober(user);
    expect(
      await screen.findByText("Switched off: Nightly partner re-read"),
    ).toBeTruthy();
    expect(
      screen.getByText(
        "Involve reconciliation is switched off on this server. Apply waits until it is back on.",
      ),
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Apply refresh/ })).toBeNull();
  });

  it("given an older server with no switch read > then the preview's own word decides", async () => {
    feature.data = undefined;
    api.previewPartnerRefresh.mockResolvedValue({
      ...FIXTURE_PREVIEW,
      summary: { ...FIXTURE_SUMMARY, enabled: false },
    });
    const user = userEvent.setup();
    renderPage();
    await previewOctober(user);
    expect(
      await screen.findByText("Switched off: Involve reconciliation"),
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Apply refresh/ })).toBeNull();
  });
});

describe("RefreshFromPartnerPage: guards (#4207)", () => {
  it("given a new month after a preview > then the old preview goes, so Apply cannot name the wrong month", async () => {
    const user = userEvent.setup();
    renderPage();
    await previewOctober(user);
    await screen.findByRole("button", {
      name: "Apply refresh for October 2026",
    });

    await user.selectOptions(
      screen.getByRole("combobox", { name: "Month" }),
      "2026-09",
    );
    expect(screen.queryByRole("button", { name: /Apply refresh/ })).toBeNull();
    expect(screen.queryByText("Will become approved")).toBeNull();
  });

  it("given the preview stopped at its page cap > then the page says the apply reads further", async () => {
    api.previewPartnerRefresh.mockResolvedValue({
      ...FIXTURE_PREVIEW,
      summary: { ...FIXTURE_SUMMARY, truncated: true, pages_read: 40 },
    });
    const user = userEvent.setup();
    renderPage();
    await previewOctober(user);
    expect(
      await screen.findByText(
        "The preview stopped after 40 pages of Involve Asia rows. Applying reads up to 200 pages.",
      ),
    ).toBeTruthy();
  });

  it("Escape closes the confirm and focus returns to Apply", async () => {
    const user = userEvent.setup();
    renderPage();
    await openConfirm(user);
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement?.textContent).toBe(
      "Apply refresh for October 2026",
    );
    expect(api.applyPartnerRefresh).not.toHaveBeenCalled();
  });
});

describe("RefreshFromPartnerPage: Refresh these conversion IDs (#4207)", () => {
  it("reads each ID again, one at a time, and shows the server's words for one it cannot read", async () => {
    // The first ID fails: the second is still read.
    http.patch
      .mockRejectedValueOnce(apiFailure("Conversion not found", 404))
      .mockResolvedValueOnce({ data: { fetched: 1 } });
    const user = userEvent.setup();
    renderPage();
    const section = screen.getByRole("region", {
      name: "Refresh these conversion IDs",
    });
    await user.type(
      within(section).getByRole("textbox", {
        name: "Conversion IDs, one or many",
      }),
      "670041412 | 671101377",
    );
    await user.click(
      within(section).getByRole("button", { name: "Read these again" }),
    );

    const results = await within(section).findByRole("table", {
      name: "Read again",
    });
    await waitFor(() => {
      expect(within(results).getAllByRole("row")).toHaveLength(3);
    });
    expect(http.patch.mock.calls.map(([url]) => url)).toEqual([
      "/admin/update-conversion/670041412",
      "/admin/update-conversion/671101377",
    ]);
    const rows = within(results).getAllByRole("row").slice(1);
    expect(within(rows[0]).getByText("670041412")).toBeTruthy();
    expect(within(rows[0]).getByText("Not read")).toBeTruthy();
    expect(within(rows[0]).getByText("Conversion not found")).toBeTruthy();
    expect(within(rows[1]).getByText("671101377")).toBeTruthy();
    expect(within(rows[1]).getByText("Read again")).toBeTruthy();
    expect(
      within(rows[0]).getByRole("button", {
        name: "Copy conversion ID 670041412",
      }),
    ).toBeTruthy();
  });

  it("given something that is not an ID > then it says so and reads nothing", async () => {
    const user = userEvent.setup();
    renderPage();
    const section = screen.getByRole("region", {
      name: "Refresh these conversion IDs",
    });
    await user.type(
      within(section).getByRole("textbox", {
        name: "Conversion IDs, one or many",
      }),
      "670041412 67/00",
    );
    await user.click(
      within(section).getByRole("button", { name: "Read these again" }),
    );
    expect(
      within(section).getByText("Not a conversion ID: 67/00"),
    ).toBeTruthy();
    expect(http.patch).not.toHaveBeenCalled();
  });

  it("a viewer > then no way to read IDs again", () => {
    perms.apiRole = "viewer";
    perms.role = "viewer";
    perms.denied.add("conversion:manage");
    renderPage();
    expect(
      screen.queryByRole("region", { name: "Refresh these conversion IDs" }),
    ).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Read these again" }),
    ).toBeNull();
  });
});
