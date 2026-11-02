"use client";

import { useEffect, useId, useRef, useState, type FormEvent } from "react";

import Button from "../ui/Button";
import DataTable, { type DataTableColumn } from "../ui/DataTable";
import FormField from "../ui/FormField";
import IdCopy from "../ui/IdCopy";
import StatusPill from "../ui/StatusPill";
import { rereadConversion } from "./refreshApi";
import {
  MAX_REREAD_IDS,
  PARTNER_NAME,
  batchDoneWords,
  idFailureWords,
  parseConversionIds,
} from "./refreshModel";

type IdResult = { id: string; ok: boolean; words: string };

const COLUMNS: readonly DataTableColumn<IdResult>[] = [
  {
    key: "id",
    header: "Conversion ID",
    width: "minmax(0, 1fr)",
    cell: (row) => (
      <IdCopy id={row.id} copyLabel={`Copy conversion ID ${row.id}`} />
    ),
  },
  {
    key: "result",
    header: "Result",
    width: "minmax(0, 1.6fr)",
    cell: (row) =>
      row.ok ? (
        <StatusPill label="Read again" tone="positive" />
      ) : (
        <StatusPill label="Not read" tone="danger" sub={row.words} />
      ),
  },
];

/**
 * Page 22's second way in (board 1A, bottom): read a few conversions again
 * right now, one request per ID, in the order typed. An ID the server refuses
 * shows the server's own words, an ID it cannot read says so in the page's
 * words, and the rest still run. The page keeps this box mounted in every
 * state, so a running batch is never cut short by a preview.
 *
 * One live region, always mounted, says how far a batch has got and then how
 * it ended, so the end is announced. The pressed button is disabled while the
 * batch runs, so focus moves to that line rather than to the page body.
 */
export default function RefreshByIds() {
  const headingId = useId();
  const [text, setText] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [running, setRunning] = useState<{
    done: number;
    total: number;
  } | null>(null);
  const [results, setResults] = useState<IdResult[]>([]);
  const [finished, setFinished] = useState("");
  const alive = useRef(true);
  const buttonRef = useRef<HTMLButtonElement | null>(null);
  const statusRef = useRef<HTMLParagraphElement | null>(null);

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  async function readAgain(event: FormEvent) {
    event.preventDefault();
    if (running) return;
    const { ids, error: problem } = parseConversionIds(text);
    setError(problem);
    if (problem) return;
    const answered: IdResult[] = [];
    setResults([]);
    setFinished("");
    setRunning({ done: 0, total: ids.length });
    if (document.activeElement === buttonRef.current) {
      statusRef.current?.focus();
    }
    for (const id of ids) {
      try {
        await rereadConversion(id);
        answered.push({ id, ok: true, words: "" });
      } catch (failure) {
        answered.push({ id, ok: false, words: idFailureWords(failure) });
      }
      if (!alive.current) return;
      setResults([...answered]);
      setRunning({ done: answered.length, total: ids.length });
    }
    setRunning(null);
    setFinished(batchDoneWords(answered));
  }

  const statusWords = running
    ? `Reading ${running.done} of ${running.total}…`
    : finished;

  return (
    <section
      aria-labelledby={headingId}
      className="rounded-ggc-2xl border-ggc-line bg-ggc-surface flex flex-col gap-4 border px-6 py-5"
    >
      <div className="flex flex-col gap-0.5">
        <h2
          id={headingId}
          className="text-ggc-card-title text-ggc-ink m-0 font-bold"
        >
          Refresh these conversion IDs
        </h2>
        <p className="text-ggc-caption text-ggc-ink-faint m-0">
          {`The other way in: read a few ${PARTNER_NAME} conversions again right now. Moved here from Conversion lists.`}
        </p>
      </div>
      <form onSubmit={readAgain} className="flex flex-wrap items-start gap-3">
        <FormField
          className="min-w-[220px] flex-[2_1_280px]"
          label="Conversion IDs, one or many"
          mono
          autoComplete="off"
          spellCheck={false}
          placeholder="670041412 | 671101377"
          value={text}
          state={error ? "invalid" : "default"}
          help={
            error ??
            `Up to ${MAX_REREAD_IDS} at a time; separate them with |, a comma or a space.`
          }
          live={Boolean(error)}
          onChange={(event) => setText(event.target.value)}
        />
        <Button
          ref={buttonRef}
          type="submit"
          variant="secondary"
          className="mt-[26px]"
          disabled={running !== null}
        >
          Read these again
        </Button>
      </form>
      {/* Always mounted, so screen readers hear every change to it; empty,
          it takes no room. */}
      <p
        ref={statusRef}
        role="status"
        tabIndex={-1}
        className={
          statusWords
            ? "text-ggc-caption text-ggc-ink-muted m-0 outline-none"
            : "sr-only"
        }
      >
        {statusWords}
      </p>
      {results.length > 0 ? (
        <DataTable
          title="Read again"
          columns={COLUMNS}
          rows={results}
          rowKey={(row) => row.id}
          minWidth={480}
          density="compact"
        />
      ) : null}
    </section>
  );
}
