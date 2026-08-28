"use client";

import Link from "next/link";
import { startTransition, useCallback, useEffect, useState } from "react";
import toast from "react-hot-toast";

import { WITHDRAW_MARKETS } from "@gogocash/contracts";

import ConfirmDialog from "@/components/common/ConfirmDialog";
import NoData from "@/components/common/NoData";
import apiClient, {
  type AppChromeView,
  type ProductAccessGrantRow,
  type ProductAccessMode,
  type ProductAccessProduct,
  type ProductAccessView,
} from "@/lib/api";
import { devError } from "@/lib/devConsole";
import { getApiErrorMessage } from "@/lib/getApiErrorMessage";

const MODES: ReadonlyArray<{ value: ProductAccessMode; label: string }> = [
  { value: "off", label: "Off" },
  { value: "allowlist", label: "Allowlist" },
  { value: "everyone", label: "Everyone" },
];

export default function ProductAccessPanel() {
  const [view, setView] = useState<ProductAccessView | null>(null);
  const [chrome, setChrome] = useState<AppChromeView | null>(null);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [nextView, nextChrome] = await Promise.all([
        apiClient.getProductAccess(),
        apiClient.getAppChrome(),
      ]);
      setView(nextView);
      setChrome(nextChrome);
    } catch (error) {
      devError("product access load failed", error);
      setView(null);
      toast.error(getApiErrorMessage(error));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    startTransition(() => {
      void load();
    });
  }, [load]);

  if (loading && !view) {
    return <p className="text-sm text-gray-500">Loading product access…</p>;
  }
  if (!view) {
    return <NoData />;
  }

  return (
    <div className="space-y-6">
      <p className="text-sm text-gray-500 dark:text-gray-400">
        Country On is Markets. This page is who can use it. Empty allowlist
        means nobody.
      </p>
      <ProductCard
        title="GoGoSpend"
        product="spend"
        mode={view.spend.mode}
        grantCount={view.spend.grant_count}
        chrome={chrome}
        onChanged={load}
      />
      <ProductCard
        title="GoGoCompare"
        product="compare"
        mode={view.compare.mode}
        grantCount={view.compare.grant_count}
        chrome={chrome}
        apiBrakeOn={view.compare.api_brake_on}
        onChanged={load}
      />
    </div>
  );
}

