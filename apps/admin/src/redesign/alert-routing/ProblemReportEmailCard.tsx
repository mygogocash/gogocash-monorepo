"use client";

import {
  useIsMutating,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { isProblemReportEmail } from "@gogocash/contracts";

import { usePermissions } from "@/hooks/usePermissions";
import {
  fetchProblemReportAvailability,
  fetchProblemReportEmail,
  saveProblemReportEmail,
} from "@/lib/problemReportsApi";
import { isSuperadminApiRole } from "@/lib/rbac/roles";

import Button from "../ui/Button";
import ErrorLine from "../ui/ErrorLine";
import FormField from "../ui/FormField";
import Notice from "../ui/Notice";
import { forgetProblemReportAvailability } from "../ui/problemReportSend";
import StateBlock from "../ui/StateBlock";

const QUERY_ROOT = ["admin", "problem-reports"] as const;
const EMAIL_KEY = [...QUERY_ROOT, "email"] as const;
const AVAILABILITY_KEY = [...QUERY_ROOT, "availability"] as const;
const SAVE_KEY = [...QUERY_ROOT, "save"] as const;

const INPUT_ID = "problem-report-email";
const NOT_AN_ADDRESS =
  "Enter one email address, for example reports@example.com.";
const NO_CHANGES_YET = "No changes yet";
const NO_CHANGES_ID = "problem-report-email-no-changes";
const HEAD_OFFICE_NOTE_ID = "problem-report-email-head-office";

/**
 * The "Problem report email" setting (#5710 E7), on Alert routing: the address
 * "Send to Super Admin" in Report this problem sends to. One global setting,
 * the rule of the other global settings (#5326):
 *
 * - A head-office Super Admin reads, saves and removes it.
 * - A Super Admin who is a region lead or a country team reads it, with a
 *   sentence that head office sets it for every country; the API refuses their
 *   write (403 `GLOBAL_SETTING_COUNTRY_SCOPED`), so no control is drawn.
 * - Every other role learns only whether an address is set (the API's
 *   availability read never returns the address) and who changes it.
 *
 * A save re-reads before it says it worked, forgets what the panel knew about
 * Send being offered, and says so in a status. A failed re-read does not say
 * it saved, and a second save stays off until a read succeeds. A refusal is
 * drawn by the kit's error line in the server's own words.
 */
export default function ProblemReportEmailCard() {
  const { apiRole, canChangeGlobalSetting, ready } = usePermissions();
  const queryClient = useQueryClient();
  const headingId = useId();
  const sectionRef = useRef<HTMLElement>(null);
  const [draft, setDraft] = useState<string | null>(null);
  const [invalid, setInvalid] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  // Counts the saves that went through, so focus can follow each one.
  const [savedTick, setSavedTick] = useState(0);
  const lastSaved = useRef<string | null>(null);

  const superAdmin = isSuperadminApiRole(apiRole);
  const canEdit = superAdmin && canChangeGlobalSetting;

  const emailQuery = useQuery({
    queryKey: EMAIL_KEY,
    queryFn: fetchProblemReportEmail,
    enabled: ready && superAdmin,
    refetchOnMount: "always",
  });
  const availabilityQuery = useQuery({
    queryKey: AVAILABILITY_KEY,
    queryFn: fetchProblemReportAvailability,
    enabled: ready && !superAdmin,
    refetchOnMount: "always",
  });
  const readKey = superAdmin ? EMAIL_KEY : AVAILABILITY_KEY;

  const save = useMutation({
    mutationKey: SAVE_KEY,
    mutationFn: async (email: string | null) => {
      if (queryClient.getQueryState(readKey)?.status === "error") {
        throw new Error("Reload the problem report email before saving.");
      }
      const saved = await saveProblemReportEmail(email);
      // Re-read before saying it worked, and let the next "Report this
      // problem" ask again whether Send is offered. A failed refetch must
      // not be announced as saved.
      try {
        await queryClient.invalidateQueries({ queryKey: QUERY_ROOT });
      } catch {
        // The read line shows the failed refetch.
      }
      return saved;
    },
    onSuccess: (saved) => {
      if (queryClient.getQueryState(readKey)?.status === "error") return;
      forgetProblemReportAvailability();
      setDraft(null);
      setInvalid(false);
      setSavedTick((tick) => tick + 1);
      setNotice(
        saved.email
          ? "Problem report email saved."
          : "Address removed. Send to Super Admin is hidden until one is set.",
      );
    },
    onError: () => setNotice(null),
  });
  // One write at a time, across remounts.
  const saving = useIsMutating({ mutationKey: SAVE_KEY }) > 0;

  const stored = emailQuery.data?.email ?? "";
  const value = draft ?? stored;
  const trimmed = value.trim();
  const dirty = draft !== null && trimmed !== stored;
  const canSave = dirty && trimmed !== "";

  // A save went through, so the Save or Remove that was pressed is now off or
  // gone: focus lands on the field, never on the page (rule 8 of the redesign
  // checklist). Only when focus was lost or is still on one of the card's own
  // buttons: an admin who moved on elsewhere keeps their place.
  useEffect(() => {
    if (savedTick === 0) return;
    const field = document.getElementById(INPUT_ID);
    const active = document.activeElement;
    const lost =
      !active ||
      active === document.body ||
      (active !== field && sectionRef.current?.contains(active) === true);
    if (field && lost) field.focus();
  }, [savedTick]);

  const readBlocked = emailQuery.isError;

  const submit = (event: FormEvent) => {
    event.preventDefault();
    // One write at a time: a press or an Enter while a save runs is ignored.
    // A failed re-read blocks another write until a read succeeds.
    if (!canSave || saving || readBlocked) return;
    if (!isProblemReportEmail(trimmed)) {
      setInvalid(true);
      // The field and how to fix it: focus goes to the field.
      document.getElementById(INPUT_ID)?.focus();
      return;
    }
    setNotice(null);
    lastSaved.current = trimmed;
    save.mutate(trimmed);
  };

  const remove = () => {
    if (saving || readBlocked) return;
    setNotice(null);
    lastSaved.current = null;
    save.mutate(null);
  };

  const emailHasData = emailQuery.data != null;
  const availabilityHasData = availabilityQuery.data != null;
  const emailWaiting =
    !emailHasData && (emailQuery.isPending || emailQuery.isLoading);
  const availabilityWaiting =
    !availabilityHasData &&
    (availabilityQuery.isPending || availabilityQuery.isLoading);

  let body = null;
  if (!ready) {
    body = (
      <StateBlock
        variant="loading"
        shape="rows"
        count={1}
        label="Loading the problem report email"
      />
    );
  } else if (superAdmin) {
    if (emailWaiting) {
      body = (
        <StateBlock
          variant="loading"
          shape="rows"
          count={1}
          label="Loading the problem report email"
        />
      );
    } else if (!canEdit && emailHasData) {
      body = (
        <>
          <p className="text-ggc-body text-ggc-ink m-0">
            {stored ? (
              <>
                Address: <span className="font-medium">{stored}</span>
              </>
            ) : (
              "No address is set. Send to Super Admin is hidden."
            )}
          </p>
          <p
            id={HEAD_OFFICE_NOTE_ID}
            className="text-ggc-caption text-ggc-ink-muted m-0"
          >
            Head office sets this for every country, so it is read only here.
          </p>
        </>
      );
    } else if (emailHasData) {
      body = (
        <form
          method="post"
          noValidate
          onSubmit={submit}
          className="flex max-w-md flex-col gap-4"
        >
          <FormField
            id={INPUT_ID}
            label="Problem report email"
            name="problem-report-email"
            value={value}
            maxLength={254}
            inputMode="email"
            autoComplete="off"
            spellCheck={false}
            // Read only, not disabled, while a save runs: a disabled field
            // would drop focus to the page.
            readOnly={saving}
            onChange={(event) => {
              setDraft(event.target.value);
              setInvalid(false);
              setNotice(null);
            }}
            state={invalid ? "invalid" : "default"}
            help={
              invalid
                ? NOT_AN_ADDRESS
                : "One address. Leave it unset to hide Send to Super Admin."
            }
          />
          <div className="flex flex-wrap items-center gap-3">
            <Button
              type="submit"
              disabled={!canSave}
              // `aria-disabled`, not `disabled`, while a save runs or the
              // re-read failed: the pressed button keeps focus and the press
              // is ignored in `submit`.
              aria-disabled={saving || readBlocked || undefined}
              aria-describedby={dirty ? undefined : NO_CHANGES_ID}
              className="aria-disabled:cursor-not-allowed aria-disabled:opacity-60"
            >
              {saving ? "Saving…" : "Save"}
            </Button>
            {stored && !dirty ? (
              <Button
                variant="textDanger"
                aria-disabled={saving || readBlocked || undefined}
                className="aria-disabled:cursor-not-allowed aria-disabled:opacity-60"
                onClick={remove}
                aria-label="Remove the problem report email"
              >
                Remove address
              </Button>
            ) : null}
            {dirty ? null : (
              <span
                id={NO_CHANGES_ID}
                className="text-ggc-caption text-ggc-ink-muted"
              >
                {NO_CHANGES_YET}
              </span>
            )}
          </div>
        </form>
      );
    }
  } else if (availabilityWaiting) {
    body = (
      <StateBlock
        variant="loading"
        shape="rows"
        count={1}
        label="Loading the problem report email"
      />
    );
  } else if (availabilityHasData) {
    body = (
      <>
        <p className="text-ggc-body text-ggc-ink m-0">
          {availabilityQuery.data?.available
            ? "An address is set."
            : "No address is set. Send to Super Admin is hidden."}
        </p>
        <p className="text-ggc-caption text-ggc-ink-muted m-0">
          Only a Super Admin can see the address, and head office sets it for
          every country.
        </p>
      </>
    );
  }

  return (
    <section
      ref={sectionRef}
      aria-labelledby={headingId}
      className="rounded-ggc-xl border-ggc-line bg-ggc-surface flex flex-col gap-4 border px-5 py-5"
    >
      <div className="flex flex-col gap-0.5">
        <h2
          id={headingId}
          className="text-ggc-section-title text-ggc-ink m-0 font-bold"
        >
          Problem report email
        </h2>
        <p className="text-ggc-body text-ggc-ink-muted m-0">
          Where Send to Super Admin in Report this problem goes. It sends only
          when an admin presses it, and Copy for AI always stays.
        </p>
      </div>
      {notice ? <Notice tone="confirmation">{notice}</Notice> : null}
      <ErrorLine
        error={save.error}
        op="write"
        about="Could not save the problem report email."
        onRetry={() => save.mutate(lastSaved.current)}
      />
      <ErrorLine
        error={
          ready && superAdmin && emailQuery.isError ? emailQuery.error : null
        }
        op="read"
        about="Could not load the problem report email."
        onRetry={() => void emailQuery.refetch()}
        onReload={() => void emailQuery.refetch()}
      />
      <ErrorLine
        error={
          ready && !superAdmin && availabilityQuery.isError
            ? availabilityQuery.error
            : null
        }
        op="read"
        about="Could not load the problem report email."
        onRetry={() => void availabilityQuery.refetch()}
        onReload={() => void availabilityQuery.refetch()}
      />
      {body}
    </section>
  );
}
