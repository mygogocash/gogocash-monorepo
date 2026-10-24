// @vitest-environment happy-dom
/**
 * The TickConfirm card and the guide's tick rules (page-patterns.md, "Ticks
 * that confirm an action"): a tick that records an action is one-way; a tick
 * that only unlocks a final button can be unticked until that button is
 * pressed, and resets whenever the list changes.
 */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import TickConfirm, { type TickConfirmProps } from "./TickConfirm";

type RecordsProps = Extract<TickConfirmProps, { mode: "records" }>;
type UnlocksProps = Extract<TickConfirmProps, { mode: "unlocks" }>;

/** `true` when `T` takes a prop named `K`; tsc checks the assignments below. */
type TakesProp<T, K extends PropertyKey> = K extends keyof T ? true : false;

afterEach(() => {
  cleanup();
});

const FILED = "I filed this order in Involve Asia's Missing Conversion Tool.";
const RECORD_LINE =
  /^Submitted by ploy\.k · \d{2}\/\d{2}\/\d{4} · \d{2}:\d{2}$/;

function renderRecords(overrides: Partial<RecordsProps> = {}) {
  const onRecord = vi.fn();
  const props: RecordsProps = {
    mode: "records",
    text: FILED,
    admin: "ploy.k",
    onRecord,
    ...overrides,
  };
  const view = render(<TickConfirm {...props} />);
  return { onRecord, props, ...view };
}

