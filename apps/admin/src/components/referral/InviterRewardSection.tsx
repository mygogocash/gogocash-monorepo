"use client";

import React, { useEffect, useMemo, useState } from "react";
import toast from "react-hot-toast";

import Input from "@/components/form/input/InputField";
import Switch from "@/components/form/switch/Switch";
import SecondaryButton from "@/components/ui/button/SecondaryButton";
import apiClient from "@/lib/api";
import { devError } from "@/lib/devConsole";
import { getApiErrorMessage } from "@/lib/getApiErrorMessage";
import { usePermissions } from "@/hooks/usePermissions";
import {
  REFERRAL_TILE,
  REFERRAL_TILE_FOOT,
  REFERRAL_TILE_LABEL,
  REFERRAL_TILE_VALUE,
} from "@/components/referral/referralTableStyle";

/**
 * The inviter's reward: the rate, the ceiling on one payout, and how many of a
 * friend's conversions pay.
 *
 * Replaces the "Referral program" box that stood here, which wrote to a
 * collection nothing read — a fixed baht reward, a bonus for the friend and a
 * referral cap, none of which the payout engine has ever looked at (#2604).
 * Every field below reaches the engine.
 *
 * The three tiles read as the current offer at rest and become their controls
 * on Edit, which is the shape the owner picked from four on 2026-09-11.
 *
 * THE ZERO. A max cap of 0 prints as a plain `0`, by the owner's call. It means
 * NO CEILING — settled and pinned in the API's `referral-reward-settings.ts`,
 * because read the other way the shipped default would cap every payout at
 * nothing and inviters would earn zero from the day this was switched on.
 */

interface RewardSettings {
  inviter_reward_percent: number;
  inviter_max_cap: number;
  inviter_max_conversions: number;
  /**
   * Days a NEWLY referred friend gets to make a purchase that counts (#2598).
   *
   * Changing this never moves a window a friend already has: the value is
   * stamped on them at signup. The number is on screen to customers, so
   * shortening it under an existing friend would retract a stated promise.
   */
  friend_purchase_window_days: number;
  /**
   * The Referral bonus switch (#3101): whether a friend who signs up NOW earns
   * their inviter a bonus. Saved on each new account at sign-up, so changing
   * it never moves a friend who already signed up. Default off.
   */
  referral_bonus_enabled: boolean;
  /**
   * The emergency hold, the "pay later" button (#2598, kept by #3101). Holds
   * every referral bonus payment without settling it; held bonuses are paid
   * once it is released. Never changes who qualifies.
   */
  referral_bonus_paused: boolean;
}

/** The numeric fields, which share one parse-and-set path. */
type RewardNumberField = Exclude<
  keyof RewardSettings,
  "referral_bonus_enabled" | "referral_bonus_paused"
>;

interface ProgrammeResponse {
  reward?: Partial<RewardSettings>;
  referral_bonus_percent?: number;
}

const FALLBACK: RewardSettings = {
  inviter_reward_percent: 15,
  inviter_max_cap: 0,
  inviter_max_conversions: 10,
  friend_purchase_window_days: 90,
  referral_bonus_enabled: false,
  referral_bonus_paused: false,
};

