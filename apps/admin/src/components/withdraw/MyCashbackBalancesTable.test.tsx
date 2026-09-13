// @vitest-environment happy-dom
import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import MyCashbackBalancesTable from "./MyCashbackBalancesTable";
import type { Balance } from "@/types/user";

describe("MyCashbackBalancesTable", () => {
  it("renders Amount / Currency / Country / Last updated headers", () => {
    render(
      <MyCashbackBalancesTable
        balances={
          [
            {
              _id: "b1",
              amount: 10,
              currency: "THB",
              countryCode: "TH",
              lastUpdated: "2026-03-01T00:00:00.000Z",
            },
          ] as Balance[]
        }
      />,
    );
    for (const header of ["Amount", "Currency", "Country", "Last updated"]) {
      expect(
        screen.getByRole("columnheader", { name: header }),
      ).toBeInTheDocument();
    }
    expect(screen.getByText("10")).toBeInTheDocument();
    expect(screen.getByText("TH")).toBeInTheDocument();
  });

  it("shows empty message when there are no rows", () => {
    render(<MyCashbackBalancesTable balances={[]} />);
    expect(screen.getByText("No balance rows")).toBeInTheDocument();
  });
});
