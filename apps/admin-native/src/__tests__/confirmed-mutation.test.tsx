// @vitest-environment happy-dom
import { act, renderHook, screen } from "@testing-library/react";
// Themed components need a provider: useThemedStyles throws without one so
// that unstyled UI fails loudly rather than silently.
import { renderWithTheme as render } from "@admin/test-support/renderWithTheme";
import { describe, expect, it, vi } from "vitest";

import { ConfirmWriteSheet } from "@admin/mutations/ConfirmWriteSheet";
import {
  type MutationIntent,
  VagueConfirmationError,
  assertSpecificEffect,
  useConfirmedMutation,
} from "@admin/mutations/useConfirmedMutation";

const APPROVE: MutationIntent = {
  effect: "Approve ฿1,240 cashback for ops@example.co",
  band: "money-path",
};

describe("assertSpecificEffect", () => {
  it("REJECTS the prompts an operator taps through", () => {
    // A generic confirm is furniture within a week. These are rejected outright
    // rather than linted, because the dialog still appears and still protects
    // nothing.
    for (const effect of [
      "Are you sure?",
      "Confirm",
      "Continue",
      "Proceed?",
      "OK",
      "Save",
      "Delete",
      "Submit",
    ]) {
      expect(() => assertSpecificEffect(effect), effect).toThrow(
        VagueConfirmationError,
      );
    }
  });

  it("rejects a string too short to name a record and an action", () => {
    expect(() => assertSpecificEffect("Approve it")).toThrow();
  });

  it("accepts a specific effect", () => {
    expect(() => assertSpecificEffect(APPROVE.effect)).not.toThrow();
    expect(() => assertSpecificEffect("Delete brand Starbucks")).not.toThrow();
  });
});

describe("write kill switch", () => {
  it("DEFAULT DENIES when the caller passes no answer", async () => {
    // The flag must arrive as an explicit yes from the server. A screen that
    // forgets to ask does not get to write.
    const run = vi.fn().mockResolvedValue("ok");
    const { result } = renderHook(() => useConfirmedMutation(run));

    act(() => result.current.request(APPROVE));
    await act(async () => result.current.confirm());

    expect(run).not.toHaveBeenCalled();
    expect(result.current.status).toBe("error");
    expect(result.current.error).toMatch(/switched off/i);
  });

  it("reports the refusal as DID-NOT-HAPPEN, never unknown", async () => {
    // Refused before the request leaves. There is nothing to double-apply, so
    // the operator must not be told to go and check.
    const run = vi.fn();
    const { result } = renderHook(() =>
      useConfirmedMutation(run, { writesEnabled: false }),
    );

    act(() => result.current.request(APPROVE));
    await act(async () => result.current.confirm());

    expect(result.current.failure).toMatchObject({
      certainty: "did-not-happen",
    });
    expect(result.current.failure?.retryWarning).toBeUndefined();
  });

  it("refuses at the substrate, not per screen", async () => {
    // Six write screens go through this one choke point. Enforcing it here
    // means a screen cannot become a way around the switch.
    const run = vi.fn();
    for (const band of ["catalog", "money-path"] as const) {
      const { result } = renderHook(() =>
        useConfirmedMutation(run, { writesEnabled: false }),
      );
      act(() =>
        result.current.request({ ...APPROVE, band, effect: APPROVE.effect }),
      );
      await act(async () => result.current.confirm());
      expect(run, band).not.toHaveBeenCalled();
    }
  });
});

