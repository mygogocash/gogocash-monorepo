// @vitest-environment happy-dom
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import DeeplinkTable from "./DeeplinkTable";

function setViewport(widthPx: number) {
  Object.defineProperty(window, "innerWidth", {
    configurable: true,
    writable: true,
    value: widthPx,
  });
}

afterEach(() => {
  setViewport(1280);
  cleanup();
});

describe("DeeplinkTable list layout", () => {
  it("given a phone-width container > then each tracking link is a card, not a table row", async () => {
    setViewport(800);
    render(<DeeplinkTable />);
    expect((await screen.findAllByRole("article")).length).toBeGreaterThan(0);
    expect(screen.getAllByText("Banana IT TH - CPS").length).toBeGreaterThan(0);
    expect(screen.queryByRole("columnheader")).not.toBeInTheDocument();
  });

  it("given a desktop-width container > then the table is still shown", async () => {
    setViewport(1280);
    render(<DeeplinkTable />);
    await waitFor(() => {
      expect(
        screen.getByRole("columnheader", { name: "USER ID" }),
      ).toBeInTheDocument();
    });
    expect(screen.queryByRole("article")).not.toBeInTheDocument();
  });
});
