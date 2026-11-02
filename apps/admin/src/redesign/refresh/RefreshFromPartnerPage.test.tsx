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

import type { AdminFeatureKey } from "@/types/adminModules";

import {
  FIXTURE_APPLY_DONE,
  FIXTURE_PREVIEW,
  FIXTURE_PREVIEW_CAPPED,
  FIXTURE_PREVIEW_NOTHING,
  FIXTURE_SUMMARY,
  apiFailure,
  noAnswer,
  serverAnswer,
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
  /** Typed, so a misspelt switch key fails the typecheck here too (L5). */
  key: AdminFeatureKey;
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
  ready: true,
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
    ready: perms.ready,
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

const NO_ANSWER =
  "We did not hear back from the server. The refresh may still be running; check Platform activity before you apply again.";

/** Board 1B's words for FIXTURE_SUMMARY's 5 held rows (#5191 review M1). */
const HELD_5 =
  "5 held conversions go to our checks, which can release them with Involve Asia's status, so some can become approved. Their commission is not in this preview.";

/** The "Will become approved" foot's words for those 5 held rows. */
const HELD_5_FOOT = "Not counted here: 5 held, which can still become approved";

/** The request id each apply carried, in order. */
function applyKeys(): string[] {
  return api.applyPartnerRefresh.mock.calls.map(
    ([body]) => (body as { idempotency_key: string }).idempotency_key,
  );
}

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

/**
 * Text in the numbered steps (Apply's step), not in the IDs box below them,
 * which names the same switch when it is off.
 */
function findInSteps(text: string) {
  return waitFor(() =>
    within(
      screen.getByRole("list", { name: "Refresh from partner, steps" }),
    ).getByText(text),
  );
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
  perms.ready = true;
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
  // Reset, not clear: a test that stops early must not leave its queued
  // answers (mockResolvedValueOnce) for the next test to receive.
  vi.resetAllMocks();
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
      `Will become approved312conversionsCommission 14,880.40 THB; members can withdraw their share once it is payable. ${HELD_5_FOOT}`,
    );
    expect(frame("Other changes")).toBe(
      "Other changes53conversionsRejected or newly found",
    );
    expect(frame("Read from the partner")).toMatch(
      /^Read from the partner4,417rowsRead \d{2}\/\d{2}\/\d{4} · \d{2}:\d{2}$/,
    );

    const table = screen.getByRole("table", { name: "Changes" });
    const rows = within(table).getAllByRole("row");
    expect(rows.map((row) => row.textContent)).toEqual([
      "ChangeConversionsCommission",
      "Pending to Approved31214,880.40 THB",
      "Pending to Rejected411,920.00 THB",
      "NewNot stored yet12—Waiting on the server",
    ]);
    // The new rows' commission is not in the preview: greyed, never a guess.
    expect(within(rows[3]).getByText("Waiting on the server").textContent).toBe(
      "Waiting on the server",
    );
    expect(screen.getByText("Unchanged: 4,044")).toBeTruthy();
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
        `312 conversions become approved, with 14,880.40 THB commission; members can withdraw their share once it is payable. ${HELD_5} 53 other changes. Partner: Involve Asia. Statuses move forward only, and members see the change at once.`,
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
        "4,417 rows read again, 3 skipped, would move a final status back. Saved in Platform activity.",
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

  it("1C > given the server refused (the client's real rejection shape) > then the next press is still the same request id: only a new preview starts a new one", async () => {
    // A refusal stores nothing under the id, so the next press with it runs
    // as a fresh attempt would; a new id could only ever run a month twice.
    api.applyPartnerRefresh
      .mockRejectedValueOnce(apiFailure("Try again in a moment.", 409))
      .mockResolvedValueOnce(FIXTURE_APPLY_DONE);
    const user = userEvent.setup();
    renderPage();
    const dialog = await openConfirm(user);
    await user.type(within(dialog).getByRole("textbox"), REASON);
    const apply = within(dialog).getByRole("button", { name: "Apply refresh" });
    await user.click(apply);
    await within(dialog).findByText("Try again in a moment.");
    await user.click(apply);
    await screen.findByText("October 2026 refreshed");

    const keys = applyKeys();
    expect(keys).toHaveLength(2);
    expect(keys[1]).toBe(keys[0]);
  });

  it("1C > given a 524, then the server's 409 'still running' for the same request, then a press after it finished > then one request id throughout, and the first run's result shows", async () => {
    api.applyPartnerRefresh
      .mockRejectedValueOnce(
        serverAnswer(524, "<html><body>A timeout occurred</body></html>"),
      )
      .mockRejectedValueOnce(
        apiFailure(
          "This change is still running. Refresh in a moment to see the result.",
          409,
        ),
      )
      .mockResolvedValueOnce({
        ...FIXTURE_APPLY_DONE,
        replayed: true,
      });
    const user = userEvent.setup();
    renderPage();
    const dialog = await openConfirm(user);
    await user.type(within(dialog).getByRole("textbox"), REASON);
    const apply = within(dialog).getByRole("button", { name: "Apply refresh" });
    await user.click(apply);
    await waitFor(() => {
      expect(within(dialog).getByRole("alert").textContent).toBe(NO_ANSWER);
    });
    await user.click(apply);
    await waitFor(() => {
      expect(within(dialog).getByRole("alert").textContent).toBe(
        "This refresh is still running on the server. Keep this page open and press Apply refresh again when it finishes to see its result. It is the same request, so it does not run twice.",
      );
    });
    await user.click(apply);
    expect(
      await screen.findByText("October 2026 was already refreshed"),
    ).toBeTruthy();

    const keys = applyKeys();
    expect(keys).toHaveLength(3);
    expect(new Set(keys).size).toBe(1);
  });

  it("1C > given a 500 (the admin server lost the API mid-run) > then the retry is the same request id, so the server replays it", async () => {
    api.applyPartnerRefresh
      .mockRejectedValueOnce(apiFailure("Internal server error", 500))
      .mockResolvedValueOnce({ ...FIXTURE_APPLY_DONE, replayed: true });
    const user = userEvent.setup();
    renderPage();
    const dialog = await openConfirm(user);
    await user.type(within(dialog).getByRole("textbox"), REASON);
    const apply = within(dialog).getByRole("button", { name: "Apply refresh" });
    await user.click(apply);
    await within(dialog).findByText(
      "Internal server error. Part of the month may already be refreshed; check Platform activity before you apply again.",
    );
    await user.click(apply);
    await screen.findByText("October 2026 was already refreshed");
    const keys = applyKeys();
    expect(keys).toHaveLength(2);
    expect(keys[1]).toBe(keys[0]);
  });

  it("1C > given a proxy's 408 > then the no-answer words, never 'Nothing was written'", async () => {
    api.applyPartnerRefresh.mockRejectedValueOnce(
      serverAnswer(408, "<html><body>408 Request Timeout</body></html>"),
    );
    const user = userEvent.setup();
    renderPage();
    const dialog = await openConfirm(user);
    await user.type(within(dialog).getByRole("textbox"), REASON);
    await user.click(
      within(dialog).getByRole("button", { name: "Apply refresh" }),
    );
    await waitFor(() => {
      expect(within(dialog).getByRole("alert").textContent).toBe(NO_ANSWER);
    });
  });

  it("1C > given no answer > then it says the refresh may still be running, never that nothing was written, and the retry is the same request id", async () => {
    api.applyPartnerRefresh
      .mockRejectedValueOnce(noAnswer())
      .mockResolvedValueOnce(FIXTURE_APPLY_DONE);
    const user = userEvent.setup();
    renderPage();
    const dialog = await openConfirm(user);
    await user.type(within(dialog).getByRole("textbox"), REASON);
    const apply = within(dialog).getByRole("button", { name: "Apply refresh" });
    await user.click(apply);
    await waitFor(() => {
      expect(within(dialog).getByRole("alert").textContent).toBe(NO_ANSWER);
    });
    await user.click(apply);
    await screen.findByText("October 2026 refreshed");

    const keys = applyKeys();
    expect(keys).toHaveLength(2);
    expect(keys[1]).toBe(keys[0]);
  });

  it("1C > given a gateway timeout with an HTML body > then the same words and the same request id", async () => {
    api.applyPartnerRefresh
      .mockRejectedValueOnce(
        serverAnswer(504, "<html><body>504 Gateway Time-out</body></html>"),
      )
      .mockResolvedValueOnce(FIXTURE_APPLY_DONE);
    const user = userEvent.setup();
    renderPage();
    const dialog = await openConfirm(user);
    await user.type(within(dialog).getByRole("textbox"), REASON);
    const apply = within(dialog).getByRole("button", { name: "Apply refresh" });
    await user.click(apply);
    await waitFor(() => {
      expect(within(dialog).getByRole("alert").textContent).toBe(NO_ANSWER);
    });
    await user.click(apply);
    await screen.findByText("October 2026 refreshed");
    const keys = applyKeys();
    expect(keys[1]).toBe(keys[0]);
  });

  it("1C > given no answer, then Cancel and Apply again > then still the same request id, so the server replays it", async () => {
    api.applyPartnerRefresh
      .mockRejectedValueOnce(noAnswer())
      .mockResolvedValueOnce(FIXTURE_APPLY_DONE);
    const user = userEvent.setup();
    renderPage();
    let dialog = await openConfirm(user);
    await user.type(within(dialog).getByRole("textbox"), REASON);
    await user.click(
      within(dialog).getByRole("button", { name: "Apply refresh" }),
    );
    await within(dialog).findByText(NO_ANSWER);
    await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await user.click(
      screen.getByRole("button", { name: "Apply refresh for October 2026" }),
    );
    dialog = await screen.findByRole("dialog");
    // Reopening starts clean: the last error does not linger.
    expect(within(dialog).queryByRole("alert")).toBeNull();
    await user.type(within(dialog).getByRole("textbox"), REASON);
    await user.click(
      within(dialog).getByRole("button", { name: "Apply refresh" }),
    );
    await screen.findByText("October 2026 refreshed");
    const keys = applyKeys();
    expect(keys).toHaveLength(2);
    expect(keys[1]).toBe(keys[0]);
  });

  it("1C > given a new preview after an apply > then a new request id", async () => {
    const user = userEvent.setup();
    renderPage();
    let dialog = await openConfirm(user);
    await user.type(within(dialog).getByRole("textbox"), REASON);
    await user.click(
      within(dialog).getByRole("button", { name: "Apply refresh" }),
    );
    await screen.findByText("October 2026 refreshed");
    api.previewPartnerRefresh.mockResolvedValue({
      ...FIXTURE_PREVIEW,
      preview_token: "preview-oct-2026-second",
    });
    dialog = await openConfirm(user);
    await user.type(within(dialog).getByRole("textbox"), REASON);
    await user.click(
      within(dialog).getByRole("button", { name: "Apply refresh" }),
    );
    await waitFor(() => {
      expect(api.applyPartnerRefresh).toHaveBeenCalledTimes(2);
    });
    const keys = applyKeys();
    expect(keys[1]).not.toBe(keys[0]);
    expect(api.applyPartnerRefresh.mock.calls[1][0].preview_token).toBe(
      "preview-oct-2026-second",
    );
  });

  it("1C > given a replay of a partial run > then the amber notice, never the success toast", async () => {
    api.applyPartnerRefresh.mockResolvedValue({
      ...FIXTURE_APPLY_DONE,
      replayed: true,
      partner_read_failed: true,
      failed_rows: 40,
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
    expect(screen.queryByText(/already refreshed/)).toBeNull();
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
    expect(
      screen.getByText("Reading the partner").closest('[role="status"]'),
    ).not.toBeNull();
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
        "Involve Asia reports the same statuses we have for October 2026. 4,417 rows read.",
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

  it("1E > given rows skipped because they would move a final status back > then 'Nothing would move forward', never that the statuses match, and the quiet line says what was skipped", async () => {
    api.previewPartnerRefresh.mockResolvedValue({
      ...FIXTURE_PREVIEW_NOTHING,
      summary: {
        ...FIXTURE_PREVIEW_NOTHING.summary,
        unchanged: 18414,
        skipped_backwards: 3,
      },
    });
    const user = userEvent.setup();
    renderPage();
    await previewOctober(user);

    expect(await screen.findByText("Nothing would move forward")).toBeTruthy();
    expect(
      screen.getByText(
        "No status would move forward for October 2026. 4,417 rows read.",
      ),
    ).toBeTruthy();
    expect(screen.queryByText(/reports the same statuses/)).toBeNull();
    expect(screen.getByText("Unchanged: 18,414")).toBeTruthy();
    expect(
      screen.getByText("Skipped, would move a final status back: 3"),
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Apply refresh/ })).toBeNull();
  });

  it("1E > given only held rows differ > then the report with Apply, since the apply passes them to our checks", async () => {
    api.previewPartnerRefresh.mockResolvedValue({
      ...FIXTURE_PREVIEW_NOTHING,
      summary: {
        ...FIXTURE_PREVIEW_NOTHING.summary,
        unchanged: 18412,
        held_rows: 5,
      },
    });
    const user = userEvent.setup();
    renderPage();
    await previewOctober(user);

    expect(
      await screen.findByRole("button", {
        name: "Apply refresh for October 2026",
      }),
    ).toBeTruthy();
    expect(screen.queryByText("Nothing would change")).toBeNull();
    expect(screen.getByText("Held, our checks decide: 5")).toBeTruthy();
  });

  it("1F > Pick another month > then back to the month box, with focus on Preview changes", async () => {
    api.previewPartnerRefresh.mockRejectedValue(
      apiFailure("cohort must be a month on or before 2026-11", 400),
    );
    const user = userEvent.setup();
    renderPage();
    await previewOctober(user);
    await screen.findByRole("alert");

    await user.click(
      screen.getByRole("button", { name: "Pick another month" }),
    );
    expect(screen.queryByRole("alert")).toBeNull();
    const month = screen.getByRole("combobox", {
      name: "Month",
    }) as HTMLSelectElement;
    expect(month.value).toBe("2026-10");
    await waitFor(() =>
      expect(document.activeElement).toBe(
        screen.getByRole("button", { name: "Preview changes" }),
      ),
    );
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
      await findInSteps("Switched off: Nightly partner re-read"),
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
      await findInSteps("Switched off: Nightly partner re-read"),
    ).toBeTruthy();
    expect(
      screen.getByText(
        "Involve reconciliation is switched off on this server. Apply waits until it is back on.",
      ),
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Apply refresh/ })).toBeNull();
  });

  it("an approver, with the switch off > then the switch-off reason, not who may apply", async () => {
    perms.apiRole = "approver";
    perms.role = "admin";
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
      await findInSteps("Switched off: Nightly partner re-read"),
    ).toBeTruthy();
    expect(
      screen.getByText(
        "Partner changes are not read again at night until it is back on. Apply waits until it is back on.",
      ),
    ).toBeTruthy();
    expect(screen.queryByText("Only a Super Admin can apply.")).toBeNull();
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
      await findInSteps("Switched off: Involve reconciliation"),
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Apply refresh/ })).toBeNull();
  });
});

