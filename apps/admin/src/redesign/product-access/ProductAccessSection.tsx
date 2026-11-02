"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useId, useRef, useState } from "react";

import {
  apiClient,
  type ProductAccessMode,
  type ProductAccessProduct,
} from "@/lib/api";
import { getProductAccessSummary } from "@/lib/api/adminV2SharedApi";
import { getApiErrorMessage } from "@/lib/getApiErrorMessage";

import { ButtonLink } from "../ui/Button";
import ConfirmDialog from "../ui/ConfirmDialog";
import RangeToggle from "../ui/RangeToggle";
import type { ToastMessage } from "../ui/Toast";
import ProductAccessList from "./ProductAccessList";
import {
  MODE_CHOICES,
  MODE_LABEL,
  PRODUCT_ACCESS_KEY,
  PRODUCT_JOB,
  PRODUCT_NAME,
  REACH_KEY,
  brakeWord,
  everyoneConsequence,
  modeForLabel,
  offCountriesLabel,
  statusOf,
  type ModeChoice,
  type ProductCountries,
  type Reach,
} from "./productAccessModel";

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
  const [askEveryone, setAskEveryone] = useState(false);
  const [everyoneError, setEveryoneError] = useState<string | null>(null);

  const modeMutation = useMutation({
    mutationFn: (next: ProductAccessMode) =>
      apiClient.updateProductAccessMode(product, next),
    onSuccess: async (_reply, next) => {
      setModeError(null);
      setEveryoneError(null);
      setAskEveryone(false);
      onDone({
        title: "Product access saved",
        text: `${name}: ${MODE_LABEL[next]}`,
      });
      // Only the page's read of the modes changes. The lists, whose reads are
      // access-log rows, and the reach stay as they are; a list that appears
      // reads itself on mount.
      await queryClient.invalidateQueries({
        queryKey: PRODUCT_ACCESS_KEY,
        exact: true,
      });
    },
    onError: (error, next) => {
      const words = getApiErrorMessage(error, SAVE_FALLBACK);
      if (next === "everyone") setEveryoneError(words);
      else setModeError(words);
    },
  });

  // BE-02 (#4906): read only while the question is open, and counted again
  // on every opening (the app's client would keep a count 2 minutes).
  const reachQuery = useQuery({
    queryKey: REACH_KEY,
    queryFn: () => getProductAccessSummary(),
    enabled: canEdit && askEveryone,
    retry: false,
    staleTime: 0,
  });

  function reach(): Reach {
    // An earlier opening's number is not shown while the new count runs.
    if (reachQuery.isFetching) return { kind: "loading" };
    if (reachQuery.isError) {
      const status = statusOf(reachQuery.error);
      if (status === 404) return { kind: "waiting" };
      const words = getApiErrorMessage(reachQuery.error);
      return status === 403
        ? { kind: "refused", words }
        : { kind: "failed", words };
    }
    if (!reachQuery.data) return { kind: "loading" };
    const value = reachQuery.data.summary.items[product]?.counts.everyone_reach;
    return typeof value === "number"
      ? { kind: "count", value }
      : { kind: "waiting" };
  }

  function choose(label: ModeChoice) {
    if (!canEdit || modeMutation.isPending) return;
    const next = modeForLabel(label);
    if (next === mode) return;
    setModeError(null);
    if (next === "everyone") {
      setEveryoneError(null);
      setAskEveryone(true);
      return;
    }
    modeMutation.mutate(next);
  }

  // The kit's choice moves an arrow key from the checked option, and focus
  // can sit on another one: Everyone after its question closes unsaved, or a
  // pick made while a save ran. Once nothing is open or running, focus goes
  // to the choice that stands, so the next arrow key moves from what the
  // admin sees. This runs after the dialog has handed focus back to Everyone.
  const choiceRef = useRef<HTMLDivElement>(null);
  const saving = modeMutation.isPending;
  useEffect(() => {
    const choice = choiceRef.current;
    const focused = document.activeElement;
    if (
      askEveryone ||
      saving ||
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
  }, [askEveryone, saving, mode]);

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
            // RangeToggle has no disabled state: while a save runs the
            // wrapper says so, dims the choice and takes no pointer.
            <div
              ref={choiceRef}
              aria-busy={modeMutation.isPending || undefined}
              className={
                modeMutation.isPending
                  ? "pointer-events-none opacity-60"
                  : undefined
              }
            >
              <RangeToggle
                options={MODE_CHOICES}
                value={MODE_LABEL[mode]}
                onChange={choose}
                label={`Who can use ${name}`}
              />
            </div>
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
        open={askEveryone}
        title={`Open ${name} to everyone?`}
        consequence={everyoneConsequence(
          product,
          countries.on,
          reach(),
          apiBrakeOn,
        )}
        confirmLabel="Open to everyone"
        busy={modeMutation.isPending}
        error={everyoneError}
        onConfirm={() => {
          if (canEdit) modeMutation.mutate("everyone");
        }}
        onCancel={() => {
          setAskEveryone(false);
          setEveryoneError(null);
        }}
      />
    </section>
  );
}
