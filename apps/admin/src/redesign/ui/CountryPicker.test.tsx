// @vitest-environment happy-dom
import React from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import CountryPicker from "./CountryPicker";
import Dialog from "./Dialog";

const COUNTRIES = [
  { code: "TH", name: "Thailand" },
  { code: "VN", name: "Vietnam" },
];

afterEach(cleanup);

describe("CountryPicker", () => {
  it("opens on the picked country, moves with the arrows and picks", () => {
    const onChange = vi.fn();
    render(
      <CountryPicker
        countries={COUNTRIES}
        value="TH"
        onChange={onChange}
        allLabel="All countries"
      />,
    );
    const trigger = screen.getByRole("button", { name: /Country/ });
    expect(trigger.textContent).toContain("Thailand");

    fireEvent.click(trigger);
    expect(trigger.getAttribute("aria-expanded")).toBe("true");
    const thailand = screen.getByRole("option", { name: /Thailand/ });
    expect(thailand.getAttribute("aria-selected")).toBe("true");
    expect(document.activeElement).toBe(thailand);

    fireEvent.keyDown(thailand, { key: "ArrowDown" });
    const vietnam = screen.getByRole("option", { name: /Vietnam/ });
    expect(document.activeElement).toBe(vietnam);
    fireEvent.click(vietnam);

    expect(onChange).toHaveBeenCalledWith("VN");
    expect(screen.queryByRole("listbox")).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });

  it("closes on Escape without picking", () => {
    const onChange = vi.fn();
    render(
      <CountryPicker
        countries={COUNTRIES}
        value=""
        onChange={onChange}
        allLabel="All countries"
      />,
    );
    const trigger = screen.getByRole("button", { name: /Country/ });
    fireEvent.click(trigger);
    fireEvent.keyDown(screen.getByRole("listbox"), { key: "Escape" });

    expect(screen.queryByRole("listbox")).toBeNull();
    expect(onChange).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(trigger);
  });

  it("inside a Dialog, Escape in the open list closes only the list; the next Escape closes the dialog", () => {
    const onClose = vi.fn();
    render(
      <Dialog title="Filters" closeLabel="Close" onClose={onClose}>
        <CountryPicker
          countries={COUNTRIES}
          value=""
          onChange={() => {}}
          allLabel="All countries"
        />
      </Dialog>,
    );
    const trigger = screen.getByRole("button", { name: /Country/ });
    fireEvent.click(trigger);
    fireEvent.keyDown(screen.getByRole("listbox"), { key: "Escape" });
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.queryByRole("listbox")).toBeNull();
    expect(document.activeElement).toBe(trigger);

    fireEvent.keyDown(trigger, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("does not report the country already picked", () => {
    const onChange = vi.fn();
    render(
      <CountryPicker
        countries={COUNTRIES}
        value=""
        onChange={onChange}
        allLabel="All countries"
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: /Country/ }));
    fireEvent.click(screen.getByRole("option", { name: /All countries/ }));
    expect(onChange).not.toHaveBeenCalled();
  });
});
