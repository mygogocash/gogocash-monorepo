"use client";

import { useEffect, useId, useRef, useState, type ChangeEvent } from "react";

import { FrameIcon } from "../frame/frameIcons";
import FormField from "./FormField";
import { serverLength } from "./serverLength";

/** The languages the boards draw: Thai, English and, on some pages, Vietnamese. */
export type BilingualLanguage = "th" | "en" | "vi";

/** One box: its language, and whether it may stay empty. */
export type BilingualBox = { code: BilingualLanguage; optional?: boolean };

/** The text per language. A language with no text yet may be missing. */
export type BilingualValue = Partial<Record<BilingualLanguage, string>>;

export type BilingualFieldsProps = {
  /** The group's name above the boxes: "Card line", "Message". */
  label: string;
  /** The boxes, in the board's order (page 45: English, then Thai). */
  languages: readonly BilingualBox[];
  value: BilingualValue;
  /** The whole value after an accepted edit. A refused edit calls nothing. */
  onChange: (next: BilingualValue) => void;
  /** One line under the group's name: why the text exists, where members read it. */
  hint?: string;
  /**
   * Words every box with text must keep, written exactly: `["{percent}", "{limit}"]`.
   * Typing, deleting or cutting cannot remove the last copy of one, or change
   * it, while other text stays (clearing the whole box is allowed). A paste or a drop
   * that loses one is kept, drawn in red and reported as a problem (page 45, 1C).
   */
  placeholders?: readonly string[];
  /**
   * The most characters one box may hold. Counted as a reader sees them
   * unless `countAs="server"`: pass that with an API `@MaxLength` limit,
   * which counts each Thai mark separately.
   */
  maxCharacters?: number;
  /**
   * How `maxCharacters` counts: `"reader"` (default) counts what a reader
   * sees; `"server"` counts as the API's `@MaxLength` does
   * (`serverLength`), so a box shown within the limit is never refused.
   */
  countAs?: "reader" | "server";
  /**
   * The `id` of each box, by language, so a page can focus the box a problem
   * names. A language left out gets the kit's own id.
   */
  ids?: Partial<Record<BilingualLanguage, string>>;
  /** Textareas instead of one-line boxes. */
  multiline?: boolean;
  /** Textarea rows. Default 3. */
  rows?: number;
  disabled?: boolean;
  /**
   * Called on mount and each time the answer changes: true while a box is too
   * long, misses a locked word, or is a required box left empty. Keep Save off
   * while it is true.
   */
  onProblemsChange?: (hasProblems: boolean) => void;
  /**
   * A problem the page found in a box, in the page's words: a rule the kit
   * cannot see, or the server's reason. The box turns red and points at the
   * words (`aria-invalid`, `aria-describedby`), and they take the place of
   * the kit's own sentence under that box. Passing the prop, even empty, makes
   * the line under each box a polite live region, so a problem that appears
   * is announced.
   */
  errors?: Partial<Record<BilingualLanguage, string | null>>;
};

const LANGUAGE_NAMES: Record<BilingualLanguage, string> = {
  th: "Thai",
  en: "English",
  vi: "Vietnamese",
};

/** Side by side from the `md` width, one under another below it. Index = number of boxes. */
const COLUMNS = [
  "grid-cols-1",
  "grid-cols-1",
  "grid-cols-1 md:grid-cols-2",
  "grid-cols-1 md:grid-cols-3",
];

// Grapheme clusters: what a reader counts as one character. "สวัสดี" is 6
// code units but 4 characters, and decomposed (NFD) Vietnamese counts the same
// as composed. `text.length` and `Array.from(text).length` both miscount.
const GRAPHEMES = new Intl.Segmenter(undefined, { granularity: "grapheme" });
const NUMBER = new Intl.NumberFormat("en-US");

function countCharacters(text: string): number {
  return Array.from(GRAPHEMES.segment(text)).length;
}

/**
 * True when an edit from `before` to `after` takes away the last copy of
 * `word` from text that stays. Clearing the whole box is not a loss (an
 * optional box can be emptied), and deleting an extra copy keeps one.
 */
