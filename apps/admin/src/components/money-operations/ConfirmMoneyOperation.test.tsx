// @vitest-environment happy-dom
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import ConfirmMoneyOperation from "./ConfirmMoneyOperation";

/**
 * #2889 — the confirm step in front of every admin money operation. Nothing is
 * sent without a preview, a reason and a tick; the request id survives a lost
 * answer (so the retry replays) and is replaced once the server answered.
 */
describe("ConfirmMoneyOperation", () => {
  afterEach(() => cleanup());

  function setup(
    onConfirm = vi.fn(async () => ({
      operation_status: "completed" as const,
      replayed: false,
    })),
  ) {
    const onDone = vi.fn();
    const view = render(
      <ConfirmMoneyOperation
        previewToken="preview-token-000000000001"
        confirmLabel="Release → Approved"
        effect="Releases this conversion."
        onConfirm={onConfirm}
        onDone={onDone}
      />,
    );
    const button = screen.getByRole("button", { name: "Release → Approved" });
    const reason = screen.getByLabelText(/Reason/);
    const tick = screen.getByLabelText(/I reviewed the preview/);
    return { view, onConfirm, onDone, button, reason, tick };
  }

  it("stays locked until there is a reason and the preview was ticked as reviewed", () => {
    const { button, reason, tick, onConfirm } = setup();
    expect(button).toBeDisabled();
    fireEvent.change(reason, { target: { value: "short" } });
    fireEvent.click(tick);
    expect(button).toBeDisabled();
    fireEvent.change(reason, {
      target: { value: "Matched the partner order export" },
    });
    expect(button).not.toBeDisabled();
    expect(onConfirm).not.toHaveBeenCalled();
  });

  it("sends confirm: true with the preview token, the trimmed reason and a request id", async () => {
    const { button, reason, tick, onConfirm, onDone } = setup();
    fireEvent.change(reason, {
      target: { value: "  Matched the partner order export  " },
    });
    fireEvent.click(tick);
    fireEvent.click(button);
    await waitFor(() => expect(onDone).toHaveBeenCalled());
    expect(onConfirm).toHaveBeenCalledWith({
      reason: "Matched the partner order export",
      confirm: true,
      preview_token: "preview-token-000000000001",
      idempotency_key: expect.any(String),
    });
  });

  it("keeps the request id when no answer came back, and replaces it once the server answered", async () => {
    const onConfirm = vi
      .fn()
      .mockRejectedValueOnce(new Error("Network Error"))
      .mockRejectedValueOnce({
        response: {
          status: 409,
          data: { message: "Preview this change again" },
        },
      })
      .mockResolvedValueOnce({
        operation_status: "completed",
        replayed: false,
      });
    const { button, reason, tick } = setup(onConfirm);
    fireEvent.change(reason, {
      target: { value: "Matched the partner order export" },
    });
    fireEvent.click(tick);

    fireEvent.click(button);
    await waitFor(() => expect(onConfirm).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(button).not.toBeDisabled());
    fireEvent.click(button);
    await waitFor(() => expect(onConfirm).toHaveBeenCalledTimes(2));
    await screen.findByText("Preview this change again");
    fireEvent.click(button);
    await waitFor(() => expect(onConfirm).toHaveBeenCalledTimes(3));

    const keys = onConfirm.mock.calls.map((call) => call[0].idempotency_key);
    expect(keys[1]).toBe(keys[0]);
    expect(keys[2]).not.toBe(keys[1]);
  });

  it("does not submit while disabled, and says why", () => {
    const onConfirm = vi.fn();
    render(
      <ConfirmMoneyOperation
        previewToken="preview-token-000000000001"
        confirmLabel="Link"
        effect="Links the account."
        disabled
        disabledReason="Switched off on this server."
        onConfirm={onConfirm}
        onDone={vi.fn()}
      />,
    );
    expect(screen.getByText("Switched off on this server.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Link" })).toBeDisabled();
  });
});
