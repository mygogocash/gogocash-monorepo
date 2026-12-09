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

import BilingualFields, {
  type BilingualBox,
  type BilingualValue,
} from "./BilingualFields";

afterEach(() => {
  cleanup();
});

const EN_TH: BilingualBox[] = [{ code: "en" }, { code: "th" }];

type HarnessProps = {
  initial: BilingualValue;
  languages?: BilingualBox[];
  placeholders?: string[];
  maxCharacters?: number;
  countAs?: "reader" | "server";
  multiline?: boolean;
  onChange?: (next: BilingualValue) => void;
  onProblems?: (hasProblems: boolean) => void;
};

function Harness({
  initial,
  languages = EN_TH,
  placeholders,
  maxCharacters,
  countAs,
  multiline,
  onChange = () => {},
  onProblems,
}: HarnessProps) {
  const [value, setValue] = useState<BilingualValue>(initial);
  return (
    <BilingualFields
      label="Card line"
      hint="The key sentence on the referral card."
      languages={languages}
      value={value}
      placeholders={placeholders}
      maxCharacters={maxCharacters}
      countAs={countAs}
      multiline={multiline}
      onProblemsChange={onProblems}
      onChange={(next) => {
        onChange(next);
        setValue(next);
      }}
    />
  );
}

const group = () => screen.getByRole("group", { name: "Card line" });
const box = (name: string) =>
  within(group()).getByRole("textbox", { name }) as HTMLInputElement;