function num(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function bool(value: unknown, fallback: boolean): boolean {
  return typeof value === "boolean" ? value : fallback;
}

/** The system-drawn start line from a programme response, or null. */
function startLineFrom(res: ProgrammeResponse | undefined): Date | null {
  const started = (res?.reward as { inviter_bonus_started_at?: unknown })
    ?.inviter_bonus_started_at;
  const parsed =
    typeof started === "string" || started instanceof Date
      ? new Date(started as string)
      : null;
  return parsed && !Number.isNaN(parsed.getTime()) ? parsed : null;
}

/** In place of Edit, for an admin who may manage fees but is not head office (#5367). */
const HEAD_OFFICE_NOTE =
  "The inviter reward is set by head office for every country, so it is read only here.";

export default function InviterRewardSection() {
  const { can, canChangeGlobalSetting } = usePermissions();
  const roleCanManage = can("fee:manage");
  // #5326 and #5367: the programme is one offer for every country, so only
  // head office changes it, and the API refuses anyone else (403
  // GLOBAL_SETTING_COUNTRY_SCOPED).
  const canManage = roleCanManage && canChangeGlobalSetting;

  /*
   * When the programme first paid anybody, or null before it ever has.
   *
   * Read-only and kept apart from the editable draft on purpose: the system
   * writes it the moment the bonus is switched on, and moving it would change
   * which purchases were ever eligible. There is no box for it.
   */
  const [startedAt, setStartedAt] = useState<Date | null>(null);
  const [saved, setSaved] = useState<RewardSettings>(FALLBACK);
  const [draft, setDraft] = useState<RewardSettings>(FALLBACK);
  const [loading, setLoading] = useState(true);
  /*
   * A failed load leaves the fallback values in the form. Saving from there
   * would send them as the operator's choice — the Referral bonus switch off
   * and the emergency hold released — so Edit stays shut until a load works.
   */
  const [loadFailed, setLoadFailed] = useState(false);
  const [saving, setSaving] = useState(false);
  const [editing, setEditing] = useState(false);

  // Same shape as FeeForm's load: the work happens inside the effect and a
  // cancelled flag stops a late response writing into an unmounted page.
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const res = await apiClient.get<ProgrammeResponse>(
          "/point/admin-referral-programme",
        );
        if (cancelled) return;
        const next: RewardSettings = {
          inviter_reward_percent: num(
            res?.reward?.inviter_reward_percent,
            num(res?.referral_bonus_percent, FALLBACK.inviter_reward_percent),
          ),
          inviter_max_cap: num(
            res?.reward?.inviter_max_cap,
            FALLBACK.inviter_max_cap,
          ),
          inviter_max_conversions: num(
            res?.reward?.inviter_max_conversions,
            FALLBACK.inviter_max_conversions,
          ),
          friend_purchase_window_days: num(
            res?.reward?.friend_purchase_window_days,
            FALLBACK.friend_purchase_window_days,
          ),
          referral_bonus_enabled: res?.reward?.referral_bonus_enabled === true,
          referral_bonus_paused: res?.reward?.referral_bonus_paused === true,
        };
        setSaved(next);
        setDraft(next);
        setStartedAt(startLineFrom(res));
      } catch (error) {
        if (cancelled) return;
        setLoadFailed(true);
        devError("inviter reward load failed", error);
        toast.error(getApiErrorMessage(error));
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const dirty = useMemo(
    () =>
      draft.inviter_reward_percent !== saved.inviter_reward_percent ||
      draft.inviter_max_cap !== saved.inviter_max_cap ||
      draft.inviter_max_conversions !== saved.inviter_max_conversions ||
      draft.friend_purchase_window_days !== saved.friend_purchase_window_days ||
      draft.referral_bonus_enabled !== saved.referral_bonus_enabled ||
      draft.referral_bonus_paused !== saved.referral_bonus_paused,
    [draft, saved],
  );

  const set = (field: RewardNumberField, raw: string) => {
    const parsed = Number(raw);
    setDraft((current) => ({
      ...current,
      [field]: Number.isFinite(parsed) ? parsed : 0,
    }));
  };

  // The switches are booleans, so they cannot go through `set`, which parses a
  // number and would turn every toggle into 0.
  const setBonusEnabled = (enabled: boolean) => {
    setDraft((current) => ({ ...current, referral_bonus_enabled: enabled }));
  };
  const setPaused = (paused: boolean) => {
    setDraft((current) => ({ ...current, referral_bonus_paused: paused }));
  };

  const cancel = () => {
    setDraft(saved);
    setEditing(false);
  };

  const save = async () => {
    if (!canManage || !dirty) {
      setEditing(false);
      return;
    }
    setSaving(true);
    try {
      /*
       * #5239: THE HOLD IS SAVED ON ITS OWN. The API refuses a save that
       * carries `referral_bonus_paused` with any other setting, so a form
       * opened before somebody put payouts on hold can never release the hold
       * by saving the rules. The hold is sent only when it was changed here:
       * put on hold first and released last, so a failure in between leaves
       * payouts held, never running.
       *
       * The rules still go all five together whenever any of them changed.
       * The API judges the record the save would leave behind, so sending only
       * what changed is what lets a partial write land a combination nobody
       * chose.
       */
      const rules = {
        inviter_reward_percent: draft.inviter_reward_percent,
        inviter_max_cap: draft.inviter_max_cap,
        inviter_max_conversions: draft.inviter_max_conversions,
        friend_purchase_window_days: draft.friend_purchase_window_days,
        referral_bonus_enabled: draft.referral_bonus_enabled,
      };
      const rulesChanged = (Object.keys(rules) as (keyof typeof rules)[]).some(
        (field) => rules[field] !== saved[field],
      );
      const holdChanged =
        draft.referral_bonus_paused !== saved.referral_bonus_paused;
      const send = (body: Record<string, number | boolean>) =>
        apiClient.saveReferralProgramme<ProgrammeResponse>(
          body as unknown as Record<string, string>,
        );

      let res: ProgrammeResponse | undefined;
      if (holdChanged && draft.referral_bonus_paused) {
        res = await send({ referral_bonus_paused: true });
        setSaved((current) => ({ ...current, referral_bonus_paused: true }));
      }
      if (rulesChanged) {
        res = await send(rules);
        setSaved((current) => ({ ...current, ...rules }));
      }
      if (holdChanged && !draft.referral_bonus_paused) {
        res = await send({ referral_bonus_paused: false });
      }
      const next: RewardSettings = {
        inviter_reward_percent: num(
          res?.reward?.inviter_reward_percent,
          draft.inviter_reward_percent,
        ),
        inviter_max_cap: num(
          res?.reward?.inviter_max_cap,
          draft.inviter_max_cap,
        ),
        friend_purchase_window_days: num(
          res?.reward?.friend_purchase_window_days,
          draft.friend_purchase_window_days,
        ),
        referral_bonus_enabled: bool(
          res?.reward?.referral_bonus_enabled,
          draft.referral_bonus_enabled,
        ),
        referral_bonus_paused: bool(
          res?.reward?.referral_bonus_paused,
          draft.referral_bonus_paused,
        ),
        inviter_max_conversions: num(
          res?.reward?.inviter_max_conversions,
          draft.inviter_max_conversions,
        ),
      };
      setSaved(next);
      setDraft(next);
      // The first save that turns the bonus on draws the start line (#3101),
      // so the banner reads it back from the same response.
      setStartedAt((current) => startLineFrom(res) ?? current);
      setEditing(false);
      toast.success("Inviter reward saved");
    } catch (error) {
      devError("inviter reward save failed", error);
      toast.error(getApiErrorMessage(error));
    } finally {
      setSaving(false);
    }
  };

  // Shared with the Referrals tab on a member's page, so the programme's tiles
  // and one member's tiles are the same object on two screens.
  const tileClass = REFERRAL_TILE;
  const labelClass = REFERRAL_TILE_LABEL;
  const valueClass = REFERRAL_TILE_VALUE;
  const footClass = REFERRAL_TILE_FOOT;

  return (
    <section className="rounded-2xl border border-gray-200 bg-white p-4 sm:p-6 dark:border-gray-800 dark:bg-white/[0.03]">
      <div className="flex flex-wrap items-center justify-between gap-3">
        {/* Shrinks rather than wrapping: without it the description's own width
            pushes Cancel/Save onto a second line, and the button moves the
            moment an operator enters edit mode. */}
        <div className="min-w-0 flex-1">
          <h2 className="text-head-md font-semibold text-gray-900 dark:text-white">
            Inviter reward
          </h2>
          <p className="text-head-md-desc mt-1 max-w-xl text-gray-600 dark:text-gray-400">
            What a member earns when someone they invited shops. Paid out of
            GoGoCash&apos;s own fee, so the friend&apos;s cashback is untouched.
          </p>
          {roleCanManage && !canChangeGlobalSetting ? (
            <p className="text-head-sm mt-2 max-w-xl text-gray-600 dark:text-gray-400">
              {HEAD_OFFICE_NOTE}
            </p>
          ) : null}
        </div>
        {!canManage ? null : !editing ? (
          <SecondaryButton
            onClick={() => setEditing(true)}
            disabled={loading || loadFailed}
          >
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
              disabled={saving}
            >
              {saving ? "Saving…" : "Save"}
            </SecondaryButton>
          </div>
        )}
      </div>

      {/* Has the programme ever paid anybody? Nothing else on this page said
          so, and an operator could not tell a programme that was switched on
          from one that had never run. */}
      <div className="mt-4 rounded-xl border border-gray-200 bg-gray-50 p-4 dark:border-gray-800 dark:bg-white/[0.02]">
        <p className="text-head-md-desc font-semibold text-gray-900 dark:text-white">
          {startedAt
            ? `Paying since ${startedAt.toLocaleString("en-GB", {
                day: "numeric",
                month: "short",
                year: "numeric",
                hour: "2-digit",
                minute: "2-digit",
              })}`
            : "Not started — no inviter bonus has been paid yet"}
        </p>
        <p className="text-head-sm-desc mt-1 text-gray-600 dark:text-gray-400">
          {startedAt
            ? "Recorded by the system when the bonus was switched on. Purchases approved before that moment earn nobody anything, and this date cannot be changed."
            : "The start date is recorded automatically the first time the bonus is switched on. Purchases approved before that moment earn nobody anything, however old the invitation."}
        </p>
      </div>

      {/* Six columns: six tiles at two spans each fill two rows of three, so
          no row ends in a gap that reads as a tile that failed to load. */}
      <div className="mt-4 grid gap-4 sm:grid-cols-2 lg:grid-cols-6">
        <div className={`${tileClass} lg:col-span-2`}>
          <p className={labelClass}>Inviter Reward</p>
          {editing ? (
            <div className="mt-1 flex items-center gap-2">
              <Input
                type="number"
                min="0"
                max="100"
                value={String(draft.inviter_reward_percent)}
                onChange={(e) => set("inviter_reward_percent", e.target.value)}
              />
              <span className="text-head-md-desc shrink-0 text-gray-600 dark:text-gray-400">
                %
              </span>
            </div>
          ) : (
            <p className={valueClass}>{saved.inviter_reward_percent}%</p>
          )}
          <p className={footClass}>of friend earned cashback</p>
        </div>

        <div className={`${tileClass} lg:col-span-2`}>
          <p className={labelClass}>Max cap</p>
          {editing ? (
            <div className="mt-1 flex items-center gap-2">
              <Input
                type="number"
                min="0"
                value={String(draft.inviter_max_cap)}
                onChange={(e) => set("inviter_max_cap", e.target.value)}
              />
              <span className="text-head-md-desc shrink-0 text-gray-600 dark:text-gray-400">
                THB
              </span>
            </div>
          ) : (
            <p className={valueClass}>{saved.inviter_max_cap}</p>
          )}
          <p className={footClass}>Maximum earn reward</p>
        </div>

        <div className={`${tileClass} lg:col-span-2`}>
          <p className={labelClass}>Earned conversion(s)</p>
          {editing ? (
            <div className="mt-1 flex items-center gap-2">
              <Input
                type="number"
                min="1"
                value={String(draft.inviter_max_conversions)}
                onChange={(e) => set("inviter_max_conversions", e.target.value)}
              />
              <span className="text-head-md-desc shrink-0 text-gray-600 dark:text-gray-400">
                per friend
              </span>
            </div>
          ) : (
            <p className={valueClass}>{saved.inviter_max_conversions}</p>
          )}
          <p className={footClass}>First approved conversion(s)</p>
        </div>

        <div className={`${tileClass} lg:col-span-2`}>
          <p className={labelClass}>Friend purchase window</p>
          {editing ? (
            <div className="mt-1 flex items-center gap-2">
              <Input
                type="number"
                min="1"
                value={String(draft.friend_purchase_window_days)}
                onChange={(e) =>
                  set("friend_purchase_window_days", e.target.value)
                }
              />
              <span className="text-head-md-desc shrink-0 text-gray-600 dark:text-gray-400">
                days
              </span>
            </div>
          ) : (
            <p className={valueClass}>{saved.friend_purchase_window_days}</p>
          )}
          {/* Says plainly that this is forward-only, because the obvious reading
              of a settings field is that it applies to everyone. */}
          <p className={footClass}>
            From signing up. Applies to friends referred from now on; anyone
            already invited keeps the window they were given.
          </p>
        </div>

        <div className={`${tileClass} lg:col-span-2`}>
          <p className={labelClass}>Referral bonus</p>
          {editing ? (
            /*
             * #3101 — the one switch for who earns. It is saved on each new
             * account at sign-up, so it never reaches back to a friend who
             * already signed up, in either direction.
             */
            <div className="mt-1">
              <Switch
                label={draft.referral_bonus_enabled ? "On" : "Off"}
                ariaLabel="Referral bonus for new sign-ups"
                checked={draft.referral_bonus_enabled}
                onChange={setBonusEnabled}
              />
            </div>
          ) : (
            <p className={valueClass}>
              {saved.referral_bonus_enabled ? "On" : "Off"}
            </p>
          )}
          {/* Says plainly that this is forward-only, because the obvious
              reading of an on/off switch is that it applies to everyone. */}
          <p className={footClass}>
            For friends who sign up from now on. Friends who already signed up
            keep the setting they joined under, and invitations are tracked
            either way.
          </p>
        </div>

        <div className={`${tileClass} lg:col-span-2`}>
          <p className={labelClass}>Payouts</p>
          {editing ? (
            /*
             * A switch, reading the way the value beside it reads: ON is
             * Running. A tick box labelled "Pause payouts" asked the operator
             * to hold the opposite of the state the tile reports, which is one
             * inversion too many on a control that stops money.
             */
            <div className="mt-1">
              <Switch
                label={draft.referral_bonus_paused ? "On hold" : "Running"}
                ariaLabel="Referral payouts"
                checked={!draft.referral_bonus_paused}
                onChange={(on) => setPaused(!on)}
              />
            </div>
          ) : (
            <p className={valueClass}>
              {saved.referral_bonus_paused ? "On hold" : "Running"}
            </p>
          )}
          {/* The emergency hold, the owner's "pay later" button (#3101). The
              foot says what is held and what is not, because an operator
              reaching for this needs to know nothing owed is lost. */}
          <p className={footClass}>
            Emergency hold. Holds every referral bonus payment until switched
            back on; nothing owed is lost, and held bonuses are paid then. Does
            not change who qualifies.
          </p>
        </div>
      </div>
    </section>
  );
}