function lost(word: string, before: string, after: string): boolean {
  if (!word || after.trim() === "") return false;
  return before.includes(word) && !after.includes(word);
}

/** "{percent}", "{percent} and {limit}", "{a}, {b} and {c}". */
function listOf(words: readonly string[]): string {
  if (words.length < 2) return words[0] ?? "";
  return `${words.slice(0, -1).join(", ")} and ${words[words.length - 1]}`;
}

type BoxCheck = {
  count: number;
  over: number;
  missing: string[];
  empty: boolean;
};

function checkBox(
  text: string,
  placeholders: readonly string[],
  maxCharacters: number | undefined,
  countAs: "reader" | "server",
): BoxCheck {
  const count =
    countAs === "server" ? serverLength(text) : countCharacters(text);
  const over =
    maxCharacters !== undefined && count > maxCharacters
      ? count - maxCharacters
      : 0;
  const empty = text.trim() === "";
  // An empty box is not missing a word: it has no text yet.
  const missing = empty
    ? []
    : placeholders.filter((word) => !text.includes(word));
  return { count, over, missing, empty };
}

/** The helper line: the counter, then what is wrong (the page's words first). */
function boxHelp(
  check: BoxCheck,
  maxCharacters: number | undefined,
  error: string | null,
): string | undefined {
  const parts: string[] = [];
  if (maxCharacters !== undefined) {
    const tooMany =
      check.over > 0 ? `, ${NUMBER.format(check.over)} too many` : "";
    parts.push(
      `${NUMBER.format(check.count)} of ${NUMBER.format(maxCharacters)} characters${tooMany}`,
    );
  }
  if (error) {
    parts.push(error);
  } else if (check.missing.length === 1) {
    parts.push(
      `${check.missing[0]} is missing. Type it back where it belongs.`,
    );
  } else if (check.missing.length > 1) {
    parts.push(
      `${listOf(check.missing)} are missing. Type them back where they belong.`,
    );
  }
  return parts.length > 0 ? parts.join(". ") : undefined;
}

/** The locked words under a box: a lock, the word, red while it is missing. Not controls. */
function LockedWords({
  placeholders,
  missing,
}: {
  placeholders: readonly string[];
  missing: readonly string[];
}) {
  return (
    <>
      {placeholders.map((word) => {
        const gone = missing.includes(word);
        return (
          <span
            key={word}
            className={`rounded-ggc-pill font-ggc-mono text-ggc-id inline-flex items-center gap-1 border px-2 py-0.5 ${
              gone
                ? "border-ggc-danger bg-ggc-danger-soft text-ggc-danger-strong"
                : "border-ggc-line bg-ggc-subtle text-ggc-ink-muted"
            }`}
          >
            <FrameIcon name="lock" size={12} />
            {word}
            <span className="sr-only">{gone ? " (missing)" : " (locked)"}</span>
          </span>
        );
      })}
    </>
  );
}

type Refusal = { id: number; text: string };

/**
 * The BilingualFields card: one text in two or three languages, side by side
 * (one under another on narrow screens). Each box counts characters as a
 * reader sees them, Thai and Vietnamese marks included, unless
 * `countAs="server"`: pass that with an API `@MaxLength` limit, so the counter
 * counts as the API does (`serverLength`) and a box shown within the limit is
 * never refused. `ids` gives each box the page's own id, so the page can focus
 * the box a problem names (Edit quest's card lines). It keeps the locked
 * words such as {percent}: typing cannot remove the last copy of one or change
 * it (clearing the whole box is allowed), the locked
 * words show as chips under the box, and a paste that loses one turns the box
 * red. A refused edit is explained in the status line under the boxes.
 */
