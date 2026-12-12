// @vitest-environment happy-dom
/**
 * The DataTable in the Loopo look (`loopo` piece): the table's card sits on
 * Loopo's card shadow, as its data table and KPI cards draw it. Without the
 * piece the card is the board's.
 */
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import DataTable, { TextCell, type DataTableColumn } from "./DataTable";

afterEach(() => {
  cleanup();
  vi.unstubAllEnvs();
});

type Row = { id: string; brand: string };

const columns: DataTableColumn<Row>[] = [
  {
    key: "brand",
    header: "Brand",
    width: "minmax(0, 1fr)",
    cell: (row) => <TextCell>{row.brand}</TextCell>,
  },
];

function table() {
  return (
    <DataTable
      title="Brands"
      columns={columns}
      rows={[{ id: "b1", brand: "Shopee TH" }]}
      rowKey={(row) => row.id}
    />
  );
}

describe("DataTable > the Loopo look", () => {
  it("given frame and loopo > then the table's card carries the card shadow", () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "frame,loopo");
    const { container } = render(table());

    expect(container.querySelector(".shadow-ggc-selected")).not.toBeNull();
  });

  it("given production's mix > then the table's card is the board's", () => {
    vi.stubEnv(
      "NEXT_PUBLIC_ADMIN_DESIGN_MIX",
      "frame,auth,errors,account,admin-users",
    );
    const { container } = render(table());

    expect(container.querySelector(".shadow-ggc-selected")).toBeNull();
  });
});