describe("useConfirmedMutation", () => {
  it("does NOT run the write on request", async () => {
    const run = vi.fn().mockResolvedValue("ok");
    const { result } = renderHook(() =>
      useConfirmedMutation(run, { writesEnabled: true }),
    );

    act(() => result.current.request(APPROVE));

    expect(run).not.toHaveBeenCalled();
    expect(result.current.status).toBe("confirming");
  });

  it("runs only after confirm", async () => {
    const run = vi.fn().mockResolvedValue("ok");
    const { result } = renderHook(() =>
      useConfirmedMutation(run, { writesEnabled: true }),
    );

    act(() => result.current.request(APPROVE));
    await act(async () => result.current.confirm());

    expect(run).toHaveBeenCalledWith(APPROVE);
    expect(result.current.status).toBe("done");
  });

  it("ignores confirm when nothing is staged", async () => {
    const run = vi.fn();
    const { result } = renderHook(() =>
      useConfirmedMutation(run, { writesEnabled: true }),
    );

    await act(async () => result.current.confirm());

    expect(run).not.toHaveBeenCalled();
  });

  it("refuses to stage a vague write at REQUEST time", () => {
    const { result } = renderHook(() =>
      useConfirmedMutation(vi.fn(), { writesEnabled: true }),
    );
    // Thrown when the button is pressed, not when it is confirmed, so a vague
    // prompt fails the first time it is exercised in development.
    expect(() =>
      result.current.request({ effect: "Are you sure?", band: "catalog" }),
    ).toThrow(VagueConfirmationError);
  });

  it("runs ONCE for a double-tapped confirm", async () => {
    let resolve!: (v: string) => void;
    const run = vi.fn(() => new Promise<string>((r) => (resolve = r)));
    const { result } = renderHook(() =>
      useConfirmedMutation(run, { writesEnabled: true }),
    );

    act(() => result.current.request(APPROVE));
    await act(async () => {
      // Two approvals of one withdrawal is the failure this prevents. State
      // alone is too slow — the guard is a ref.
      void result.current.confirm();
      void result.current.confirm();
      resolve("ok");
    });

    expect(run).toHaveBeenCalledTimes(1);
  });

  it("shows ONLY what the server returned", async () => {
    const run = vi.fn().mockResolvedValue({ balance: 940 });
    const { result } = renderHook(() =>
      useConfirmedMutation(run, { writesEnabled: true }),
    );

    expect(result.current.result).toBeNull();
    act(() => result.current.request(APPROVE));
    // Still null mid-flight: no optimistic value is ever displayed, because a
    // balance that later reverts is one an operator already acted on.
    expect(result.current.result).toBeNull();

    await act(async () => result.current.confirm());
    expect(result.current.result).toEqual({ balance: 940 });
  });

  it("KEEPS the intent after a failure so the write can be retried", async () => {
    const run = vi.fn().mockRejectedValue(new Error("gateway timeout"));
    const { result } = renderHook(() =>
      useConfirmedMutation(run, { writesEnabled: true }),
    );

    act(() => result.current.request(APPROVE));
    await act(async () => result.current.confirm());

    expect(result.current.status).toBe("error");
    // The raw message is replaced by one that says whether the write landed.
    // "gateway timeout" tells an operator nothing about the wallet.
    expect(result.current.error).toMatch(/may or may not have been applied/i);
    expect(result.current.failure).toMatchObject({
      certainty: "unknown",
      retryWarning: expect.stringMatching(/twice/i),
    });
    // Rebuilding a payout approval from memory is how the wrong one gets sent.
    expect(result.current.pendingIntent).toEqual(APPROVE);
  });

  it("clears the intent on cancel without running", async () => {
    const run = vi.fn();
    const { result } = renderHook(() =>
      useConfirmedMutation(run, { writesEnabled: true }),
    );

    act(() => result.current.request(APPROVE));
    act(() => result.current.cancel());

    expect(result.current.pendingIntent).toBeNull();
    expect(result.current.status).toBe("idle");
    expect(run).not.toHaveBeenCalled();
  });
});

