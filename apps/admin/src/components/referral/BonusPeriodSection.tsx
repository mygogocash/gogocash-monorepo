"use client";

import React, { useEffect, useId, useMemo, useState } from "react";
import toast from "react-hot-toast";

import Badge from "@/components/ui/badge/Badge";
import Input from "@/components/form/input/InputField";
import SecondaryButton from "@/components/ui/button/SecondaryButton";
import apiClient from "@/lib/api";
import { devError } from "@/lib/devConsole";
import { getApiErrorMessage } from "@/lib/getApiErrorMessage";
import { usePermissions } from "@/hooks/usePermissions";
import {
  bangkokDayOf,
  describeBonusPeriod,
  formatDay,
  fromDateInput,
} from "./bonusPeriodStatus";
import { REFERRAL_SECTION_SCROLL_CLASS } from "@/components/referral/ReferralProgrammeGuide";

/**
 * A short window that temporarily overrides the inviter reward above.
 *
 * Built as the offer screen builds its Upsize event, because it is the same
 * thing one level up: a dashed, tinted panel means "temporary override of the
 * solid card above it", and an operator who has learned that on one screen
 * should not have to learn it again here. View mode is three plain lines, not
 * dashboard tiles — a setting is read, not measured.
 *
 * Who it applies to: a friend who CREATED THEIR ACCOUNT inside the window, on
 * a purchase APPROVED inside it. Both, or the ordinary rules stand.
 */

const READONLY_LINE =
  "text-head-sm flex min-h-11 items-center font-medium text-gray-900 dark:text-white";
const FIELD_LABEL = "text-head-sm-desc text-gray-600 dark:text-gray-400";

type LimitMode = "usual" | "unlimited" | "number";

interface PeriodDraft {
  starts: string;
  ends: string;
  conversionsMode: LimitMode;
  conversions: string;
  cap: string;
}

const EMPTY: PeriodDraft = {
  starts: "",
  ends: "",
  conversionsMode: "usual",
  conversions: "25",
  cap: "",
};

interface ProgrammeResponse {
  reward?: {
    bonus_period_starts_at?: string | null;
    bonus_period_ends_at?: string | null;
    bonus_period_max_conversions?: number | null;
    bonus_period_max_cap?: number | null;
  };
}

/**
 * The two stored boundaries as instants, as the API answered them (#5239, review
 * L2). The status pill reads these, not the days, so a boundary saved with its
 * own time shows the engine's real state.
 */
interface StoredInstants {
  startsAt: Date | null;
  endsAt: Date | null;
}

const NO_INSTANTS: StoredInstants = { startsAt: null, endsAt: null };

function instantOf(value: string | null | undefined): Date | null {
  if (typeof value !== "string") return null;
  const ms = Date.parse(value);
  return Number.isNaN(ms) ? null : new Date(ms);
}

function storedInstantsFrom(
  reward: ProgrammeResponse["reward"],
): StoredInstants {
  return {
    startsAt: instantOf(reward?.bonus_period_starts_at),
    endsAt: instantOf(reward?.bonus_period_ends_at),
  };
}

function draftFrom(reward: ProgrammeResponse["reward"]): PeriodDraft {
  const conversions = reward?.bonus_period_max_conversions;
  const cap = reward?.bonus_period_max_cap;
  return {
    // #5239: the Bangkok day of each stored boundary, the day the operator
    // typed, never the UTC day or the machine's own.
    starts: bangkokDayOf(reward?.bonus_period_starts_at),
    ends: bangkokDayOf(reward?.bonus_period_ends_at),
    // Zero is the campaign saying "no limit"; absent is it saying nothing at
    // all, which leaves the everyday number in force inside the window too.
    conversionsMode:
      typeof conversions !== "number"
        ? "usual"
        : conversions === 0
          ? "unlimited"
          : "number",
    conversions:
      typeof conversions === "number" && conversions > 0
        ? String(conversions)
        : EMPTY.conversions,
    cap: typeof cap === "number" ? String(cap) : "",
  };
}

/** In place of Edit, or beside the greyed Launch, for an admin who may manage fees but is not head office (#5367). */
const HEAD_OFFICE_NOTE =
  "The special bonus period is set by head office for every country, so it is read only here.";

