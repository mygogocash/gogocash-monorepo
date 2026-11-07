// @vitest-environment happy-dom
/**
 * The FormField card: label, the "(optional)" marker, the three controls, the
 * helper line, and the default, read-only, valid, invalid and frozen looks.
 */
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import FormField from "./FormField";
import StatusPill from "./StatusPill";

afterEach(() => {
  cleanup();
});

describe("FormField", () => {
  it("the label names the control; required fields carry no marker", () => {
    render(<FormField label="Amount" defaultValue="" />);

    const input = screen.getByRole("textbox", { name: "Amount" });
    expect(input.tagName).toBe("INPUT");
    expect(screen.queryByText(/optional/)).toBeNull();
    expect(screen.queryByText(/required/i)).toBeNull();
  });

  it("hideLabel keeps the name for screen readers only, for a table cell whose header names it", () => {
    render(<FormField label="Withdrawal fee for Thailand" hideLabel />);

    const input = screen.getByRole("textbox", {
      name: "Withdrawal fee for Thailand",
    });
    expect(input).toBeTruthy();
    // A class token, not a substring: "font-mediumsr-only" must not pass.
    expect(
      screen
        .getByText("Withdrawal fee for Thailand")
        .classList.contains("sr-only"),
    ).toBe(true);
  });

  it('hideLabel "from-md" shows the label below 768px, where a stacked card draws no column header, and keeps it for screen readers only from 768px (#5707 review round 1, L6)', () => {
    render(
      <FormField
        as="select"
        label="Reason type"
        hideLabel="from-md"
        aria-label="Reason type for “Returned item”"
        options={[{ value: "other", label: "Other" }]}
      />,
    );
    const select = screen.getByRole("combobox", {
      name: "Reason type for “Returned item”",
    });
    const label = screen.getByText("Reason type");
    expect(label.tagName).toBe("LABEL");
    expect(label).toHaveAttribute("for", select.id);
    expect(label.classList.contains("sr-only")).toBe(false);
    expect(label.classList.contains("md:sr-only")).toBe(true);
  });

  it("an optional field says so in its label, and the placeholder stays a hint", () => {
    render(
      <FormField
        label="Reference"
        optional
        placeholder="Campaign, quest or ticket"
      />,
    );

    const input = screen.getByRole("textbox", { name: "Reference (optional)" });
    expect(input).toHaveAttribute("placeholder", "Campaign, quest or ticket");
  });

  it("typing calls onChange with the native event", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<FormField label="Reason" value="" onChange={onChange} />);

    await user.type(screen.getByRole("textbox", { name: "Reason" }), "x");

    expect(onChange).toHaveBeenCalledTimes(1);
  });

  it("default look: 36px, line-strong border, field fill, body text", () => {
    render(<FormField label="Reason" />);

    const input = screen.getByRole("textbox", { name: "Reason" });
    expect(input.className).toContain("h-9");
    expect(input.className).not.toContain("h-10");
    expect(input.className).toContain("border-ggc-line-strong");
    expect(input.className).toContain("bg-ggc-field");
    expect(input.className).toContain("rounded-ggc-md");
    expect(input.className).toContain("text-ggc-body");
    expect(input.className).not.toContain("ring-1");
    expect(input).not.toHaveAttribute("aria-invalid");
  });

  it("read-only gets the subtle fill", () => {
    render(<FormField label="Given by" value="admin.ad (you)" readOnly />);

    const input = screen.getByRole("textbox", { name: "Given by" });
    expect(input).toHaveAttribute("readonly");
    expect(input.className).toContain("bg-ggc-subtle");
  });

  it("invalid: danger border, a 1px danger ring, aria-invalid, and a red helper that says what is allowed", () => {
    render(
      <FormField
        label="Amount"
        state="invalid"
        help="A number above 0, up to 2 decimals, no commas"
        defaultValue="1,000"
      />,
    );

    const input = screen.getByRole("textbox", { name: "Amount" });
    expect(input).toHaveAttribute("aria-invalid", "true");
    expect(input.className).toContain("border-ggc-danger");
    expect(input.className).toContain("ring-1");
    expect(input.className).toContain("ring-ggc-danger");
    expect(input).toHaveAccessibleDescription(
      "A number above 0, up to 2 decimals, no commas",
    );
    const help = screen.getByText(
      "A number above 0, up to 2 decimals, no commas",
    ).parentElement;
    expect(help?.className).toContain("text-ggc-danger");
  });

  it("valid (checked): the same treatment in accent, with the tick icon and an accent-strong helper", () => {
    const { container } = render(
      <FormField
        label="Member ID"
        mono
        state="valid"
        icon="tickCircle"
        live
        help="somchai.p · Somchai Jaidee · Thailand (TH)"
        defaultValue="66f1c2a9e4b07d3a1c5e8f20"
      />,
    );

    const input = screen.getByRole("textbox", { name: "Member ID" });
    expect(input.className).toContain("border-ggc-accent");
    expect(input.className).toContain("ring-ggc-accent");
    expect(input).not.toHaveAttribute("aria-invalid");
    expect(screen.getByRole("status").className).toContain(
      "text-ggc-accent-strong",
    );
    const icon = container.querySelector('span[aria-hidden="true"]');
    expect(icon?.className).toContain("text-ggc-accent");
    // The input stops its text before the icon.
    expect(input.className).toContain("pr-10");
  });

  it("frozen: the invalid look with a Freeze pill before the helper text", () => {
    render(
      <FormField
        label="Member ID"
        mono
        state="invalid"
        icon="walletOff"
        live
        helpPill={<StatusPill status="Freeze" />}
        help="krit.n · wallet frozen since 11/10/2026 · can't receive rewards"
        defaultValue="66d8b7a6c5d4e3f2a1b0c9d8"
      />,
    );

    const help = screen.getByRole("status");
    expect(help.textContent).toBe(
      "Freezekrit.n · wallet frozen since 11/10/2026 · can't receive rewards",
    );
    expect(help.firstElementChild?.textContent).toBe("Freeze");
    expect(screen.getByRole("textbox", { name: "Member ID" })).toHaveAttribute(
      "aria-invalid",
      "true",
    );
  });

  it("typing a Member ID: the faint helper and no state colour on the border", () => {
    render(
      <FormField
        label="Member ID"
        mono
        live
        helpTone="faint"
        help="12 of 24 characters"
        defaultValue="66f1c2a9e4b0"
      />,
    );

    expect(screen.getByRole("status").className).toContain(
      "text-ggc-ink-faint",
    );
    expect(
      screen.getByRole("textbox", { name: "Member ID" }).className,
    ).toContain("border-ggc-line-strong");
  });

  it("an icon that comes and goes keeps the same input, so focus and the caret stay in it (MemberLookupField's answers)", () => {
    const { rerender } = render(
      <FormField label="Member" defaultValue="somchai@example.com" />,
    );
    const input = screen.getByRole("textbox", {
      name: "Member",
    }) as HTMLInputElement;
    input.focus();
    input.setSelectionRange(7, 7);
    rerender(
      <FormField
        label="Member"
        defaultValue="somchai@example.com"
        state="valid"
        icon="tickCircle"
      />,
    );
    expect(screen.getByRole("textbox", { name: "Member" })).toBe(input);
    expect(input).toHaveFocus();
    expect(input.selectionStart).toBe(7);
    rerender(<FormField label="Member" defaultValue="somchai@example.com" />);
    expect(screen.getByRole("textbox", { name: "Member" })).toBe(input);
    expect(input).toHaveFocus();
  });

  it("a live helper exists before it has text, so the check result is announced", () => {
    render(<FormField label="Member ID" mono live />);

    expect(screen.getByRole("status").textContent).toBe("");
  });

  it("mono sets IDs in id-body and the mono face", () => {
    render(<FormField label="Member ID" mono />);

    const input = screen.getByRole("textbox", { name: "Member ID" });
    expect(input.className).toContain("font-ggc-mono");
    expect(input.className).toContain("text-ggc-id-body");
    expect(input.className).not.toContain("text-ggc-body");
  });

  it("select: the label names it, its options render, and a change reaches onChange", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(
      <FormField
        as="select"
        label="Type"
        value="Giveaway"
        onChange={onChange}
        options={[
          { value: "Giveaway", label: "Giveaway" },
          { value: "Prize", label: "Prize" },
        ]}
      />,
    );

    const select = screen.getByRole("combobox", { name: "Type" });
    expect(select.className).toContain("h-9");
    expect(select.className).not.toContain("h-10");
    expect(select.className).toContain("px-2.5");
    expect(screen.getAllByRole("option")).toHaveLength(2);
    await user.selectOptions(select, "Prize");
    expect(onChange).toHaveBeenCalledTimes(1);
  });

  it("textarea: three rows by default, resizable, and invalid like the others", () => {
    render(
      <FormField
        as="textarea"
        label="Reason"
        state="invalid"
        help="Say why, in one sentence"
      />,
    );

    const area = screen.getByRole("textbox", { name: "Reason" });
    expect(area.tagName).toBe("TEXTAREA");
    expect(area).toHaveAttribute("rows", "3");
    expect(area.className).toContain("resize-y");
    expect(area).toHaveAttribute("aria-invalid", "true");
  });

  it("keeps a caller's id and joins its aria-describedby with the helper", () => {
    render(
      <>
        <span id="outside">Paid in THB</span>
        <FormField
          label="Amount"
          id="amount"
          aria-describedby="outside"
          help="Up to 2 decimals"
        />
      </>,
    );

    const input = screen.getByRole("textbox", { name: "Amount" });
    expect(input.id).toBe("amount");
    expect(input).toHaveAccessibleDescription("Paid in THB Up to 2 decimals");
  });

  describe('showInvalid="after-touch" (#5705 P2-15)', () => {
    it("given state invalid on a field nobody has touched > then it draws as default: no red line, no aria-invalid, the help text stays", () => {
      render(
        <FormField
          label="Brand name"
          state="invalid"
          showInvalid="after-touch"
          help="Type the brand name."
        />,
      );
      const input = screen.getByRole("textbox", { name: "Brand name" });
      expect(input).not.toHaveAttribute("aria-invalid");
      expect(input.className).not.toContain("border-ggc-danger");
      expect(screen.getByText("Type the brand name.").className).not.toContain(
        "text-ggc-danger",
      );
    });

    it("given the field is left (blur) > then the invalid look shows", async () => {
      const user = userEvent.setup();
      render(
        <FormField
          label="Brand name"
          state="invalid"
          showInvalid="after-touch"
          help="Type the brand name."
        />,
      );
      const input = screen.getByRole("textbox", { name: "Brand name" });
      await user.click(input);
      expect(input).not.toHaveAttribute("aria-invalid");
      await user.tab();
      expect(input).toHaveAttribute("aria-invalid", "true");
      expect(input.className).toContain("border-ggc-danger");
    });

    it("given a change and the page's own handlers > then both run and the invalid look shows", async () => {
      const user = userEvent.setup();
      const onChange = vi.fn();
      const onBlur = vi.fn();
      render(
        <FormField
          label="Amount"
          state="invalid"
          showInvalid="after-touch"
          onChange={onChange}
          onBlur={onBlur}
        />,
      );
      const input = screen.getByRole("textbox", { name: "Amount" });
      await user.type(input, "1");
      expect(onChange).toHaveBeenCalledTimes(1);
      expect(input).toHaveAttribute("aria-invalid", "true");
      await user.tab();
      expect(onBlur).toHaveBeenCalledTimes(1);
    });

    it("given a submit was tried (attempted) > then an untouched invalid field shows red at once", () => {
      render(
        <FormField
          label="Amount"
          state="invalid"
          showInvalid="after-touch"
          attempted
        />,
      );
      expect(screen.getByRole("textbox", { name: "Amount" })).toHaveAttribute(
        "aria-invalid",
        "true",
      );
    });

    it("given an explicit aria-invalid from the page > then it is kept even untouched", () => {
      render(
        <FormField
          label="Amount"
          state="invalid"
          showInvalid="after-touch"
          aria-invalid
        />,
      );
      expect(screen.getByRole("textbox", { name: "Amount" })).toHaveAttribute(
        "aria-invalid",
        "true",
      );
    });

    it("given a select > then a change touches it", async () => {
      const user = userEvent.setup();
      render(
        <FormField
          as="select"
          label="Category"
          state="invalid"
          showInvalid="after-touch"
          defaultValue=""
          options={[
            { value: "", label: "Choose" },
            { value: "a", label: "A" },
          ]}
        />,
      );
      const select = screen.getByRole("combobox", { name: "Category" });
      expect(select).not.toHaveAttribute("aria-invalid");
      await user.selectOptions(select, "a");
      expect(select).toHaveAttribute("aria-invalid", "true");
    });
  });

  it("the default is unchanged: state invalid draws red at once", () => {
    render(<FormField label="Amount" state="invalid" />);
    const input = screen.getByRole("textbox", { name: "Amount" });
    expect(input).toHaveAttribute("aria-invalid", "true");
    expect(input.className).toContain("border-ggc-danger");
  });

  it("the default adds no handlers: a value with no onChange still gets React's read-only warning, and the page's own handlers run as before (review r1 L6)", async () => {
    const warn = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      render(<FormField label="Frozen amount" value="12.50" />);
      expect(
        warn.mock.calls.some((call) =>
          call.some(
            (part) =>
              typeof part === "string" &&
              part.includes("without an `onChange` handler"),
          ),
        ),
      ).toBe(true);
    } finally {
      warn.mockRestore();
    }

    const user = userEvent.setup();
    const onChange = vi.fn();
    const onBlur = vi.fn();
    render(<FormField label="Note" onChange={onChange} onBlur={onBlur} />);
    const input = screen.getByRole("textbox", { name: "Note" });
    await user.type(input, "ab");
    await user.tab();
    expect(onChange).toHaveBeenCalledTimes(2);
    expect(onBlur).toHaveBeenCalledTimes(1);
  });

  it("every control carries the shared 2px focus outline", () => {
    render(<FormField label="Reason" />);

    expect(screen.getByRole("textbox").className).toContain(
      "focus-visible:outline-2",
    );
    expect(screen.getByRole("textbox").className).toContain(
      "focus-visible:outline-offset-2",
    );
  });
});
