"use client";

import { useId, useState, type FormEvent } from "react";

import type { DateInput } from "@/lib/dateFormat";

import { formatDateTimeLine } from "../format";
import Button from "./Button";

export type NoteItem = {
  key: string;
  when: DateInput;
  /** "ploy.k", "admin.ad (you)"; the system line is "GoGoCash". */
  author: string;
  text: string;
  /** The system line ("Claim filed by the member."): `line-strong` dot, not counted. */
  system?: boolean;
};

type Props = {
  /** Newest first, the system line last. */
  notes: readonly NoteItem[];
  /** Adds the draft as the newest note. Omit to show the history read-only. */
  onAddNote?: (text: string) => void;
  title?: string;
  placeholder?: string;
};

function countLabel(count: number) {
  return `${count} ${count === 1 ? "note" : "notes"}`;
}

// control-ok: the guide's 40px form field (`control-height`).
const INPUT =
  "h-10 w-full min-w-0 rounded-ggc-md border border-ggc-line-strong bg-ggc-field px-3 font-ggc text-ggc-body text-ggc-ink placeholder:text-ggc-ink-faint focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ggc-focus";

/**
 * The NotesTimeline card: "Admin notes" with the count (the system line is
 * not counted), the admins-only caption, the add box under the heading, then
 * the history newest first, one `dd/mm/yyyy · hh:mm` time per row.
 */
export default function NotesTimeline({
  notes,
  onAddNote,
  title = "Admin notes",
  placeholder = "e.g. Filed in the partner tool, ticket IA-552019",
}: Props) {
  const [draft, setDraft] = useState("");
  const headingId = useId();
  const inputId = useId();
  const count = notes.filter((note) => !note.system).length;
  const trimmed = draft.trim();

  const onSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!trimmed || !onAddNote) return;
    onAddNote(trimmed);
    setDraft("");
  };

  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-4">
      <div className="flex flex-col gap-2.5">
        <div className="flex min-h-8 flex-wrap items-center gap-2">
          <h3
            id={headingId}
            className="text-ggc-card-title text-ggc-ink m-0 font-bold"
          >
            {title}
          </h3>
          <span className="rounded-ggc-pill border-ggc-line bg-ggc-subtle text-ggc-caption text-ggc-ink-muted border px-2 py-0.5 tabular-nums">
            {countLabel(count)}
          </span>
        </div>
        <p className="text-ggc-body text-ggc-ink-muted m-0 -mt-1.5">
          Only admins see notes. The member never does.
        </p>
        {onAddNote ? (
          <form
            onSubmit={onSubmit}
            className="rounded-ggc-xl border-ggc-line flex flex-wrap items-start gap-3 border p-4"
          >
            <span className="flex min-w-40 flex-[1_1_100%] flex-col gap-1.5">
              <label
                htmlFor={inputId}
                className="text-ggc-body text-ggc-ink font-medium"
              >
                Add a note
              </label>
              <input
                id={inputId}
                type="text"
                value={draft}
                placeholder={placeholder}
                onChange={(event) => setDraft(event.target.value)}
                className={INPUT}
              />
            </span>
            <Button type="submit" disabled={!trimmed}>
              Add note
            </Button>
          </form>
        ) : null}
      </div>
      <ol className="rounded-ggc-xl border-ggc-line m-0 flex list-none flex-col border px-4 pt-4">
        {notes.map((note, index) => {
          const last = index === notes.length - 1;
          return (
            <li
              key={note.key}
              className="grid grid-cols-[128px_12px_minmax(0,1fr)] gap-x-3.5"
            >
              <span className="text-ggc-caption text-ggc-ink-faint leading-5 whitespace-nowrap tabular-nums">
                {formatDateTimeLine(note.when)}
              </span>
              <span
                aria-hidden="true"
                className="flex flex-col items-center self-stretch"
              >
                <span
                  className={`rounded-ggc-pill mt-[5px] h-2.5 w-2.5 shrink-0 ${
                    note.system ? "bg-ggc-line-strong" : "bg-ggc-accent"
                  }`}
                />
                {last ? null : (
                  <span className="bg-ggc-line mt-1 w-px flex-auto" />
                )}
              </span>
              <span className="flex min-w-0 flex-col pb-4">
                <span className="text-ggc-body text-ggc-ink font-medium">
                  {note.author}
                </span>
                <span className="text-ggc-caption text-ggc-ink-faint [overflow-wrap:anywhere]">
                  {note.text}
                </span>
              </span>
            </li>
          );
        })}
      </ol>
    </section>
  );
}
