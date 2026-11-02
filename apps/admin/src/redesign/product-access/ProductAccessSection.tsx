"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useEffect, useId, useRef, useState } from "react";

import {
  apiClient,
  type ProductAccessMode,
  type ProductAccessProduct,
} from "@/lib/api";
import { getApiErrorMessage } from "@/lib/getApiErrorMessage";

import { ButtonLink } from "../ui/Button";
import ConfirmDialog from "../ui/ConfirmDialog";
import RangeToggle from "../ui/RangeToggle";
import type { ToastMessage } from "../ui/Toast";
import ProductAccessList from "./ProductAccessList";
import {
  COUNTING,
  MODE_CHOICES,
  MODE_LABEL,
  PRODUCT_JOB,
  PRODUCT_NAME,
  apiBrakeFor,
  brakeWord,
  everyoneConsequence,
  modeForLabel,
  offCountriesLabel,
  productCountries,
  statusOf,
  withMode,
  type ModeChoice,
  type ProductCountries,
  type Reach,
} from "./productAccessModel";
import {
  accessRead,
  countriesRead,
  reachRead,
  type ReachReply,
} from "./productAccessReads";

type Props = {
  product: ProductAccessProduct;
  mode: ProductAccessMode;
  /** The server's count of members on the list. */
  listCount: number;
  countries: ProductCountries;
  /** GoGoCompare only: `COMPARE_ENABLED=1` on the API. */
  apiBrakeOn?: boolean;
  /** Super Admin: the API refuses every write to anyone else. */
  canEdit: boolean;
  onDone: (message: ToastMessage) => void;
};

const SAVE_FALLBACK = "Who can use it could not be changed.";
const READ_FALLBACK = "The server did not answer. Try again in a moment.";

/** The 1B question as it was asked: one opening's countries and count. */
type Question = {
  countriesOn: string[];
  reach: Reach;
  apiBrakeOn?: boolean;
};

/** The count's outcome as the 1B question words it (BE-02, #4906). */
function reachOf(
  product: ProductAccessProduct,
  outcome: PromiseSettledResult<ReachReply>,
): Reach {
  if (outcome.status === "rejected") {
    const status = statusOf(outcome.reason);
    if (status === 404) return { kind: "waiting" };
    const words = getApiErrorMessage(outcome.reason);
    return status === 403
      ? { kind: "refused", words }
      : { kind: "failed", words };
  }
  const value = outcome.value.summary.items[product]?.counts.everyone_reach;
  return typeof value === "number"
    ? { kind: "count", value }
    : { kind: "waiting" };
}

/**
 * One product's block (board 1A): who can use it, the countries where it is
 * on, and the member list while the list is in use. Everyone asks first with
 * the reach (1B).
 */
