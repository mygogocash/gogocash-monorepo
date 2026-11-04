// @vitest-environment happy-dom
import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import ChipsInput from "./ChipsInput";

afterEach(() => {
  cleanup();
});

function Words({
  initial = [],
  onChange = () => {},
}: {
  initial?: string[];
  onChange?: (next: string[]) => void;
}) {
  const [values, setValues] = useState<string[]>(initial);
  return (
    <ChipsInput
      label="Search words"
      values={values}
      onChange={(next) => {
        onChange(next);
        setValues(next);
      }}
    />
  );
}

const box = () =>
  screen.getByRole("textbox", { name: "Search words" }) as HTMLInputElement;
const chips = () =>
  within(screen.getByRole("list", { name: "Search words" }))
    .getAllByRole("listitem")
    .map((chip) => chip.textContent);

describe("redesign ChipsInput", () => {
  it("given a word and Enter > then it becomes a chip, the box empties, and Enter never submits the form", () => {
    const onChange = vi.fn();
    render(<Words onChange={onChange} />);
    fireEvent.change(box(), { target: { value: "nike" } });
    // dispatchEvent returns false when the default was prevented.
    expect(fireEvent.keyDown(box(), { key: "Enter" })).toBe(false);
    expect(onChange).toHaveBeenLastCalledWith(["nike"]);
    expect(chips()).toEqual(["nike"]);
    expect(box().value).toBe("");
    expect(screen.getByRole("status").textContent).toBe("Added nike.");
  });

  it("given Thai and English words with commas > then each word before a comma becomes a chip and the rest stays in the box", () => {
    render(<Words />);
    fireEvent.change(box(), { target: { value: "รองเท้า, nike,adi" } });
    expect(chips()).toEqual(["รองเท้า", "nike"]);
    expect(box().value).toBe("adi");
  });

  it("given a list pasted one word per line > then each line becomes a chip, because a one-line box would turn the line breaks into spaces", () => {
    render(<Words />);
    fireEvent.change(box(), { target: { value: "ad" } });
    box().setSelectionRange(2, 2);
    // dispatchEvent returns false when the default was prevented.
    expect(
      fireEvent.paste(box(), {
        clipboardData: { getData: () => "idas\r\nnike\npuma" },
      }),
    ).toBe(false);
    expect(chips()).toEqual(["adidas", "nike"]);
    expect(box().value).toBe("puma");
  });

  it("given a list pasted over selected text > then the pasted words replace the selection, and the text after it stays", () => {
    render(<Words />);
    fireEvent.change(box(), { target: { value: "nike shoes" } });
    box().setSelectionRange(0, 4);
    fireEvent.paste(box(), {
      clipboardData: { getData: () => "adidas\npuma" },
    });
    expect(chips()).toEqual(["adidas"]);
    expect(box().value).toBe("puma shoes");
  });

  it("given a spreadsheet row pasted (tab separated) > then each cell becomes a chip", () => {
    render(<Words />);
    fireEvent.paste(box(), {
      clipboardData: { getData: () => "asics\tfila\tpuma" },
    });
    expect(chips()).toEqual(["asics", "fila"]);
    expect(box().value).toBe("puma");
  });

  it("given a paste with no line break > then the browser pastes it as usual", () => {
    render(<Words />);
    expect(
      fireEvent.paste(box(), { clipboardData: { getData: () => "nike" } }),
    ).toBe(true);
  });

  it("given a word already in the list in another case or Unicode form > then it is not added again and the status says so", () => {
    const onChange = vi.fn();
    render(<Words initial={["Việt".normalize("NFC")]} onChange={onChange} />);
    fireEvent.change(box(), { target: { value: "VIỆT".normalize("NFD") } });
    fireEvent.keyDown(box(), { key: "Enter" });
    expect(onChange).not.toHaveBeenCalled();
    expect(chips()).toHaveLength(1);
    expect(screen.getByRole("status").textContent).toContain(
      "is already in the list.",
    );
  });

  it("given a chip > then its remove button names the word, and removing it announces it and puts focus back in the box", () => {
    const onChange = vi.fn();
    render(<Words initial={["nike", "adidas"]} onChange={onChange} />);
    fireEvent.click(screen.getByRole("button", { name: "Remove nike" }));
    expect(onChange).toHaveBeenLastCalledWith(["adidas"]);
    expect(chips()).toEqual(["adidas"]);
    expect(screen.getByRole("status").textContent).toBe("Removed nike.");
    expect(document.activeElement).toBe(box());
  });

  it("given a typed word and leaving the box > then the word is added", () => {
    render(<Words />);
    fireEvent.change(box(), { target: { value: "shopee" } });
    fireEvent.blur(box());
    expect(chips()).toEqual(["shopee"]);
  });

  it("given Enter while an input method is composing > then nothing is added", () => {
    const onChange = vi.fn();
    render(<Words onChange={onChange} />);
    fireEvent.change(box(), { target: { value: "viet" } });
    fireEvent.keyDown(box(), { key: "Enter", isComposing: true });
    expect(onChange).not.toHaveBeenCalled();
    expect(box().value).toBe("viet");
  });

  it("given the status line > then it is in the page before the first message, and the same message twice is a new announcement", () => {
    render(<Words initial={["nike"]} />);
    const status = screen.getByRole("status");
    expect(status.textContent).toBe("");
    fireEvent.change(box(), { target: { value: "nike" } });
    fireEvent.keyDown(box(), { key: "Enter" });
    const first = status.firstElementChild;
    expect(first?.textContent).toBe("nike is already in the list.");
    fireEvent.change(box(), { target: { value: "nike" } });
    fireEvent.keyDown(box(), { key: "Enter" });
    expect(status.firstElementChild?.textContent).toBe(
      "nike is already in the list.",
    );
    expect(status.firstElementChild).not.toBe(first);
    expect(first?.isConnected).toBe(false);
  });
});