describe("ConfirmWriteSheet", () => {
  const noop = () => {};

  it("renders nothing when no write is staged", () => {
    const { container } = render(
      <ConfirmWriteSheet
        error={null}
        intent={null}
        isRunning={false}
        onCancel={noop}
        onConfirm={noop}
      />,
    );
    expect(container.textContent).toBe("");
  });

  it("shows the effect verbatim", () => {
    render(
      <ConfirmWriteSheet
        error={null}
        intent={APPROVE}
        isRunning={false}
        onCancel={noop}
        onConfirm={noop}
      />,
    );
    // Not summarised, not truncated — this line is the entire point.
    expect(screen.getByText(APPROVE.effect)).toBeTruthy();
  });

  it("states each consequence on its own row", () => {
    render(
      <ConfirmWriteSheet
        error={null}
        intent={{
          effect: "Replace the app-open popup set",
          band: "catalog",
          consequences: ["Deletes 2 popups that are live now"],
        }}
        isRunning={false}
        onCancel={noop}
        onConfirm={noop}
      />,
    );
    // The replace-set deletion count. Not inferable from the effect line.
    expect(screen.getByText(/Deletes 2 popups/)).toBeTruthy();
  });

  it("distinguishes a money-path write from a catalogue one", () => {
    const { unmount } = render(
      <ConfirmWriteSheet
        error={null}
        intent={APPROVE}
        isRunning={false}
        onCancel={noop}
        onConfirm={noop}
      />,
    );
    expect(screen.getByText("Moves money")).toBeTruthy();
    expect(screen.getByText(/operations task/)).toBeTruthy();
    unmount();

    render(
      <ConfirmWriteSheet
        error={null}
        intent={{ effect: "Delete brand Starbucks", band: "catalog" }}
        isRunning={false}
        onCancel={noop}
        onConfirm={noop}
      />,
    );
    // An operator approving a payout and one renaming a banner are in different
    // situations; an identical dialog invites the same reflex.
    expect(screen.getByText("Changes what customers see")).toBeTruthy();
    expect(screen.queryByText(/operations task/)).toBeNull();
  });

  it("offers Cancel BEFORE the destructive action", () => {
    render(
      <ConfirmWriteSheet
        error={null}
        intent={APPROVE}
        isRunning={false}
        onCancel={noop}
        onConfirm={noop}
      />,
    );
    const labels = screen.getAllByRole("button").map((b) => b.textContent);
    // First focusable for a screen reader, and a mistap lands on the safe one.
    expect(labels).toEqual(["Cancel", "Approve"]);
  });

  it("hides both actions while the write is in flight", () => {
    render(
      <ConfirmWriteSheet
        error={null}
        intent={APPROVE}
        isRunning
        onCancel={noop}
        onConfirm={noop}
      />,
    );
    expect(screen.queryAllByRole("button")).toHaveLength(0);
  });

  it("offers a retry after a failure", () => {
    render(
      <ConfirmWriteSheet
        error="gateway timeout"
        intent={APPROVE}
        isRunning={false}
        onCancel={noop}
        onConfirm={noop}
      />,
    );
    expect(screen.getByText("gateway timeout")).toBeTruthy();
    expect(screen.getByText("Try again")).toBeTruthy();
  });

  it("labels the retry SEND AGAIN when the outcome is unknown", () => {
    // "Try again" is the wording that produces a double credit.
    render(
      <ConfirmWriteSheet
        error="The server did not confirm this."
        failure={{
          certainty: "unknown",
          message: "The server did not confirm this.",
          retryWarning: "Check whether it went through before trying again.",
        }}
        intent={APPROVE}
        isRunning={false}
        onCancel={noop}
        onConfirm={noop}
      />,
    );
    expect(screen.getByText("Send again")).toBeTruthy();
    expect(screen.queryByText("Try again")).toBeNull();
    // Its own line, so it survives skimming.
    expect(screen.getByText(/Check whether it went through/)).toBeTruthy();
  });

  it("keeps TRY AGAIN when the write definitely did not happen", () => {
    render(
      <ConfirmWriteSheet
        error="Your role cannot do this. Nothing was changed."
        failure={{
          certainty: "did-not-happen",
          message: "Your role cannot do this. Nothing was changed.",
        }}
        intent={APPROVE}
        isRunning={false}
        onCancel={noop}
        onConfirm={noop}
      />,
    );
    expect(screen.getByText("Try again")).toBeTruthy();
  });
});