export default function ProductAccessSection({
  product,
  mode,
  listCount,
  countries,
  apiBrakeOn,
  canEdit,
  onDone,
}: Props) {
  const queryClient = useQueryClient();
  const headingId = useId();
  const name = PRODUCT_NAME[product];
  const [modeError, setModeError] = useState<string | null>(null);
  const [question, setQuestion] = useState<Question | null>(null);
  const [preparing, setPreparing] = useState(false);
  const [everyoneError, setEveryoneError] = useState<string | null>(null);

  const modeMutation = useMutation({
    mutationFn: (next: ProductAccessMode) =>
      apiClient.updateProductAccessMode(product, next),
    onSuccess: async (_reply, next) => {
      setModeError(null);
      setEveryoneError(null);
      setQuestion(null);
      onDone({
        title: "Product access saved",
        text: `${name}: ${MODE_LABEL[next]}`,
      });
      // The choice shows the saved mode at once, so a read after it that
      // fails (shown above the page) does not leave the old mode checked.
      queryClient.setQueryData(
        accessRead.queryKey,
        (view) => view && withMode(view, product, next),
      );
      // Only the page's read of the modes changes. The lists, whose reads are
      // access-log rows, and the reach stay as they are; a list that appears
      // reads itself on mount.
      await queryClient.invalidateQueries({
        queryKey: accessRead.queryKey,
        exact: true,
      });
    },
    onError: (error, next) => {
      const words = getApiErrorMessage(error, SAVE_FALLBACK);
      if (next === "everyone") setEveryoneError(words);
      else setModeError(words);
    },
  });

  // Board 1B names the countries and the count together, so each opening
  // reads both again (Markets may have changed while this page stayed open),
  // with the modes for the brake and for another admin's change. The
  // question opens once all have landed, with the number already in it: the
  // kit's dialog reads its words out as it opens, and Open to everyone never
  // shows before the count. The count is read only here (BE-02, #4906).
  async function openQuestion() {
    setPreparing(true);
    // A count the server refuses or lacks still asks, with its words.
    const counted = Promise.allSettled([
      queryClient.query({ ...reachRead, staleTime: 0 }),
    ]);
    try {
      const [access, chrome] = await Promise.all([
        queryClient.query({ ...accessRead, staleTime: 0 }),
        queryClient.query({ ...countriesRead, staleTime: 0 }),
      ]);
      const [count] = await counted;
      // Another admin has opened it to everyone: the choice now shows it.
      if (access[product].mode === "everyone") return;
      setQuestion({
        countriesOn: productCountries(chrome.chrome, product).on,
        reach: reachOf(product, count),
        apiBrakeOn: apiBrakeFor(access, product),
      });
    } catch (error) {
      setModeError(
        `Could not read product access again before asking. ${getApiErrorMessage(
          error,
          READ_FALLBACK,
        )}`,
      );
    } finally {
      setPreparing(false);
    }
  }

  function choose(label: ModeChoice) {
    if (!canEdit || modeMutation.isPending || preparing) return;
    const next = modeForLabel(label);
    if (next === mode) return;
    setModeError(null);
    if (next === "everyone") {
      setEveryoneError(null);
      void openQuestion();
      return;
    }
    modeMutation.mutate(next);
  }

  // The kit's choice moves an arrow key from the checked option, and focus
  // can sit on another one: Everyone after its question closes unsaved or is
  // not asked, or a pick made while a save or the question's reads ran. Once
  // nothing is open or running, focus goes to the choice that stands, so the
  // next arrow key moves from what the admin sees. This runs after the
  // dialog has handed focus back to Everyone.
  const choiceRef = useRef<HTMLDivElement>(null);
  const asking = question !== null;
  const busy = modeMutation.isPending || preparing;
  useEffect(() => {
    const choice = choiceRef.current;
    const focused = document.activeElement;
    if (
      asking ||
      busy ||
      !choice ||
      !(focused instanceof HTMLElement) ||
      !choice.contains(focused) ||
      focused.getAttribute("aria-checked") !== "false"
    ) {
      return;
    }
    choice
      .querySelector<HTMLElement>('[role="radio"][aria-checked="true"]')
      ?.focus();
  }, [asking, busy, mode]);

  const offLabel = offCountriesLabel(countries);

  return (
    <section
      aria-labelledby={headingId}
      className="rounded-ggc-2xl border-ggc-line bg-ggc-surface flex flex-col gap-4 border px-6 py-5"
    >
      <div className="flex min-w-0 flex-col gap-0.5">
        <h2
          id={headingId}
          className="text-ggc-card-title text-ggc-ink m-0 font-bold"
        >
          {name}
        </h2>
        <p className="text-ggc-body text-ggc-ink-muted m-0">
          {PRODUCT_JOB[product]}
        </p>
      </div>

      <div className="flex flex-wrap gap-x-10 gap-y-5">
        <div className="flex flex-col gap-1.5">
          <span className="text-ggc-caption text-ggc-ink-muted">
            Who can use it
          </span>
          {canEdit ? (
            <>
              {/* RangeToggle has no disabled state: while a save or the
                  question's reads run, the wrapper says so, dims the choice
                  and takes no pointer. */}
              <div
                ref={choiceRef}
                aria-busy={busy || undefined}
                className={busy ? "pointer-events-none opacity-60" : undefined}
              >
                <RangeToggle
                  options={MODE_CHOICES}
                  value={MODE_LABEL[mode]}
                  onChange={choose}
                  label={`Who can use ${name}`}
                />
              </div>
              {/* Always in the page, so a screen reader hears the words
                  arrive. */}
              <span
                role="status"
                className="text-ggc-caption text-ggc-ink-muted"
              >
                {preparing ? COUNTING : null}
              </span>
            </>
          ) : (
            <span className="text-ggc-body text-ggc-ink font-bold">
              {MODE_LABEL[mode]}
            </span>
          )}
        </div>

        <div className="flex min-w-0 flex-col gap-1.5">
          <span className="text-ggc-caption text-ggc-ink-muted">
            Countries where it is switched on
          </span>
          <span className="text-ggc-body text-ggc-ink flex flex-wrap items-center gap-x-3.5 gap-y-1.5">
            {countries.on.map((country) => (
              <span key={country} className="inline-flex items-center gap-1.5">
                <span
                  aria-hidden="true"
                  className="rounded-ggc-pill bg-ggc-accent size-2 shrink-0"
                />
                {country}
                <span className="text-ggc-ink-muted">On</span>
              </span>
            ))}
            {offLabel ? (
              <span className="inline-flex items-center gap-1.5">
                <span
                  aria-hidden="true"
                  className="rounded-ggc-pill bg-ggc-line-strong size-2 shrink-0"
                />
                {offLabel}
                <span className="text-ggc-ink-muted">Off</span>
              </span>
            ) : null}
            <ButtonLink variant="text" href="/markets">
              Change on Markets
            </ButtonLink>
          </span>
        </div>
      </div>

      {modeError ? (
        <p role="alert" className="text-ggc-body text-ggc-danger m-0">
          {modeError}
        </p>
      ) : null}

      {apiBrakeOn !== undefined ? (
        <p className="text-ggc-body text-ggc-ink-muted m-0">
          Price check safety brake:{" "}
          <b className="text-ggc-ink">{brakeWord(apiBrakeOn)}</b> (the server
          stops price checks when it is on).
        </p>
      ) : null}

      {mode === "allowlist" ? (
        <ProductAccessList
          product={product}
          listCount={listCount}
          canEdit={canEdit}
          onDone={onDone}
        />
      ) : null}

      <ConfirmDialog
        open={asking}
        title={`Open ${name} to everyone?`}
        consequence={
          question
            ? everyoneConsequence(
                product,
                question.countriesOn,
                question.reach,
                question.apiBrakeOn,
              )
            : ""
        }
        confirmLabel="Open to everyone"
        busy={modeMutation.isPending}
        error={everyoneError}
        onConfirm={() => {
          if (canEdit) modeMutation.mutate("everyone");
        }}
        onCancel={() => {
          setQuestion(null);
          setEveryoneError(null);
        }}
      />
    </section>
  );
}