describe("RefreshFromPartnerPage: one switch stops every partner re-read (founder, 2 Nov)", () => {
  /** The IDs box, its field and its button. */
  function idsBox() {
    const section = screen.getByRole("region", {
      name: "Refresh these conversion IDs",
    });
    return {
      section,
      field: within(section).getByRole("textbox", {
        name: "Conversion IDs, one or many",
      }) as HTMLInputElement,
      button: within(section).getByRole("button", {
        name: "Read these again",
      }) as HTMLButtonElement,
    };
  }

  it("given the switch read says off > then the IDs box is greyed with the reason Apply shows, and reads nothing", async () => {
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
    const { section, field, button } = idsBox();
    expect(field.disabled).toBe(true);
    expect(button.disabled).toBe(true);
    expect(
      within(section).getByText("Switched off: Nightly partner re-read"),
    ).toBeTruthy();
    expect(
      within(section).getByText(
        "Partner changes are not read again at night until it is back on. Reading these IDs again waits until it is back on.",
      ),
    ).toBeTruthy();
    await user.click(button);
    expect(http.patch).not.toHaveBeenCalled();
  });

  it("given the switch read says off with no words > then the page's own reason, as Apply says it", () => {
    feature.data = [
      {
        key: "partner_reread",
        label: "Nightly partner re-read",
        enabled: false,
        whenOff: "",
      },
    ];
    renderPage();
    const { section } = idsBox();
    expect(
      within(section).getByText(
        "Involve reconciliation is switched off on this server. Reading these IDs again waits until it is back on.",
      ),
    ).toBeTruthy();
  });

  it("given only the preview says off > then the IDs box greys as Apply hides", async () => {
    feature.data = undefined;
    api.previewPartnerRefresh.mockResolvedValue({
      ...FIXTURE_PREVIEW,
      summary: { ...FIXTURE_SUMMARY, enabled: false },
    });
    const user = userEvent.setup();
    renderPage();
    expect(idsBox().field.disabled).toBe(false);
    await previewOctober(user);
    // Apply's step and the IDs box both say it.
    await waitFor(() =>
      expect(
        screen.getAllByText("Switched off: Involve reconciliation"),
      ).toHaveLength(2),
    );
    const { section, field, button } = idsBox();
    expect(field.disabled).toBe(true);
    expect(button.disabled).toBe(true);
    expect(
      within(section).getByText("Switched off: Involve reconciliation"),
    ).toBeTruthy();
  });

  it("given the switch is on > then the IDs box is not greyed and says nothing about a switch", () => {
    renderPage();
    const { section, field, button } = idsBox();
    expect(field.disabled).toBe(false);
    expect(button.disabled).toBe(false);
    expect(within(section).queryByText(/Switched off/)).toBeNull();
  });

  it("given the switch goes off while IDs are being read > then the batch stops before the next ID", async () => {
    feature.data = undefined;
    let release: (value: unknown) => void = () => {};
    http.patch.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          release = resolve;
        }),
    );
    api.previewPartnerRefresh.mockResolvedValue({
      ...FIXTURE_PREVIEW,
      summary: { ...FIXTURE_SUMMARY, enabled: false },
    });
    const user = userEvent.setup();
    renderPage();
    const { field, button } = idsBox();
    await user.type(field, "670041412 | 671101377 | 672000001");
    await user.click(button);
    await previewOctober(user);
    await waitFor(() => expect(idsBox().field.disabled).toBe(true));
    release({ data: { fetched: 1 } });
    const { section } = idsBox();
    expect(
      await within(section).findByText(
        "Stopped: Involve reconciliation is switched off. 1 of 3 IDs read again; the rest were not read.",
      ),
    ).toBeTruthy();
    expect(http.patch.mock.calls.map(([url]) => url)).toEqual([
      "/admin/update-conversion/670041412",
    ]);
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

  it("given the preview stopped at its page cap > then the frames and the confirm give the counts as the first rows' only, and say the apply reads further (M1)", async () => {
    // The board's 18,417-row month: the server previews 50 pages of 100 rows.
    api.previewPartnerRefresh.mockResolvedValue(FIXTURE_PREVIEW_CAPPED);
    const user = userEvent.setup();
    renderPage();
    await previewOctober(user);
    const capWords =
      "The preview stopped after the first 5,000 rows (50 pages) from Involve Asia. Applying reads up to 500 pages, so it may approve more conversions and move more commission than the preview shows.";
    expect(await screen.findByText(capWords)).toBeTruthy();
    const frame = (label: string) =>
      screen.getByText(label).parentElement?.textContent;
    expect(frame("Will become approved")).toBe(
      `Will become approved312conversionsin the first 5,000 rowsCommission 14,880.40 THB in those rows; members can withdraw their share once it is payable. ${HELD_5_FOOT}`,
    );
    expect(frame("Other changes")).toBe(
      "Other changes53conversionsin the first 5,000 rowsRejected or newly found",
    );
    expect(frame("Read from the partner")).toMatch(
      /^Read from the partner5,000rowsthe first 50 pages onlyRead \d{2}\/\d{2}\/\d{4} · \d{2}:\d{2}$/,
    );
    // The table's counts are the first rows' too, and its name says so.
    expect(
      screen.getByRole("table", { name: "Changes in the first 5,000 rows" }),
    ).toBeTruthy();

    // The dialog is where the Super Admin decides: the cap is said there too.
    await user.click(
      screen.getByRole("button", { name: "Apply refresh for October 2026" }),
    );
    const dialog = await screen.findByRole("dialog");
    expect(
      within(dialog).getByText(
        `${capWords} In those rows, 312 conversions become approved, with 14,880.40 THB commission; members can withdraw their share once it is payable. ${HELD_5} 53 other changes. Partner: Involve Asia. Statuses move forward only, and members see the change at once.`,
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
  it("reads each ID again, one at a time, and says why for one it cannot read", async () => {
    // The first ID fails as the route really fails it (an unknown ID is a
    // plain server error, sanitised to 500): the second is still read.
    http.patch
      .mockRejectedValueOnce(apiFailure("Internal server error", 500))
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
    expect(
      within(rows[0]).getByText(
        "Involve Asia has no such conversion, or could not read it.",
      ),
    ).toBeTruthy();
    expect(rows[0].textContent).not.toMatch(/Internal server error/);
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

  it("given IDs being read when Preview changes is pressed > then every ID is still read and its result kept", async () => {
    let release: (value: unknown) => void = () => {};
    http.patch
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            release = resolve;
          }),
      )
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
    // While the IDs run, the button cannot start a second batch.
    expect(
      (
        within(section).getByRole("button", {
          name: "Read these again",
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(true);
    await previewOctober(user);
    await screen.findByRole("button", {
      name: "Apply refresh for October 2026",
    });
    release({ data: { fetched: 1 } });
    await waitFor(() => expect(http.patch).toHaveBeenCalledTimes(2));
    const box = screen.getByRole("region", {
      name: "Refresh these conversion IDs",
    });
    const table = await within(box).findByRole("table", {
      name: "Read again",
    });
    await waitFor(() => {
      expect(within(table).getAllByRole("row")).toHaveLength(3);
    });
    expect(
      (
        within(box).getByRole("textbox", {
          name: "Conversion IDs, one or many",
        }) as HTMLInputElement
      ).value,
    ).toBe("670041412 | 671101377");
  });

  it("given a second batch > then the first batch's results go as soon as it starts, never mixed with the new IDs", async () => {
    const user = userEvent.setup();
    renderPage();
    const section = screen.getByRole("region", {
      name: "Refresh these conversion IDs",
    });
    const box = within(section).getByRole("textbox", {
      name: "Conversion IDs, one or many",
    });
    await user.type(box, "670041412 | 671101377");
    await user.click(
      within(section).getByRole("button", { name: "Read these again" }),
    );
    const first = await within(section).findByRole("table", {
      name: "Read again",
    });
    await waitFor(() => {
      expect(within(first).getAllByRole("row")).toHaveLength(3);
    });

    http.patch.mockReturnValueOnce(new Promise(() => {}));
    await user.clear(box);
    await user.type(box, "680000001");
    await user.click(
      within(section).getByRole("button", { name: "Read these again" }),
    );
    expect(await within(section).findByText("Reading 0 of 1…")).toBeTruthy();
    expect(
      within(section).queryByRole("table", { name: "Read again" }),
    ).toBeNull();
    expect(within(section).queryByText("670041412")).toBeNull();
  });

  it("given nothing would change (1E) > then the IDs box is still there", async () => {
    api.previewPartnerRefresh.mockResolvedValue(FIXTURE_PREVIEW_NOTHING);
    const user = userEvent.setup();
    renderPage();
    await previewOctober(user);
    await screen.findByText("Nothing would change");
    expect(
      screen.getByRole("region", { name: "Refresh these conversion IDs" }),
    ).toBeTruthy();
  });
});

describe("RefreshFromPartnerPage: review round 1 (#4207)", () => {
  it("an Editor (API rank support) holding conversion:manage > then no Preview and no IDs box: the server would refuse both", () => {
    perms.apiRole = "support";
    perms.role = "editor";
    renderPage();
    expect(
      screen.queryByRole("button", { name: "Preview changes" }),
    ).toBeNull();
    expect(
      screen.queryByRole("region", { name: "Refresh these conversion IDs" }),
    ).toBeNull();
    expect(
      screen.getByText(
        "Reading the partner again needs head office access and permission to manage conversions.",
      ),
    ).toBeTruthy();
  });

  it("while the session loads > then a loading block, not the no-access sentence or the form", () => {
    perms.ready = false;
    perms.apiRole = "viewer";
    perms.role = "viewer";
    renderPage();
    expect(
      screen.getByRole("heading", { level: 1, name: "Refresh from partner" }),
    ).toBeTruthy();
    expect(screen.getByText("Loading your access")).toBeTruthy();
    expect(
      screen.queryByText(
        "Reading the partner again needs head office access and permission to manage conversions.",
      ),
    ).toBeNull();
    expect(screen.queryByRole("combobox", { name: "Month" })).toBeNull();
  });

  it("given a preview with no token > then Apply is drawn but cannot be pressed", async () => {
    api.previewPartnerRefresh.mockResolvedValue({
      ...FIXTURE_PREVIEW,
      preview_token: undefined,
    });
    const user = userEvent.setup();
    renderPage();
    await previewOctober(user);
    const apply = await screen.findByRole("button", {
      name: "Apply refresh for October 2026",
    });
    expect((apply as HTMLButtonElement).disabled).toBe(true);
  });

  it("given a partial apply, then a new preview > then the old notice goes", async () => {
    api.applyPartnerRefresh.mockResolvedValue({
      ...FIXTURE_APPLY_DONE,
      partner_read_failed: true,
    });
    const user = userEvent.setup();
    renderPage();
    const dialog = await openConfirm(user);
    await user.type(within(dialog).getByRole("textbox"), REASON);
    await user.click(
      within(dialog).getByRole("button", { name: "Apply refresh" }),
    );
    await screen.findByText("October 2026 refreshed in part");
    // October is still picked: Preview changes alone, no month change.
    await user.click(screen.getByRole("button", { name: "Preview changes" }));
    await screen.findByRole("button", {
      name: "Apply refresh for October 2026",
    });
    expect(screen.queryByText("October 2026 refreshed in part")).toBeNull();
  });

  it("given a partial apply, then another month picked > then the old notice goes with it", async () => {
    api.applyPartnerRefresh.mockResolvedValue({
      ...FIXTURE_APPLY_DONE,
      partner_read_failed: true,
    });
    const user = userEvent.setup();
    renderPage();
    const dialog = await openConfirm(user);
    await user.type(within(dialog).getByRole("textbox"), REASON);
    await user.click(
      within(dialog).getByRole("button", { name: "Apply refresh" }),
    );
    await screen.findByText("October 2026 refreshed in part");
    await user.selectOptions(
      screen.getByRole("combobox", { name: "Month" }),
      "2026-09",
    );
    expect(screen.queryByText("October 2026 refreshed in part")).toBeNull();
    expect(api.previewPartnerRefresh).toHaveBeenCalledTimes(1);
  });

  it("while the apply runs > then Escape does not close the dialog", async () => {
    api.applyPartnerRefresh.mockReturnValue(new Promise(() => {}));
    const user = userEvent.setup();
    renderPage();
    const dialog = await openConfirm(user);
    await user.type(within(dialog).getByRole("textbox"), REASON);
    await user.click(
      within(dialog).getByRole("button", { name: "Apply refresh" }),
    );
    await waitFor(() => {
      expect(dialog.getAttribute("aria-busy")).toBe("true");
    });
    await user.keyboard("{Escape}");
    expect(screen.getByRole("dialog")).toBeTruthy();
  });

  it("the Sample data chip > shown only when no real API is set", () => {
    vi.stubEnv("NEXT_PUBLIC_API_URL", "");
    renderPage();
    expect(screen.getByText("Sample data")).toBeTruthy();
    cleanup();
    vi.stubEnv("NEXT_PUBLIC_API_URL", "https://api.example.test");
    renderPage();
    expect(screen.queryByText("Sample data")).toBeNull();
    vi.unstubAllEnvs();
  });
});

describe("RefreshFromPartnerPage: focus and announcements (#4207)", () => {
  async function applyWith(
    user: ReturnType<typeof userEvent.setup>,
    result: unknown,
  ) {
    api.applyPartnerRefresh.mockResolvedValue(result);
    const dialog = await openConfirm(user);
    await user.type(within(dialog).getByRole("textbox"), REASON);
    await user.click(
      within(dialog).getByRole("button", { name: "Apply refresh" }),
    );
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  }

  it("when the session finishes loading > then the page draws the form but does not take focus", async () => {
    perms.ready = false;
    const client = new QueryClient({
      defaultOptions: {
        queries: { retry: false },
        mutations: { retry: false },
      },
    });
    const tree = () => (
      <QueryClientProvider client={client}>
        <RefreshFromPartnerPage />
      </QueryClientProvider>
    );
    const { rerender } = render(tree());
    perms.ready = true;
    rerender(tree());
    expect(
      await screen.findByRole("button", { name: "Preview changes" }),
    ).toBeTruthy();
    expect(document.activeElement).toBe(document.body);
  });

  it("given a partial apply > then the notice is a status, and focus moves to it", async () => {
    const user = userEvent.setup();
    renderPage();
    await applyWith(user, {
      ...FIXTURE_APPLY_DONE,
      partner_read_failed: true,
    });
    const title = await screen.findByText("October 2026 refreshed in part");
    const notice = title.closest('[role="status"]');
    expect(notice).not.toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(notice));
  });

  it("given a refused apply > then the notice is an alert, and focus moves to it", async () => {
    const user = userEvent.setup();
    renderPage();
    await applyWith(user, {
      operation_status: "refused",
      replayed: false,
      reason: "reconciliation_disabled",
    });
    const title = await screen.findByText("October 2026 was not refreshed");
    const notice = title.closest('[role="alert"]');
    expect(notice).not.toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(notice));
  });

  it("given a clean apply > then the toast, and focus goes to Preview changes, not the page body", async () => {
    const user = userEvent.setup();
    renderPage();
    await applyWith(user, FIXTURE_APPLY_DONE);
    await screen.findByText("October 2026 refreshed");
    await waitFor(() =>
      expect(document.activeElement).toBe(
        screen.getByRole("button", { name: "Preview changes" }),
      ),
    );
  });

  it("Preview changes > then focus follows to the reading line, then to what the partner reports", async () => {
    let answer: (value: unknown) => void = () => {};
    api.previewPartnerRefresh.mockReturnValue(
      new Promise((resolve) => {
        answer = resolve;
      }),
    );
    const user = userEvent.setup();
    renderPage();
    await previewOctober(user);
    const reading = (await screen.findByText("Reading the partner")).closest(
      '[role="status"]',
    );
    await waitFor(() => expect(document.activeElement).toBe(reading));
    answer(FIXTURE_PREVIEW);
    const report = await screen.findByRole("group", {
      name: "What Involve Asia reports now · October 2026",
    });
    await waitFor(() => expect(document.activeElement).toBe(report));
  });

  it("given the admin moved on to the IDs box while the partner was read > then the answer does not take focus from it", async () => {
    let answer: (value: unknown) => void = () => {};
    api.previewPartnerRefresh.mockReturnValue(
      new Promise((resolve) => {
        answer = resolve;
      }),
    );
    const user = userEvent.setup();
    renderPage();
    await previewOctober(user);
    await screen.findByText("Reading the partner");
    const ids = screen.getByRole("textbox", {
      name: "Conversion IDs, one or many",
    });
    await user.click(ids);
    answer(FIXTURE_PREVIEW);
    await screen.findByRole("button", {
      name: "Apply refresh for October 2026",
    });
    expect(document.activeElement).toBe(ids);
  });

  it("Pick another month (1E) > then focus goes to Preview changes", async () => {
    api.previewPartnerRefresh.mockResolvedValue(FIXTURE_PREVIEW_NOTHING);
    const user = userEvent.setup();
    renderPage();
    await previewOctober(user);
    await user.click(
      await screen.findByRole("button", { name: "Pick another month" }),
    );
    await waitFor(() =>
      expect(document.activeElement).toBe(
        screen.getByRole("button", { name: "Preview changes" }),
      ),
    );
  });

  it("Try again (1F) > then focus is never left on the page body", async () => {
    api.previewPartnerRefresh
      .mockRejectedValueOnce(apiFailure("Involve did not answer in time.", 502))
      .mockReturnValueOnce(new Promise(() => {}));
    const user = userEvent.setup();
    renderPage();
    await previewOctober(user);
    const alert = await screen.findByRole("alert");
    await waitFor(() => expect(document.activeElement).not.toBe(document.body));
    await user.click(within(alert).getByRole("button", { name: "Try again" }));
    const reading = (await screen.findByText("Reading the partner")).closest(
      '[role="status"]',
    );
    await waitFor(() => expect(document.activeElement).toBe(reading));
  });
});

describe("RefreshFromPartnerPage: review round 3 (#4207)", () => {
  const frame = (label: string) =>
    screen.getByText(label).parentElement?.textContent;
  const currentStep = () =>
    screen
      .getByRole("list", { name: "Refresh from partner, steps" })
      .querySelector('[aria-current="step"]');

  it("1A > given nothing becomes approved > then the frame says so, and the confirm too (L3)", async () => {
    api.previewPartnerRefresh.mockResolvedValue({
      ...FIXTURE_PREVIEW,
      summary: {
        ...FIXTURE_SUMMARY,
        held_rows: 0,
        transitions: {
          "pending→rejected": {
            count: 41,
            payout_by_currency: { THB: "1920" },
          },
        },
        newly_approved: { count: 0, payout_by_currency: {} },
      },
    });
    const user = userEvent.setup();
    renderPage();
    const dialog = await openConfirm(user);
    expect(frame("Will become approved")).toBe(
      "Will become approved0conversionsNothing becomes approved",
    );
    expect(
      within(dialog).getByText(
        "No conversion becomes approved. 53 other changes. Partner: Involve Asia. Statuses move forward only, and members see the change at once.",
      ),
    ).toBeTruthy();
  });

  it("1A > given a capped preview where nothing becomes approved > then the frame says so for the rows read only (M1)", async () => {
    api.previewPartnerRefresh.mockResolvedValue({
      ...FIXTURE_PREVIEW_CAPPED,
      summary: {
        ...FIXTURE_PREVIEW_CAPPED.summary,
        held_rows: 0,
        transitions: {
          "pending→rejected": {
            count: 41,
            payout_by_currency: { THB: "1920" },
          },
        },
        newly_approved: { count: 0, payout_by_currency: {} },
      },
    });
    const user = userEvent.setup();
    renderPage();
    await previewOctober(user);
    await screen.findByRole("button", {
      name: "Apply refresh for October 2026",
    });
    expect(frame("Will become approved")).toBe(
      "Will become approved0conversionsin the first 5,000 rowsNothing in those rows becomes approved",
    );
  });

  it("1A and 1B > given approved conversions the partner now rejects > then the frame and the confirm name the take-back (L1)", async () => {
    api.previewPartnerRefresh.mockResolvedValue({
      ...FIXTURE_PREVIEW,
      summary: {
        ...FIXTURE_SUMMARY,
        transitions: {
          "approved→rejected": {
            count: 40,
            payout_by_currency: { THB: "2400.50" },
          },
          ...FIXTURE_SUMMARY.transitions,
        },
      },
    });
    const user = userEvent.setup();
    renderPage();
    const dialog = await openConfirm(user);
    expect(frame("Other changes")).toBe(
      "Other changes93conversionsRejected or newly found; 40 taken back from approved",
    );
    expect(
      within(dialog).getByText(
        `312 conversions become approved, with 14,880.40 THB commission; members can withdraw their share once it is payable. ${HELD_5} 93 other changes. Of them, 40 approved conversions are now rejected by Involve Asia, with 2,400.50 THB commission: the members' cashback on them is taken back. Partner: Involve Asia. Statuses move forward only, and members see the change at once.`,
      ),
    ).toBeTruthy();
  });

  it("1A and 1B > given only held rows differ > then the frame and the confirm say they can become approved, never that nothing does (#5191 review M1)", async () => {
    api.previewPartnerRefresh.mockResolvedValue({
      ...FIXTURE_PREVIEW_NOTHING,
      summary: {
        ...FIXTURE_PREVIEW_NOTHING.summary,
        unchanged: 18412,
        held_rows: 5,
      },
    });
    const user = userEvent.setup();
    renderPage();
    const dialog = await openConfirm(user);
    expect(frame("Will become approved")).toBe(
      `Will become approved0conversions${HELD_5_FOOT}`,
    );
    expect(
      within(dialog).getByText(
        `${HELD_5} 0 other changes. Partner: Involve Asia. Statuses move forward only, and members see the change at once.`,
      ),
    ).toBeTruthy();
    expect(screen.queryByText(/No conversion becomes approved/)).toBeNull();
    expect(screen.queryByText(/Nothing becomes approved/)).toBeNull();
  });

  it("1A and 1B > given nothing moves to approved but rows are held > then the held words, never 'No conversion becomes approved' (#5191 review M1)", async () => {
    api.previewPartnerRefresh.mockResolvedValue({
      ...FIXTURE_PREVIEW,
      summary: {
        ...FIXTURE_SUMMARY,
        transitions: {
          "pending→rejected": {
            count: 41,
            payout_by_currency: { THB: "1920" },
          },
        },
        newly_approved: { count: 0, payout_by_currency: {} },
      },
    });
    const user = userEvent.setup();
    renderPage();
    const dialog = await openConfirm(user);
    expect(frame("Will become approved")).toBe(
      `Will become approved0conversions${HELD_5_FOOT}`,
    );
    expect(
      within(dialog).getByText(
        `${HELD_5} 53 other changes. Partner: Involve Asia. Statuses move forward only, and members see the change at once.`,
      ),
    ).toBeTruthy();
  });

  it("1A > given a capped preview where nothing becomes approved but rows are held > then the frame names the held rows, never 'Nothing in those rows becomes approved' (#5254 review L2)", async () => {
    api.previewPartnerRefresh.mockResolvedValue({
      ...FIXTURE_PREVIEW_CAPPED,
      summary: {
        ...FIXTURE_PREVIEW_CAPPED.summary,
        transitions: {
          "pending→rejected": {
            count: 41,
            payout_by_currency: { THB: "1920" },
          },
        },
        newly_approved: { count: 0, payout_by_currency: {} },
      },
    });
    const user = userEvent.setup();
    renderPage();
    await previewOctober(user);
    await screen.findByRole("button", {
      name: "Apply refresh for October 2026",
    });
    expect(frame("Will become approved")).toBe(
      `Will become approved0conversionsin the first 5,000 rows${HELD_5_FOOT}`,
    );
  });

  it("while the session loads, for a Super Admin > then no IDs box yet (L3)", () => {
    perms.ready = false;
    renderPage();
    expect(screen.getByText("Loading your access")).toBeTruthy();
    expect(
      screen.queryByRole("region", { name: "Refresh these conversion IDs" }),
    ).toBeNull();
  });

  it("a viewer > then no step asks for a preview they cannot run, and none is current (L4)", () => {
    perms.apiRole = "viewer";
    perms.role = "viewer";
    perms.denied.add("conversion:manage");
    renderPage();
    expect(
      screen.queryByText("Preview a month to see what would change."),
    ).toBeNull();
    expect(
      screen.getByText("What would change shows here after a preview."),
    ).toBeTruthy();
    expect(
      screen.getByText(
        "The preview only reads from the partner. Nothing changes until a Super Admin applies.",
      ),
    ).toBeTruthy();
    expect(currentStep()).toBeNull();
  });

  it("an approver after a preview > then Apply is not drawn as their current step (L4)", async () => {
    perms.apiRole = "approver";
    perms.role = "admin";
    const user = userEvent.setup();
    renderPage();
    await previewOctober(user);
    await screen.findByText("Only a Super Admin can apply.");
    expect(currentStep()).toBeNull();
  });

  it("a Super Admin with the switch off > then Apply is not drawn as the current step (L4)", async () => {
    api.previewPartnerRefresh.mockResolvedValue({
      ...FIXTURE_PREVIEW,
      summary: { ...FIXTURE_SUMMARY, enabled: false },
    });
    const user = userEvent.setup();
    renderPage();
    await previewOctober(user);
    await screen.findByText(/Apply waits until it is back on\./);
    expect(currentStep()).toBeNull();
  });

  it("Refresh these conversion IDs > when the batch ends > then it says how many were read again and which were not, and focus never drops to the page body (L2)", async () => {
    let release: (value: unknown) => void = () => {};
    http.patch
      .mockRejectedValueOnce(apiFailure("Internal server error", 500))
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            release = resolve;
          }),
      );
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
    const button = within(section).getByRole("button", {
      name: "Read these again",
    });
    await user.click(button);
    const status = (
      await within(section).findByText("Reading 1 of 2…")
    ).closest('[role="status"]');
    expect(status).not.toBeNull();
    // The pressed button is disabled while the batch runs, so focus moves to
    // the line that says how far the batch has got.
    await waitFor(() => expect(document.activeElement).toBe(status));

    release({ data: { fetched: 1 } });
    // The same live region says the batch ended, so it is announced.
    const done = await within(section).findByText(
      "Finished: 1 of 2 IDs read again. Not read: 670041412.",
    );
    expect(done.closest('[role="status"]')).toBe(status);
    expect(document.activeElement).not.toBe(document.body);
  });
});
