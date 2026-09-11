"use client";

import React, { useEffect, useMemo, useState } from "react";
import toast from "react-hot-toast";

import Input from "@/components/form/input/InputField";
import SecondaryButton from "@/components/ui/button/SecondaryButton";
import apiClient from "@/lib/api";
import { devError } from "@/lib/devConsole";
import { getApiErrorMessage } from "@/lib/getApiErrorMessage";
import { usePermissions } from "@/hooks/usePermissions";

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
}

interface ProgrammeResponse {
  reward?: Partial<RewardSettings>;
  referral_bonus_percent?: number;
}

const FALLBACK: RewardSettings = {
  inviter_reward_percent: 15,
  inviter_max_cap: 0,
  inviter_max_conversions: 10,
};

function num(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

export default function InviterRewardSection() {
  const { can } = usePermissions();
  const canManage = can("fee:manage");

  const [saved, setSaved] = useState<RewardSettings>(FALLBACK);
  const [draft, setDraft] = useState<RewardSettings>(FALLBACK);
  const [loading, setLoading] = useState(true);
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
        };
        setSaved(next);
        setDraft(next);
      } catch (error) {
        if (cancelled) return;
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
      draft.inviter_max_conversions !== saved.inviter_max_conversions,
    [draft, saved],
  );

  const set = (field: keyof RewardSettings, raw: string) => {
    const parsed = Number(raw);
    setDraft((current) => ({
      ...current,
      [field]: Number.isFinite(parsed) ? parsed : 0,
    }));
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
      // All three, every time. The API judges the record the save would leave
      // behind, so sending only what changed is what lets a partial write land
      // a combination nobody chose.
      const res = await apiClient.saveReferralProgramme<ProgrammeResponse>(
        draft as unknown as Record<string, string>,
      );
      const next: RewardSettings = {
        inviter_reward_percent: num(
          res?.reward?.inviter_reward_percent,
          draft.inviter_reward_percent,
        ),
        inviter_max_cap: num(
          res?.reward?.inviter_max_cap,
          draft.inviter_max_cap,
        ),
        inviter_max_conversions: num(
          res?.reward?.inviter_max_conversions,
          draft.inviter_max_conversions,
        ),
      };
      setSaved(next);
      setDraft(next);
      setEditing(false);
      toast.success("Inviter reward saved");
    } catch (error) {
      devError("inviter reward save failed", error);
      toast.error(getApiErrorMessage(error));
    } finally {
      setSaving(false);
    }
  };

  const tileClass =
    "flex flex-col rounded-2xl border border-gray-200 bg-white p-4 dark:border-gray-800 dark:bg-white/[0.03]";
  // Design-set roles, not raw sizes: the label is a medium description, the
  // figure is the block heading, the note under it a hint.
  const labelClass = "text-head-md-desc text-gray-600 dark:text-gray-400";
  const valueClass =
    "text-head-lg mt-1 font-semibold tabular-nums text-gray-900 dark:text-white";
  const footClass =
    "text-head-sm-desc mt-auto pt-2 text-gray-600 dark:text-gray-400";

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
        </div>
        {!canManage ? null : !editing ? (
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
              disabled={saving}
            >
              {saving ? "Saving…" : "Save"}
            </SecondaryButton>
          </div>
        )}
      </div>

      <div className="mt-4 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        <div className={tileClass}>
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

        <div className={tileClass}>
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

        <div className={tileClass}>
          <p className={labelClass}>Earn from friend conversion(s)</p>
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
          <p className={footClass}>
            Friend first set of approved conversion(s)
          </p>
        </div>
      </div>
    </section>
  );
}
