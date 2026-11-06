// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import MemberDeletePage from "./MemberDeletePage";
import { memberLinks } from "./memberLinks";

import { contrastRatio, drawnColour } from "@/redesign/testing/themeColours";

afterEach(cleanup);

function renderPage(deleted = false) {
  return render(
    <MemberDeletePage
      heading="Somchai Jaidee"
      chip={{ initials: "SJ", text: "Somchai Jaidee · somchai.p" }}
      links={memberLinks("u1", null, true)}
      deleted={deleted}
    />,
  );
}

describe("MemberDeletePage as board 9A draws it (owner, 25 Oct 2026)", () => {
  it("danger card > what goes, and DELETE typed to confirm", () => {
    renderPage();
    const title = screen.getByRole("heading", {
      level: 1,
      name: "Delete personal data",
    });
    expect(title.className).toContain("text-ggc-danger");
    expect(
      screen.getAllByRole("listitem").map((item) => item.textContent),
    ).toEqual([
      "Profile contacts, wallet and login history",
      "Conversion and withdrawal rows shown on this page",
      "Tracking link rows for this member",
    ]);
    expect(screen.getByLabelText("Type DELETE to confirm")).toBeTruthy();
  });

  it("danger card > light keeps the board's #F3C2AE line and #FFFBF9 fill; in dark the line is at least 3:1 on the card yet quieter than the title, which reads 4.5:1 (#5705)", () => {
    renderPage();
    const title = screen.getByRole("heading", {
      level: 2,
      name: "Delete this member's personal data",
    });
    const card = title.closest("section") as Element;
    expect(drawnColour(card, "border", "light")).toBe("#f3c2ae");
    expect(drawnColour(card, "bg", "light")).toBe("#fffbf9");
    const fill = drawnColour(card, "bg", "dark");
    const line = contrastRatio(drawnColour(card, "border", "dark"), fill);
    const word = contrastRatio(drawnColour(title, "text", "dark"), fill);
    expect(word).toBeGreaterThanOrEqual(4.5);
    expect(line).toBeGreaterThanOrEqual(3);
    expect(line).toBeLessThan(word);
  });

  it("no server yet > the button stays as drawn and cannot delete", () => {
    renderPage();
    fireEvent.change(screen.getByLabelText("Type DELETE to confirm"), {
      target: { value: "DELETE" },
    });
    expect(
      (
        screen.getByRole("button", {
          name: "Delete personal data",
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(true);
  });

  it("already deleted > says so instead of the form", () => {
    renderPage(true);
    expect(
      screen.getByText("This member's personal data has already been removed."),
    ).toBeTruthy();
    expect(screen.queryByLabelText("Type DELETE to confirm")).toBeNull();
  });
});