describe("redesign BilingualFields", () => {
  it("given English and Thai > then two boxes side by side in one named group, each named by its language and marked with its lang", () => {
    render(<Harness initial={{ en: "Invite friends", th: "ชวนเพื่อน" }} />);
    expect(group()).toHaveAccessibleDescription(
      "The key sentence on the referral card.",
    );
    expect(box("English").value).toBe("Invite friends");
    expect(box("English").getAttribute("lang")).toBe("en");
    expect(box("Thai").value).toBe("ชวนเพื่อน");
    expect(box("Thai").getAttribute("lang")).toBe("th");
    expect(box("English").closest(".grid")?.className).toContain(
      "md:grid-cols-2",
    );
  });

  it("given Thai text with combining marks > then the counter counts what a reader sees, not code units", () => {
    // The strings are longer in code units than in characters.
    expect("สวัสดี".length).toBe(6);
    expect("ผู้ใช้".length).toBe(6);
    render(
      <Harness initial={{ en: "Hello", th: "สวัสดี" }} maxCharacters={20} />,
    );
    expect(box("Thai")).toHaveAccessibleDescription(/4 of 20 characters/);
    fireEvent.change(box("Thai"), { target: { value: "ผู้ใช้" } });
    expect(box("Thai")).toHaveAccessibleDescription(/3 of 20 characters/);
    expect(box("English")).toHaveAccessibleDescription(/5 of 20 characters/);
  });

  it("given countAs server > then the counter counts as the API's @MaxLength does, each Thai mark one, and over the limit is a problem", () => {
    const onProblems = vi.fn();
    render(
      <Harness
        initial={{ en: "Hi \u263A\uFE0F", th: "สวัสดี" }}
        maxCharacters={5}
        countAs="server"
        onProblems={onProblems}
      />,
    );
    // A reader sees 4 Thai characters; the API counts 6 and refuses it.
    expect(box("Thai")).toHaveAccessibleDescription(
      /6 of 5 characters, 1 too many/,
    );
    expect(box("Thai")).toHaveAttribute("aria-invalid", "true");
    // A symbol with its presentation mark is one, as the API counts it.
    expect(box("English")).toHaveAccessibleDescription(/4 of 5 characters/);
    expect(onProblems).toHaveBeenLastCalledWith(true);
    fireEvent.change(box("Thai"), { target: { value: "สวัสด" } });
    expect(box("Thai")).toHaveAccessibleDescription(/5 of 5 characters/);
    expect(onProblems).toHaveBeenLastCalledWith(false);
  });

  it("given ids by language > then each box carries its own, so a page can focus it", () => {
    render(
      <BilingualFields
        label="Card line"
        languages={EN_TH}
        value={{ en: "Hi", th: "สวัสดี" }}
        ids={{ th: "card-th" }}
        onChange={() => {}}
      />,
    );
    expect(box("Thai").id).toBe("card-th");
    expect(box("English").id).not.toBe("");
    expect(box("English").id).not.toBe("card-th");
  });

  it("given Vietnamese typed composed or pasted decomposed (NFD) > then both count the same", () => {
    const composed = "Việt Nam".normalize("NFC");
    const decomposed = "Việt Nam".normalize("NFD");
    expect(composed.length).toBe(8);
    expect(decomposed.length).toBe(10);
    render(
      <Harness
        initial={{ en: "Vietnam", vi: composed }}
        languages={[{ code: "en" }, { code: "vi", optional: true }]}
        maxCharacters={20}
      />,
    );
    const vi = box("Vietnamese (optional)");
    expect(vi).toHaveAccessibleDescription(/8 of 20 characters/);
    fireEvent.change(vi, { target: { value: decomposed } });
    expect(vi.value).toBe(decomposed);
    expect(vi).toHaveAccessibleDescription(/8 of 20 characters/);
  });

  it("given a box over the limit > then it turns red, says how many too many, and a problem is reported until it fits", () => {
    const onProblems = vi.fn();
    render(
      <Harness
        initial={{ en: "Hi", th: "สวัสดี" }}
        maxCharacters={3}
        onProblems={onProblems}
      />,
    );
    expect(box("Thai")).toHaveAttribute("aria-invalid", "true");
    expect(box("Thai")).toHaveAccessibleDescription(
      /4 of 3 characters, 1 too many/,
    );
    expect(onProblems).toHaveBeenLastCalledWith(true);
    fireEvent.change(box("Thai"), { target: { value: "ที่" } });
    expect(box("Thai")).not.toHaveAttribute("aria-invalid");
    expect(onProblems).toHaveBeenLastCalledWith(false);
  });

  it("given the 50,000-character terms boxes > then textareas, and the counter prints thousands with a comma", () => {
    render(
      <Harness
        initial={{ th: "ข้อกำหนด", en: "Terms" }}
        languages={[{ code: "th" }, { code: "en" }]}
        maxCharacters={50000}
        multiline
      />,
    );
    expect(box("Thai").tagName).toBe("TEXTAREA");
    expect(box("English")).toHaveAccessibleDescription(
      "5 of 50,000 characters",
    );
  });

  it("given a locked placeholder > then typing cannot remove or change it, and the status line says why", () => {
    const onChange = vi.fn();
    render(
      <Harness
        initial={{ en: "Get {percent} back", th: "รับ {percent} คืน" }}
        placeholders={["{percent}"]}
        onChange={onChange}
      />,
    );
    fireEvent.change(box("English"), { target: { value: "Get {percen back" } });
    expect(box("English").value).toBe("Get {percent} back");
    fireEvent.change(box("English"), {
      target: { value: "Get {per cent} back" },
    });
    expect(box("English").value).toBe("Get {percent} back");
    expect(onChange).not.toHaveBeenCalled();
    expect(within(group()).getByRole("status").textContent).toBe(
      "{percent} stays in the English text. Type around it.",
    );
  });

  it("given select all and Delete, or a cut of the whole text > then the box empties, so an optional box can be cleared", () => {
    const onChange = vi.fn();
    render(
      <Harness
        initial={{ en: "Get {percent} back", vi: "Nhận {percent}" }}
        languages={[{ code: "en" }, { code: "vi", optional: true }]}
        placeholders={["{percent}"]}
        onChange={onChange}
      />,
    );
    fireEvent.change(box("Vietnamese (optional)"), { target: { value: "" } });
    expect(onChange).toHaveBeenLastCalledWith({
      en: "Get {percent} back",
      vi: "",
    });
    expect(box("Vietnamese (optional)").value).toBe("");
    fireEvent.change(box("English"), { target: { value: "   " } });
    expect(box("English").value).toBe("   ");
  });

  it("given a second copy of a locked word > then deleting the extra copy is kept, and deleting the last copy is refused", () => {
    const onChange = vi.fn();
    render(
      <Harness
        initial={{
          en: "Get {percent} {percent} back",
          th: "รับ {percent} คืน",
        }}
        placeholders={["{percent}"]}
        onChange={onChange}
      />,
    );
    fireEvent.change(box("English"), {
      target: { value: "Get {percent} back" },
    });
    expect(onChange).toHaveBeenLastCalledWith({
      en: "Get {percent} back",
      th: "รับ {percent} คืน",
    });
    fireEvent.change(box("English"), { target: { value: "Get back" } });
    expect(box("English").value).toBe("Get {percent} back");
    expect(onChange).toHaveBeenCalledTimes(1);
  });

  it("given typing around a locked placeholder > then the edit is kept", () => {
    const onChange = vi.fn();
    render(
      <Harness
        initial={{ en: "Get {percent} back", th: "รับ {percent} คืน" }}
        placeholders={["{percent}"]}
        onChange={onChange}
      />,
    );
    fireEvent.change(box("English"), {
      target: { value: "Get {percent} back now" },
    });
    expect(onChange).toHaveBeenLastCalledWith({
      en: "Get {percent} back now",
      th: "รับ {percent} คืน",
    });
    expect(box("English").value).toBe("Get {percent} back now");
  });

  it("given a paste that loses a placeholder > then it is kept, the box turns red, the chip says missing, and a problem is reported (page 45, 1C)", () => {
    const onProblems = vi.fn();
    render(
      <Harness
        initial={{ en: "Get {percent} back", th: "รับ {percent} คืน" }}
        placeholders={["{percent}"]}
        onProblems={onProblems}
      />,
    );
    expect(onProblems).toHaveBeenLastCalledWith(false);
    fireEvent.paste(box("Thai"));
    fireEvent.change(box("Thai"), { target: { value: "รับเงินคืน" } });
    expect(box("Thai").value).toBe("รับเงินคืน");
    expect(box("Thai")).toHaveAttribute("aria-invalid", "true");
    expect(box("Thai")).toHaveAccessibleDescription(
      /\{percent\} \(missing\).*\{percent\} is missing\. Type it back where it belongs\./,
    );
    expect(onProblems).toHaveBeenLastCalledWith(true);
  });

  it("given locked placeholders > then they show as chips that are text, not controls: nothing removes one", () => {
    render(
      <Harness
        initial={{
          en: "Up to {limit} buys at {percent}",
          th: "สูงสุด {limit} ครั้ง {percent}",
        }}
        placeholders={["{percent}", "{limit}"]}
      />,
    );
    expect(within(group()).queryAllByRole("button")).toHaveLength(0);
    const chips = within(group()).getAllByText("{limit}");
    expect(chips).toHaveLength(2);
    for (const chip of chips) {
      expect(chip.textContent).toContain("(locked)");
      expect(chip.tagName).toBe("SPAN");
    }
  });

  it("given a required box left empty > then a problem is reported without drawing it red, and an empty optional box is no problem", () => {
    const onProblems = vi.fn();
    render(
      <Harness
        initial={{ th: "ชวนเพื่อน" }}
        languages={[
          { code: "th" },
          { code: "en" },
          { code: "vi", optional: true },
        ]}
        onProblems={onProblems}
      />,
    );
    expect(onProblems).toHaveBeenLastCalledWith(true);
    expect(box("English")).not.toHaveAttribute("aria-invalid");
    expect(box("English").closest(".grid")?.className).toContain(
      "md:grid-cols-3",
    );
    fireEvent.change(box("English"), { target: { value: "Invite friends" } });
    expect(onProblems).toHaveBeenLastCalledWith(false);
  });

  it("given the status line > then it is in the page before the first refusal, and the same refusal twice is a new announcement", () => {
    render(
      <Harness
        initial={{ en: "Get {percent} back", th: "รับ {percent} คืน" }}
        placeholders={["{percent}"]}
      />,
    );
    const status = within(group()).getByRole("status");
    expect(status.textContent).toBe("");
    fireEvent.change(box("English"), { target: { value: "Get  back" } });
    const first = status.firstElementChild;
    expect(first?.textContent).toBe(
      "{percent} stays in the English text. Type around it.",
    );
    fireEvent.change(box("English"), { target: { value: "Get  back" } });
    expect(status.firstElementChild?.textContent).toBe(
      "{percent} stays in the English text. Type around it.",
    );
    expect(status.firstElementChild).not.toBe(first);
    expect(first?.isConnected).toBe(false);
  });
});

