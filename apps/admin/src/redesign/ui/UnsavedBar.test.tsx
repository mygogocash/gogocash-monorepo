// @vitest-environment happy-dom
/**
 * The UnsavedBar card (#4351): shown only with changes, Discard puts the
 * saved values back, and the save names what it writes and for which country.
 */
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import UnsavedBar from "./UnsavedBar";

afterEach(() => {
  cleanup();
});

const SAVED = "Shopee TH, Lazada TH";

function Page({ onSave = () => {} }: { onSave?: () => void }) {
  const [draft, setDraft] = useState(SAVED);
  return (
    <>
      <input
        aria-label="Top brands"
        value={draft}
        onChange={(event) => setDraft(event.target.value)}
      />
      <UnsavedBar
        changes={draft === SAVED ? 0 : 1}
        saveWhat="top brands"
        country="Thailand"
        onSave={onSave}
        onDiscard={() => setDraft(SAVED)}
      />
    </>
  );
}

describe("UnsavedBar", () => {
  it("no changes > renders nothing", () => {
    render(<Page />);
    expect(
      screen.queryByRole("region", { name: "Unsaved changes" }),
    ).toBeNull();
  });

  it("a change > the dark bar with the count, Discard, and a save that names the country", async () => {
    const user = userEvent.setup();
    const onSave = vi.fn();
    render(<Page onSave={onSave} />);
    await user.type(
      screen.getByRole("textbox", { name: "Top brands" }),
      ", Central",
    );
    const bar = screen.getByRole("region", { name: "Unsaved changes" });
    expect(bar.className).toContain("bg-ggc-ink");
    expect(bar.textContent).toContain("1 unsaved change");
    expect(screen.getByRole("button", { name: "Discard" })).toBeTruthy();
    await user.click(
      screen.getByRole("button", { name: "Save top brands for Thailand" }),
    );
    expect(onSave).toHaveBeenCalledTimes(1);
  });

  it("Discard puts the saved values back and the bar goes", async () => {
    const user = userEvent.setup();
    render(<Page />);
    const field = screen.getByRole("textbox", { name: "Top brands" });
    await user.type(field, ", Central");
    await user.click(screen.getByRole("button", { name: "Discard" }));
    expect(field).toHaveValue(SAVED);
    expect(
      screen.queryByRole("region", { name: "Unsaved changes" }),
    ).toBeNull();
  });

  it("several changes and no country > the count in words and a plain save", () => {
    render(
      <UnsavedBar
        changes={3}
        saveWhat="the menu order"
        onSave={() => {}}
        onDiscard={() => {}}
      />,
    );
    expect(screen.getByText("3 unsaved changes")).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Save the menu order" }),
    ).toBeTruthy();
  });

  it("saving > both buttons are off and the save reads Saving…", () => {
    render(
      <UnsavedBar
        changes={2}
        saveWhat="top brands"
        country="Thailand"
        saving
        onSave={() => {}}
        onDiscard={() => {}}
      />,
    );
    expect(screen.getByRole("button", { name: "Discard" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Saving…" })).toBeDisabled();
  });
});