export default function BonusPeriodSection() {
  const { can, canChangeGlobalSetting } = usePermissions();
  const roleCanManage = can("fee:manage");
  // #5326 and #5367: the programme is one offer for every country, so only
  // head office launches or changes a period, and the API refuses anyone
  // else (403 GLOBAL_SETTING_COUNTRY_SCOPED).
  const canManage = roleCanManage && canChangeGlobalSetting;
  const headOfficeOnly = roleCanManage && !canChangeGlobalSetting;
  const headOfficeNoteId = useId();

  const [saved, setSaved] = useState<PeriodDraft>(EMPTY);
  const [stored, setStored] = useState<StoredInstants>(NO_INSTANTS);
  const [draft, setDraft] = useState<PeriodDraft>(EMPTY);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [editing, setEditing] = useState(false);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const res = await apiClient.get<ProgrammeResponse>(
          "/point/admin-referral-programme",
        );
        if (cancelled) return;
        const next = draftFrom(res?.reward);
        setSaved(next);
        setDraft(next);
        setStored(storedInstantsFrom(res?.reward));
      } catch (error) {
        if (cancelled) return;
        devError("bonus period load failed", error);
        toast.error(getApiErrorMessage(error));
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const status = useMemo(
    () =>
      describeBonusPeriod({
        // #5239 (review L2): the stored instants, so a boundary saved with its
        // own time reads as the engine reads it, not as its whole day.
        startsAt: stored.startsAt,
        endsAt: stored.endsAt,
        now: new Date(),
      }),
    [stored.startsAt, stored.endsAt],
  );

  const dirty = useMemo(
    () =>
      draft.starts !== saved.starts ||
      draft.ends !== saved.ends ||
      draft.conversionsMode !== saved.conversionsMode ||
      draft.conversions !== saved.conversions ||
      draft.cap !== saved.cap,
    [draft, saved],
  );

  const cancel = () => {
    setDraft(saved);
    setEditing(false);
  };

  const save = async () => {
    if (!canManage || !dirty) {
      setEditing(false);
      return;
    }
    /*
     * #5239: "Number" with an empty, zero or fractional box. Number("") is 0,
     * and a period's 0 means no limit at all, so it would have been saved as
     * Unlimited. Stop before anything is sent.
     */
    const conversions = Number(draft.conversions);
    if (
      draft.conversionsMode === "number" &&
      !(Number.isInteger(conversions) && conversions >= 1)
    ) {
      toast.error(
        "Earned conversion(s) must be a whole number of 1 or more. To remove the limit, choose Unlimited.",
      );
      return;
    }
    setSaving(true);
    try {
      /*
       * NULL CLEARS. An operator switching a campaign off empties the boxes,
       * and the API removes the stored value rather than ignoring an empty
       * string — which would leave yesterday's campaign quietly running.
       */
      const payload: Record<string, unknown> = {
        bonus_period_max_conversions:
          draft.conversionsMode === "usual"
            ? null
            : draft.conversionsMode === "unlimited"
              ? 0
              : conversions,
        bonus_period_max_cap: draft.cap === "" ? null : Number(draft.cap),
      };
      /*
       * #5239: a day is sent only when the operator changed it. The API turns
       * a day into the whole Bangkok day, so sending back an unchanged day
       * would stretch a start or end that was saved with its own time.
       */
      if (draft.starts !== saved.starts) {
        payload.bonus_period_starts_at = draft.starts || null;
      }
      if (draft.ends !== saved.ends) {
        payload.bonus_period_ends_at = draft.ends || null;
      }
      const res = await apiClient.saveReferralProgramme<ProgrammeResponse>(
        payload as unknown as Record<string, string>,
      );
      const next = draftFrom(res?.reward);
      setSaved(next);
      setDraft(next);
      setStored(storedInstantsFrom(res?.reward));
      setEditing(false);
      toast.success("Special bonus period saved");
    } catch (error) {
      devError("bonus period save failed", error);
      toast.error(getApiErrorMessage(error));
    } finally {
      setSaving(false);
    }
  };

  const conversionsValue =
    saved.conversionsMode === "usual"
      ? "Use the usual"
      : saved.conversionsMode === "unlimited"
        ? "Unlimited"
        : saved.conversions;

  const launched = Boolean(saved.starts && saved.ends);

  const periodValue = (() => {
    const from = fromDateInput(saved.starts);
    const to = fromDateInput(saved.ends);
    return from && to ? `${formatDay(from)} to ${formatDay(to)}` : "—";
  })();

  return (
    <section
      id="referral-section-period"
      className={`border-brand-200/80 bg-brand-50/50 dark:border-brand-800/60 dark:bg-brand-950/25 relative rounded-2xl border border-dashed p-4 sm:p-6 ${REFERRAL_SECTION_SCROLL_CLASS}`}
    >
      <div className="absolute top-4 right-4 z-10">
        {!canManage || (!editing && !launched) ? null : !editing ? (
          <SecondaryButton onClick={() => setEditing(true)} disabled={loading}>
            Edit
          </SecondaryButton>
        ) : (
          <div className="flex flex-wrap items-center gap-2">
            <SecondaryButton onClick={cancel} disabled={saving}>
              Cancel
            </SecondaryButton>
            <SecondaryButton
              variant="blue"
              onClick={() => void save()}
              disabled={saving || !dirty}
            >
              {saving ? "Saving…" : dirty ? "Save changes" : "No changes"}
            </SecondaryButton>
          </div>
        )}
      </div>

      <fieldset
        disabled={(!editing && launched) || loading || saving}
        className="min-w-0"
      >
        <div className="space-y-2">
          <div className="flex flex-wrap items-center gap-2 pr-24">
            <h2 className="text-head-md font-semibold text-gray-900 dark:text-white">
              Special bonus period
            </h2>
            <Badge size="sm" color={status.tone}>
              {status.label}
            </Badge>
          </div>
          <p className="text-head-md-desc max-w-2xl text-gray-600 dark:text-gray-400">
            Special-period promotion — temporarily overrides the inviter reward
            above with its own conversion limit and max cap for a set window.
          </p>
          {headOfficeOnly ? (
            <p
              id={headOfficeNoteId}
              className="text-head-sm max-w-2xl text-gray-600 dark:text-gray-400"
            >
              {HEAD_OFFICE_NOTE}
            </p>
          ) : null}

          {!editing && !launched ? (
            /*
             * Nothing set yet. One button rather than three dashes, the way
             * the offer screen opens its upsize event: an empty override is a
             * thing to start, not a thing to read.
             */
            <div className="mt-3 flex flex-wrap items-center gap-4 rounded-xl border border-gray-300 bg-white/70 p-4 dark:border-gray-600 dark:bg-white/[0.03]">
              <SecondaryButton
                variant="blue"
                onClick={() => setEditing(true)}
                disabled={loading || !canManage}
                aria-describedby={headOfficeOnly ? headOfficeNoteId : undefined}
              >
                Launch special bonus period
              </SecondaryButton>
              <span className="text-head-sm text-gray-600 dark:text-gray-400">
                Nothing is overridden until a period is launched and saved.
              </span>
            </div>
          ) : !editing ? (
            <div className="mt-3 space-y-2 rounded-xl border border-gray-300 bg-white/70 p-4 dark:border-gray-600 dark:bg-white/[0.03]">
              <p className={READONLY_LINE}>
                Earned conversion(s): {conversionsValue}
              </p>
              <p className={READONLY_LINE}>
                Max cap: {saved.cap || "Use the usual"}
              </p>
              <p className={READONLY_LINE}>Period: {periodValue}</p>
            </div>
          ) : (
            <div className="mt-3 grid gap-4 rounded-xl border border-gray-300 bg-white/70 p-4 sm:grid-cols-2 dark:border-gray-600 dark:bg-white/[0.03]">
              <div className="min-w-0">
                <label htmlFor="bonus-period-starts" className={FIELD_LABEL}>
                  Starts — friends must create their account on or after this
                  day
                </label>
                <Input
                  id="bonus-period-starts"
                  type="date"
                  value={draft.starts}
                  onChange={(e) =>
                    setDraft((c) => ({ ...c, starts: e.target.value }))
                  }
                />
              </div>

              <div className="min-w-0">
                <label htmlFor="bonus-period-ends" className={FIELD_LABEL}>
                  Ends — purchases must be approved on or before this day
                </label>
                <Input
                  id="bonus-period-ends"
                  type="date"
                  value={draft.ends}
                  onChange={(e) =>
                    setDraft((c) => ({ ...c, ends: e.target.value }))
                  }
                />
              </div>

              <div className="min-w-0">
                <p className={FIELD_LABEL}>
                  Earned conversion(s) — during the period, instead of the usual
                  per friend
                </p>
                <div className="mt-1 flex flex-col gap-2">
                  <div className="flex flex-wrap gap-2">
                    {(
                      [
                        ["usual", "Use the usual"],
                        ["unlimited", "Unlimited"],
                        ["number", "Number"],
                      ] as const
                    ).map(([mode, label]) => (
                      <SecondaryButton
                        key={mode}
                        variant={
                          draft.conversionsMode === mode ? "blue" : "default"
                        }
                        onClick={() =>
                          setDraft((c) => ({ ...c, conversionsMode: mode }))
                        }
                      >
                        {label}
                      </SecondaryButton>
                    ))}
                  </div>
                  {draft.conversionsMode !== "number" ? null : (
                    <Input
                      type="number"
                      min="1"
                      value={draft.conversions}
                      onChange={(e) =>
                        setDraft((c) => ({ ...c, conversions: e.target.value }))
                      }
                    />
                  )}
                </div>
              </div>

              <div className="min-w-0">
                <label htmlFor="bonus-period-cap" className={FIELD_LABEL}>
                  Max cap — leave empty to keep the everyday ceiling
                </label>
                <div className="mt-1 flex items-center gap-2">
                  <Input
                    id="bonus-period-cap"
                    type="number"
                    min="0"
                    value={draft.cap}
                    onChange={(e) =>
                      setDraft((c) => ({ ...c, cap: e.target.value }))
                    }
                  />
                  <span className="text-head-md-desc shrink-0 text-gray-600 dark:text-gray-400">
                    THB
                  </span>
                </div>
              </div>
            </div>
          )}

          {/* The owner's two cases, on screen: a friend who used the window up
              never earns again, one who did not keeps the remainder. */}
          <p className="text-head-sm-desc pt-1 text-gray-600 dark:text-gray-400">
            When it ends, purchases paid during the period still count toward
            that friend&apos;s usual allowance. A friend who earned 12 during
            the period never earns their inviter anything again. A friend who
            earned 8 has 2 left.
          </p>
        </div>
      </fieldset>
    </section>
  );
}