describe("redesign BilingualFields errors", () => {
  function WithErrors({
    errors,
    placeholders,
  }: {
    errors: Partial<Record<"en" | "th", string | null>>;
    placeholders?: string[];
  }) {
    return (
      <BilingualFields
        label="Card line"
        languages={EN_TH}
        value={{ en: "of what your friend spends", th: "ของเพื่อน" }}
        placeholders={placeholders}
        errors={errors}
        onChange={() => {}}
      />
    );
  }

  it("given a page's own problem for one box > then that box turns red and points at the words, and the other box does not", () => {
    render(
      <WithErrors errors={{ en: "Describe it as a share of cashback." }} />,
    );
    expect(box("English")).toHaveAttribute("aria-invalid", "true");
    expect(box("English")).toHaveAccessibleDescription(
      "Describe it as a share of cashback.",
    );
    expect(box("Thai")).not.toHaveAttribute("aria-invalid");
    expect(box("Thai")).not.toHaveAccessibleDescription(/cashback/);
  });

  it("given a page's own words for a missing locked word > then they replace the kit's sentence on that box only, and the chip still says missing", () => {
    render(
      <WithErrors
        placeholders={["{percent}"]}
        errors={{ en: "This line needs {percent}." }}
      />,
    );
    expect(box("English")).toHaveAccessibleDescription(
      "{percent} (missing) This line needs {percent}.",
    );
    // The Thai box lost it too, and the page gave no words for it.
    expect(box("Thai")).toHaveAccessibleDescription(
      "{percent} (missing) {percent} is missing. Type it back where it belongs.",
    );
  });

  it("given errors > then each box's line under it is a polite live region before any problem, so a problem that appears is announced", () => {
    const { rerender } = render(<WithErrors errors={{}} />);
    const english = box("English");
    const help = document.getElementById(
      english.getAttribute("aria-describedby") ?? "",
    );
    expect(help).toHaveAttribute("role", "status");
    expect(english).not.toHaveAttribute("aria-invalid");

    rerender(<WithErrors errors={{ en: "Too long for the card." }} />);
    expect(help?.isConnected).toBe(true);
    expect(help).toHaveTextContent("Too long for the card.");
    expect(english).toHaveAttribute("aria-invalid", "true");
  });

  it("given no errors prop > then the line under a box is not a live region (the counter would be read out on every key)", () => {
    render(
      <Harness initial={{ en: "Invite", th: "ชวน" }} maxCharacters={60} />,
    );
    const help = document.getElementById(
      box("English").getAttribute("aria-describedby") ?? "",
    );
    expect(help).not.toHaveAttribute("role");
  });
});
