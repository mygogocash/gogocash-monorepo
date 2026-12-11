// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { QueryClientProvider } from "@tanstack/react-query";
import {
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { makeTestQueryClient } from "@/redesign/testing/appQueryClient";
import type { UnclaimedRow } from "@/lib/api/moneyOperationsApi";

const h = vi.hoisted(() => ({
  previewClaimAttach: vi.fn(),
  claimAttach: vi.fn(),
}));

vi.mock("@/lib/api/moneyOperationsApi", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/moneyOperationsApi")>()),
  previewClaimAttach: h.previewClaimAttach,
  claimAttach: h.claimAttach,
}));

import AttachMember, { type AttachBody } from "./AttachMember";
import {
  MEMBER_A,
  MEMBER_B,
  attachablePreview,
  refusedPreview,
  unclaimedRow,
} from "./unclaimedFixtures";
import { ATTACH_UNKNOWN, ATTACH_UNKNOWN_CLOSED } from "./unclaimedModel";

const REASON = "Member claim matches the order number";

/**
 * The body the API really sends for an expired preview, read (not copied)
 * from apps/api/src/test-support/recorded/admin-money-operations/
 * 116-preview-at-the-end-of-its-15-minutes-is-refused.json, which the API's
 * recorded specs replay: if the service's words change, these tests go red.
 * The SanitisedExceptionFilter drops PREVIEW_REQUIRED (not in
 * FEATURE_ERROR_CODES), so no `code` reaches the admin.
 */
const PREVIEW_EXPIRED_REPLY = (
  JSON.parse(
    readFileSync(
      resolve(
        dirname(fileURLToPath(import.meta.url)),
        "../../../../api/src/test-support/recorded/admin-money-operations/116-preview-at-the-end-of-its-15-minutes-is-refused.json",
      ),
      "utf8",
    ),
  ) as { response: { body: { message: string } } }
).response.body;

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  // Drop queued once-answers too, so one failing test cannot feed the next.
  h.previewClaimAttach.mockReset();
  h.claimAttach.mockReset();
});

function setup(
  row: UnclaimedRow = unclaimedRow(),
  pending: AttachBody | null = null,
) {
  const calls = {
    onAttached: vi.fn(),
    onProblem: vi.fn(),
    onUnknown: vi.fn(),
    onListChanged: vi.fn(async () => {}),
  };
  const client = makeTestQueryClient();
  const view = render(
    <QueryClientProvider client={client}>
      <AttachMember row={row} pending={pending} {...calls} />
    </QueryClientProvider>,
  );
  const setPending = (next: AttachBody | null) =>
    view.rerender(
      <QueryClientProvider client={client}>
        <AttachMember row={row} pending={next} {...calls} />
      </QueryClientProvider>,
    );
  return Object.assign(calls, { setPending });
}

function tick() {
  return screen.getByRole("checkbox");
}

function attachButton() {
  return screen.getByRole("button", { name: "Attach member" });
}

async function previewAndConfirm(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole("button", { name: "Preview" }));
  await screen.findByText("What Attach member does");
  await user.type(screen.getByRole("textbox", { name: "Reason" }), REASON);
  await user.click(tick());
}

