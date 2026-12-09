// @vitest-environment happy-dom
/**
 * Page 22 · Refresh from partner (#4207): one render test per drawn state
 * 1A to 1F, plus who may do what, the switch that turns Apply off, the month
 * guard and "Refresh these conversion IDs".
 *
 * The preview, the apply and the switch read are mocked per test, so each
 * board's state really renders. The IDs box's two routes (#5211) are answered
 * at the axios client, so their real URLs and bodies are pinned.
 */
import React from "react";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { resetCountUp } from "../ui/CountUp";
import { RISE_CLASS, resetRiseOnce } from "../ui/riseOnce";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { makeTestQueryClient } from "@/redesign/testing/appQueryClient";
import type { AdminFeatureKey } from "@/types/adminModules";

import { EMPTY_VALUE } from "../format";
import {
  FIXTURE_APPLY_DONE,
  FIXTURE_PREVIEW,
  FIXTURE_PREVIEW_CAPPED,
  FIXTURE_PREVIEW_NOTHING,
  FIXTURE_PREVIEW_OLDER_SERVER,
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

import { stubPhoneWidth, unstubPhoneWidth } from "../testing/narrowViewport";
import { cardHeadings, cardNamed, cardParts } from "../testing/stackedCards";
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

/** The IDs box's two routes (#5211). */
const IDS_PREVIEW = "/admin/money-operations/involve-reread-ids/preview";
const IDS_APPLY = "/admin/money-operations/involve-reread-ids/apply";

const SWITCH_WORDS =
  "Involve reconciliation is switched off on this server (INVOLVE_RECONCILIATION_ENABLED=false).";

const NO_ANSWER_IDS =
  "We did not hear back from the server. These IDs may already have been read again; check Platform activity before you send them again. Sending them again here is the same request, so nothing is read twice.";

/** The bodies the IDs box sent to one of its two routes, in order. */
function idsBodies(url: string): Record<string, unknown>[] {
  return http.post.mock.calls
    .filter(([called]) => called === url)
    .map(([, body]) => body as Record<string, unknown>);
}

/**
 * The server's answer to a batch, in its real shape (#5211 review L3): every
 * ID moved from Pending to Approved, but `notFound`.
 */
function idsAnswer(
  ids: readonly string[],
  notFound: readonly string[] = [],
  replayed = false,
) {
  const results = ids.map((id) =>
    notFound.includes(id)
      ? {
          conversion_id: id,
          ok: false,
          outcome: "not_found",
          before: null,
          after: null,
        }
      : {
          conversion_id: id,
          ok: true,
          outcome: "changed",
          before: "pending",
          after: "approved",
        },
  );
  return {
    data: {
      results,
      read: results.filter((row) => row.ok).length,
      operation_status: "completed",
      replayed,
    },
  };
}

/**
 * The IDs box's server: each preview answers with a fresh token, and `apply`
 * answers the batch (every ID read again unless a test says otherwise).
 */
function idsServer(
  apply: (body: Record<string, unknown>) => Promise<unknown> = async (body) =>
    idsAnswer(body.conversion_ids as string[]),
) {
  let previews = 0;
  http.post.mockImplementation(
    async (url: string, body: Record<string, unknown>) => {
      if (url === IDS_PREVIEW) {
        previews += 1;
        const ids = body.conversion_ids as string[];
        return {
          data: {
            preview_token: `ids-preview-token-${String(previews).padStart(4, "0")}`,
            expires_at: "2026-11-01T05:15:00.000Z",
            summary: { conversion_ids: ids, count: ids.length, note: "" },
          },
        };
      }
      if (url === IDS_APPLY) return apply(body);
      throw new Error(`Unexpected POST ${url}`);
    },
  );
}

// Inside a <main>, as the frame draws every page (AdminFrame.tsx): a focus
// move to the main panel then shows here as it does live (#5710 r1 M1).
function renderPage() {
  const client = makeTestQueryClient();
  return render(
    <QueryClientProvider client={client}>
      <main>
        <RefreshFromPartnerPage />
      </main>
    </QueryClientProvider>,
  );
}

/** The page, and a way to draw it again once the switch read changes. */
function renderLivePage() {
  const client = makeTestQueryClient();
  const tree = () => (
    <QueryClientProvider client={client}>
      <main>
        <RefreshFromPartnerPage />
      </main>
    </QueryClientProvider>
  );
  const view = render(tree());
  return { redraw: () => view.rerender(tree()) };
}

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

/** Types the IDs, presses Read these again, and waits for the reason. */
async function askToRead(
  user: ReturnType<typeof userEvent.setup>,
  ids: string,
) {
  const { field, button } = idsBox();
  await user.type(field, ids);
  await user.click(button);
  return screen.findByRole("dialog");
}

/** Gives the reason and presses Read again in the IDs box's dialog. */
async function readWithReason(
  user: ReturnType<typeof userEvent.setup>,
  dialog: HTMLElement,
  reason = REASON,
) {
  await user.type(within(dialog).getByRole("textbox"), reason);
  await user.click(within(dialog).getByRole("button", { name: "Read again" }));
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
  idsServer();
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
      "New to PendingInvolve's status, before our checks12588.20 THB",
    ]);
    // #5211: the server sends the new rows by status with their commission,
    // so nothing in the table waits on the server.
    expect(within(table).queryByText("Waiting on the server")).toBeNull();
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

  it("1A > given an older server that sends no new rows by status > then the new rows' commission is greyed, Waiting on the server, never a guess (#5211)", async () => {
    api.previewPartnerRefresh.mockResolvedValue(FIXTURE_PREVIEW_OLDER_SERVER);
    const user = userEvent.setup();
    renderPage();
    await previewOctober(user);

    const table = await screen.findByRole("table", { name: "Changes" });
    const rows = within(table).getAllByRole("row");
    expect(rows.map((row) => row.textContent)).toEqual([
      "ChangeConversionsCommission",
      "Pending to Approved31214,880.40 THB",
      "Pending to Rejected411,920.00 THB",
      `NewNot stored yet12${EMPTY_VALUE}Waiting on the server`,
    ]);
    // Its commission is not in that answer: greyed, never 0 or a guess.
    expect(within(rows[3]).getByText("Waiting on the server").textContent).toBe(
      "Waiting on the server",
    );
  });

  it("1A > given new rows whose commission the server could not read > then their row and the Will become approved frame say how many are not known (#5211 round 2 review M1)", async () => {
    api.previewPartnerRefresh.mockResolvedValue({
      ...FIXTURE_PREVIEW,
      summary: {
        ...FIXTURE_SUMMARY,
        new_rows: 14,
        new_rows_by_status: {
          approved: {
            count: 2,
            payout_by_currency: { THB: "10" },
            payout_unknown: 1,
          },
          pending: { count: 12, payout_by_currency: { THB: "588.2" } },
        },
        newly_approved: {
          count: 314,
          payout_by_currency: { THB: "14890.4" },
          payout_unknown: 1,
        },
      },
    });
    const user = userEvent.setup();
    renderPage();
    await previewOctober(user);

    const table = await screen.findByRole("table", { name: "Changes" });
    const rows = within(table).getAllByRole("row");
    expect(rows.slice(3).map((row) => row.textContent)).toEqual([
      "New to ApprovedInvolve's status, before our checks210.00 THB; not known for 1",
      "New to PendingInvolve's status, before our checks12588.20 THB",
    ]);
    expect(
      screen.getByText("Will become approved").parentElement?.textContent,
    ).toBe(
      `Will become approved314conversionsCommission 14,890.40 THB, not known for 1; members can withdraw their share once it is payable. ${HELD_5_FOOT}`,
    );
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

  it("1C > given the server says this request's run ended without finishing (failed earlier) > then the dialog says part of the month may already be refreshed, and a new preview starts a new request id (#5211 review L3)", async () => {
    api.applyPartnerRefresh
      .mockRejectedValueOnce(
        apiFailure(
          "This attempt failed earlier. Check the record, then preview it again.",
          409,
        ),
      )
      .mockResolvedValueOnce(FIXTURE_APPLY_DONE);
    const user = userEvent.setup();
    renderPage();
    const dialog = await openConfirm(user);
    await user.type(within(dialog).getByRole("textbox"), REASON);
    await user.click(
      within(dialog).getByRole("button", { name: "Apply refresh" }),
    );
    await waitFor(() => {
      expect(within(dialog).getByRole("alert").textContent).toBe(
        "This refresh stopped before it finished, so part of the month may already be refreshed, and Platform activity may show only its start entry. Cancel, then press Preview changes again and apply: refreshing a month again is safe, as statuses only move forward.",
      );
    });

    // What the words say to do works: Cancel, Preview changes, apply.
    await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await user.click(screen.getByRole("button", { name: "Preview changes" }));
    await user.click(
      await screen.findByRole("button", {
        name: "Apply refresh for October 2026",
      }),
    );
    const again = await screen.findByRole("dialog");
    await user.type(within(again).getByRole("textbox"), REASON);
    await user.click(
      within(again).getByRole("button", { name: "Apply refresh" }),
    );
    await screen.findByText("October 2026 refreshed");
    const keys = applyKeys();
    expect(keys).toHaveLength(2);
    expect(keys[1]).not.toBe(keys[0]);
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
    expect(http.post).not.toHaveBeenCalled();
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

  it("given the switch goes off while a batch is being read > then the box greys, and the batch's own answer still lands on its rows (#5211)", async () => {
    let release: (answer: unknown) => void = () => {};
    idsServer(
      () =>
        new Promise((resolve) => {
          release = resolve;
        }),
    );
    const user = userEvent.setup();
    const page = renderLivePage();
    const dialog = await askToRead(user, "670041412 | 671101377");
    await readWithReason(user, dialog);
    feature.data = [
      {
        key: "partner_reread",
        label: "Nightly partner re-read",
        enabled: false,
        whenOff:
          "Partner changes are not read again at night until it is back on.",
      },
    ];
    page.redraw();
    await waitFor(() => expect(idsBox().field.disabled).toBe(true));
    release(idsAnswer(["670041412", "671101377"], ["670041412"]));
    const { section } = idsBox();
    const table = await within(section).findByRole("table", {
      name: "Read again",
    });
    const rows = within(table).getAllByRole("row").slice(1);
    expect(rows).toHaveLength(2);
    expect(within(rows[0]).getByText("Not read")).toBeTruthy();
    expect(within(rows[1]).getByText("Changed")).toBeTruthy();
    expect(
      within(section).getByText(
        "Finished: 1 of 2 IDs read again. Not read: 670041412. Saved in Platform activity.",
      ),
    ).toBeTruthy();
    expect(idsBodies(IDS_APPLY)).toHaveLength(1);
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
  it("asks for a reason, then reads the IDs again in one batch, and says why for one it cannot read (#5211)", async () => {
    // The first ID is one Involve does not hold: the server reports it on
    // its own row, and the second is still read.
    idsServer(async (body) =>
      idsAnswer(body.conversion_ids as string[], ["670041412"]),
    );
    const user = userEvent.setup();
    renderPage();
    const dialog = await askToRead(user, "670041412 | 671101377");
    expect(
      within(dialog).getByRole("heading", {
        name: "Read 2 conversions again from Involve Asia?",
      }),
    ).toBeTruthy();
    expect(dialog).toHaveAccessibleDescription(
      "Involve Asia is asked again for each of them, one at a time, and our checks decide what is stored. Statuses move forward only, and members see the change at once.",
    );
    expect(idsBodies(IDS_PREVIEW)).toEqual([
      { conversion_ids: ["670041412", "671101377"] },
    ]);
    expect(idsBodies(IDS_APPLY)).toEqual([]);
    await readWithReason(user, dialog);

    const section = idsBox().section;
    const results = await within(section).findByRole("table", {
      name: "Read again",
    });
    expect(idsBodies(IDS_APPLY)).toHaveLength(1);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(http.patch).not.toHaveBeenCalled();
    const rows = within(results).getAllByRole("row").slice(1);
    expect(rows).toHaveLength(2);
    expect(within(rows[0]).getByText("670041412")).toBeTruthy();
    expect(within(rows[0]).getByText("Not read")).toBeTruthy();
    expect(
      within(rows[0]).getByText(
        "Involve Asia has no conversion with this ID, or more than one.",
      ),
    ).toBeTruthy();
    expect(rows[0].textContent).not.toMatch(/Internal server error/);
    expect(within(rows[1]).getByText("671101377")).toBeTruthy();
    expect(within(rows[1]).getByText("Changed")).toBeTruthy();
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
    expect(http.post).not.toHaveBeenCalled();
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

  it("while the server checks the IDs > then Read these again cannot start a second batch; and a month preview afterwards keeps the results and the typed IDs", async () => {
    let release: (answer: unknown) => void = () => {};
    http.post.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          release = resolve;
        }),
    );
    const user = userEvent.setup();
    renderPage();
    const { section, field, button } = idsBox();
    await user.type(field, "670041412 | 671101377");
    await user.click(button);
    expect(button.disabled).toBe(true);
    expect(within(section).getByText("Checking 2 IDs…")).toBeTruthy();
    release({ data: { preview_token: "ids-preview-token-held" } });
    await readWithReason(user, await screen.findByRole("dialog"));
    await within(section).findByRole("table", { name: "Read again" });
    await previewOctober(user);
    await screen.findByRole("button", {
      name: "Apply refresh for October 2026",
    });
    const table = within(idsBox().section).getByRole("table", {
      name: "Read again",
    });
    expect(within(table).getAllByRole("row")).toHaveLength(3);
    expect(idsBox().field.value).toBe("670041412 | 671101377");
    expect(idsBodies(IDS_PREVIEW)).toHaveLength(1);
    expect(idsBodies(IDS_APPLY)).toEqual([
      expect.objectContaining({ preview_token: "ids-preview-token-held" }),
    ]);
  });

  it("given a second batch > then the first batch's results go as soon as it starts, never mixed with the new IDs", async () => {
    const user = userEvent.setup();
    renderPage();
    await readWithReason(user, await askToRead(user, "670041412 | 671101377"));
    const { section, field, button } = idsBox();
    const first = await within(section).findByRole("table", {
      name: "Read again",
    });
    expect(within(first).getAllByRole("row")).toHaveLength(3);

    http.post.mockReturnValueOnce(new Promise(() => {}));
    await user.clear(field);
    await user.type(field, "680000001");
    await user.click(button);
    expect(await within(section).findByText("Checking 1 ID…")).toBeTruthy();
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

describe("RefreshFromPartnerPage: the IDs box's reason and request id (#5211)", () => {
  it("given a reason under 10 characters > then the dialog says so and nothing is read", async () => {
    const user = userEvent.setup();
    renderPage();
    const dialog = await askToRead(user, "670041412");
    await readWithReason(user, dialog, "checked");
    expect(within(dialog).getByRole("alert").textContent).toBe(
      "Write at least 10 characters, so Platform activity says what you checked.",
    );
    expect(idsBodies(IDS_APPLY)).toEqual([]);
  });

  it("sends the reason, the preview it names and one request id; a press after no answer sends the same id", async () => {
    let calls = 0;
    idsServer(async (body) => {
      calls += 1;
      if (calls === 1) throw noAnswer();
      return idsAnswer(body.conversion_ids as string[], [], true);
    });
    const user = userEvent.setup();
    renderPage();
    const dialog = await askToRead(user, "670041412 | 671101377");
    await readWithReason(user, dialog, `  ${REASON}  `);
    expect(await within(dialog).findByText(NO_ANSWER_IDS)).toBeTruthy();
    await user.click(
      within(dialog).getByRole("button", { name: "Read again" }),
    );
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    const [first, second] = idsBodies(IDS_APPLY);
    expect(first).toEqual({
      conversion_ids: ["670041412", "671101377"],
      reason: REASON,
      confirm: true,
      preview_token: "ids-preview-token-0001",
      idempotency_key: expect.stringMatching(/\S{16,}/),
    });
    expect(second).toEqual(first);
    expect(
      within(idsBox().section).getByText(
        "This request ran before, so nothing ran twice. Finished: 2 of 2 IDs read again. Saved in Platform activity.",
      ),
    ).toBeTruthy();
  });

  it("given no answer, then Cancel and the same IDs again > then a new preview but the same request id", async () => {
    let calls = 0;
    idsServer(async (body) => {
      calls += 1;
      if (calls === 1) throw serverAnswer(504, "<html></html>");
      return idsAnswer(body.conversion_ids as string[]);
    });
    const user = userEvent.setup();
    renderPage();
    const first = await askToRead(user, "670041412 | 671101377");
    await readWithReason(user, first);
    await within(first).findByText(NO_ANSWER_IDS);
    await user.click(within(first).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await user.click(idsBox().button);
    await readWithReason(user, await screen.findByRole("dialog"));
    await within(idsBox().section).findByRole("table", { name: "Read again" });
    const sent = idsBodies(IDS_APPLY);
    expect(sent.map((body) => body.preview_token)).toEqual([
      "ids-preview-token-0001",
      "ids-preview-token-0002",
    ]);
    expect(sent[1]?.idempotency_key).toBe(sent[0]?.idempotency_key);
  });

  it("given a refusal > then the server's words in the dialog with no Try again, and the same IDs sent again get a new request id", async () => {
    let calls = 0;
    idsServer(async (body) => {
      calls += 1;
      if (calls === 1) throw apiFailure(SWITCH_WORDS, 403);
      return idsAnswer(body.conversion_ids as string[]);
    });
    const user = userEvent.setup();
    renderPage();
    const first = await askToRead(user, "670041412");
    await readWithReason(user, first);
    expect(await within(first).findByText(SWITCH_WORDS)).toBeTruthy();
    expect(
      within(first).queryByRole("button", { name: /try again/i }),
    ).toBeNull();
    await user.click(within(first).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await user.click(idsBox().button);
    await readWithReason(user, await screen.findByRole("dialog"));
    await within(idsBox().section).findByRole("table", { name: "Read again" });
    const [refused, sent] = idsBodies(IDS_APPLY).map(
      (body) => body.idempotency_key,
    );
    expect(sent).toEqual(expect.any(String));
    expect(sent).not.toBe(refused);
  });

  it("a double press of Read again sends one request", async () => {
    let release: (answer: unknown) => void = () => {};
    idsServer(
      () =>
        new Promise((resolve) => {
          release = resolve;
        }),
    );
    const user = userEvent.setup();
    renderPage();
    const dialog = await askToRead(user, "670041412");
    await user.type(within(dialog).getByRole("textbox"), REASON);
    await user.dblClick(
      within(dialog).getByRole("button", { name: "Read again" }),
    );
    expect(idsBodies(IDS_APPLY)).toHaveLength(1);
    release(idsAnswer(["670041412"]));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(idsBodies(IDS_APPLY)).toHaveLength(1);
  });

  it("given a 500 > then it says some IDs may already have been read, never that nothing was written", async () => {
    idsServer(async () => {
      throw apiFailure("Internal server error", 500);
    });
    const user = userEvent.setup();
    renderPage();
    const dialog = await askToRead(user, "670041412");
    await readWithReason(user, dialog);
    const words = await within(dialog).findByText(
      /may already have been read again/,
    );
    expect(words.textContent).toBe(
      "Internal server error. Some of these IDs may already have been read again; check Platform activity before you send them again.",
    );
  });

  it("a finished batch ends the kept request id, so the same IDs sent later get a new one (#5211 review L1)", async () => {
    let calls = 0;
    idsServer(async (body) => {
      calls += 1;
      if (calls === 1) throw noAnswer();
      return idsAnswer(body.conversion_ids as string[], [], calls === 2);
    });
    const user = userEvent.setup();
    renderPage();
    const dialog = await askToRead(user, "670041412 | 671101377");
    await readWithReason(user, dialog);
    await within(dialog).findByText(NO_ANSWER_IDS);
    await user.click(
      within(dialog).getByRole("button", { name: "Read again" }),
    );
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await user.click(idsBox().button);
    await readWithReason(user, await screen.findByRole("dialog"));
    await waitFor(() => expect(idsBodies(IDS_APPLY)).toHaveLength(3));
    const [sent, retried, later] = idsBodies(IDS_APPLY).map(
      (body) => body.idempotency_key,
    );
    expect(retried).toBe(sent);
    expect(later).toEqual(expect.any(String));
    expect(later).not.toBe(sent);
  });

  it("after no answer, other IDs get a new request id (#5211 review L1)", async () => {
    let calls = 0;
    idsServer(async (body) => {
      calls += 1;
      if (calls === 1) throw noAnswer();
      return idsAnswer(body.conversion_ids as string[]);
    });
    const user = userEvent.setup();
    renderPage();
    const first = await askToRead(user, "670041412");
    await readWithReason(user, first);
    await within(first).findByText(NO_ANSWER_IDS);
    await user.click(within(first).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    const { field, button } = idsBox();
    await user.clear(field);
    await user.type(field, "671101377");
    await user.click(button);
    await readWithReason(user, await screen.findByRole("dialog"));
    await waitFor(() => expect(idsBodies(IDS_APPLY)).toHaveLength(2));
    const [kept, other] = idsBodies(IDS_APPLY).map(
      (body) => body.idempotency_key,
    );
    expect(other).toEqual(expect.any(String));
    expect(other).not.toBe(kept);
  });

  it("given a batch that stopped part-way (failed earlier) > then the dialog says so, and the same IDs sent again get a new request id (#5211 review M1)", async () => {
    let calls = 0;
    idsServer(async (body) => {
      calls += 1;
      if (calls === 1) {
        throw apiFailure(
          "This attempt failed earlier. Check the record, then preview it again.",
          409,
        );
      }
      return idsAnswer(body.conversion_ids as string[]);
    });
    const user = userEvent.setup();
    renderPage();
    const first = await askToRead(user, "670041412");
    await readWithReason(user, first);
    expect(
      await within(first).findByText(
        "This batch stopped before it finished, so some of these IDs may have been read again, and Platform activity may have no entry saying how it ended. Cancel, then press Read these again: every ID is read again, and reading one twice is safe.",
      ),
    ).toBeTruthy();
    await user.click(within(first).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await user.click(idsBox().button);
    await readWithReason(user, await screen.findByRole("dialog"));
    await within(idsBox().section).findByRole("table", { name: "Read again" });
    const [stopped, fresh] = idsBodies(IDS_APPLY).map(
      (body) => body.idempotency_key,
    );
    expect(fresh).toEqual(expect.any(String));
    expect(fresh).not.toBe(stopped);
  });
});

describe("RefreshFromPartnerPage: each ID's row says what happened (#5211 review L3)", () => {
  it("draws the move, no change, not stored and not read, each with its words", async () => {
    idsServer(async () => ({
      data: {
        results: [
          {
            conversion_id: "670041412",
            ok: true,
            outcome: "changed",
            before: "pending",
            after: "approved",
          },
          {
            conversion_id: "671101377",
            ok: true,
            outcome: "unchanged",
            before: "approved",
            after: "approved",
          },
          {
            conversion_id: "672000001",
            ok: true,
            outcome: "not_stored",
            before: null,
            after: null,
          },
          {
            conversion_id: "672000002",
            ok: false,
            outcome: "read_failed",
            before: null,
            after: null,
          },
        ],
        read: 3,
        operation_status: "completed",
        replayed: false,
      },
    }));
    const user = userEvent.setup();
    renderPage();
    await readWithReason(
      user,
      await askToRead(user, "670041412 | 671101377 | 672000001 | 672000002"),
    );
    const table = await within(idsBox().section).findByRole("table", {
      name: "Read again",
    });
    const rows = within(table).getAllByRole("row").slice(1);
    expect(rows.map((row) => row.textContent)).toEqual([
      expect.stringContaining("ChangedPending to Approved"),
      expect.stringContaining("No status changeApproved"),
      expect.stringContaining(
        "Not storedInvolve Asia sent it, but our checks did not store it.",
      ),
      expect.stringContaining(
        "Not readInvolve Asia could not be read for this conversion, or it could not be stored. Try it again later.",
      ),
    ]);
    expect(rows[2].textContent).not.toMatch(/Read again/);
    expect(
      within(idsBox().section).getByText(
        "Finished: 3 of 4 IDs read again. Not read: 672000002. Saved in Platform activity.",
      ),
    ).toBeTruthy();
  });

  it("given a read that moved the status and then failed > then its row and the done line say it changed and did not finish, never Not read (#5211 round 2 review Low 4)", async () => {
    idsServer(async () => ({
      data: {
        results: [
          {
            conversion_id: "670041412",
            ok: false,
            outcome: "read_failed",
            before: "pending",
            after: "approved",
          },
          {
            conversion_id: "671101377",
            ok: false,
            outcome: "not_found",
            before: null,
            after: null,
          },
        ],
        read: 0,
        operation_status: "completed",
        replayed: false,
      },
    }));
    const user = userEvent.setup();
    renderPage();
    await readWithReason(user, await askToRead(user, "670041412 | 671101377"));
    const table = await within(idsBox().section).findByRole("table", {
      name: "Read again",
    });
    const rows = within(table).getAllByRole("row").slice(1);
    expect(rows.map((row) => row.textContent)).toEqual([
      expect.stringContaining(
        "Changed, not finishedPending to Approved, but the read did not finish. Reading it again is safe.",
      ),
      expect.stringContaining(
        "Not readInvolve Asia has no conversion with this ID, or more than one.",
      ),
    ]);
    expect(rows[0].textContent).not.toMatch(/Not read/);
    expect(
      within(idsBox().section).getByText(
        "Finished: 0 of 2 IDs read again. Changed, not finished: 670041412. Not read: 671101377. Saved in Platform activity.",
      ),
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
    const client = makeTestQueryClient();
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

  it("Refresh these conversion IDs > when the batch ends > then it says how many were read again and which were not, and focus lands on that line, never the page body (L2)", async () => {
    idsServer(async (body) =>
      idsAnswer(body.conversion_ids as string[], ["670041412"]),
    );
    let release: (answer: unknown) => void = () => {};
    http.post.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          release = resolve;
        }),
    );
    const user = userEvent.setup();
    renderPage();
    const { section, field, button } = idsBox();
    await user.type(field, "670041412 | 671101377");
    await user.click(button);
    // The pressed button is disabled while the server checks the IDs, so
    // focus moves to the line that says so.
    const status = within(section)
      .getByText("Checking 2 IDs…")
      .closest('[role="status"]');
    expect(status).not.toBeNull();
    expect(document.activeElement).toBe(status);
    release({ data: { preview_token: "ids-preview-token-held" } });
    await readWithReason(user, await screen.findByRole("dialog"));
    // The same live region says the batch ended, so it is announced.
    const done = await within(section).findByText(
      "Finished: 1 of 2 IDs read again. Not read: 670041412. Saved in Platform activity.",
    );
    expect(done.closest('[role="status"]')).toBe(status);
    await waitFor(() => expect(document.activeElement).toBe(status));
    expect(document.activeElement).not.toBe(document.body);
  });
});

describe("RefreshFromPartnerPage: stacked cards below 768px (#5707 S12)", () => {
  afterEach(unstubPhoneWidth);

  it("at 390px > the changes are cards headed by the move, with the move's pill beside the heading and conversions and commission as the facts, and no table", async () => {
    stubPhoneWidth(390);
    const user = userEvent.setup();
    const { container } = renderPage();
    await previewOctober(user);
    await screen.findByRole("list", { name: "Changes" });
    expect(screen.queryByRole("table")).toBeNull();
    expect(cardHeadings(container, "Changes")).toEqual([
      "Pending to Approved",
      "Pending to Rejected",
      "New to Pending",
    ]);
    const approved = cardParts(
      cardNamed(container, "Changes", "Pending to Approved"),
    );
    // Under the step's h2 title.
    expect(approved.level).toBe(3);
    expect(approved.status?.textContent).toContain("Approved");
    expect(approved.facts).toEqual(["Conversions", "Commission"]);
    expect(approved.fact("Commission").textContent).toBe("14,880.40 THB");
    expect(approved.more).toEqual([]);
    expect(approved.actions).toBeNull();
  });

  it("at 390px > each ID read again is a card headed by its conversion ID, with the ID and its result as the facts, and no table", async () => {
    stubPhoneWidth(390);
    const user = userEvent.setup();
    renderPage();
    await readWithReason(user, await askToRead(user, "670041412 | 671101377"));
    await within(idsBox().section).findByRole("list", { name: "Read again" });
    expect(screen.queryByRole("table")).toBeNull();
    expect(cardHeadings(idsBox().section, "Read again")).toEqual([
      "Conversion 670041412",
      "Conversion 671101377",
    ]);
    const first = cardParts(
      cardNamed(idsBox().section, "Read again", "Conversion 670041412"),
    );
    expect(first.level).toBe(3);
    expect(first.status).toBeNull();
    expect(first.facts).toEqual(["Conversion ID", "Result"]);
    expect(first.more).toEqual([]);
    expect(first.actions).toBeNull();
  });

  it("at 1280px > the changes are a table, not cards", async () => {
    stubPhoneWidth(1280);
    const user = userEvent.setup();
    renderPage();
    await previewOctober(user);
    expect(await screen.findByRole("table", { name: "Changes" })).toBeTruthy();
    expect(screen.queryByRole("list", { name: "Changes" })).toBeNull();
  });
});

describe("RefreshFromPartnerPage: with motion-extras on, the preview is drawn still", () => {
  // The preview answers an action, so its totals must neither count up nor
  // rise in (SummaryFrames `still`). The other tests run with the piece off,
  // where dropping `still` changes nothing.
  beforeEach(() => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "frame,motion-extras");
    resetRiseOnce();
    resetCountUp();
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("the preview's totals are drawn at once", async () => {
    const user = userEvent.setup();
    renderPage();
    await previewOctober(user);
    await screen.findByRole("heading", {
      name: /What Involve Asia reports now · October 2026/,
    });
    expect(screen.getByText("Will become approved")).toBeTruthy();
    expect(document.querySelector(`.${RISE_CLASS}`)).toBeNull();
    expect(
      document.querySelector("span[aria-hidden='true'] + .sr-only"),
    ).toBeNull();
  });
});
