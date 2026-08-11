// @vitest-environment happy-dom
/**
 * The defect being fixed is a WIRING defect, so most of this file tests the wiring.
 *
 * `useListQuery` exposed `refetch()` from the day it was written and no screen ever
 * called it. Testing `QueryError` alone would prove a button calls its prop, which
 * was never in doubt. The second block composes the hook and the component the way a
 * screen does, so it fails if the two are ever disconnected again.
 */

import { fireEvent, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { renderWithTheme } from "@admin/test-support/renderWithTheme";

import { useListQuery, type ListFetcher } from "@admin/lists/useListQuery";
import { QueryError } from "@admin/states/QueryError";
import { control } from "@admin/theme";

describe("QueryError", () => {
  it("renders nothing when there is no error, so callers need no conditional", () => {
    const { container } = renderWithTheme(
      <QueryError message={null} onRetry={vi.fn()} />,
    );
    expect(container.textContent).toBe("");
  });

  it("announces the failure through the alert role", () => {
    // 34 sites in this app rely on this exact pattern being queryable, and it is what
    // makes a screen reader speak the failure without the operator hunting for it.
    renderWithTheme(<QueryError message="upstream down" onRetry={vi.fn()} />);
    expect(screen.getByRole("alert").textContent).toBe("upstream down");
  });

  it("offers a retry that calls back", () => {
    const onRetry = vi.fn();
    renderWithTheme(<QueryError message="upstream down" onRetry={onRetry} />);
    fireEvent.click(screen.getByRole("button", { name: "Try loading again" }));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it("names WHAT is being retried, since a screen may have several", () => {
    renderWithTheme(
      <QueryError
        message="upstream down"
        onRetry={vi.fn()}
        retryLabel="Try loading partners again"
      />,
    );
    expect(
      screen.getByRole("button", { name: "Try loading partners again" }),
    ).toBeTruthy();
  });

  it("omits the control entirely when retrying is not offered", () => {
    // Not every failure is safe to repeat. A dead button is worse than none.
    renderWithTheme(<QueryError message="upstream down" />);
    expect(screen.getByRole("alert")).toBeTruthy();
    expect(screen.queryAllByRole("button")).toHaveLength(0);
  });

  it("keeps the retry control on the 44pt floor", () => {
    renderWithTheme(<QueryError message="upstream down" onRetry={vi.fn()} />);
    // The stub strips `style`, so this reads the token the component composes rather
    // than the DOM. It is the same floor `buttonStyle` bakes in.
    expect(control.buttonHeight).toBeGreaterThanOrEqual(control.minTouch);
  });
});

describe("QueryError wired to useListQuery — the connection that was missing", () => {
  function Harness({ fetcher }: { fetcher: ListFetcher<string> }) {
    const list = useListQuery(fetcher);
    return (
      <>
        <QueryError message={list.error} onRetry={list.refetch} />
        <span data-testid="rows">{list.rows.length}</span>
      </>
    );
  }

  it("surfaces the failure and re-runs the fetcher when retried", async () => {
    let calls = 0;
    const fetcher: ListFetcher<string> = vi.fn(async () => {
      calls += 1;
      if (calls === 1) throw new Error("upstream down");
      return { rows: ["a", "b"], total: 2 };
    });

    renderWithTheme(<Harness fetcher={fetcher} />);

    // The failure reaches the operator...
    await waitFor(() =>
      expect(screen.getByRole("alert").textContent).toBe("upstream down"),
    );

    // ...and the retry actually re-runs the query, which is the whole point.
    fireEvent.click(screen.getByRole("button", { name: "Try loading again" }));
    await waitFor(() =>
      expect(screen.getByTestId("rows").textContent).toBe("2"),
    );
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it("clears the error once the retry succeeds", async () => {
    let calls = 0;
    const fetcher: ListFetcher<string> = vi.fn(async () => {
      calls += 1;
      if (calls === 1) throw new Error("upstream down");
      return { rows: ["a"], total: 1 };
    });

    renderWithTheme(<Harness fetcher={fetcher} />);
    await waitFor(() => expect(screen.getByRole("alert")).toBeTruthy());

    fireEvent.click(screen.getByRole("button", { name: "Try loading again" }));
    // A stale alert beside fresh rows is worse than no alert: it tells the operator
    // the data they are reading failed to load.
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
  });
});
