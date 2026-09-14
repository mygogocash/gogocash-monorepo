// @vitest-environment happy-dom
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import DatePicker from "./date-picker";

/**
 * These cover the three things that separate this picker from the native
 * `<input type="date">` it replaced across the admin, each of which was a real
 * defect before it was pinned here:
 *
 *  - a typed value has to commit, and flatpickr's own blur path parses WITHOUT
 *    firing its change hook (`setDate(value, false)`), so the form would keep
 *    the old date while the field showed the new one;
 *  - the picker must survive a prop change, because it used to be rebuilt on
 *    every one — which wiped whatever the operator was part-way through typing
 *    the moment a sibling field narrowed its `minDate`;
 *  - an optional date needs a way back to empty, which a read-only picker
 *    otherwise has no gesture for.
 */

// This suite has no global RTL cleanup, so a previous render stays in the DOM
// and `screen` queries match it.
afterEach(cleanup);

function Single({
  onValueChange,
  clearable = false,
}: {
  onValueChange?: (value: string) => void;
  clearable?: boolean;
}) {
  const [value, setValue] = useState("");
  return (
    <div>
      <label htmlFor="single">Day</label>
      <DatePicker
        id="single"
        clearable={clearable}
        value={value}
        onValueChange={(next) => {
          setValue(next);
          onValueChange?.(next);
        }}
      />
      <output data-testid="value">{value}</output>
      <button type="button">elsewhere</button>
    </div>
  );
}

/** A from/to pair, where committing "from" narrows "to"'s `minDate`. */
function Range() {
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  return (
    <div>
      <label htmlFor="from">From</label>
      <DatePicker
        id="from"
        value={from}
        maxDate={to || undefined}
        onValueChange={setFrom}
      />
      <label htmlFor="to">To</label>
      <DatePicker
        id="to"
        value={to}
        minDate={from || undefined}
        onValueChange={setTo}
      />
      <output data-testid="range">{`${from}|${to}`}</output>
      <button type="button">elsewhere</button>
    </div>
  );
}

describe("DatePicker", () => {
  it("commits a typed value when the field loses focus", async () => {
    const onValueChange = vi.fn();
    render(<Single onValueChange={onValueChange} />);

    await userEvent.type(screen.getByLabelText("Day"), "2026-09-01");
    expect(screen.getByTestId("value").textContent).toBe("");

    await userEvent.click(screen.getByRole("button", { name: "elsewhere" }));

    expect(onValueChange).toHaveBeenCalledWith("2026-09-01");
    expect(screen.getByTestId("value").textContent).toBe("2026-09-01");
  });

  it("keeps text already typed in one field when another narrows its minDate", async () => {
    render(<Range />);

    await userEvent.type(screen.getByLabelText("From"), "2026-09-01");
    // Focusing "To" commits "From", which changes "To"'s minDate prop. The
    // picker must absorb that without being torn down and rebuilt.
    await userEvent.type(screen.getByLabelText("To"), "2026-09-30");
    expect((screen.getByLabelText("To") as HTMLInputElement).value).toBe(
      "2026-09-30",
    );

    await userEvent.click(screen.getByRole("button", { name: "elsewhere" }));

    expect(screen.getByTestId("range").textContent).toBe(
      "2026-09-01|2026-09-30",
    );
  });

  it("clears an optional date back to empty", async () => {
    const onValueChange = vi.fn();
    render(<Single clearable onValueChange={onValueChange} />);

    await userEvent.type(screen.getByLabelText("Day"), "2026-09-01");
    await userEvent.click(screen.getByRole("button", { name: "elsewhere" }));
    expect(screen.getByTestId("value").textContent).toBe("2026-09-01");

    await userEvent.click(screen.getByRole("button", { name: "Clear date" }));

    expect(onValueChange).toHaveBeenLastCalledWith("");
    expect(screen.getByTestId("value").textContent).toBe("");
  });

  it("offers no clear button until there is something to clear", () => {
    render(<Single clearable />);

    expect(screen.queryByRole("button", { name: "Clear date" })).toBeNull();
  });

  it("does not report a change when the value is pushed in from the parent", () => {
    const onValueChange = vi.fn();
    function Controlled({ value }: { value: string }) {
      return (
        <DatePicker
          id="controlled"
          ariaLabel="Controlled"
          value={value}
          onValueChange={onValueChange}
        />
      );
    }

    const { rerender } = render(<Controlled value="" />);
    rerender(<Controlled value="2026-09-01" />);

    expect(
      (screen.getByLabelText("Controlled") as HTMLInputElement).value,
    ).toBe("2026-09-01");
    // A re-render is not an edit: reporting one here would feed the parent's
    // own value back to it as if an operator had picked it.
    expect(onValueChange).not.toHaveBeenCalled();
  });
});