describe("AttachMember: the form", () => {
  it("starts on the only claimant, fixed, and previews that member and order", async () => {
    h.previewClaimAttach.mockResolvedValue(attachablePreview());
    const user = userEvent.setup();
    setup();
    const member = screen.getByRole("textbox", { name: "Member ID" });
    expect(member).toHaveValue(MEMBER_A);
    expect(member).toHaveAttribute("readonly");
    await user.click(screen.getByRole("button", { name: "Preview" }));
    await screen.findByText("What Attach member does");
    expect(h.previewClaimAttach).toHaveBeenCalledWith({
      conversion_id: "90501",
      user_id: MEMBER_A,
      order_id: "240915ABCD01",
    });
  });

  it("keeps Preview off until a member ID of 24 hex characters is typed", async () => {
    const user = userEvent.setup();
    setup(unclaimedRow({ claims: [], claimant_ids: [] }));
    const preview = screen.getByRole("button", { name: "Preview" });
    expect(preview).toBeDisabled();
    await user.type(
      screen.getByRole("textbox", { name: "Member ID" }),
      MEMBER_B.slice(0, 23),
    );
    expect(preview).toBeDisabled();
    await user.type(screen.getByRole("textbox", { name: "Member ID" }), "1");
    expect(preview).toBeEnabled();
  });

  it("sends a typed member ID trimmed and in lower case", async () => {
    h.previewClaimAttach.mockResolvedValue(
      attachablePreview({ user_id: MEMBER_B }),
    );
    const user = userEvent.setup();
    setup(unclaimedRow({ claims: [], claimant_ids: [] }));
    await user.type(
      screen.getByRole("textbox", { name: "Member ID" }),
      ` ${MEMBER_B.toUpperCase()} `,
    );
    await user.click(screen.getByRole("button", { name: "Preview" }));
    await waitFor(() => expect(h.previewClaimAttach).toHaveBeenCalled());
    expect(h.previewClaimAttach.mock.calls[0][0].user_id).toBe(MEMBER_B);
  });

  it("drops the preview when the order number changes", async () => {
    h.previewClaimAttach.mockResolvedValue(attachablePreview());
    const user = userEvent.setup();
    setup(
      unclaimedRow({
        order_numbers: ["240915ABCD01", "240915ABCD02"],
      }),
    );
    await user.click(screen.getByRole("button", { name: "Preview" }));
    await screen.findByText("What Attach member does");
    await user.selectOptions(
      screen.getByRole("combobox", { name: "Order number" }),
      "240915ABCD02",
    );
    expect(screen.queryByText("What Attach member does")).toBeNull();
    expect(screen.queryByRole("button", { name: "Attach member" })).toBeNull();
  });

  it("shows the server's refusal and offers no attach", async () => {
    h.previewClaimAttach.mockResolvedValue(refusedPreview("user_disabled"));
    const user = userEvent.setup();
    setup();
    await user.click(screen.getByRole("button", { name: "Preview" }));
    expect(
      await screen.findByText("Cannot attach: That member is disabled."),
    ).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Attach member" })).toBeNull();
  });

  it("shows a refused preview (403) in the server's words with no Try again", async () => {
    h.previewClaimAttach.mockRejectedValue({
      status: 403,
      data: { message: "Head office only." },
    });
    const user = userEvent.setup();
    setup();
    await user.click(screen.getByRole("button", { name: "Preview" }));
    expect(await screen.findByText("Head office only.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
  });

  it("shows a 404 preview in the server's words with no Try again", async () => {
    h.previewClaimAttach.mockRejectedValue({
      status: 404,
      data: { message: "That user does not exist." },
    });
    const user = userEvent.setup();
    setup();
    await user.click(screen.getByRole("button", { name: "Preview" }));
    expect(
      await screen.findByText(
        "Could not preview this attach. That user does not exist.",
      ),
    ).toHaveAttribute("role", "alert");
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
  });

  it("offers Try again when the preview failed for another reason", async () => {
    h.previewClaimAttach
      .mockRejectedValueOnce({ status: 502, data: {} })
      .mockResolvedValueOnce(attachablePreview());
    const user = userEvent.setup();
    setup();
    await user.click(screen.getByRole("button", { name: "Preview" }));
    await user.click(await screen.findByRole("button", { name: "Try again" }));
    expect(
      await screen.findByText("What Attach member does"),
    ).toBeInTheDocument();
    expect(h.previewClaimAttach).toHaveBeenCalledTimes(2);
  });
});

describe("AttachMember: the attach", () => {
  it("keeps Attach off until a reason of 10 characters and the tick", async () => {
    h.previewClaimAttach.mockResolvedValue(attachablePreview());
    const user = userEvent.setup();
    setup();
    await user.click(screen.getByRole("button", { name: "Preview" }));
    await screen.findByText("What Attach member does");
    expect(tick()).toBeDisabled();
    await user.type(
      screen.getByRole("textbox", { name: "Reason" }),
      "too short",
    );
    expect(tick()).toBeDisabled();
    await user.type(screen.getByRole("textbox", { name: "Reason" }), "!");
    expect(tick()).toBeEnabled();
    expect(attachButton()).toBeDisabled();
    await user.click(tick());
    expect(attachButton()).toBeEnabled();
  });

  it("sends exactly the preview it showed, with the reason and a request id", async () => {
    h.previewClaimAttach.mockResolvedValue(
      attachablePreview({ token: "pt-9" }),
    );
    h.claimAttach.mockResolvedValue({
      operation_status: "completed",
      replayed: false,
    });
    const user = userEvent.setup();
    const calls = setup();
    await previewAndConfirm(user);
    await user.click(attachButton());
    await waitFor(() => expect(calls.onAttached).toHaveBeenCalled());
    const body = h.claimAttach.mock.calls[0][0];
    expect(body).toEqual({
      conversion_id: "90501",
      user_id: MEMBER_A,
      order_id: "240915ABCD01",
      reason: REASON,
      confirm: true,
      preview_token: "pt-9",
      idempotency_key: expect.any(String),
    });
    expect(calls.onAttached).toHaveBeenCalledWith(
      `Order 90501 is attached to member ${MEMBER_A}. The change is in Platform activity.`,
    );
    expect(calls.onListChanged).toHaveBeenCalledTimes(1);
  });

  it("sends once on a double click", async () => {
    h.previewClaimAttach.mockResolvedValue(attachablePreview());
    let resolve: (value: unknown) => void = () => {};
    h.claimAttach.mockReturnValue(new Promise((r) => (resolve = r)));
    const user = userEvent.setup();
    setup();
    await previewAndConfirm(user);
    await user.dblClick(attachButton());
    expect(h.claimAttach).toHaveBeenCalledTimes(1);
    resolve({ operation_status: "completed", replayed: false });
  });

  it("says a refused attach in the panel, re-reads the list and previews again", async () => {
    h.previewClaimAttach.mockResolvedValue(attachablePreview());
    h.claimAttach.mockResolvedValue({
      operation_status: "refused",
      replayed: false,
      reason: "claimed_by_other_member",
    });
    const user = userEvent.setup();
    const calls = setup();
    await previewAndConfirm(user);
    await user.click(attachButton());
    const line = await screen.findByText(
      "Not attached: Another member claimed this order.",
    );
    expect(line).toHaveAttribute("role", "alert");
    await waitFor(() => expect(document.activeElement).toBe(line));
    expect(calls.onAttached).not.toHaveBeenCalled();
    expect(calls.onProblem).toHaveBeenCalledWith(
      "Not attached: Another member claimed this order.",
      true,
    );
    expect(calls.onListChanged).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(h.previewClaimAttach).toHaveBeenCalledTimes(2));
  });

  it("after no clear answer, locks the form and sends the same request again", async () => {
    h.previewClaimAttach.mockResolvedValue(attachablePreview());
    h.claimAttach
      .mockRejectedValueOnce(new Error("Network Error"))
      .mockResolvedValueOnce({ operation_status: "completed", replayed: true });
    const user = userEvent.setup();
    const calls = setup();
    await previewAndConfirm(user);
    await user.click(attachButton());
    expect(await screen.findByText(ATTACH_UNKNOWN)).toBeInTheDocument();
    expect(calls.onUnknown).toHaveBeenCalledWith(
      ATTACH_UNKNOWN_CLOSED,
      true,
      h.claimAttach.mock.calls[0][0],
    );
    expect(calls.onListChanged).not.toHaveBeenCalled();
    expect(screen.getByRole("textbox", { name: "Reason" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Preview" })).toBeDisabled();
    await user.click(tick());
    await user.click(attachButton());
    await waitFor(() => expect(calls.onAttached).toHaveBeenCalled());
    const [first, second] = h.claimAttach.mock.calls.map(([body]) => body);
    expect(second).toEqual(first);
  });

  it("treats a 500 as no clear answer, never as nothing written", async () => {
    h.previewClaimAttach.mockResolvedValue(attachablePreview());
    h.claimAttach.mockRejectedValue({ status: 500, data: { message: "boom" } });
    const user = userEvent.setup();
    const calls = setup();
    await previewAndConfirm(user);
    await user.click(attachButton());
    expect(await screen.findByText(ATTACH_UNKNOWN)).toBeInTheDocument();
    expect(calls.onProblem).not.toHaveBeenCalled();
  });

  it("on an uncoded 403, keeps the request and shows the server's words beside the warning", async () => {
    h.previewClaimAttach.mockResolvedValue(attachablePreview());
    h.claimAttach.mockRejectedValueOnce({
      status: 403,
      data: { message: "Head office only" },
    });
    const user = userEvent.setup();
    const calls = setup();
    await previewAndConfirm(user);
    await user.click(attachButton());
    expect(
      await screen.findByText(`Head office only. ${ATTACH_UNKNOWN}`),
    ).toBeInTheDocument();
    expect(calls.onUnknown).toHaveBeenCalledWith(
      `Head office only. ${ATTACH_UNKNOWN_CLOSED}`,
      true,
      h.claimAttach.mock.calls[0][0],
    );
    expect(calls.onProblem).not.toHaveBeenCalled();
    expect(screen.getByRole("textbox", { name: "Reason" })).toBeDisabled();
  });

  it("after a 4xx answer, the next attach is a new request id", async () => {
    h.previewClaimAttach.mockResolvedValue(attachablePreview());
    h.claimAttach
      .mockRejectedValueOnce({
        status: 409,
        data: { message: "Preview expired." },
      })
      .mockResolvedValueOnce({
        operation_status: "completed",
        replayed: false,
      });
    const user = userEvent.setup();
    const calls = setup();
    await previewAndConfirm(user);
    await user.click(attachButton());
    expect(await screen.findByText("Preview expired.")).toBeInTheDocument();
    expect(calls.onProblem).toHaveBeenCalledWith("Preview expired.", true);
    await screen.findByText("What Attach member does");
    await user.type(screen.getByRole("textbox", { name: "Reason" }), REASON);
    await user.click(tick());
    await user.click(attachButton());
    await waitFor(() => expect(calls.onAttached).toHaveBeenCalled());
    const [first, second] = h.claimAttach.mock.calls.map(([body]) => body);
    expect(second.idempotency_key).not.toBe(first.idempotency_key);
  });

  it("says the attach worked only after the list re-read has finished", async () => {
    h.previewClaimAttach.mockResolvedValue(attachablePreview());
    h.claimAttach.mockResolvedValue({
      operation_status: "completed",
      replayed: false,
    });
    const user = userEvent.setup();
    const calls = setup();
    let reread: () => void = () => {};
    calls.onListChanged.mockImplementation(
      () => new Promise<void>((r) => (reread = r)),
    );
    await previewAndConfirm(user);
    await user.click(attachButton());
    await waitFor(() => expect(calls.onListChanged).toHaveBeenCalled());
    expect(calls.onAttached).not.toHaveBeenCalled();
    reread();
    await waitFor(() => expect(calls.onAttached).toHaveBeenCalled());
  });

  it("treats a 409 OPERATION_IN_PROGRESS as no clear answer and sends the same request again", async () => {
    h.previewClaimAttach.mockResolvedValue(attachablePreview());
    h.claimAttach
      .mockRejectedValueOnce({
        status: 409,
        data: {
          code: "OPERATION_IN_PROGRESS",
          message: "This change is still running.",
        },
      })
      .mockResolvedValueOnce({ operation_status: "completed", replayed: true });
    const user = userEvent.setup();
    const calls = setup();
    await previewAndConfirm(user);
    await user.click(attachButton());
    expect(await screen.findByText(ATTACH_UNKNOWN)).toBeInTheDocument();
    expect(calls.onProblem).not.toHaveBeenCalled();
    await user.click(tick());
    await user.click(attachButton());
    await waitFor(() => expect(calls.onAttached).toHaveBeenCalled());
    const [first, second] = h.claimAttach.mock.calls.map(([body]) => body);
    expect(second).toEqual(first);
  });

  it("reopened on a request with no clear answer, starts locked and sends exactly that request", async () => {
    const pending: AttachBody = {
      conversion_id: "90501",
      user_id: MEMBER_A,
      order_id: "240915ABCD01",
      reason: REASON,
      confirm: true,
      preview_token: "pt-old",
      idempotency_key: "key-from-the-first-try",
    };
    h.previewClaimAttach.mockResolvedValue(
      attachablePreview({ token: "pt-new" }),
    );
    h.claimAttach.mockResolvedValue({
      operation_status: "completed",
      replayed: true,
    });
    h.previewClaimAttach.mockResolvedValue(refusedPreview("user_disabled"));
    const user = userEvent.setup();
    const calls = setup(unclaimedRow(), pending);
    expect(screen.getByText(ATTACH_UNKNOWN)).toBeInTheDocument();
    expect(
      await screen.findByRole("textbox", { name: "Reason" }),
    ).toBeDisabled();
    expect(screen.getByRole("button", { name: "Preview" })).toBeDisabled();
    // The resend needs no preview, so one that now refuses cannot block it.
    expect(h.previewClaimAttach).not.toHaveBeenCalled();
    await user.click(tick());
    await user.click(attachButton());
    await waitFor(() => expect(calls.onAttached).toHaveBeenCalled());
    expect(h.claimAttach).toHaveBeenCalledTimes(1);
    expect(h.claimAttach.mock.calls[0][0]).toEqual(pending);
  });

  it("adopts a request with no clear answer that the page saves after the form mounted", async () => {
    const pending: AttachBody = {
      conversion_id: "90501",
      user_id: MEMBER_A,
      order_id: "240915ABCD01",
      reason: REASON,
      confirm: true,
      preview_token: "pt-old",
      idempotency_key: "key-from-the-first-try",
    };
    h.claimAttach.mockResolvedValue({
      operation_status: "completed",
      replayed: true,
    });
    const user = userEvent.setup();
    const calls = setup();
    expect(screen.getByRole("button", { name: "Preview" })).toBeEnabled();
    calls.setPending(pending);
    expect(await screen.findByText(ATTACH_UNKNOWN)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Preview" })).toBeDisabled();
    await user.click(tick());
    await user.click(attachButton());
    await waitFor(() => expect(calls.onAttached).toHaveBeenCalled());
    expect(h.claimAttach.mock.calls[0][0]).toEqual(pending);
  });

  it("after OPERATION_FAILED_EARLIER on a resend, keeps the page's warning but drops the request and allows a new preview", async () => {
    h.previewClaimAttach.mockResolvedValue(attachablePreview());
    h.claimAttach.mockRejectedValueOnce(new Error("Network Error"));
    // The server sends this only for a request id it already knows.
    h.claimAttach.mockRejectedValueOnce({
      status: 409,
      data: {
        code: "OPERATION_FAILED_EARLIER",
        message:
          "This attempt stopped before it finished, so it may have failed earlier or may already have been applied. Check the record, then preview it again.",
      },
    });
    const user = userEvent.setup();
    const calls = setup();
    await previewAndConfirm(user);
    await user.click(attachButton());
    await screen.findByText(ATTACH_UNKNOWN);
    await user.click(tick());
    await user.click(attachButton());
    expect(
      await screen.findByText(/may already have been applied/),
    ).toBeInTheDocument();
    const [first, second] = h.claimAttach.mock.calls.map(([body]) => body);
    expect(second.idempotency_key).toBe(first.idempotency_key);
    expect(calls.onUnknown).toHaveBeenLastCalledWith(
      expect.stringMatching(/may already have been applied/),
      true,
      null,
    );
    expect(calls.onProblem).not.toHaveBeenCalled();
    expect(calls.onAttached).not.toHaveBeenCalled();
    // The request is dropped: the form unlocks for a new preview.
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Preview" })).toBeEnabled(),
    );
    expect(screen.queryByText("The attach to send again")).toBeNull();
  });

  it("reads a 200 with no operation status as no clear answer, never as Not attached", async () => {
    h.previewClaimAttach.mockResolvedValue(attachablePreview());
    h.claimAttach.mockResolvedValueOnce({ replayed: false });
    const user = userEvent.setup();
    const calls = setup();
    await previewAndConfirm(user);
    await user.click(attachButton());
    expect(await screen.findByText(ATTACH_UNKNOWN)).toBeInTheDocument();
    expect(screen.queryByText(/^Not attached/)).toBeNull();
    expect(calls.onProblem).not.toHaveBeenCalled();
    expect(calls.onUnknown).toHaveBeenCalledWith(
      ATTACH_UNKNOWN_CLOSED,
      true,
      h.claimAttach.mock.calls[0][0],
    );
  });

  it("on a first send, another admin's lock is an answer in the server's words", async () => {
    const words =
      "Another admin is already running this on the same record. Nothing was written. Refresh and check the result.";
    h.previewClaimAttach.mockResolvedValue(attachablePreview());
    h.claimAttach.mockRejectedValueOnce({
      status: 409,
      data: { code: "OPERATION_IN_PROGRESS", message: words },
    });
    const user = userEvent.setup();
    const calls = setup();
    await previewAndConfirm(user);
    await user.click(attachButton());
    expect(await screen.findByText(words)).toBeInTheDocument();
    expect(calls.onProblem).toHaveBeenCalledWith(words, true);
    expect(calls.onUnknown).not.toHaveBeenCalled();
    expect(screen.queryByText("The attach to send again")).toBeNull();
  });

  it("on a resend, another admin's lock keeps the request: the first send may still run", async () => {
    const words =
      "Another admin is already running this on the same record. Nothing was written. Refresh and check the result.";
    h.previewClaimAttach.mockResolvedValue(attachablePreview());
    h.claimAttach
      .mockRejectedValueOnce(new Error("Network Error"))
      .mockRejectedValueOnce({
        status: 409,
        data: { code: "OPERATION_IN_PROGRESS", message: words },
      });
    const user = userEvent.setup();
    const calls = setup();
    await previewAndConfirm(user);
    await user.click(attachButton());
    await screen.findByText(ATTACH_UNKNOWN);
    await user.click(tick());
    await user.click(attachButton());
    expect(
      await screen.findByText(`${words} ${ATTACH_UNKNOWN}`),
    ).toBeInTheDocument();
    expect(calls.onProblem).not.toHaveBeenCalled();
    expect(calls.onUnknown).toHaveBeenLastCalledWith(
      `${words} ${ATTACH_UNKNOWN_CLOSED}`,
      true,
      h.claimAttach.mock.calls[0][0],
    );
    expect(screen.getByText("The attach to send again")).toBeInTheDocument();
  });

  it("on a resend, an expired preview (the real 409, no code) keeps the page's warning but drops the request and allows a new preview", async () => {
    h.previewClaimAttach.mockResolvedValue(attachablePreview());
    h.claimAttach
      .mockRejectedValueOnce(new Error("Network Error"))
      .mockRejectedValueOnce({
        response: { status: 409, data: PREVIEW_EXPIRED_REPLY },
      });
    const user = userEvent.setup();
    const calls = setup();
    await previewAndConfirm(user);
    await user.click(attachButton());
    await screen.findByText(ATTACH_UNKNOWN);
    await user.click(tick());
    await user.click(attachButton());
    expect(
      await screen.findByText(
        /^Preview this change again.*may have been attached/,
      ),
    ).toBeInTheDocument();
    const [first, second] = h.claimAttach.mock.calls.map(([body]) => body);
    expect(second.idempotency_key).toBe(first.idempotency_key);
    expect(calls.onUnknown).toHaveBeenLastCalledWith(
      expect.stringMatching(
        /^Preview this change again.*may have been attached/,
      ),
      true,
      null,
    );
    // Never "Not attached": the first send may have landed.
    expect(calls.onProblem).not.toHaveBeenCalled();
    expect(calls.onAttached).not.toHaveBeenCalled();
    // The request is dropped: the form unlocks for a new preview.
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Preview" })).toBeEnabled(),
    );
    expect(screen.queryByText("The attach to send again")).toBeNull();
  });

  it.each([
    {
      branch: "an expired preview",
      error: { response: { status: 409, data: PREVIEW_EXPIRED_REPLY } },
    },
    {
      branch: "OPERATION_FAILED_EARLIER",
      error: {
        status: 409,
        data: {
          code: "OPERATION_FAILED_EARLIER",
          message:
            "This attempt stopped before it finished, so it may have failed earlier or may already have been applied. Check the record, then preview it again.",
        },
      },
    },
  ])(
    "on a resend refused by $branch, re-reads the list and the preview, and the next Attach is a new request on the new preview",
    async ({ error }) => {
      h.previewClaimAttach
        .mockResolvedValueOnce(attachablePreview({ token: "pt-old" }))
        .mockResolvedValue(attachablePreview({ token: "pt-new" }));
      h.claimAttach
        .mockRejectedValueOnce(new Error("Network Error"))
        .mockRejectedValueOnce(error)
        .mockResolvedValueOnce({
          operation_status: "completed",
          replayed: false,
        });
      const user = userEvent.setup();
      const calls = setup();
      await previewAndConfirm(user);
      await user.click(attachButton());
      await screen.findByText(ATTACH_UNKNOWN);
      // No clear answer yet: the list is not re-read.
      expect(calls.onListChanged).not.toHaveBeenCalled();
      await user.click(tick());
      await user.click(attachButton());
      await waitFor(() => expect(h.claimAttach).toHaveBeenCalledTimes(2));
      // The refusal re-reads the list and the preview, unasked.
      await waitFor(() => expect(calls.onListChanged).toHaveBeenCalledTimes(1));
      await waitFor(() =>
        expect(h.previewClaimAttach).toHaveBeenCalledTimes(2),
      );
      // The next Attach sends the new preview's token with a new request id.
      const reason = screen.getByRole("textbox", { name: "Reason" });
      await user.clear(reason);
      await user.type(reason, REASON);
      if (!(tick() as HTMLInputElement).checked) await user.click(tick());
      await waitFor(() => expect(attachButton()).toBeEnabled());
      await user.click(attachButton());
      await waitFor(() => expect(h.claimAttach).toHaveBeenCalledTimes(3));
      const [first, second, third] = h.claimAttach.mock.calls.map(
        ([body]) => body,
      );
      expect(first.preview_token).toBe("pt-old");
      expect(second.idempotency_key).toBe(first.idempotency_key);
      expect(third.preview_token).toBe("pt-new");
      expect(third.idempotency_key).toEqual(expect.any(String));
      expect(third.idempotency_key).not.toBe(first.idempotency_key);
      await waitFor(() => expect(calls.onAttached).toHaveBeenCalled());
      expect(calls.onListChanged).toHaveBeenCalledTimes(2);
    },
  );

  it("on a first send, an expired preview is an answer in the server's words", async () => {
    h.previewClaimAttach.mockResolvedValue(attachablePreview());
    h.claimAttach.mockRejectedValueOnce({
      response: { status: 409, data: PREVIEW_EXPIRED_REPLY },
    });
    const user = userEvent.setup();
    const calls = setup();
    await previewAndConfirm(user);
    await user.click(attachButton());
    expect(
      await screen.findByText(PREVIEW_EXPIRED_REPLY.message),
    ).toBeInTheDocument();
    expect(calls.onProblem).toHaveBeenCalledWith(
      PREVIEW_EXPIRED_REPLY.message,
      true,
    );
    expect(calls.onUnknown).not.toHaveBeenCalled();
  });

  it("on a resend, an edge 429 or 408 keeps the saved request id", async () => {
    h.previewClaimAttach.mockResolvedValue(attachablePreview());
    h.claimAttach
      .mockRejectedValueOnce(new Error("Network Error"))
      .mockRejectedValueOnce({ status: 429, data: {} })
      .mockRejectedValueOnce({ response: { status: 408, data: "" } })
      .mockResolvedValueOnce({ operation_status: "completed", replayed: true });
    const user = userEvent.setup();
    const calls = setup();
    await previewAndConfirm(user);
    await user.click(attachButton());
    for (let send = 0; send < 3; send += 1) {
      await screen.findByText("The attach to send again");
      await user.click(tick());
      await user.click(attachButton());
      await waitFor(() =>
        expect(h.claimAttach).toHaveBeenCalledTimes(send + 2),
      );
    }
    await waitFor(() => expect(calls.onAttached).toHaveBeenCalled());
    expect(calls.onProblem).not.toHaveBeenCalled();
    const keys = h.claimAttach.mock.calls.map(([body]) => body.idempotency_key);
    expect(keys).toHaveLength(4);
    expect(new Set(keys).size).toBe(1);
  });
});

describe("AttachMember: one attach at a time", () => {
  it("turns the fields and Preview off while its attach runs", async () => {
    h.previewClaimAttach.mockResolvedValue(attachablePreview());
    let resolve: (value: unknown) => void = () => {};
    h.claimAttach.mockReturnValue(new Promise((r) => (resolve = r)));
    const user = userEvent.setup();
    setup(unclaimedRow({ order_numbers: ["240915ABCD01", "240915ABCD02"] }));
    await previewAndConfirm(user);
    await user.click(attachButton());
    await waitFor(() => expect(h.claimAttach).toHaveBeenCalledTimes(1));
    expect(screen.getByRole("button", { name: "Preview" })).toBeDisabled();
    expect(screen.getByRole("textbox", { name: "Reason" })).toBeDisabled();
    expect(
      screen.getByRole("combobox", { name: "Order number" }),
    ).toBeDisabled();
    resolve({ operation_status: "completed", replayed: false });
  });

  it("turns another form off while an attach from a form opened earlier runs", async () => {
    h.previewClaimAttach.mockResolvedValue(attachablePreview());
    let resolve: (value: unknown) => void = () => {};
    h.claimAttach.mockReturnValue(new Promise((r) => (resolve = r)));
    const user = userEvent.setup();
    const client = makeTestQueryClient();
    const noop = {
      onAttached: vi.fn(),
      onProblem: vi.fn(),
      onUnknown: vi.fn(),
      onListChanged: vi.fn(async () => {}),
    };
    const first = render(
      <QueryClientProvider client={client}>
        <AttachMember row={unclaimedRow()} {...noop} />
      </QueryClientProvider>,
    );
    await previewAndConfirm(user);
    await user.click(attachButton());
    await waitFor(() => expect(h.claimAttach).toHaveBeenCalledTimes(1));
    // The panel closes while the attach runs, and another order opens.
    first.unmount();
    render(
      <QueryClientProvider client={client}>
        <div data-testid="second">
          <AttachMember
            row={unclaimedRow({ conversion_id: "90777" })}
            {...noop}
          />
        </div>
      </QueryClientProvider>,
    );
    const second = within(screen.getByTestId("second"));
    expect(second.getByRole("button", { name: "Preview" })).toBeDisabled();
    resolve({ operation_status: "completed", replayed: false });
    await waitFor(() =>
      expect(second.getByRole("button", { name: "Preview" })).toBeEnabled(),
    );
  });
});
