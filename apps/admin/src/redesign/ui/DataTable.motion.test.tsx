// @vitest-environment happy-dom
/**
 * #5709 M4: a table cross-fades from its skeleton, a new row fades in before
 * motion is ready, and a row that leaves is gone in the same paint.
 */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it } from "vitest";

import { MotionReadyProbe, waitForMotion } from "../testing/motion";
import DataTable, { type DataTableColumn } from "./DataTable";
import MotionRoot from "./MotionRoot";

afterEach(() => {
  cleanup();
});

type Order = { id: string; name: string };

const columns: DataTableColumn<Order>[] = [
  {
    key: "name",
    header: "Name",
    width: "160px",
    cell: (row) => row.name,
  },
];

const ada: Order = { id: "a", name: "Ada" };
const bo: Order = { id: "b", name: "Bo" };

function Table({
  rows,
  pending = false,
}: {
  rows: readonly Order[];
  pending?: boolean;
}) {
  return (
    <DataTable
      title="Orders"
      columns={columns}
      rows={rows}
      rowKey={(row) => row.id}
      pending={pending}
      pendingLabel="Loading orders"
    />
  );
}

describe("DataTable list motion (#5709 M4)", () => {
  it("rows that arrive before motion is ready stay visible and fade in", () => {
    render(<Table rows={[ada, bo]} />);
    expect(screen.getByText("Ada")).toBeTruthy();
    expect(screen.getByText("Bo")).toBeTruthy();
    const rows = screen.getAllByRole("row");
    const body = rows.filter((row) => row.getAttribute("data-row-key"));
    expect(body).toHaveLength(2);
    for (const row of body) expect(row.className).toContain("ggc-content-in");
    expect(document.querySelector("[data-loading-row]")).toBeNull();
    expect(document.querySelector("[data-loading-cover]")).toBeNull();
  });

  it("an empty pending list shows grey rows and a label, and no real cells", () => {
    render(<Table rows={[]} pending />);
    expect(screen.getByRole("status").textContent).toBe("Loading orders");
    expect(document.querySelectorAll("[data-loading-row]")).toHaveLength(5);
    expect(screen.queryByText("Ada")).toBeNull();
    expect(document.querySelector("[data-loading-cover]")).not.toBeNull();
    expect(
      document.querySelector("[data-loading-cover]")?.className,
    ).not.toContain("ggc-fade-out");
  });

  it("a pending list that already has rows keeps them and only adds the sheen", () => {
    render(<Table rows={[ada]} pending />);
    expect(screen.getByText("Ada")).toBeTruthy();
    expect(document.querySelector("[data-loading-row]")).toBeNull();
    expect(document.querySelector("[data-loading-cover]")).not.toBeNull();
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("the sheen fades out when the load ends, and the rows stay", () => {
    function Page() {
      const [pending, setPending] = useState(true);
      return (
        <>
          <button type="button" onClick={() => setPending(false)}>
            Done
          </button>
          <Table rows={[ada]} pending={pending} />
        </>
      );
    }
    render(<Page />);
    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    expect(screen.getByText("Ada")).toBeTruthy();
    const cover = document.querySelector("[data-loading-cover]");
    expect(cover).not.toBeNull();
    expect(cover?.className).toContain("ggc-fade-out");
  });

  it("a row that leaves is gone in the same paint", () => {
    const view = render(<Table rows={[ada, bo]} />);
    expect(screen.getByText("Bo")).toBeTruthy();
    view.rerender(<Table rows={[ada]} />);
    expect(screen.getByText("Ada")).toBeTruthy();
    expect(screen.queryByText("Bo")).toBeNull();
  });

  it("a row that arrives after motion is ready does not use the CSS fade", async () => {
    function Page({ rows }: { rows: readonly Order[] }) {
      return (
        <MotionRoot>
          <MotionReadyProbe />
          <Table rows={rows} pending={rows.length === 0} />
        </MotionRoot>
      );
    }
    const view = render(<Page rows={[]} />);
    await waitForMotion();
    view.rerender(<Page rows={[ada]} />);
    const row = document.querySelector("[data-row-key='a']");
    expect(row).not.toBeNull();
    expect(row?.textContent).toContain("Ada");
    expect(row?.className).not.toContain("ggc-content-in");
  });
});