describe("TickConfirm, records mode (one-way)", () => {
  it("not ticked > the box shows the sentence and nothing else", () => {
    renderRecords();

    const box = screen.getByRole("checkbox", { name: FILED });
    expect(box).not.toBeChecked();
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("ticked by click > the record line replaces the box, with who and when, and onRecord fires once", async () => {
    const user = userEvent.setup();
    const { onRecord } = renderRecords();

    await user.click(screen.getByRole("checkbox", { name: FILED }));

    expect(onRecord).toHaveBeenCalledTimes(1);
    expect(onRecord.mock.calls[0][0]).toBeInstanceOf(Date);
    expect(screen.queryByRole("checkbox")).toBeNull();
    expect(screen.getByRole("status").textContent).toMatch(RECORD_LINE);
    // No untick or undo control of any kind.
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("a ticked record cannot be unticked by clicking: there is nothing left to click", async () => {
    const user = userEvent.setup();
    const { onRecord } = renderRecords();

    await user.click(screen.getByRole("checkbox", { name: FILED }));
    const line = screen.getByRole("status");
    await user.click(line);
    await user.click(line);

    expect(screen.queryByRole("checkbox")).toBeNull();
    expect(screen.getByRole("status").textContent).toMatch(RECORD_LINE);
    expect(onRecord).toHaveBeenCalledTimes(1);
  });

  it("a ticked record cannot be unticked from the keyboard; focus moves to the record line", async () => {
    const user = userEvent.setup();
    const { onRecord } = renderRecords();

    await user.tab();
    expect(screen.getByRole("checkbox", { name: FILED })).toHaveFocus();
    await user.keyboard(" ");

    const line = screen.getByRole("status");
    expect(line).toHaveFocus();
    await user.keyboard(" ");
    await user.keyboard("{Enter}");
    await user.tab();
    await user.keyboard(" ");

    expect(screen.queryByRole("checkbox")).toBeNull();
    expect(screen.getByRole("status").textContent).toMatch(RECORD_LINE);
    expect(onRecord).toHaveBeenCalledTimes(1);
  });

  it("a ticked record cannot be unticked by a parent re-render, even one that passes record={null}", async () => {
    const user = userEvent.setup();
    const { props, rerender } = renderRecords();

    await user.click(screen.getByRole("checkbox", { name: FILED }));
    rerender(<TickConfirm {...props} />);
    rerender(<TickConfirm {...props} record={null} />);
    rerender(
      <TickConfirm {...props} record={undefined} admin="someone.else" />,
    );

    expect(screen.queryByRole("checkbox")).toBeNull();
    expect(screen.getByRole("status").textContent).toMatch(RECORD_LINE);
  });

  it("given an existing record > the line shows it and no box, and dropping the prop later does not bring the box back", () => {
    const record = { by: "ploy.k", at: new Date(2026, 9, 13, 10, 20) };
    const { props, rerender } = renderRecords({ record });

    expect(screen.getByRole("status").textContent).toBe(
      "Submitted by ploy.k · 13/10/2026 · 10:20",
    );
    expect(screen.queryByRole("checkbox")).toBeNull();

    rerender(<TickConfirm {...props} record={null} />);

    expect(screen.queryByRole("checkbox")).toBeNull();
    expect(screen.getByRole("status").textContent).toBe(
      "Submitted by ploy.k · 13/10/2026 · 10:20",
    );
  });

  it("given a record that arrives after the first render > the box goes and never returns", () => {
    const { props, rerender } = renderRecords();
    expect(screen.getByRole("checkbox")).toBeTruthy();

    const record = { by: "ploy.k", at: new Date(2026, 9, 13, 10, 20) };
    rerender(<TickConfirm {...props} record={record} />);
    rerender(<TickConfirm {...props} record={null} />);

    expect(screen.queryByRole("checkbox")).toBeNull();
    expect(screen.getByRole("status").textContent).toBe(
      "Submitted by ploy.k · 13/10/2026 · 10:20",
    );
  });

  it("the server's record wins over the local stamp once it arrives", async () => {
    const user = userEvent.setup();
    const { props, rerender } = renderRecords();

    await user.click(screen.getByRole("checkbox", { name: FILED }));
    rerender(
      <TickConfirm
        {...props}
        record={{ by: "ploy.k", at: new Date(2026, 9, 13, 10, 20) }}
      />,
    );

    expect(screen.getByRole("status").textContent).toBe(
      "Submitted by ploy.k · 13/10/2026 · 10:20",
    );
  });

  it("disabled > the box cannot be ticked", async () => {
    const user = userEvent.setup();
    const { onRecord } = renderRecords({ disabled: true });

    await user.click(screen.getByRole("checkbox", { name: FILED }));

    expect(onRecord).not.toHaveBeenCalled();
    expect(screen.getByRole("checkbox")).toBeDisabled();
  });

  it("records mode takes no checked or untick prop, so no parent can drive the box", () => {
    // Checked by tsc: each line stops type-checking if records mode grows the prop.
    const takesChecked: TakesProp<RecordsProps, "checked"> = false;
    const takesOnChange: TakesProp<RecordsProps, "onChange"> = false;
    const takesResetKey: TakesProp<RecordsProps, "resetKey"> = false;
    expect([takesChecked, takesOnChange, takesResetKey]).toEqual([
      false,
      false,
      false,
    ]);
  });
});

const CHECKED_BOTH =
  "I checked both members, amounts and paid dates. Each reward goes into its member's wallet on its paid date, and this can't be undone here.";

function renderUnlocks(overrides: Partial<UnlocksProps> = {}) {
  const onAction = vi.fn();
  const onClear = vi.fn();
  const props: UnlocksProps = {
    mode: "unlocks",
    text: CHECKED_BOTH,
    actionLabel: "Give 2 rewards",
    onAction,
    onClear,
    resetKey: "a,b",
    ...overrides,
  };
  const view = render(<TickConfirm {...props} />);
  return { onAction, onClear, props, ...view };
}

describe("TickConfirm, unlocks mode (the list footer)", () => {
  it("not ticked > Give is disabled and Clear list is enabled", () => {
    renderUnlocks();

    expect(
      screen.getByRole("checkbox", { name: CHECKED_BOTH }),
    ).not.toBeChecked();
    expect(
      screen.getByRole("button", { name: "Give 2 rewards" }),
    ).toBeDisabled();
    expect(screen.getByRole("button", { name: "Clear list" })).toBeEnabled();
  });

  it("ticked > Give is enabled; unticked again > Give is disabled", async () => {
    const user = userEvent.setup();
    renderUnlocks();
    const box = screen.getByRole("checkbox", { name: CHECKED_BOTH });
    const give = screen.getByRole("button", { name: "Give 2 rewards" });

    await user.click(box);
    expect(box).toBeChecked();
    expect(give).toBeEnabled();

    await user.click(box);
    expect(box).not.toBeChecked();
    expect(give).toBeDisabled();
  });

  it("works from the keyboard: Space ticks, then Give is reachable and fires", async () => {
    const user = userEvent.setup();
    const { onAction } = renderUnlocks();

    await user.tab();
    await user.keyboard(" ");
    expect(screen.getByRole("checkbox")).toBeChecked();
    await user.tab(); // Clear list
    await user.tab(); // Give
    expect(
      screen.getByRole("button", { name: "Give 2 rewards" }),
    ).toHaveFocus();
    await user.keyboard("{Enter}");

    expect(onAction).toHaveBeenCalledTimes(1);
  });

  it("the tick resets whenever the list changes", async () => {
    const user = userEvent.setup();
    const { props, rerender } = renderUnlocks();

    await user.click(screen.getByRole("checkbox"));
    expect(screen.getByRole("checkbox")).toBeChecked();

    rerender(
      <TickConfirm {...props} resetKey="a" actionLabel="Give 1 reward" />,
    );

    expect(screen.getByRole("checkbox")).not.toBeChecked();
    expect(
      screen.getByRole("button", { name: "Give 1 reward" }),
    ).toBeDisabled();
  });

  it("an unrelated parent re-render with the same list keeps the tick", async () => {
    const user = userEvent.setup();
    const { props, rerender } = renderUnlocks();

    await user.click(screen.getByRole("checkbox"));
    rerender(<TickConfirm {...props} />);

    expect(screen.getByRole("checkbox")).toBeChecked();
  });

  it("pressing Give is final: it fires once, then the box and the button lock until the list changes", async () => {
    const user = userEvent.setup();
    const { onAction, props, rerender } = renderUnlocks();
    const box = screen.getByRole("checkbox");
    const give = screen.getByRole("button", { name: "Give 2 rewards" });

    await user.click(box);
    await user.click(give);
    await user.click(give);
    fireEvent.click(give);

    expect(onAction).toHaveBeenCalledTimes(1);
    expect(give).toBeDisabled();
    expect(box).toBeDisabled();
    expect(box).toBeChecked();

    rerender(
      <TickConfirm {...props} resetKey="" actionLabel="Give 0 rewards" />,
    );
    expect(screen.getByRole("checkbox")).toBeEnabled();
    expect(screen.getByRole("checkbox")).not.toBeChecked();
  });

  it("Clear list calls onClear in both states", async () => {
    const user = userEvent.setup();
    const { onClear } = renderUnlocks();

    await user.click(screen.getByRole("button", { name: "Clear list" }));
    await user.click(screen.getByRole("checkbox"));
    await user.click(screen.getByRole("button", { name: "Clear list" }));

    expect(onClear).toHaveBeenCalledTimes(2);
  });

  it("disabled > neither the box nor Give can be used", async () => {
    const user = userEvent.setup();
    const { onAction } = renderUnlocks({ disabled: true });

    await user.click(screen.getByRole("checkbox"));
    fireEvent.click(screen.getByRole("button", { name: "Give 2 rewards" }));

    expect(screen.getByRole("checkbox")).toBeDisabled();
    expect(onAction).not.toHaveBeenCalled();
  });

  it("with no onClear > there is no Clear list button", () => {
    renderUnlocks({
      onClear: undefined,
      actionLabel: "Confirm paid",
      text: "I verified the exact tuple.",
    });

    expect(screen.queryByRole("button", { name: "Clear list" })).toBeNull();
    expect(screen.getByRole("button", { name: "Confirm paid" })).toBeDisabled();
  });
});