function ProductCard({
  title,
  product,
  mode,
  grantCount,
  chrome,
  apiBrakeOn,
  onChanged,
}: {
  title: string;
  product: ProductAccessProduct;
  mode: ProductAccessMode;
  grantCount: number;
  chrome: AppChromeView | null;
  apiBrakeOn?: boolean;
  onChanged: () => Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  const [grants, setGrants] = useState<ProductAccessGrantRow[]>([]);
  const [userId, setUserId] = useState("");
  const [removeId, setRemoveId] = useState<string | null>(null);

  const loadGrants = useCallback(async () => {
    if (mode !== "allowlist") {
      setGrants([]);
      return;
    }
    try {
      const next = await apiClient.getProductAccessGrants(product);
      setGrants(next.grants);
    } catch (error) {
      toast.error(getApiErrorMessage(error));
    }
  }, [mode, product]);

  useEffect(() => {
    startTransition(() => {
      void loadGrants();
    });
  }, [loadGrants]);

  const setMode = async (next: ProductAccessMode) => {
    setBusy(true);
    try {
      await apiClient.updateProductAccessMode(product, next);
      toast.success(`${title} is now ${next}.`);
      await onChanged();
    } catch (error) {
      toast.error(getApiErrorMessage(error));
    } finally {
      setBusy(false);
    }
  };

  const addGrant = async () => {
    const id = userId.trim();
    if (!id) return;
    setBusy(true);
    try {
      await apiClient.addProductAccessGrant(product, id);
      setUserId("");
      toast.success("Grant added.");
      await onChanged();
      await loadGrants();
    } catch (error) {
      toast.error(getApiErrorMessage(error));
    } finally {
      setBusy(false);
    }
  };

  const confirmRemove = async () => {
    if (!removeId) return;
    setBusy(true);
    try {
      await apiClient.removeProductAccessGrant(product, removeId);
      setRemoveId(null);
      toast.success("Grant removed.");
      await onChanged();
      await loadGrants();
    } catch (error) {
      toast.error(getApiErrorMessage(error));
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="rounded-xl border border-gray-200 p-5 dark:border-gray-800">
      <h2 className="mb-3 text-base font-medium text-gray-800 dark:text-gray-100">
        {title}
      </h2>
      <fieldset className="mb-4">
        <legend className="mb-2 text-sm text-gray-700 dark:text-gray-300">
          Who can use it
        </legend>
        <div role="radiogroup" className="flex flex-wrap gap-2">
          {MODES.map((option) => (
            <label
              key={option.value}
              className={`cursor-pointer rounded-lg border px-3 py-2 text-sm ${
                mode === option.value
                  ? "border-brand-400 bg-brand-50/60 dark:border-brand-500/40 dark:bg-brand-500/10"
                  : "border-gray-200 dark:border-gray-800"
              }`}
            >
              <input
                type="radio"
                name={`${product}-mode`}
                value={option.value}
                checked={mode === option.value}
                disabled={busy}
                className="mr-2"
                onChange={() => {
                  void setMode(option.value);
                }}
              />
              {option.label}
            </label>
          ))}
        </div>
      </fieldset>
      <p className="mb-3 text-xs text-gray-500 dark:text-gray-400">
        Chrome:{" "}
        {WITHDRAW_MARKETS.map((market) => {
          const state =
            chrome?.chrome[market]?.features[product] === "live" ? "On" : "Off";
          return (
            <Link
              key={market}
              href={`/markets/${market}`}
              className="text-brand-500 mr-3"
            >
              {market} {state}
            </Link>
          );
        })}
        {product === "compare" ? (
          <>
            · API brake {apiBrakeOn ? "open (COMPARE_ENABLED=1)" : "closed"}.
            Admin cannot set Railway.
          </>
        ) : null}
      </p>
      {mode === "allowlist" ? (
        <div className="space-y-3">
          <p className="text-xs text-gray-500">
            {grantCount} grant{grantCount === 1 ? "" : "s"}. Empty list means
            nobody.
          </p>
          <div className="flex flex-wrap gap-2">
            <input
              value={userId}
              onChange={(event) => setUserId(event.target.value)}
              placeholder="Mongo user id"
              className="min-h-11 min-w-64 rounded-lg border border-gray-200 px-3 text-sm dark:border-gray-800 dark:bg-gray-900"
            />
            <button
              type="button"
              disabled={busy || !userId.trim()}
              onClick={() => {
                void addGrant();
              }}
              className="rounded-lg border border-gray-200 px-3 py-2 text-sm dark:border-gray-800"
            >
              Add grant
            </button>
          </div>
          {grants.length === 0 ? (
            <p className="text-sm text-gray-500">No grants yet.</p>
          ) : (
            <ul className="divide-y divide-gray-100 text-sm dark:divide-gray-800">
              {grants.map((grant) => (
                <li
                  key={grant.user_id}
                  className="flex flex-wrap items-center justify-between gap-2 py-2"
                >
                  <span>
                    {grant.email ?? grant.phone ?? grant.user_id}
                    <span className="ml-2 text-xs text-gray-400">
                      {grant.user_id}
                    </span>
                  </span>
                  <button
                    type="button"
                    className="text-sm text-red-600"
                    onClick={() => setRemoveId(grant.user_id)}
                  >
                    Remove
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      ) : null}
      <ConfirmDialog
        isOpen={removeId != null}
        title="Remove this grant?"
        description="They lose Spend/Compare access until you add them again."
        confirmLabel="Remove"
        tone="danger"
        busy={busy}
        onConfirm={() => {
          void confirmRemove();
        }}
        onCancel={() => setRemoveId(null)}
      />
    </section>
  );
}
