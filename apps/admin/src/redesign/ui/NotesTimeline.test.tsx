// @vitest-environment happy-dom
import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import NotesTimeline, { type NoteItem } from "./NotesTimeline";

afterEach(() => {
  cleanup();
});

const notes: NoteItem[] = [
  {
    key: "n2",
    when: new Date(2026, 9, 15, 9, 12),
    author: "admin.ad (you)",
    text: "Called the member about the order screen.",
  },
  {
    key: "n1",
    when: new Date(2026, 9, 14, 21, 5),
    author: "ploy.k",
    text: "Member also sent the order screen in LINE chat.",
  },
  {
    key: "system",
    when: new Date(2026, 9, 14, 20, 41),
    author: "GoGoCash",
    text: "Claim filed by the member.",
    system: true,
  },
];

describe("redesign NotesTimeline", () => {
  it("heads the section with the note count, not counting the system line", () => {
    render(<NotesTimeline notes={notes} onAddNote={vi.fn()} />);
    expect(screen.getByRole("region", { name: "Admin notes" })).toBeTruthy();
    expect(screen.getByText("2 notes")).toBeTruthy();
    expect(
      screen.getByText("Only admins see notes. The member never does."),
    ).toBeTruthy();
  });

  it("says 1 note and 0 notes", () => {
    const { rerender } = render(<NotesTimeline notes={[notes[0], notes[2]]} />);
    expect(screen.getByText("1 note")).toBeTruthy();
    rerender(<NotesTimeline notes={[notes[2]]} />);
    expect(screen.getByText("0 notes")).toBeTruthy();
  });

  it("lists the history newest first with one dd/mm/yyyy · hh:mm per row", () => {
    render(<NotesTimeline notes={notes} />);
    const items = screen.getAllByRole("listitem");
    expect(items).toHaveLength(3);
    expect(items[0].textContent).toContain("15/10/2026 · 09:12");
    expect(items[0].textContent).toContain("admin.ad (you)");
    expect(items[2].textContent).toContain("GoGoCash");
    const dot = (index: number) =>
      items[index].querySelector('[aria-hidden="true"] > span') as HTMLElement;
    expect(dot(0).className).toContain("bg-ggc-accent");
    expect(dot(2).className).toContain("bg-ggc-line-strong");
    // No connector under the last row.
    expect(
      items[2].querySelectorAll('[aria-hidden="true"] > span'),
    ).toHaveLength(1);
  });

  it("keeps Add note disabled while the draft is empty or blank", () => {
    render(<NotesTimeline notes={notes} onAddNote={vi.fn()} />);
    const add = screen.getByRole("button", { name: "Add note" });
    expect(add.hasAttribute("disabled")).toBe(true);
    fireEvent.change(screen.getByLabelText("Add a note"), {
      target: { value: "   " },
    });
    expect(add.hasAttribute("disabled")).toBe(true);
  });

  it("given a draft > then Add note adds it trimmed and clears the field", () => {
    const onAddNote = vi.fn();
    render(<NotesTimeline notes={notes} onAddNote={onAddNote} />);
    const field = screen.getByLabelText("Add a note") as HTMLInputElement;
    expect(field.placeholder).toBe(
      "e.g. Filed in the partner tool, ticket IA-552019",
    );
    fireEvent.change(field, {
      target: { value: "  Asked the partner to recheck the order ID. " },
    });
    const add = screen.getByRole("button", { name: "Add note" });
    expect(add.hasAttribute("disabled")).toBe(false);
    fireEvent.click(add);
    expect(onAddNote).toHaveBeenCalledWith(
      "Asked the partner to recheck the order ID.",
    );
    expect(field.value).toBe("");
  });

  it("given no handler > then the history shows without the add box", () => {
    render(<NotesTimeline notes={notes} />);
    expect(screen.queryByLabelText("Add a note")).toBeNull();
    expect(
      within(screen.getByRole("list")).getAllByRole("listitem"),
    ).toHaveLength(3);
  });
});