export default function BilingualFields({
  label,
  languages,
  value,
  onChange,
  hint,
  placeholders = [],
  maxCharacters,
  countAs = "reader",
  ids,
  multiline = false,
  rows = 3,
  disabled = false,
  onProblemsChange,
  errors,
}: BilingualFieldsProps) {
  const labelId = useId();
  const hintId = useId();
  const [refusal, setRefusal] = useState<Refusal | null>(null);
  const refusals = useRef(0);
  // Set by a paste or a drop just before its change event; read once there.
  const pasted = useRef<BilingualLanguage | null>(null);

  const boxes = languages.map((box) => {
    const text = value[box.code] ?? "";
    return {
      box,
      text,
      check: checkBox(text, placeholders, maxCharacters, countAs),
    };
  });
  const hasProblems = boxes.some(
    ({ box, check }) =>
      check.over > 0 ||
      check.missing.length > 0 ||
      (!box.optional && check.empty),
  );

  // The latest callback, so a parent's inline function does not re-report.
  const report = useRef(onProblemsChange);
  useEffect(() => {
    report.current = onProblemsChange;
  });
  useEffect(() => {
    report.current?.(hasProblems);
  }, [hasProblems]);

  function markPasted(code: BilingualLanguage) {
    pasted.current = code;
  }

  function clearPasted() {
    pasted.current = null;
  }

  function change(code: BilingualLanguage, next: string) {
    const fromPaste = pasted.current === code;
    pasted.current = null;
    if (!fromPaste) {
      const before = value[code] ?? "";
      const broken = placeholders.find((word) => lost(word, before, next));
      if (broken) {
        // Refused: the box keeps its text (it is controlled) and says why.
        refusals.current += 1;
        setRefusal({
          id: refusals.current,
          text: `${broken} stays in the ${LANGUAGE_NAMES[code]} text. Type around it.`,
        });
        return;
      }
    }
    setRefusal(null);
    onChange({ ...value, [code]: next });
  }

  return (
    <div
      role="group"
      aria-labelledby={labelId}
      aria-describedby={hint ? hintId : undefined}
      className="flex min-w-0 flex-col gap-3"
    >
      <div className="flex min-w-0 flex-col gap-0.5">
        <p
          id={labelId}
          className="font-ggc text-ggc-body text-ggc-ink m-0 font-bold"
        >
          {label}
        </p>
        {hint ? (
          <p
            id={hintId}
            className="font-ggc text-ggc-caption text-ggc-ink-muted m-0"
          >
            {hint}
          </p>
        ) : null}
      </div>
      <div className="flex min-w-0 flex-col gap-1">
        <div className={`grid gap-4 ${COLUMNS[Math.min(languages.length, 3)]}`}>
          {boxes.map(({ box, text, check }) => {
            const error = errors?.[box.code] || null;
            const state =
              error || check.over > 0 || check.missing.length > 0
                ? "invalid"
                : "default";
            const live = errors !== undefined;
            const chips =
              placeholders.length > 0 ? (
                <LockedWords
                  placeholders={placeholders}
                  missing={check.missing}
                />
              ) : undefined;
            return multiline ? (
              <FormField
                key={box.code}
                id={ids?.[box.code]}
                as="textarea"
                rows={rows}
                label={LANGUAGE_NAMES[box.code]}
                optional={box.optional}
                lang={box.code}
                value={text}
                disabled={disabled}
                state={state}
                helpTone="faint"
                helpPill={chips}
                help={boxHelp(check, maxCharacters, error)}
                live={live}
                onPaste={() => markPasted(box.code)}
                onDrop={() => markPasted(box.code)}
                onKeyDown={clearPasted}
                onChange={(event: ChangeEvent<HTMLTextAreaElement>) =>
                  change(box.code, event.target.value)
                }
              />
            ) : (
              <FormField
                key={box.code}
                id={ids?.[box.code]}
                label={LANGUAGE_NAMES[box.code]}
                optional={box.optional}
                lang={box.code}
                value={text}
                disabled={disabled}
                state={state}
                helpTone="faint"
                helpPill={chips}
                help={boxHelp(check, maxCharacters, error)}
                live={live}
                onPaste={() => markPasted(box.code)}
                onDrop={() => markPasted(box.code)}
                onKeyDown={clearPasted}
                onChange={(event: ChangeEvent<HTMLInputElement>) =>
                  change(box.code, event.target.value)
                }
              />
            );
          })}
        </div>
        <p
          role="status"
          className="font-ggc text-ggc-caption text-ggc-ink-muted m-0"
        >
          {refusal ? <span key={refusal.id}>{refusal.text}</span> : null}
        </p>
      </div>
    </div>
  );
}
