// @vitest-environment happy-dom
import { QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { makeTestQueryClient } from "@/redesign/testing/appQueryClient";
import type { HeldConversionRow } from "@/lib/api/moneyOperationsApi";

const api = vi.hoisted(() => ({
  previewHeldConversion: vi.fn(),
  decideHeldConversion: vi.fn(),
}));

vi.mock("@/lib/api/moneyOperationsApi", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/moneyOperationsApi")>()),
  previewHeldConversion: api.previewHeldConversion,
  decideHeldConversion: api.decideHeldConversion,
}));

import { HELD_KEEP_NOTE_EFFECT } from "@/lib/mockHeldConversions";

import HeldDecision from "./HeldDecision";
import { BOARD_ROWS, heldPreview, heldRow } from "./heldFixtures";
import {
  DECISION_UNKNOWN,
  DECISION_UNKNOWN_CLOSED,
  PICK_A_DECISION,
  REASON_CLEARED,
} from "./heldModel";

const REASON = "Matched the order in the partner export";
const KEY_SHAPE = /^[A-Za-z0-9_-]{16,128}$/;
const TICK = "I read the click proof above";
const STALE =
  "This record changed after you previewed it. Nothing was written. Preview it again.";
const FORBIDDEN =
  "You don't have permission for this action. Ask an administrator if you need access.";

function board(id: string): HeldConversionRow {
  const row = BOARD_ROWS.find((candidate) => candidate.conversion_id === id);
  if (!row) throw new Error(`no board row ${id}`);
  return row;
}

function renderDecision(row: HeldConversionRow) {
  const onDecided = vi.fn();
  const onProblem = vi.fn();
  const onUnknown = vi.fn();
  const onListChanged = vi.fn();
  const client = makeTestQueryClient();
  render(
    <QueryClientProvider client={client}>
      <HeldDecision
        row={row}
        onDecided={onDecided}
        onProblem={onProblem}
        onUnknown={onUnknown}
        onListChanged={onListChanged}
      />
    </QueryClientProvider>,
  );
  return { onDecided, onProblem, onUnknown, onListChanged, client };
}

/** The note on board row 90455, which is kept. */
const KEPT_NOTE = "Asked the partner for the order export";

/** A kept row's preview since founder option B (#5218 round 3): Keep changes only the note. */
function keptPreview(row: HeldConversionRow, note = KEPT_NOTE) {
  const preview = heldPreview(row);
  return {
    ...preview,
    summary: {
      ...preview.summary,
      keep: {
        possible: true,
        effect: HELD_KEEP_NOTE_EFFECT,
        refusal: null,
        note_only: true,
        current_note: note,
      },
    },
  };
}

/** The decide request bodies, in order. */
function sentBodies(): Record<string, unknown>[] {
  return api.decideHeldConversion.mock.calls.map(
    ([body]) => body as Record<string, unknown>,
  );
}

afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

