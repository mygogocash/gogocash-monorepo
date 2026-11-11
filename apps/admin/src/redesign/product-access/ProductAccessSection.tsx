"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useEffect, useId, useRef, useState } from "react";

import {
  apiClient,
  type ProductAccessMode,
  type ProductAccessProduct,
} from "@/lib/api";
import { getApiErrorMessage } from "@/lib/getApiErrorMessage";

import Button, { ButtonLink } from "../ui/Button";
import ConfirmDialog from "../ui/ConfirmDialog";
import ErrorLine from "../ui/ErrorLine";
import RangeToggle from "../ui/RangeToggle";
import { isRefusal, refusalWords } from "../ui/refusal";
import type { ToastMessage } from "../ui/Toast";
import ProductAccessList from "./ProductAccessList";
import {
  COUNTING,
  MODE_CHOICES,
  MODE_LABEL,
  PRODUCT_JOB,
  PRODUCT_NAME,
  apiBrakeFor,
  READING,
  brakeWord,
  emptyListConsequence,
  everyoneConsequence,
  modeForLabel,
  offConsequence,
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
import { useGateSeat, type QuestionGate } from "./questionGate";

type Props = {
  product: ProductAccessProduct;
  mode: ProductAccessMode;
  /** The server's count of members on the list. */
  listCount: number;
  /**
   * #5302: the count covers only the admin's countries (every admin but head
   * office), so a count of 0 does not mean the list is empty everywhere.
   */
  countsYourCountries: boolean;
  countries: ProductCountries;
  /** GoGoCompare only: `COMPARE_ENABLED=1` on the API. */
  apiBrakeOn?: boolean;
  /** Super Admin: the API refuses every write to anyone else. Add and Remove. */
  canEdit: boolean;
  /**
   * A worldwide Super Admin: who can use it is set for every country, so it
   * is head office's (founder decision, 2 Nov 2026, #4215 item 1).
   */
  canChooseMode: boolean;
  /** The page's one-question-at-a-time gate. */
  gate: QuestionGate;
  /** The page's own reads have failed and show their note above. */
  readFailing: boolean;
  onDone: (message: ToastMessage) => void;
};

const LIST_HREF = "/product-access";

/**
 * The question as it was asked, with one opening's countries. Everyone (1B):
 * and its count. Leaving Everyone when it cuts every member off asks first
 * too: Off (founder decision, 2 Nov 2026) and a list with nobody on it
 * (review r5 M2). Their `countriesOn` is null when the countries could not
 * be read again.
 */
type Question =
  | {
      next: "everyone";
      countriesOn: string[];
      reach: Reach;
      apiBrakeOn?: boolean;
    }
  | { next: "off" | "allowlist"; countriesOn: string[] | null };

/** A mode save, and whether it was sent from a question. */
type Save = { next: ProductAccessMode; asked: boolean };

/**
 * The kit dialog's words for the question that is open. `countsYourCountries`:
 * the list count is the admin's countries' only (#5302 review r1 L1).
 */
function questionWords(
  product: ProductAccessProduct,
  question: Question | null,
  countsYourCountries: boolean,
) {
  const name = PRODUCT_NAME[product];
  if (question?.next === "off") {
    return {
      title: `Switch off ${name}?`,
      consequence: offConsequence(product, question.countriesOn),
      confirmLabel: `Switch off ${name}`,
      tone: "danger" as const,
    };
  }
  if (question?.next === "allowlist") {
    return {
      title: countsYourCountries
        ? `Limit ${name} to the list?`
        : `Limit ${name} to an empty list?`,
      consequence: emptyListConsequence(
        product,
        question.countriesOn,
        countsYourCountries,
      ),
      confirmLabel: "Limit to the list",
      tone: "danger" as const,
    };
  }
  return {
    title: `Open ${name} to everyone?`,
    consequence:
      question?.next === "everyone"
        ? everyoneConsequence(
            product,
            question.countriesOn,
            question.reach,
            question.apiBrakeOn,
          )
        : "",
    confirmLabel: "Open to everyone",
    tone: "primary" as const,
  };
}

/** The count's outcome as the 1B question words it (BE-02, #4906). */
function reachOf(
  product: ProductAccessProduct,
  outcome: PromiseSettledResult<ReachReply>,
): Reach {
  if (outcome.status === "rejected") {
    if (statusOf(outcome.reason) === 404) return { kind: "waiting" };
    // The kit's check reads a 403 in either shape the admin client rejects
    // with, and its words never say to try again (#5363).
    return isRefusal(outcome.reason)
      ? { kind: "refused", words: refusalWords(outcome.reason) }
      : { kind: "failed", words: getApiErrorMessage(outcome.reason) };
  }
  const value = outcome.value.summary.items[product]?.counts.everyone_reach;
  return typeof value === "number"
    ? { kind: "count", value }
    : { kind: "waiting" };
}

/**
 * One product's block (board 1A): who can use it, the countries where it is
 * on, and the member list while the list is in use. Everyone asks first with
 * the reach (1B), and so does leaving Everyone when it cuts every member off.
 */
export default function ProductAccessSection({
  product,
  mode,
  listCount,
  countsYourCountries,
  countries,
  apiBrakeOn,
  canEdit,
  canChooseMode,
  gate,
  readFailing,
  onDone,
}: Props) {
  const queryClient = useQueryClient();
  const headingId = useId();
  const name = PRODUCT_NAME[product];
  const seat = useGateSeat(gate, name);
  // The 1B question's reads failed, so it was not asked. The raw rejection,
  // drawn by the kit.
  const [readError, setReadError] = useState<unknown>(null);
  // Said in the status line under the choice.
  const [notice, setNotice] = useState<string | null>(null);
  const [question, setQuestion] = useState<Question | null>(null);
  // What the status line says while a question's reads run; null otherwise.
  const [preparing, setPreparing] = useState<string | null>(null);
  // Each opening's number. Cancel moves it on, so the reads of an opening
  // that was cancelled change nothing when they land (review r5 L3).
  const opening = useRef(0);
  // The mode the question was going to ask, so Try again can ask it again.
  const pendingAsk = useRef<Question["next"] | null>(null);
  const pendingSave = useRef<Save | null>(null);

  // Review r4 L3: the page's Try again reads the same data again. Once the
  // page's reads land, the reason under the choice is old news.
  const [wasFailing, setWasFailing] = useState(readFailing);
  if (readFailing !== wasFailing) {
    setWasFailing(readFailing);
    if (!readFailing) setReadError(null);
  }
  // The "another admin" line holds only while the product stays on Everyone.
  const [drawnMode, setDrawnMode] = useState(mode);
  if (mode !== drawnMode) {
    setDrawnMode(mode);
    if (mode !== "everyone") setNotice(null);
  }

  const modeMutation = useMutation({
    mutationFn: ({ next }: Save) =>
      apiClient.updateProductAccessMode(product, next),
    onSuccess: async (_reply, { next }) => {
      setQuestion(null);
      pendingSave.current = null;
      seat.release();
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
  });
  // A save sent at once (no question) draws its failure under the choice; one
  // the question sent draws it inside the question.
  const askedSave = modeMutation.variables?.asked === true;
  const modeFailure = askedSave ? null : modeMutation.error;
  const questionFailure = askedSave ? modeMutation.error : null;

  function reloadModes() {
    void queryClient.invalidateQueries({
      queryKey: accessRead.queryKey,
      exact: true,
    });
  }

  function retrySave() {
    const input = pendingSave.current;
    if (!input || modeMutation.isPending) return;
    modeMutation.mutate(input);
  }

  // The failed re-read released the seat. Claim it again before asking.
  function retryRead() {
    const next = pendingAsk.current;
    if (!next) return;
    if (!seat.claim()) return;
    setReadError(null);
    void openQuestion(next);
  }

  // Board 1B names the countries and the count together, so each opening
  // reads both again (Markets may have changed while this page stayed open),
  // with the modes for the brake and for another admin's change. The
  // question opens once all have landed, with the number already in it: the
  // kit's dialog reads its words out as it opens, and Open to everyone never
  // shows before the count. The count is read only here (BE-02, #4906).
  // Leaving Everyone reads the countries again too, since its words say
  // whether any member uses it now (review r5 L2).
  async function openQuestion(next: Question["next"]) {
    pendingAsk.current = next;
    const mine = ++opening.current;
    const current = () => opening.current === mine;
    setPreparing(next === "everyone" ? COUNTING : READING);
    let asked = false;
    try {
      if (next === "everyone") {
        // A count the server refuses or lacks still asks, with its words.
        const counted = Promise.allSettled([
          queryClient.query({ ...reachRead, staleTime: 0 }),
        ]);
        const [access, chrome] = await Promise.all([
          queryClient.query({ ...accessRead, staleTime: 0 }),
          queryClient.query({ ...countriesRead, staleTime: 0 }),
        ]);
        const [count] = await counted;
        if (!current()) return;
        // Another admin has opened it to everyone: the choice now shows it,
        // and says why it moved without a question (review r4 L2).
        if (access[product].mode === "everyone") {
          setNotice(`Another admin has already opened ${name} to everyone.`);
          return;
        }
        setQuestion({
          next,
          countriesOn: productCountries(chrome.chrome, product).on,
          reach: reachOf(product, count),
          apiBrakeOn: apiBrakeFor(access, product),
        });
      } else {
        // Countries that cannot be read still ask, with the words that say
        // every member loses it; the page's own note says the read failed.
        const countriesOn = await queryClient
          .query({ ...countriesRead, staleTime: 0 })
          .then(
            (chrome) => productCountries(chrome.chrome, product).on,
            () => null,
          );
        if (!current()) return;
        setQuestion({ next, countriesOn });
      }
      asked = true;
    } catch (error) {
      if (!current()) return;
      setReadError(error);
    } finally {
      if (current()) {
        setPreparing(null);
        if (!asked) seat.release();
      }
    }
  }

  // Cancel beside "Counting…": a slow or hung read no longer holds the page
  // (review r5 L3). Focus goes back to the choice that stands.
  function cancelOpening() {
    opening.current += 1;
    setPreparing(null);
    seat.release();
    focusStanding();
  }

  // The choice that stands, for focus after a pick that is not taken.
  const choiceRef = useRef<HTMLDivElement>(null);
  function focusStanding() {
    choiceRef.current
      ?.querySelector<HTMLElement>('[role="radio"][aria-checked="true"]')
      ?.focus();
  }

  const asking = question !== null;
  const busy = modeMutation.isPending || preparing !== null;

  function choose(label: ModeChoice) {
    if (!canChooseMode || busy || asking) return;
    const next = modeForLabel(label);
    if (next === mode) return;
    // Everyone asks first. Leaving Everyone asks first too when it cuts every
    // member off at once: Off (founder decision, 2 Nov 2026), or the list
    // while nobody is on it, which lets nobody in (review r5 M2).
    const asks =
      next === "everyone" ||
      (mode === "everyone" && (next === "off" || listCount === 0));
    if (asks && !seat.claim()) {
      // Another question is being prepared or is open: one question at a
      // time (review r4 L1). The status line says which (review r5 L3).
      focusStanding();
      return;
    }
    setReadError(null);
    setNotice(null);
    modeMutation.reset();
    if (asks) {
      void openQuestion(next);
      return;
    }
    const input: Save = { next, asked: false };
    pendingSave.current = input;
    modeMutation.mutate(input);
  }

  // The kit's choice moves an arrow key from the checked option, and focus
  // can sit on another one: the option of a question that closes unsaved or
  // is not asked, or a pick made while a save or the question's reads ran.
  // Once nothing is open or running, focus goes to the choice that stands,
  // so the next arrow key moves from what the admin sees. This runs after
  // the dialog has handed focus back to the option it was opened from.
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
  // A direct save's failure wins over a re-read that was cleared on the pick.
  const sectionFailure = modeFailure ?? readError;
  const sectionWrite = modeFailure != null;

  function retrySection() {
    if (sectionWrite) retrySave();
    else retryRead();
  }

  function reloadSection() {
    if (sectionWrite) reloadModes();
    else retryRead();
  }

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
          {canChooseMode ? (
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
                {preparing ?? seat.waiting ?? notice}
              </span>
              {preparing !== null ? (
                <Button
                  variant="text"
                  className="self-start"
                  aria-label={`Cancel the ${name} question`}
                  onClick={cancelOpening}
                >
                  Cancel
                </Button>
              ) : null}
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

      <ErrorLine
        error={sectionFailure}
        op={sectionWrite ? "write" : "read"}
        about={
          sectionWrite
            ? "Could not save who can use it."
            : "Could not read product access again before asking."
        }
        onRetry={retrySection}
        onReload={reloadSection}
        onCheck={reloadSection}
        listHref={LIST_HREF}
      />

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
          gate={gate}
          onDone={onDone}
        />
      ) : null}

      <ConfirmDialog
        open={asking}
        {...questionWords(product, question, countsYourCountries)}
        busy={modeMutation.isPending}
        failure={
          <ErrorLine
            error={questionFailure}
            op="write"
            about="Could not save who can use it."
            onRetry={retrySave}
            onReload={reloadModes}
            onCheck={reloadModes}
            listHref={LIST_HREF}
          />
        }
        onConfirm={() => {
          if (!canChooseMode || !question || modeMutation.isPending) return;
          const input: Save = { next: question.next, asked: true };
          pendingSave.current = input;
          modeMutation.mutate(input);
        }}
        onCancel={() => {
          setQuestion(null);
          pendingSave.current = null;
          modeMutation.reset();
          seat.release();
        }}
      />
    </section>
  );
}
