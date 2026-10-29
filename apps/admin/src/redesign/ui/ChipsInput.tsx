"use client";

import {
  useId,
  useRef,
  useState,
  type ChangeEvent,
  type ClipboardEvent as ReactClipboardEvent,
  type KeyboardEvent as ReactKeyboardEvent,
} from "react";

import { FrameIcon } from "../frame/frameIcons";

export type ChipsInputProps = {
  /** Visible above the box: "Search words". Also names the list of chips. */
  label: string;
  /** The words, in the order they were added. */
  values: readonly string[];
  /** The whole list after an add or a remove. */
  onChange: (next: string[]) => void;
  /** The helper line under the box. */
  hint?: string;
  /** Shown in the box only while the list is empty: "nike, รองเท้า". */
  placeholder?: string;
  disabled?: boolean;
};

/** A comma or a new line ends a word (today's search keywords are comma separated). */
const SEPARATOR = /[,\n]/;

const DEFAULT_HINT = "Press Enter or type a comma after each word.";

type Announcement = { id: number; text: string };

/** One word in any case and in either Unicode form: a typed and a pasted "Việt" match. */
function sameWord(a: string, b: string): boolean {
  const left = a.normalize("NFC").toLocaleLowerCase();
  return left === b.normalize("NFC").toLocaleLowerCase();
}

/** "nike", "nike and adidas", "nike, adidas and puma". */
function listOf(words: readonly string[]): string {
  if (words.length < 2) return words[0] ?? "";
  return `${words.slice(0, -1).join(", ")} and ${words[words.length - 1]}`;
}

/**
 * The ChipsInput card: words as chips in one box (page 35's search words, Thai
 * and English). Enter, a comma or leaving the box adds the typed word; a word
 * already there (any case, either Unicode form) is not added twice. Each chip
 * has its own remove button. The status line under the box says what was
 * added, removed or refused, and it is in the page before its first message.
 */
export default function ChipsInput({
  label,
  values,
  onChange,
  hint = DEFAULT_HINT,
  placeholder,
  disabled = false,
}: ChipsInputProps) {
  const inputId = useId();
  const hintId = useId();
  const [draft, setDraft] = useState("");
  const [announcement, setAnnouncement] = useState<Announcement | null>(null);
  const said = useRef(0);

  // A new id per message, so the same words twice are announced twice.
  function announce(text: string) {
    said.current += 1;
    setAnnouncement({ id: said.current, text });
  }

  function add(words: readonly string[]) {
    const next = [...values];
    const added: string[] = [];
    const repeated: string[] = [];
    for (const raw of words) {
      const word = raw.trim();
      if (!word) continue;
      if (next.some((existing) => sameWord(existing, word))) {
        repeated.push(word);
      } else {
        next.push(word);
        added.push(word);
      }
    }
    if (added.length > 0) onChange(next);
    const lines: string[] = [];
    if (added.length > 0) lines.push(`Added ${listOf(added)}.`);
    if (repeated.length > 0) {
      const verb = repeated.length === 1 ? "is" : "are";
      lines.push(`${listOf(repeated)} ${verb} already in the list.`);
    }
    if (lines.length > 0) announce(lines.join(" "));
  }

  function onDraftChange(event: ChangeEvent<HTMLInputElement>) {
    const text = event.target.value;
    if (!SEPARATOR.test(text)) {
      setDraft(text);
      return;
    }
    // Every word before the last comma becomes a chip; the rest stays typed.
    const parts = text.split(SEPARATOR);
    const rest = parts.pop() ?? "";
    add(parts);
    setDraft(rest);
  }

  // A one-line box turns the line breaks of a pasted list into spaces and
  // keeps a spreadsheet row's tabs (Chrome), so a list pasted one word per
  // line or per cell is split here instead.
  function onDraftPaste(event: ReactClipboardEvent<HTMLInputElement>) {
    const pasted = event.clipboardData.getData("text/plain");
    if (!/[\t\r\n]/.test(pasted)) return;
    event.preventDefault();
    const input = event.currentTarget;
    const start = input.selectionStart ?? draft.length;
    const end = input.selectionEnd ?? draft.length;
    const parts = `${draft.slice(0, start)}${pasted}${draft.slice(end)}`.split(
      /[,\t\r\n]/,
    );
    const rest = parts.pop() ?? "";
    add(parts);
    setDraft(rest);
  }

  function onDraftKeyDown(event: ReactKeyboardEvent<HTMLInputElement>) {
    if (event.key !== "Enter") return;
    // An input method (Vietnamese Telex, for one) confirms with Enter; Safari
    // reports that key as 229 instead of isComposing.
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    // Enter adds the word and never submits the form around the box.
    event.preventDefault();
    add([draft]);
    setDraft("");
  }

  function onDraftBlur() {
    if (!draft.trim()) return;
    add([draft]);
    setDraft("");
  }

  function remove(word: string) {
    onChange(values.filter((existing) => existing !== word));
    announce(`Removed ${word}.`);
    document.getElementById(inputId)?.focus();
  }

  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <label
        htmlFor={inputId}
        className="font-ggc text-ggc-body text-ggc-ink font-medium"
      >
        {label}
      </label>
      <div className="rounded-ggc-md border-ggc-line-strong bg-ggc-field focus-within:outline-ggc-focus flex min-h-10 flex-wrap items-center gap-1.5 border p-1.5 focus-within:outline-2 focus-within:outline-offset-2">
        {values.length > 0 ? (
          <ul
            aria-label={label}
            className="m-0 flex list-none flex-wrap gap-1.5 p-0"
          >
            {values.map((word) => (
              <li
                key={word}
                className="rounded-ggc-pill border-ggc-line bg-ggc-subtle font-ggc text-ggc-body text-ggc-ink flex h-7 max-w-full items-center gap-0.5 border pr-0.5 pl-2.5"
              >
                <span className="truncate">{word}</span>
                <button
                  type="button"
                  aria-label={`Remove ${word}`}
                  title={`Remove ${word}`}
                  disabled={disabled}
                  onClick={() => remove(word)}
                  className="rounded-ggc-pill text-ggc-ink-muted hover:bg-ggc-line hover:text-ggc-ink focus-visible:outline-ggc-focus inline-flex h-6 w-6 shrink-0 items-center justify-center border-0 bg-transparent p-0 focus-visible:outline-2 disabled:cursor-not-allowed"
                >
                  <FrameIcon name="close" size={12} strokeWidth={2} />
                </button>
              </li>
            ))}
          </ul>
        ) : null}
        <input
          id={inputId}
          type="text"
          value={draft}
          placeholder={values.length === 0 ? placeholder : undefined}
          disabled={disabled}
          autoComplete="off"
          aria-describedby={hintId}
          onChange={onDraftChange}
          onPaste={onDraftPaste}
          onKeyDown={onDraftKeyDown}
          onBlur={onDraftBlur}
          className="font-ggc text-ggc-body text-ggc-ink placeholder:text-ggc-ink-faint h-7 min-w-32 flex-1 border-0 bg-transparent px-1.5 outline-none disabled:cursor-not-allowed"
        />
      </div>
      <span
        id={hintId}
        className="font-ggc text-ggc-caption text-ggc-ink-muted"
      >
        {hint}
      </span>
      <span
        role="status"
        className="font-ggc text-ggc-caption text-ggc-ink-muted"
      >
        {announcement ? (
          <span key={announcement.id}>{announcement.text}</span>
        ) : null}
      </span>
    </div>
  );
}