describe("Held conversions decision, boards 1B and 1C (#4202 slice 2)", () => {
  it("1B · draws Release and Keep from the preview, Keep first, and sends nothing before the reason and the tick", async () => {
    api.previewHeldConversion.mockResolvedValue(heldPreview(board("90401")));
    const user = userEvent.setup();
    renderDecision(board("90401"));
    const release = await screen.findByRole("radio", { name: "Release" });
    const keep = screen.getByRole("radio", { name: "Keep on hold" });
    // #5185: page 17's preview asks for the Review panel's facts too.
    expect(api.previewHeldConversion).toHaveBeenCalledWith("90401", {
      includeReview: true,
    });
    expect(release).toBeEnabled();
    expect(release).not.toBeChecked();
    expect(keep).toBeChecked();
    expect(release).toHaveAccessibleDescription(
      "Gives back the status the partner reported: Approved. The member can withdraw it at once.",
    );
    expect(keep).toHaveAccessibleDescription(
      "Stays held and unpaid. A later reviewed release is still possible.",
    );
    const tick = screen.getByRole("checkbox", { name: TICK });
    const action = screen.getByRole("button", { name: "Keep on hold" });
    expect(tick).toBeDisabled();
    expect(action).toBeDisabled();
    await user.type(
      screen.getByRole("textbox", { name: "Reason" }),
      "too short",
    );
    expect(tick).toBeDisabled();
    await user.type(
      screen.getByRole("textbox", { name: "Reason" }),
      " but long enough now",
    );
    expect(tick).toBeEnabled();
    expect(action).toBeDisabled();
    expect(api.decideHeldConversion).not.toHaveBeenCalled();
  });

  it("1B · Release sends exactly the DTO's six fields: the preview token, the trimmed reason and a fresh key", async () => {
    api.previewHeldConversion.mockResolvedValue(heldPreview(board("90401")));
    api.decideHeldConversion.mockResolvedValue({
      released: true,
      conversion_id: "90401",
      restored_status: "approved",
      operation_status: "completed",
      idempotency_key: "server-echo-0000001",
      replayed: false,
    });
    const user = userEvent.setup();
    const { onDecided, onListChanged } = renderDecision(board("90401"));
    await user.click(await screen.findByRole("radio", { name: "Release" }));
    await user.type(
      screen.getByRole("textbox", { name: "Reason" }),
      `  ${REASON}  `,
    );
    await user.click(screen.getByRole("checkbox", { name: TICK }));
    await user.click(
      screen.getByRole("button", { name: "Release to Approved" }),
    );
    await waitFor(() => expect(onDecided).toHaveBeenCalledTimes(1));
    expect(sentBodies()).toEqual([
      {
        conversion_id: "90401",
        decision: "release",
        reason: REASON,
        confirm: true,
        preview_token: "tok-90401-aaaaaaaa",
        idempotency_key: expect.stringMatching(KEY_SHAPE),
      },
    ]);
    expect(onDecided).toHaveBeenCalledWith(
      "You released conversion 90401. It now shows the partner's status: Approved. Saved in Platform activity.",
    );
    expect(onListChanged).toHaveBeenCalledTimes(1);
  });

  it("1B · Keep sends keep with the reason and reports it", async () => {
    api.previewHeldConversion.mockResolvedValue(heldPreview(board("90452")));
    api.decideHeldConversion.mockResolvedValue({
      kept: true,
      conversion_id: "90452",
      operation_status: "completed",
      idempotency_key: "server-echo-0000002",
      replayed: false,
    });
    const user = userEvent.setup();
    const { onDecided } = renderDecision(board("90452"));
    await user.type(
      await screen.findByRole("textbox", { name: "Reason" }),
      REASON,
    );
    await user.click(screen.getByRole("checkbox", { name: TICK }));
    await user.click(screen.getByRole("button", { name: "Keep on hold" }));
    await waitFor(() =>
      expect(onDecided).toHaveBeenCalledWith(
        "You kept conversion 90452 on hold. Saved in Platform activity.",
      ),
    );
    expect(sentBodies()[0]).toMatchObject({
      conversion_id: "90452",
      decision: "keep",
      reason: REASON,
      confirm: true,
      preview_token: "tok-90452-aaaaaaaa",
    });
  });

  it("1C · the partner rejected it: Release is off with the server's reason and Keep stays on", async () => {
    api.previewHeldConversion.mockResolvedValue(heldPreview(board("90433")));
    renderDecision(board("90433"));
    const release = await screen.findByRole("radio", { name: "Release" });
    expect(release).toBeDisabled();
    expect(release).toHaveAccessibleDescription(
      "Cannot release. The partner rejected it.",
    );
    const keep = screen.getByRole("radio", { name: "Keep on hold" });
    expect(keep).toBeEnabled();
    expect(keep).toBeChecked();
    expect(
      screen.getByRole("button", { name: "Keep on hold" }),
    ).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^Release to/ })).toBeNull();
  });

  it("1C · a USD payout waiting for the day's exchange rate: Release is off and Keep stays on", async () => {
    api.previewHeldConversion.mockResolvedValue(heldPreview(board("90480")));
    renderDecision(board("90480"));
    const release = await screen.findByRole("radio", { name: "Release" });
    expect(release).toBeDisabled();
    expect(release).toHaveAccessibleDescription(
      "Cannot release. Waiting for the day's exchange rate.",
    );
    expect(screen.getByRole("radio", { name: "Keep on hold" })).toBeEnabled();
  });

  it("1C · the preview's answer wins: a row the list showed releasable is off when the server now says it cannot", async () => {
    api.previewHeldConversion.mockResolvedValue(
      heldPreview(
        heldRow({
          conversion_id: "90401",
          payout: "1290.00",
          awaiting_fx: true,
          release: {
            possible: false,
            restores_to: null,
            refusal: "fx_pending",
          },
        }),
      ),
    );
    renderDecision(board("90401"));
    expect(
      await screen.findByRole("radio", { name: "Release" }),
    ).toBeDisabled();
  });

  it("nothing to decide when the server allows neither", async () => {
    api.previewHeldConversion.mockResolvedValue(
      heldPreview(
        heldRow({
          open_hold: false,
          release: {
            possible: false,
            restores_to: null,
            refusal: "already_released",
          },
        }),
      ),
    );
    renderDecision(board("90411"));
    expect(
      await screen.findByText(
        "Nothing to decide: this conversion is no longer an open hold.",
      ),
    ).toBeInTheDocument();
    expect(screen.getByRole("radio", { name: "Release" })).toBeDisabled();
    expect(screen.getByRole("radio", { name: "Keep on hold" })).toBeDisabled();
    expect(screen.queryByRole("textbox", { name: "Reason" })).toBeNull();
    expect(screen.queryByRole("checkbox", { name: TICK })).toBeNull();
  });

  it("no preview token, no decide: the tick and the button stay off", async () => {
    api.previewHeldConversion.mockResolvedValue(
      heldPreview(board("90401"), null),
    );
    const user = userEvent.setup();
    renderDecision(board("90401"));
    await user.type(
      await screen.findByRole("textbox", { name: "Reason" }),
      REASON,
    );
    expect(screen.getByRole("checkbox", { name: TICK })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Keep on hold" })).toBeDisabled();
    expect(api.decideHeldConversion).not.toHaveBeenCalled();
  });

  it("a refused decide shows the server's words; the retry is a new attempt: new key, new preview, same reason", async () => {
    api.previewHeldConversion
      .mockResolvedValueOnce(heldPreview(board("90401"), "tok-90401-first-000"))
      .mockResolvedValueOnce(
        heldPreview(board("90401"), "tok-90401-second-00"),
      );
    api.decideHeldConversion
      .mockRejectedValueOnce({
        status: 409,
        data: { statusCode: 409, message: STALE },
      })
      .mockResolvedValueOnce({
        kept: true,
        conversion_id: "90401",
        operation_status: "completed",
        idempotency_key: "server-echo-0000003",
        replayed: false,
      });
    const user = userEvent.setup();
    const { onDecided, onListChanged } = renderDecision(board("90401"));
    await user.type(
      await screen.findByRole("textbox", { name: "Reason" }),
      REASON,
    );
    await user.click(screen.getByRole("checkbox", { name: TICK }));
    await user.click(screen.getByRole("button", { name: "Keep on hold" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(STALE);
    expect(onListChanged).toHaveBeenCalledTimes(1);
    await waitFor(() =>
      expect(api.previewHeldConversion).toHaveBeenCalledTimes(2),
    );
    expect(await screen.findByRole("textbox", { name: "Reason" })).toHaveValue(
      REASON,
    );
    await user.click(screen.getByRole("checkbox", { name: TICK }));
    await user.click(screen.getByRole("button", { name: "Keep on hold" }));
    await waitFor(() => expect(onDecided).toHaveBeenCalledTimes(1));
    const [first, second] = sentBodies();
    expect(first.preview_token).toBe("tok-90401-first-000");
    expect(second.preview_token).toBe("tok-90401-second-00");
    expect(second.reason).toBe(REASON);
    expect(second.idempotency_key).toEqual(expect.stringMatching(KEY_SHAPE));
    expect(second.idempotency_key).not.toBe(first.idempotency_key);
    expect(onListChanged).toHaveBeenCalledTimes(2);
  });

  it("a 200 refusal reads its code as words, re-reads the list, and the retry is a new attempt with a new key", async () => {
    api.previewHeldConversion.mockResolvedValue(heldPreview(board("90401")));
    api.decideHeldConversion.mockResolvedValue({
      released: false,
      reason: "fx_pending",
      operation_status: "refused",
      idempotency_key: "server-echo-0000004",
      replayed: false,
    });
    const user = userEvent.setup();
    const { onDecided, onListChanged } = renderDecision(board("90401"));
    await user.click(await screen.findByRole("radio", { name: "Release" }));
    await user.type(screen.getByRole("textbox", { name: "Reason" }), REASON);
    await user.click(screen.getByRole("checkbox", { name: TICK }));
    await user.click(
      screen.getByRole("button", { name: "Release to Approved" }),
    );
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Not done: Waiting for the day's exchange rate.",
    );
    expect(onListChanged).toHaveBeenCalledTimes(1);
    await waitFor(() =>
      expect(api.previewHeldConversion).toHaveBeenCalledTimes(2),
    );
    await user.click(await screen.findByRole("checkbox", { name: TICK }));
    await user.click(
      screen.getByRole("button", { name: "Release to Approved" }),
    );
    await waitFor(() =>
      expect(api.decideHeldConversion).toHaveBeenCalledTimes(2),
    );
    const [first, second] = sentBodies();
    expect(second.idempotency_key).not.toBe(first.idempotency_key);
    expect(onDecided).not.toHaveBeenCalled();
  });

  it("no answer from the server: the retry reuses the same key and preview, and the list is not read again", async () => {
    api.previewHeldConversion.mockResolvedValue(heldPreview(board("90401")));
    api.decideHeldConversion
      .mockRejectedValueOnce(
        new Error(
          "Couldn't reach the server. Check your connection and try again.",
        ),
      )
      .mockResolvedValueOnce({
        kept: true,
        conversion_id: "90401",
        operation_status: "completed",
        idempotency_key: "server-echo-0000005",
        replayed: true,
      });
    const user = userEvent.setup();
    const { onDecided, onListChanged } = renderDecision(board("90401"));
    await user.type(
      await screen.findByRole("textbox", { name: "Reason" }),
      REASON,
    );
    await user.click(screen.getByRole("checkbox", { name: TICK }));
    await user.click(screen.getByRole("button", { name: "Keep on hold" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      DECISION_UNKNOWN,
    );
    expect(onListChanged).not.toHaveBeenCalled();
    expect(api.previewHeldConversion).toHaveBeenCalledTimes(1);
    await user.click(screen.getByRole("checkbox", { name: TICK }));
    await user.click(screen.getByRole("button", { name: "Keep on hold" }));
    await waitFor(() => expect(onDecided).toHaveBeenCalledTimes(1));
    const [first, second] = sentBodies();
    expect(second.idempotency_key).toBe(first.idempotency_key);
    expect(second.preview_token).toBe(first.preview_token);
  });

  it("a 502 from the edge is no answer: it may have been saved, the cards and the reason lock, and the retry repeats the same request (#5218)", async () => {
    api.previewHeldConversion.mockResolvedValue(heldPreview(board("90401")));
    api.decideHeldConversion
      .mockRejectedValueOnce({
        status: 502,
        data: "<html>502 Bad Gateway</html>",
      })
      .mockResolvedValueOnce({
        kept: true,
        conversion_id: "90401",
        operation_status: "completed",
        idempotency_key: "server-echo-0000007",
        replayed: true,
      });
    const user = userEvent.setup();
    const { onDecided, onProblem, onUnknown, onListChanged } = renderDecision(
      board("90401"),
    );
    await user.type(
      await screen.findByRole("textbox", { name: "Reason" }),
      REASON,
    );
    await user.click(screen.getByRole("checkbox", { name: TICK }));
    await user.click(screen.getByRole("button", { name: "Keep on hold" }));
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(DECISION_UNKNOWN);
    expect(alert).not.toHaveTextContent("Nothing was written");
    expect(onUnknown).toHaveBeenCalledWith(DECISION_UNKNOWN_CLOSED, true, {
      decision: "keep",
      note: REASON,
    });
    expect(onProblem).not.toHaveBeenCalled();
    expect(onListChanged).not.toHaveBeenCalled();
    expect(api.previewHeldConversion).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("radio", { name: "Release" })).toBeDisabled();
    expect(screen.getByRole("radio", { name: "Keep on hold" })).toBeDisabled();
    expect(screen.getByRole("textbox", { name: "Reason" })).toBeDisabled();
    await user.click(screen.getByRole("checkbox", { name: TICK }));
    await user.click(screen.getByRole("button", { name: "Keep on hold" }));
    await waitFor(() => expect(onDecided).toHaveBeenCalledTimes(1));
    const [first, second] = sentBodies();
    expect(second).toEqual(first);
    await waitFor(() => expect(onListChanged).toHaveBeenCalledTimes(1));
  });

  it.each([
    ["no decision status", { kept: true, conversion_id: "90401" }],
    ["an empty body", ""],
    ["a status the page does not know", { operation_status: "running" }],
  ] as const)(
    "a 200 with %s is no answer: it may have been saved, the key is kept, the list is not read again, and the retry repeats the same request (#5218)",
    async (_label, first) => {
      api.previewHeldConversion.mockResolvedValue(heldPreview(board("90401")));
      api.decideHeldConversion
        .mockResolvedValueOnce(first)
        .mockResolvedValueOnce({
          kept: true,
          conversion_id: "90401",
          operation_status: "completed",
          idempotency_key: "server-echo-0000011",
          replayed: true,
        });
      const user = userEvent.setup();
      const { onDecided, onProblem, onUnknown, onListChanged } = renderDecision(
        board("90401"),
      );
      await user.type(
        await screen.findByRole("textbox", { name: "Reason" }),
        REASON,
      );
      await user.click(screen.getByRole("checkbox", { name: TICK }));
      await user.click(screen.getByRole("button", { name: "Keep on hold" }));
      const alert = await screen.findByRole("alert");
      expect(alert).toHaveTextContent(DECISION_UNKNOWN);
      expect(alert).not.toHaveTextContent("Not done");
      expect(onProblem).not.toHaveBeenCalled();
      expect(onUnknown).toHaveBeenCalledWith(DECISION_UNKNOWN_CLOSED, true, {
        decision: "keep",
        note: REASON,
      });
      expect(onListChanged).not.toHaveBeenCalled();
      expect(api.previewHeldConversion).toHaveBeenCalledTimes(1);
      expect(screen.getByRole("radio", { name: "Release" })).toBeDisabled();
      expect(screen.getByRole("textbox", { name: "Reason" })).toBeDisabled();
      await user.click(screen.getByRole("checkbox", { name: TICK }));
      await user.click(screen.getByRole("button", { name: "Keep on hold" }));
      await waitFor(() => expect(onDecided).toHaveBeenCalledTimes(1));
      const [sent, retry] = sentBodies();
      expect(retry).toEqual(sent);
    },
  );

  it("a row already kept: Keep becomes Update note with the current note, and nothing is chosen until the admin picks (#5218 round 3, option B)", async () => {
    api.previewHeldConversion.mockResolvedValue(keptPreview(board("90455")));
    const user = userEvent.setup();
    renderDecision(board("90455"));
    const update = await screen.findByRole("radio", { name: "Update note" });
    expect(update).toBeEnabled();
    expect(update).not.toBeChecked();
    expect(update).toHaveAccessibleDescription(
      `${HELD_KEEP_NOTE_EFFECT} Current note: ${KEPT_NOTE}.`,
    );
    const release = screen.getByRole("radio", { name: "Release" });
    expect(release).toBeEnabled();
    expect(release).not.toBeChecked();
    expect(screen.queryByRole("radio", { name: "Keep on hold" })).toBeNull();
    expect(screen.getByText(PICK_A_DECISION)).toBeInTheDocument();
    expect(screen.queryByRole("textbox", { name: "Reason" })).toBeNull();
    expect(screen.queryByRole("button", { name: /^Release to/ })).toBeNull();
    await user.click(release);
    expect(screen.getByRole("textbox", { name: "Reason" })).toHaveValue("");
    expect(
      screen.getByRole("button", { name: "Release to Approved" }),
    ).toBeDisabled();
  });

  it("Update note goes on only for a note that differs from the current one, sends a keep, and says the note was updated (#5218 round 3, option B)", async () => {
    api.previewHeldConversion.mockResolvedValue(keptPreview(board("90455")));
    api.decideHeldConversion.mockResolvedValue({
      kept: true,
      note_updated: true,
      conversion_id: "90455",
      operation_status: "completed",
      idempotency_key: "server-echo-0000022",
      replayed: false,
    });
    const user = userEvent.setup();
    const { onDecided } = renderDecision(board("90455"));
    await user.click(await screen.findByRole("radio", { name: "Update note" }));
    const note = screen.getByRole("textbox", { name: "Note" });
    expect(note).toHaveValue("");
    expect(note).toHaveAccessibleDescription(
      "At least 10 characters, and different from the current note. Saved in Platform activity.",
    );
    await user.type(note, `  ${KEPT_NOTE} `);
    expect(screen.getByRole("checkbox", { name: TICK })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Update note" })).toBeDisabled();
    await user.clear(note);
    const newNote = "Partner called back, the export arrives on Monday";
    await user.type(note, newNote);
    await user.click(screen.getByRole("checkbox", { name: TICK }));
    await user.click(screen.getByRole("button", { name: "Update note" }));
    await waitFor(() =>
      expect(onDecided).toHaveBeenCalledWith(
        "You updated the note on conversion 90455. It stays on hold, and nothing else changed. Saved in Platform activity.",
      ),
    );
    expect(sentBodies()).toEqual([
      expect.objectContaining({
        conversion_id: "90455",
        decision: "keep",
        reason: newNote,
      }),
    ]);
  });

  it("a Keep refused because the row was kept meanwhile never turns into a Release or a note change: nothing is chosen and the reason is gone (#5218 r2 M1, round 3)", async () => {
    api.previewHeldConversion
      .mockResolvedValueOnce(
        heldPreview(board("90452"), "tok-90452-first-0000"),
      )
      .mockResolvedValueOnce(keptPreview(board("90452")));
    api.decideHeldConversion
      .mockResolvedValueOnce({
        kept: false,
        reason: "kept_since_preview",
        operation_status: "refused",
        idempotency_key: "server-echo-0000019",
        replayed: false,
      })
      .mockResolvedValueOnce({
        released: true,
        conversion_id: "90452",
        restored_status: "approved",
        operation_status: "completed",
        idempotency_key: "server-echo-0000020",
        replayed: false,
      });
    const keepReason = "Still waiting for the partner export, keep it held";
    const user = userEvent.setup();
    const { onDecided } = renderDecision(board("90452"));
    // The admin's own pick: Keep, chosen by hand (it starts preselected, so
    // pick Release first to make the Keep click a real choice).
    await user.click(await screen.findByRole("radio", { name: "Release" }));
    await user.click(screen.getByRole("radio", { name: "Keep on hold" }));
    expect(screen.getByRole("radio", { name: "Keep on hold" })).toBeChecked();
    await user.type(
      screen.getByRole("textbox", { name: "Reason" }),
      keepReason,
    );
    await user.click(screen.getByRole("checkbox", { name: TICK }));
    await user.click(screen.getByRole("button", { name: "Keep on hold" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Not done: Another admin kept it on hold after you opened it, so your reason was not saved.",
    );
    await waitFor(() =>
      expect(api.previewHeldConversion).toHaveBeenCalledTimes(2),
    );
    // Even the admin's own Keep pick is dropped: the card now means a note change.
    const update = await screen.findByRole("radio", { name: "Update note" });
    expect(update).not.toBeChecked();
    const release = screen.getByRole("radio", { name: "Release" });
    expect(release).not.toBeChecked();
    expect(screen.queryByRole("textbox", { name: "Reason" })).toBeNull();
    expect(screen.queryByRole("textbox", { name: "Note" })).toBeNull();
    expect(screen.queryByRole("button", { name: /^Release to/ })).toBeNull();
    // The emptied box says so (#5218 round 3 delta, Low 2).
    expect(screen.getByText(REASON_CLEARED)).toBeInTheDocument();
    // Only an explicit pick and a new reason send a Release.
    await user.click(release);
    expect(screen.queryByText(REASON_CLEARED)).toBeNull();
    const reason = screen.getByRole("textbox", { name: "Reason" });
    expect(reason).toHaveValue("");
    await user.type(reason, REASON);
    await user.click(screen.getByRole("checkbox", { name: TICK }));
    await user.click(
      screen.getByRole("button", { name: "Release to Approved" }),
    );
    await waitFor(() => expect(onDecided).toHaveBeenCalledTimes(1));
    const [sent, next] = sentBodies();
    expect(sent).toMatchObject({ decision: "keep", reason: keepReason });
    expect(next).toMatchObject({ decision: "release", reason: REASON });
  });

  it("the cleared line belongs to the read that emptied a typed reason: a later read that empties nothing says only Pick a decision (#5218 round 3 delta, Low 2)", async () => {
    // Release off on the kept row: only Update note stays open.
    const releaseOff = keptPreview(
      heldRow({
        ...board("90452"),
        awaiting_fx: true,
        release: { possible: false, restores_to: null, refusal: "fx_pending" },
      }),
    );
    api.previewHeldConversion
      .mockResolvedValueOnce(
        heldPreview(board("90452"), "tok-90452-first-0000"),
      )
      .mockResolvedValueOnce(keptPreview(board("90452")))
      .mockResolvedValue(releaseOff);
    const user = userEvent.setup();
    const { client } = renderDecision(board("90452"));
    // Keep starts chosen on the open row; the admin types a reason for it.
    await user.type(
      await screen.findByRole("textbox", { name: "Reason" }),
      "Still waiting for the partner export",
    );
    // A read shows the row kept by another admin: the typed reason goes, and the page says so.
    await act(() => client.refetchQueries());
    expect(await screen.findByText(REASON_CLEARED)).toBeInTheDocument();
    // The admin picks Release and types nothing.
    await user.click(screen.getByRole("radio", { name: "Release" }));
    expect(screen.getByRole("textbox", { name: "Reason" })).toHaveValue("");
    // The next read turns Release off. Nothing typed was emptied this time.
    await act(() => client.refetchQueries());
    expect(await screen.findByText(PICK_A_DECISION)).toBeInTheDocument();
    expect(screen.queryByText(REASON_CLEARED)).toBeNull();
    expect(screen.getByRole("radio", { name: "Release" })).toBeDisabled();
  });

  it("a Release pick dropped when the Keep card turns into Update note says the conversion changed, never that Release is closed: Release stays open (#5218 round 4, Low 1)", async () => {
    api.previewHeldConversion
      .mockResolvedValueOnce(
        heldPreview(board("90452"), "tok-90452-first-0000"),
      )
      .mockResolvedValueOnce(keptPreview(board("90452")));
    // Another admin's first Keep holds the run lock when this Release lands.
    api.decideHeldConversion.mockRejectedValueOnce({
      status: 409,
      data: {
        statusCode: 409,
        code: "OPERATION_IN_PROGRESS",
        message:
          "Another admin is already running this on the same record. Nothing was written. Refresh and check the result.",
      },
    });
    const user = userEvent.setup();
    renderDecision(board("90452"));
    await user.click(await screen.findByRole("radio", { name: "Release" }));
    await user.type(screen.getByRole("textbox", { name: "Reason" }), REASON);
    await user.click(screen.getByRole("checkbox", { name: TICK }));
    await user.click(screen.getByRole("button", { name: /^Release to/ }));
    await screen.findByRole("alert");
    await screen.findByRole("radio", { name: "Update note" });
    // The re-read shows the row kept; Release is still possible, but the pick
    // and its reason were dropped, so the admin picks again.
    const release = screen.getByRole("radio", { name: "Release" });
    expect(release).toBeEnabled();
    expect(release).not.toBeChecked();
    expect(
      screen.getByText(
        "The reason you typed was cleared, because this conversion changed after you opened it. Pick a decision above to go on.",
      ),
    ).toBeInTheDocument();
    expect(screen.queryByText(/no longer open/)).toBeNull();
  });

  it("a typed reason emptied because nothing is open any more says Nothing to decide, never the cleared line (#5218 round 4, Low 2)", async () => {
    api.previewHeldConversion
      .mockResolvedValueOnce(
        heldPreview(board("90401"), "tok-90401-first-0000"),
      )
      .mockResolvedValueOnce(
        heldPreview(
          heldRow({
            ...board("90401"),
            open_hold: false,
            release: {
              possible: false,
              restores_to: null,
              refusal: "already_released",
            },
          }),
        ),
      );
    api.decideHeldConversion.mockResolvedValueOnce({
      kept: false,
      reason: "not_an_open_hold",
      operation_status: "refused",
      idempotency_key: "server-echo-0000099",
      replayed: false,
    });
    const user = userEvent.setup();
    renderDecision(board("90401"));
    await user.type(
      await screen.findByRole("textbox", { name: "Reason" }),
      "Still waiting for the partner export",
    );
    await user.click(screen.getByRole("checkbox", { name: TICK }));
    await user.click(screen.getByRole("button", { name: "Keep on hold" }));
    expect(
      await screen.findByText(
        "Nothing to decide: this conversion is no longer an open hold.",
      ),
    ).toBeInTheDocument();
    expect(screen.queryByText(REASON_CLEARED)).toBeNull();
    expect(screen.queryByText(PICK_A_DECISION)).toBeNull();
  });

  it("changing the decision clears the reason typed for the other one (#5218 r2, M1)", async () => {
    api.previewHeldConversion.mockResolvedValue(heldPreview(board("90401")));
    const user = userEvent.setup();
    renderDecision(board("90401"));
    const reason = await screen.findByRole("textbox", { name: "Reason" });
    await user.type(reason, "Typed while Keep was chosen");
    await user.click(screen.getByRole("radio", { name: "Release" }));
    expect(screen.getByRole("textbox", { name: "Reason" })).toHaveValue("");
    await user.type(
      screen.getByRole("textbox", { name: "Reason" }),
      "Typed while Release was chosen",
    );
    await user.click(screen.getByRole("radio", { name: "Keep on hold" }));
    expect(screen.getByRole("textbox", { name: "Reason" })).toHaveValue("");
    // The admin's own switch empties the box without the cleared note.
    expect(screen.queryByText(REASON_CLEARED)).toBeNull();
  });

  it("a row already kept that cannot be released: only Update note is open, and nothing is chosen (#5218 round 3, option B)", async () => {
    api.previewHeldConversion.mockResolvedValue(
      keptPreview(
        heldRow({
          ...board("90455"),
          awaiting_fx: true,
          release: {
            possible: false,
            restores_to: null,
            refusal: "fx_pending",
          },
        }),
      ),
    );
    renderDecision(board("90455"));
    const update = await screen.findByRole("radio", { name: "Update note" });
    expect(update).toBeEnabled();
    expect(update).not.toBeChecked();
    expect(screen.getByRole("radio", { name: "Release" })).toBeDisabled();
    expect(screen.getByText(PICK_A_DECISION)).toBeInTheDocument();
  });

  it("a note the server finds the same as the saved one says so (#5218 round 3, option B)", async () => {
    api.previewHeldConversion.mockResolvedValue(keptPreview(board("90455")));
    api.decideHeldConversion.mockResolvedValue({
      kept: false,
      reason: "already_kept",
      operation_status: "refused",
      idempotency_key: "server-echo-0000012",
      replayed: false,
    });
    const user = userEvent.setup();
    const { onProblem } = renderDecision(board("90455"));
    await user.click(await screen.findByRole("radio", { name: "Update note" }));
    await user.type(
      screen.getByRole("textbox", { name: "Note" }),
      "A note that differs from the one on file",
    );
    await user.click(screen.getByRole("checkbox", { name: TICK }));
    await user.click(screen.getByRole("button", { name: "Update note" }));
    const words =
      "Not done: The note is the same as the one already saved, so nothing changed.";
    expect(await screen.findByRole("alert")).toHaveTextContent(words);
    expect(onProblem).toHaveBeenCalledWith(words, true);
  });

  it("a refusal moves focus to the problem line, inside the panel, while the fresh preview loads (#5218)", async () => {
    api.previewHeldConversion
      .mockResolvedValueOnce(heldPreview(board("90401")))
      .mockReturnValueOnce(new Promise(() => {}));
    api.decideHeldConversion.mockRejectedValueOnce({
      status: 409,
      data: { statusCode: 409, message: STALE },
    });
    const user = userEvent.setup();
    renderDecision(board("90401"));
    await user.type(
      await screen.findByRole("textbox", { name: "Reason" }),
      REASON,
    );
    await user.click(screen.getByRole("checkbox", { name: TICK }));
    await user.click(screen.getByRole("button", { name: "Keep on hold" }));
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(STALE);
    expect(await screen.findByRole("status")).toHaveTextContent(
      "Loading the decision",
    );
    expect(alert).toHaveFocus();
  });

  it("the preview's own refusal shows the server's words, and Try again asks again", async () => {
    api.previewHeldConversion
      .mockRejectedValueOnce({
        status: 403,
        data: { statusCode: 403, message: FORBIDDEN },
      })
      .mockResolvedValueOnce(heldPreview(board("90401")));
    const user = userEvent.setup();
    renderDecision(board("90401"));
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Could not load the decision");
    expect(alert).toHaveTextContent(FORBIDDEN);
    await user.click(within(alert).getByRole("button", { name: "Try again" }));
    expect(
      await screen.findByRole("radio", { name: "Release" }),
    ).toBeInTheDocument();
    expect(api.previewHeldConversion).toHaveBeenCalledTimes(2);
  });

  it("A11y · the cards are one named group and every control has a name", async () => {
    api.previewHeldConversion.mockResolvedValue(heldPreview(board("90401")));
    renderDecision(board("90401"));
    const group = await screen.findByRole("group", {
      name: "Release or keep on hold",
    });
    expect(within(group).getAllByRole("radio")).toHaveLength(2);
    expect(
      screen.getByRole("heading", { name: "Your decision" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("textbox", { name: "Reason" }),
    ).toHaveAccessibleDescription(
      "At least 10 characters. Saved in Platform activity.",
    );
    for (const button of screen.getAllByRole("button")) {
      const name =
        button.getAttribute("aria-label") ?? button.textContent ?? "";
      expect(name.trim().length).toBeGreaterThan(0);
    }
  });
});

/*
 * #5185 (founder decision, 7 Nov 2026): when the server's preview could not
 * read the click proof (every proof line says "Could not be read this time"),
 * Release is off in the founder's words until a re-read works, and Keep stays
 * available. Try again reads the preview again; focus lands on what the
 * re-read leaves to press.
 */
describe("Release waits for a click-proof re-read (#5185, founder decision 7 Nov 2026)", () => {
  const UNREAD_HELP =
    "Cannot release. Click proof could not be read. Try again before releasing.";

  function unreadPreview(row: HeldConversionRow) {
    return heldPreview(
      heldRow({
        ...row,
        user_id: "6650a1b2c3d4e5f6a77c1d03",
        click_proof: null,
        release: {
          possible: false,
          restores_to: null,
          refusal: "click_proof_unread",
        },
      }),
      `tok-${String(row.conversion_id)}-unread00`,
    );
  }

  it("Release is off in the founder's words and Keep stays on, chosen; Try again reads again, Release opens and takes focus", async () => {
    api.previewHeldConversion
      .mockResolvedValueOnce(unreadPreview(board("90401")))
      .mockResolvedValueOnce(heldPreview(board("90401")));
    const user = userEvent.setup();
    renderDecision(board("90401"));

    const release = await screen.findByRole("radio", { name: "Release" });
    expect(release).toBeDisabled();
    expect(release).toHaveAccessibleDescription(UNREAD_HELP);
    const keep = screen.getByRole("radio", { name: "Keep on hold" });
    expect(keep).toBeEnabled();
    expect(keep).toBeChecked();
    const again = screen.getByRole("button", { name: "Try again" });
    expect(again).toHaveAccessibleDescription(UNREAD_HELP);
    expect(screen.queryByRole("button", { name: /^Release to/ })).toBeNull();

    await user.click(again);
    const reopened = await screen.findByRole("radio", { name: "Release" });
    await waitFor(() => expect(reopened).toBeEnabled());
    expect(api.previewHeldConversion).toHaveBeenCalledTimes(2);
    expect(api.previewHeldConversion).toHaveBeenLastCalledWith("90401", {
      includeReview: true,
    });
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
    await waitFor(() => expect(reopened).toHaveFocus());
    expect(api.decideHeldConversion).not.toHaveBeenCalled();
  });

  it("a re-read that still cannot read the proof keeps Release off, and focus lands on the new Try again", async () => {
    let answer: (value: unknown) => void = () => {};
    api.previewHeldConversion
      .mockResolvedValueOnce(unreadPreview(board("90401")))
      .mockReturnValueOnce(
        new Promise((resolve) => {
          answer = resolve;
        }),
      );
    const user = userEvent.setup();
    renderDecision(board("90401"));
    await user.click(await screen.findByRole("button", { name: "Try again" }));
    // While it reads, the pressed button is gone.
    expect(await screen.findByRole("status")).toHaveTextContent(
      "Loading the decision",
    );
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
    await act(async () => {
      answer(unreadPreview(board("90401")));
    });
    const again = await screen.findByRole("button", { name: "Try again" });
    await waitFor(() => expect(again).toHaveFocus());
    expect(screen.getByRole("radio", { name: "Release" })).toBeDisabled();
  });

  it("a re-read the server does not answer shows Could not load, and focus lands on its Try again", async () => {
    api.previewHeldConversion
      .mockResolvedValueOnce(unreadPreview(board("90401")))
      .mockRejectedValueOnce({
        status: 500,
        data: { statusCode: 500, message: "Internal server error" },
      });
    const user = userEvent.setup();
    renderDecision(board("90401"));
    await user.click(await screen.findByRole("button", { name: "Try again" }));
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Could not load the decision");
    const retry = within(alert).getByRole("button", { name: "Try again" });
    await waitFor(() => expect(retry).toHaveFocus());
  });

  it("Keep goes through on that preview, with its token", async () => {
    api.previewHeldConversion.mockResolvedValue(unreadPreview(board("90401")));
    api.decideHeldConversion.mockResolvedValue({
      kept: true,
      conversion_id: "90401",
      operation_status: "completed",
      idempotency_key: "server-echo-0000009",
      replayed: false,
    });
    const user = userEvent.setup();
    const { onDecided } = renderDecision(board("90401"));
    await user.type(
      await screen.findByRole("textbox", { name: "Reason" }),
      REASON,
    );
    await user.click(screen.getByRole("checkbox", { name: TICK }));
    await user.click(screen.getByRole("button", { name: "Keep on hold" }));
    await waitFor(() => expect(onDecided).toHaveBeenCalledTimes(1));
    expect(sentBodies()).toEqual([
      expect.objectContaining({
        decision: "keep",
        preview_token: "tok-90401-unread00",
      }),
    ]);
  });

  it("focus the admin moved while the re-read loads stays where they put it", async () => {
    let answer: (value: unknown) => void = () => {};
    api.previewHeldConversion
      .mockResolvedValueOnce(unreadPreview(board("90401")))
      .mockReturnValueOnce(
        new Promise((resolve) => {
          answer = resolve;
        }),
      );
    const user = userEvent.setup();
    renderDecision(board("90401"));
    await user.click(await screen.findByRole("button", { name: "Try again" }));
    await waitFor(() =>
      expect(api.previewHeldConversion).toHaveBeenCalledTimes(2),
    );
    const elsewhere = document.createElement("button");
    elsewhere.textContent = "Elsewhere";
    document.body.append(elsewhere);
    elsewhere.focus();
    await act(async () => {
      answer(heldPreview(board("90401")));
    });
    await waitFor(() =>
      expect(screen.getByRole("radio", { name: "Release" })).toBeEnabled(),
    );
    expect(elsewhere).toHaveFocus();
    elsewhere.remove();
  });

  it("Try again is off while a decision runs, so no re-read swaps the preview under it", async () => {
    api.previewHeldConversion.mockResolvedValue(unreadPreview(board("90401")));
    api.decideHeldConversion.mockReturnValue(new Promise(() => {}));
    const user = userEvent.setup();
    renderDecision(board("90401"));
    await user.type(
      await screen.findByRole("textbox", { name: "Reason" }),
      REASON,
    );
    await user.click(screen.getByRole("checkbox", { name: TICK }));
    await user.click(screen.getByRole("button", { name: "Keep on hold" }));
    await waitFor(() =>
      expect(api.decideHeldConversion).toHaveBeenCalledTimes(1),
    );
    expect(screen.getByRole("button", { name: "Try again" })).toBeDisabled();
    expect(api.previewHeldConversion).toHaveBeenCalledTimes(1);
  });

  it("a row the server can release shows no Try again", async () => {
    api.previewHeldConversion.mockResolvedValue(heldPreview(board("90401")));
    renderDecision(board("90401"));
    expect(await screen.findByRole("radio", { name: "Release" })).toBeEnabled();
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
  });
});
