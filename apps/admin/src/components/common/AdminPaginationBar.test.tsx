// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AdminPaginationBar } from "./AdminPaginationBar";

// `globals` is off in vitest.config, so register RTL cleanup explicitly.
afterEach(cleanup);

describe("AdminPaginationBar", () => {
  it("given no onPageSizeChange > then shows a plain summary with no page-size dropdown", () => {
    render(
      <AdminPaginationBar
        page={1}
        totalPages={5}
        total={50}
        limit={10}
        onPageChange={() => {}}
      />,
    );
    expect(
      screen.getByText("Showing 1 to 10 of 50 results"),
    ).toBeInTheDocument();
    expect(screen.queryByLabelText("Rows per page")).not.toBeInTheDocument();
  });

  it("given onPageSizeChange + options > then renders a page-size dropdown reflecting the current limit", () => {
    render(
      <AdminPaginationBar
        page={1}
        totalPages={5}
        total={50}
        limit={10}
        onPageChange={() => {}}
        onPageSizeChange={() => {}}
        pageSizeOptions={[5, 10, 15, 20]}
      />,
    );
    const select = screen.getByLabelText("Rows per page");
    expect(select).toHaveValue("10");
    [5, 10, 15, 20].forEach((n) =>
      expect(
        screen.getByRole("option", { name: String(n) }),
      ).toBeInTheDocument(),
    );
  });

  it("given jump input not focused > when page prop changes > then syncs pageInput", () => {
    const { rerender } = render(
      <AdminPaginationBar
        page={1}
        totalPages={5}
        total={50}
        limit={10}
        onPageChange={() => {}}
      />,
    );
    expect(screen.getByLabelText("Jump to page")).toHaveValue("1");
    rerender(
      <AdminPaginationBar
        page={3}
        totalPages={5}
        total={50}
        limit={10}
        onPageChange={() => {}}
      />,
    );
    expect(screen.getByLabelText("Jump to page")).toHaveValue("3");
  });

  it("given jump input focused > when page prop changes > then keeps typed value", () => {
    const { rerender } = render(
      <AdminPaginationBar
        page={1}
        totalPages={5}
        total={50}
        limit={10}
        onPageChange={() => {}}
      />,
    );
    const input = screen.getByLabelText("Jump to page");
    fireEvent.focus(input);
    fireEvent.change(input, { target: { value: "4" } });
    rerender(
      <AdminPaginationBar
        page={2}
        totalPages={5}
        total={50}
        limit={10}
        onPageChange={() => {}}
      />,
    );
    expect(input).toHaveValue("4");
  });

  it("given the page size is changed > then calls onPageSizeChange with the new number", () => {
    const onPageSizeChange = vi.fn();
    render(
      <AdminPaginationBar
        page={1}
        totalPages={5}
        total={50}
        limit={10}
        onPageChange={() => {}}
        onPageSizeChange={onPageSizeChange}
        pageSizeOptions={[5, 10, 15, 20]}
      />,
    );
    fireEvent.change(screen.getByLabelText("Rows per page"), {
      target: { value: "15" },
    });
    expect(onPageSizeChange).toHaveBeenCalledWith(15);
  });

  it("given a phone-width layout > then Previous/Next sit under the summary", () => {
    const { container } = render(
      <AdminPaginationBar
        page={1}
        totalPages={5}
        total={50}
        limit={10}
        onPageChange={() => {}}
      />,
    );
    const root = container.firstElementChild;
    expect(root?.className).toContain("flex-col");
    expect(root?.className).toContain("sm:flex-row");
  });
});

/**
 * The classic look is the default for every list; `tone="ggc"` is the
 * GoGoCash users list inside the redesigned frame (#5809 r1 L1).
 */
describe("AdminPaginationBar tone", () => {
  function renderIt(tone?: "classic" | "ggc") {
    return render(
      <AdminPaginationBar
        page={2}
        totalPages={5}
        total={50}
        limit={10}
        onPageChange={() => {}}
        onPageSizeChange={() => {}}
        tone={tone}
      />,
    );
  }

  it("given no tone > then keeps the classic classes, unchanged", () => {
    renderIt();
    for (const label of ["Previous", "Next"]) {
      expect(screen.getByRole("button", { name: label }).className).toBe(
        "inline-flex h-9 items-center justify-center rounded-lg border border-gray-300 bg-white px-3 text-xs text-gray-700 hover:bg-gray-50 lg:h-7 dark:border-gray-600 dark:bg-gray-900 dark:text-gray-300 dark:hover:bg-white/[0.03] disabled:cursor-not-allowed disabled:opacity-50",
      );
    }
    expect(screen.getByLabelText("Jump to page").className).toBe(
      "w-14 rounded border border-gray-300 px-2 py-1 text-center text-sm text-gray-700 dark:border-gray-600 dark:bg-white/[0.03] dark:text-gray-300",
    );
    expect(screen.getByLabelText("Rows per page").className).toBe(
      "rounded border border-gray-300 px-1.5 py-1 text-sm text-gray-700 dark:border-gray-600 dark:bg-white/[0.03] dark:text-gray-300",
    );
    expect(screen.getByText(/^Page/).className).toBe(
      "flex items-center gap-1.5 px-1 text-sm text-gray-600 dark:text-gray-400",
    );
    expect(screen.getByText(/^Showing/).closest("div")?.className).toBe(
      "text-sm text-gray-500 dark:text-gray-400",
    );
  });

  it("given tone ggc > then draws ggc tokens and 36px steps at every width", () => {
    const { container } = renderIt("ggc");
    for (const label of ["Previous", "Next"]) {
      expect(screen.getByRole("button", { name: label }).className).toBe(
        "rounded-ggc-md border-ggc-line-strong bg-ggc-surface text-ggc-ink text-ggc-control-sm hover:bg-ggc-subtle focus-visible:outline-ggc-focus inline-flex h-9 items-center justify-center border px-3 focus-visible:outline-2 disabled:cursor-not-allowed disabled:opacity-50",
      );
    }
    expect(screen.getByLabelText("Jump to page").className).toBe(
      "rounded-ggc-md border-ggc-line-strong bg-ggc-field text-ggc-ink text-ggc-body focus-visible:outline-ggc-focus h-9 w-14 border px-2 text-center focus-visible:outline-2",
    );
    expect(screen.getByLabelText("Rows per page").className).toBe(
      "rounded-ggc-md border-ggc-line-strong bg-ggc-field text-ggc-ink text-ggc-body h-9 border px-1.5",
    );
    expect(screen.getByText(/^Page/).className).toBe(
      "text-ggc-body text-ggc-ink-muted flex items-center gap-1.5 px-1",
    );
    expect(screen.getByText(/^Showing/).closest("div")?.className).toBe(
      "text-ggc-body text-ggc-ink-muted",
    );
    const classes = Array.from(container.querySelectorAll("*"))
      .map((el) => el.getAttribute("class") ?? "")
      .join(" ");
    expect(classes).not.toMatch(/gray-|lg:h-7/);
  });
});
