"use client";

import React, { useCallback, useEffect, useState } from "react";
import toast from "react-hot-toast";

import {
  COMPILED_DEFAULT_HOME_LAYOUT,
  HOME_LAYOUT_MODULE_LABELS,
  type HomeLayoutModule,
  type HomeLayoutModuleState,
  type WithdrawMarket,
} from "@gogocash/contracts";

import NoData from "@/components/common/NoData";
import apiClient, { type HomeLayoutView } from "@/lib/api";
import { formatDateTime } from "@/lib/dateFormat";
import { devError } from "@/lib/devConsole";
import { getApiErrorMessage } from "@/lib/getApiErrorMessage";

function copyModules(modules: readonly HomeLayoutModule[]): HomeLayoutModule[] {
  return modules.map((row) => ({ ...row }));
}

function sameLayout(
  left: readonly HomeLayoutModule[],
  right: readonly HomeLayoutModule[],
): boolean {
  if (left.length !== right.length) return false;
  return left.every(
    (row, index) =>
      row.id === right[index]?.id && row.state === right[index]?.state,
  );
}

function provenance(view: HomeLayoutView): string {
  if (view.source === "recorded") {
    return `last set by ${view.updated_by ?? "unknown"} · ${formatDateTime(
      view.updated_at,
    )}`;
  }
  return "default — compiled Thailand home order";
}

export default function HomeLayoutPanel({
  market,
}: {
  market: WithdrawMarket;
}) {
  const [view, setView] = useState<HomeLayoutView | null>(null);
  const [draft, setDraft] = useState<HomeLayoutModule[]>(() =>
    copyModules(COMPILED_DEFAULT_HOME_LAYOUT),
  );
  const [loadedFor, setLoadedFor] = useState<WithdrawMarket | null>(null);
  const [saving, setSaving] = useState(false);
  const loading = loadedFor !== market;

  const applyFailure = useCallback((error: unknown) => {
    devError("home layout load failed", error);
    setView(null);
    toast.error(getApiErrorMessage(error));
  }, []);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const next = await apiClient.getHomeLayout(market);
        if (cancelled) return;
        setView(next);
        setDraft(copyModules(next.modules));
      } catch (error) {
        if (!cancelled) applyFailure(error);
      } finally {
        if (!cancelled) setLoadedFor(market);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [applyFailure, market]);

  const dirty = view !== null && !sameLayout(draft, view.modules);

  const move = useCallback((index: number, direction: -1 | 1) => {
    setDraft((current) => {
      const next = copyModules(current);
      const swapWith = index + direction;
      if (swapWith < 0 || swapWith >= next.length) return current;
      const held = next[index];
      const other = next[swapWith];
      if (!held || !other) return current;
      next[index] = other;
      next[swapWith] = held;
      return next;
    });
  }, []);

  const setState = useCallback(
    (index: number, state: HomeLayoutModuleState) => {
      setDraft((current) =>
        current.map((row, rowIndex) =>
          rowIndex === index ? { ...row, state } : row,
        ),
      );
    },
    [],
  );

  const save = useCallback(async () => {
    if (!dirty) return;
    setSaving(true);
    try {
      const next = await apiClient.saveHomeLayout({ market, modules: draft });
      setView(next);
      setDraft(copyModules(next.modules));
      toast.success("Home layout saved");
    } catch (error) {
      toast.error(getApiErrorMessage(error));
    } finally {
      setSaving(false);
    }
  }, [dirty, draft, market]);

  const resetDraft = useCallback(() => {
    setDraft(copyModules(COMPILED_DEFAULT_HOME_LAYOUT));
  }, []);

  if (loading) {
    return (
      <p className="text-sm text-gray-500 dark:text-gray-400">
        Loading home layout…
      </p>
    );
  }

  if (!view) {
    return <NoData title="Home layout" />;
  }

  return (
    <div className="space-y-4">
      <p className="text-sm text-gray-500 dark:text-gray-400">
        Closed catalog. Reorder, show, or hide. Desktop GoLink and mobile
        shortcuts stay outside this list. Quest promo is the Daily Bonus card
        (Android, behind the rewarded-ads flag). Hide the slot to keep home
        unchanged. {provenance(view)}.
      </p>

      <ol className="space-y-3">
        {draft.map((row, index) => (
          <li
            key={row.id}
            className="rounded-2xl border border-gray-200 bg-white p-4 dark:border-gray-800 dark:bg-white/[0.03]"
          >
            <div className="flex flex-wrap items-center justify-between gap-3">
              <p className="text-sm font-medium text-gray-900 dark:text-white">
                {index + 1}. {HOME_LAYOUT_MODULE_LABELS[row.id]}
              </p>
              <div className="flex gap-2">
                <button
                  type="button"
                  className="rounded-lg border border-gray-200 px-3 py-1 text-sm disabled:opacity-40 dark:border-gray-800"
                  disabled={index === 0}
                  onClick={() => move(index, -1)}
                >
                  Up
                </button>
                <button
                  type="button"
                  className="rounded-lg border border-gray-200 px-3 py-1 text-sm disabled:opacity-40 dark:border-gray-800"
                  disabled={index === draft.length - 1}
                  onClick={() => move(index, 1)}
                >
                  Down
                </button>
              </div>
            </div>
            <div
              role="radiogroup"
              aria-label={HOME_LAYOUT_MODULE_LABELS[row.id]}
              className="mt-3 flex flex-wrap gap-2"
            >
              {(
                [
                  ["hidden", "Off"],
                  ["live", "On"],
                ] as const
              ).map(([state, label]) => (
                <label
                  key={state}
                  className={`cursor-pointer rounded-lg border px-3 py-2 text-sm ${
                    row.state === state
                      ? "border-brand-400 bg-brand-50/60 dark:border-brand-500/40 dark:bg-brand-500/10"
                      : "border-gray-200 dark:border-gray-800"
                  }`}
                >
                  <input
                    type="radio"
                    name={`home-layout-${market}-${row.id}`}
                    value={state}
                    checked={row.state === state}
                    className="mr-2"
                    onChange={() => setState(index, state)}
                  />
                  {label}
                </label>
              ))}
            </div>
          </li>
        ))}
      </ol>

      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          className="bg-brand-500 rounded-lg px-4 py-2 text-sm font-medium text-white disabled:opacity-40"
          disabled={!dirty || saving}
          onClick={() => void save()}
        >
          {saving ? "Saving…" : "Save home layout"}
        </button>
        <button
          type="button"
          className="rounded-lg border border-gray-200 px-4 py-2 text-sm dark:border-gray-800"
          onClick={resetDraft}
        >
          Reset to Thailand order
        </button>
      </div>
    </div>
  );
}
