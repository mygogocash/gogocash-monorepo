"use client";

import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";

import { RemoteOrBlobImage } from "@/components/common/RemoteOrBlobImage";
import {
  ControlButton,
  ControlInput,
  ControlLink,
  ControlSelect,
} from "@/components/ui/control/Control";
import { usePermissions } from "@/hooks/usePermissions";
import { apiClient } from "@/lib/api";
import { getApiErrorMessage } from "@/lib/getApiErrorMessage";
import { cryptoRandomBase36 } from "@/lib/securityPrimitives";
import { isSuperadminApiRole } from "@/lib/rbac/roles";
import type {
  BrandGroupingInput,
  BrandGroupingPreview,
  BrandGroupingRecord,
  BrandGroupingSource,
} from "@/types/brandGrouping";
import { pathImage } from "@/utils/helper";

import { brandCountryTabs, countryLabel } from "./brandPageDisplay";
import { CARD_CLASS, CardDescription, CardTitle, Chip } from "./brandPageUi";

const NEW_BRAND = "";

type BrandRef = { _id: string; name: string };

function newRequestId(): string {
  const uuid = globalThis.crypto?.randomUUID?.();
  if (uuid) return uuid;
  return `req-${Date.now().toString(36)}-${cryptoRandomBase36(8)}`;
}

function rate(value: number | null): string {
  return value == null ? "no rate" : `${value}%`;
}

function plural(n: number, one: string, many: string): string {
  return `${n} ${n === 1 ? one : many}`;
}

/** " (1 moved from another brand)" when links left other brands, or "". */
function movedSuffix(record: BrandGroupingRecord): string {
  const moved = record.links.filter((l) => l.before_brand_id).length;
  if (!moved) return "";
  return ` (${moved} moved from ${moved === 1 ? "another brand" : "other brands"})`;
}

function groupedSummary(record: BrandGroupingRecord): string {
  return `${record.brand_name} · ${plural(record.links.length, "link", "links")}${movedSuffix(record)}`;
}

function sourceSummary(source: BrandGroupingSource): string {
  const out = plural(source.moving.length, "link moves", "links move");
  const left = source.links_left
    ? plural(source.links_left, "link stays", "links stay")
    : "no links stay";
  return `${source.name}: ${out} out, ${left}`;
}

function undoneSummary(record: BrandGroupingRecord): string {
  const result = record.undo_result;
  if (!result) return "Undone.";
  // A link that stayed because its old brand was deleted did not move since;
  // the API's note says why it stayed.
  const stayed = new Set(result.source_deleted ?? []);
  const movedSince = result.skipped.filter((id) => !stayed.has(id)).length;
  const parts = [
    `Undone: ${result.reverted.length} ${result.reverted.length === 1 ? "link" : "links"} put back`,
    ...(movedSince
      ? [`${movedSince} had moved since and were left alone`]
      : []),
    ...(result.brand_removed ? ["the new brand was removed"] : []),
    ...(result.media_restored ? ["the old logo and cover are back"] : []),
  ];
  return [`${parts.join(", ")}.`, ...result.notes].join(" ");
}

/**
 * Group links into one brand per country (#2875): choose links, preview what
 * customers will see (name, logo, cover, main link and rate per country),
 * apply, and undo. Nothing is saved until Apply; Apply sends one request id,
 * so a retry never groups twice. A chosen link that is already in another
 * brand moves; the preview says what that brand loses (slice B).
 */
export default function BrandGroupingClient() {
  const queryClient = useQueryClient();
  const { apiRole, countrySet = "all" } = usePermissions();
  const allowed = isSuperadminApiRole(apiRole);
  const tabs = brandCountryTabs(countrySet).filter((t) => t.code !== "GLOBAL");
  const [country, setCountry] = useState<string>(tabs[0]?.code ?? "TH");
  const [search, setSearch] = useState("");
  const [picked, setPicked] = useState<string[]>([]);
  // The brand to group into; null means a new brand.
  const [chosen, setChosen] = useState<BrandRef | null>(null);
  const target = chosen?._id ?? NEW_BRAND;
  const [brandName, setBrandName] = useState("");
  const [logoPick, setLogoPick] = useState<string | undefined>();
  const [coverPick, setCoverPick] = useState<string | undefined>();
  const [preview, setPreview] = useState<BrandGroupingPreview | null>(null);
  const [previewInput, setPreviewInput] = useState<BrandGroupingInput | null>(
    null,
  );
  const [requestId, setRequestId] = useState<string | null>(null);
  const [busy, setBusy] = useState<"preview" | "apply" | "undo" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<BrandGroupingRecord | null>(null);

  const links = useQuery({
    queryKey: ["brand-grouping", "links", country, search.trim()],
    queryFn: () =>
      apiClient.getBrandPages({
        country,
        limit: 100,
        ...(search.trim() ? { search: search.trim() } : {}),
      }),
    enabled: allowed,
  });
  // Brands from every market (`GET /brand` with no country), so a link can
  // join one with no links here yet.
  const allBrands = useQuery({
    queryKey: ["brand-grouping", "brands", search.trim()],
    queryFn: () =>
      apiClient.listCanonicalBrands({
        limit: 100,
        ...(search.trim() ? { search: search.trim() } : {}),
      }),
    enabled: allowed,
  });
  const history = useQuery({
    queryKey: ["brand-grouping", "history", country],
    queryFn: () => apiClient.listBrandGroupings(country),
    enabled: allowed,
  });

  if (!allowed) {
    return (
      <section className={CARD_CLASS}>
        <CardTitle>Group links into a brand</CardTitle>
        <CardDescription>
          Only a superadmin can group links into a brand.
        </CardDescription>
      </section>
    );
  }

  const rows = links.data?.data ?? [];
  const looseLinks = rows.filter(
    (row) => row.kind === "programme" && !row.brand_id && row.offer_id,
  );
  const brands = rows.filter((row) => row.brand_id);
  // Links already in a brand can move into another one (#2875 slice B). The
  // brand being grouped into is left out: its links are already there.
  const brandOfLink = new Map<string, string>();
  const brandLinks = brands.flatMap((row) =>
    row.programmes.map((programme) => {
      brandOfLink.set(programme.offer_id, row.brand_id!);
      return { ...programme, brand_id: row.brand_id!, brand_name: row.name };
    }),
  );
  const movable = brandLinks.filter((link) => link.brand_id !== target);
  // "Group into": this market's brands, then brands from every market that
  // match the search, then the chosen brand (a new search can hide it). "No
  // links here yet" is said only when this market's list is complete, so a
  // brand past its first page is never mislabelled.
  const marketComplete = links.isSuccess && links.data.total <= rows.length;
  const targets = new Map<string, { name: string; label: string }>(
    brands.map((row) => [row.brand_id!, { name: row.name, label: row.name }]),
  );
  for (const brand of allBrands.data?.data ?? []) {
    if (targets.has(brand._id)) continue;
    targets.set(brand._id, {
      name: brand.brand_name,
      label: marketComplete
        ? `${brand.brand_name} (no links in ${countryLabel(country)} yet)`
        : brand.brand_name,
    });
  }
  if (chosen && !targets.has(chosen._id)) {
    targets.set(chosen._id, { name: chosen.name, label: chosen.name });
  }

  const reset = () => {
    setPreview(null);
    setPreviewInput(null);
    setRequestId(null);
    setError(null);
  };

  const buildInput = (
    picks: { logo?: string; cover?: string; brandId?: string } = {},
  ): BrandGroupingInput => {
    const brandId = picks.brandId ?? target;
    return {
      country,
      offer_ids: picked,
      ...(brandId ? { brand_id: brandId } : { brand_name: brandName.trim() }),
      ...((picks.logo ?? logoPick)
        ? { logo_offer_id: picks.logo ?? logoPick }
        : {}),
      ...((picks.cover ?? coverPick)
        ? { cover_offer_id: picks.cover ?? coverPick }
        : {}),
    };
  };

  const runPreview = async (input: BrandGroupingInput) => {
    setBusy("preview");
    setError(null);
    setDone(null);
    try {
      setPreview(await apiClient.previewBrandGrouping(input));
      setPreviewInput(input);
      // One id per previewed choice: a retried Apply returns the first result.
      setRequestId(newRequestId());
    } catch (e) {
      setPreview(null);
      setError(getApiErrorMessage(e, "Could not preview. Please try again."));
    } finally {
      setBusy(null);
    }
  };

  const pickMedia = (kind: "logo" | "cover", offerId: string) => {
    if (kind === "logo") setLogoPick(offerId);
    else setCoverPick(offerId);
    void runPreview(
      buildInput(kind === "logo" ? { logo: offerId } : { cover: offerId }),
    );
  };

  // The new name is already a brand's: join that brand and preview again.
  const joinBrand = (brand: BrandRef) => {
    setChosen(brand);
    void runPreview(buildInput({ brandId: brand._id }));
  };

  const apply = async () => {
    if (!previewInput || !requestId) return;
    setBusy("apply");
    setError(null);
    try {
      const result = await apiClient.applyBrandGrouping(
        previewInput,
        requestId,
        preview?.plan_hash,
      );
      setDone(result.grouping);
      reset();
      setPicked([]);
      setBrandName("");
      setLogoPick(undefined);
      setCoverPick(undefined);
      void queryClient.invalidateQueries({ queryKey: ["brand-grouping"] });
      void queryClient.invalidateQueries({ queryKey: ["brand-pages"] });
    } catch (e) {
      // A timeout may still have saved; the same request id makes a retry safe.
      setError(
        getApiErrorMessage(
          e,
          "Could not confirm the grouping was saved. Press Apply again: it will not group twice.",
        ),
      );
    } finally {
      setBusy(null);
    }
  };

  const undo = async (groupingId: string) => {
    setBusy("undo");
    setError(null);
    try {
      const result = await apiClient.undoBrandGrouping(groupingId);
      setDone(result.grouping);
      void queryClient.invalidateQueries({ queryKey: ["brand-grouping"] });
      void queryClient.invalidateQueries({ queryKey: ["brand-pages"] });
    } catch (e) {
      setError(getApiErrorMessage(e, "Could not undo. Please try again."));
    } finally {
      setBusy(null);
    }
  };

  const togglePick = (offerId: string) => {
    reset();
    setPicked((prev) =>
      prev.includes(offerId)
        ? prev.filter((id) => id !== offerId)
        : [...prev, offerId],
    );
  };

  const canPreview =
    picked.length > 0 && (target !== NEW_BRAND || brandName.trim().length > 0);

  return (
    <div className="space-y-6">
      <section className={CARD_CLASS}>
        <CardTitle>Group links into a brand</CardTitle>
        <CardDescription>
          Pick a country, choose the links that are the same brand, and preview
          what customers will see before anything is saved. Every grouping can
          be undone.
        </CardDescription>

        <div
          role="tablist"
          aria-label="Country"
          className="mt-4 flex flex-wrap gap-2"
        >
          {tabs.map((tab) => (
            <ControlButton
              key={tab.code}
              role={tab.code === country ? "primary" : "secondary"}
              aria-selected={tab.code === country}
              onClick={() => {
                setCountry(tab.code);
                setPicked([]);
                setChosen(null);
                reset();
              }}
            >
              {tab.label}
            </ControlButton>
          ))}
        </div>

        <div className="mt-4 max-w-md">
          <label
            htmlFor="grouping-search"
            className="text-head-sm font-medium text-gray-800 dark:text-gray-300"
          >
            Find links
          </label>
          <ControlInput
            id="grouping-search"
            type="search"
            autoComplete="off"
            value={search}
            placeholder="e.g. Shopee"
            onChange={(e) => setSearch(e.target.value)}
          />
        </div>

        <fieldset className="mt-4">
          <legend className="text-head-sm font-medium text-gray-800 dark:text-gray-300">
            Links with no brand in {countryLabel(country)}
          </legend>
          {links.isPending ? (
            <p className="text-head-sm-desc mt-2 text-gray-600 dark:text-gray-400">
              Loading…
            </p>
          ) : links.isError ? (
            <p
              role="alert"
              className="text-head-sm-desc mt-2 text-red-700 dark:text-red-300"
            >
              The links could not be loaded.
            </p>
          ) : looseLinks.length === 0 ? (
            <p className="text-head-sm-desc mt-2 text-gray-600 dark:text-gray-400">
              No links without a brand match.
            </p>
          ) : (
            <ul className="mt-2 grid gap-2 sm:grid-cols-2">
              {looseLinks.map((row) => {
                const id = row.offer_id!;
                const programme = row.programmes[0];
                return (
                  <li key={id}>
                    <label className="text-head-sm flex items-center gap-2 text-gray-900 dark:text-white">
                      <input
                        type="checkbox"
                        checked={picked.includes(id)}
                        onChange={() => togglePick(id)}
                      />
                      <span>
                        {programme?.name ?? row.name}
                        <span className="text-head-sm-desc ml-1 text-gray-600 dark:text-gray-400">
                          {programme?.partner} · {rate(row.customer_rate)}
                          {row.worldwide ? " · worldwide" : ""}
                        </span>
                      </span>
                    </label>
                  </li>
                );
              })}
            </ul>
          )}
        </fieldset>

        {links.isSuccess ? (
          <fieldset className="mt-4">
            <legend className="text-head-sm font-medium text-gray-800 dark:text-gray-300">
              Links already in a brand in {countryLabel(country)}
            </legend>
            <p className="text-head-sm-desc mt-1 text-gray-600 dark:text-gray-400">
              A chosen link moves out of its brand. The preview says what that
              brand loses before anything is saved.
            </p>
            {movable.length === 0 ? (
              <p className="text-head-sm-desc mt-2 text-gray-600 dark:text-gray-400">
                No links in another brand match.
              </p>
            ) : (
              <ul className="mt-2 grid gap-2 sm:grid-cols-2">
                {movable.map((link) => (
                  <li key={link.offer_id}>
                    <label className="text-head-sm flex items-center gap-2 text-gray-900 dark:text-white">
                      <input
                        type="checkbox"
                        checked={picked.includes(link.offer_id)}
                        onChange={() => togglePick(link.offer_id)}
                      />
                      <span>
                        {link.name}
                        <span className="text-head-sm-desc ml-1 text-gray-600 dark:text-gray-400">
                          in {link.brand_name} · {link.partner}
                        </span>
                      </span>
                    </label>
                  </li>
                ))}
              </ul>
            )}
          </fieldset>
        ) : null}

        <div className="mt-4 grid max-w-2xl gap-4 sm:grid-cols-2">
          <div>
            <label
              htmlFor="grouping-target"
              className="text-head-sm font-medium text-gray-800 dark:text-gray-300"
            >
              Group into
            </label>
            <ControlSelect
              id="grouping-target"
              value={target}
              onChange={(e) => {
                const id = e.target.value;
                const name = targets.get(id)?.name ?? id;
                setChosen(id === NEW_BRAND ? null : { _id: id, name });
                // Its own links are no longer offered, so they are not chosen.
                setPicked((prev) =>
                  prev.filter((offerId) => brandOfLink.get(offerId) !== id),
                );
                reset();
              }}
            >
              <option value={NEW_BRAND}>A new brand</option>
              {[...targets].map(([id, { label }]) => (
                <option key={id} value={id}>
                  {label}
                </option>
              ))}
            </ControlSelect>
            {allBrands.isError ? (
              <p
                role="alert"
                className="text-head-sm-desc mt-2 text-red-700 dark:text-red-300"
              >
                Brands from other countries could not be loaded.
              </p>
            ) : null}
          </div>
          {target === NEW_BRAND ? (
            <div>
              <label
                htmlFor="grouping-name"
                className="text-head-sm font-medium text-gray-800 dark:text-gray-300"
              >
                New brand name
              </label>
              <ControlInput
                id="grouping-name"
                value={brandName}
                maxLength={80}
                onChange={(e) => {
                  setBrandName(e.target.value);
                  reset();
                }}
              />
            </div>
          ) : null}
        </div>

        <div className="mt-4 flex flex-wrap gap-2">
          <ControlButton
            role="primary"
            disabled={!canPreview || busy !== null}
            onClick={() => void runPreview(buildInput())}
          >
            {busy === "preview" ? "Previewing…" : "Preview"}
          </ControlButton>
          {/* A search can hide links already chosen; say how many are. */}
          <span className="text-head-sm-desc self-center text-gray-600 dark:text-gray-400">
            {picked.length} {picked.length === 1 ? "link" : "links"} chosen
          </span>
        </div>

        {error ? (
          <p
            role="alert"
            className="text-head-sm mt-4 rounded-lg border border-red-300 bg-red-50 px-3 py-2 text-red-700 dark:border-red-800 dark:bg-red-900/20 dark:text-red-300"
          >
            {error}
          </p>
        ) : null}
        {done ? (
          <div
            role="status"
            className="text-head-sm mt-4 flex flex-wrap items-center gap-3 rounded-lg border border-gray-200 bg-gray-50 px-3 py-2 text-gray-800 dark:border-gray-800 dark:bg-white/[0.04] dark:text-gray-300"
          >
            <span>
              {done.status === "applied"
                ? `Grouped ${done.links.length} links into ${done.brand_name}${movedSuffix(done)}.`
                : undoneSummary(done)}
            </span>
            {done.status === "applied" ? (
              <>
                <ControlLink
                  size="S"
                  href={`/brands/brand/${done.brand_id}/${done.country}`}
                >
                  Open brand page
                </ControlLink>
                <ControlButton
                  size="S"
                  role="secondary"
                  disabled={busy !== null}
                  onClick={() => void undo(done._id)}
                >
                  Undo
                </ControlButton>
              </>
            ) : null}
          </div>
        ) : null}
      </section>

      {preview ? (
        <PreviewCard
          preview={preview}
          busy={busy}
          onPick={pickMedia}
          onJoin={joinBrand}
          onApply={() => void apply()}
        />
      ) : null}

      <section className={CARD_CLASS}>
        <CardTitle>Recent groupings in {countryLabel(country)}</CardTitle>
        {history.data?.data.length ? (
          <ul className="mt-3 space-y-2">
            {history.data.data.map((record) => (
              <li
                key={record._id}
                className="text-head-sm flex flex-wrap items-center gap-3 text-gray-900 dark:text-white"
              >
                <span>{groupedSummary(record)}</span>
                <span className="text-head-sm-desc text-gray-600 dark:text-gray-400">
                  by {record.applied_by.label},{" "}
                  {new Date(record.applied_at).toLocaleString()}
                </span>
                {record.status === "applied" ? (
                  <ControlButton
                    size="S"
                    role="secondary"
                    disabled={busy !== null}
                    onClick={() => void undo(record._id)}
                  >
                    Undo
                  </ControlButton>
                ) : (
                  <Chip>Undone</Chip>
                )}
              </li>
            ))}
          </ul>
        ) : (
          <CardDescription>No groupings yet.</CardDescription>
        )}
      </section>
    </div>
  );
}

function PreviewCard({
  preview,
  busy,
  onPick,
  onJoin,
  onApply,
}: {
  preview: BrandGroupingPreview;
  busy: string | null;
  onPick: (kind: "logo" | "cover", offerId: string) => void;
  onJoin: (brand: BrandRef) => void;
  onApply: () => void;
}) {
  const blocked = preview.blockers.length > 0;
  const join = preview.join_brand;
  const sources = preview.sources ?? [];
  return (
    <section className={CARD_CLASS} aria-labelledby="grouping-preview-title">
      <h4
        id="grouping-preview-title"
        className="text-head-md font-semibold text-gray-900 dark:text-white"
      >
        What customers will see
      </h4>
      <div className="mt-3 flex items-center gap-3">
        {preview.brand.logo ? (
          <RemoteOrBlobImage
            className="size-12 rounded-lg object-contain"
            src={pathImage(preview.brand.logo)}
            alt={`${preview.brand.name} logo`}
            width={48}
            height={48}
          />
        ) : null}
        <div>
          <p className="text-head-sm font-semibold text-gray-900 dark:text-white">
            {preview.brand.name}
            {preview.brand.is_new ? " (new brand)" : ""}
          </p>
          <p className="text-head-sm-desc text-gray-600 dark:text-gray-400">
            Countries on the brand page:{" "}
            {preview.markets.after.join(", ") || "none"}
          </p>
        </div>
      </div>

      {blocked ? (
        <ul
          role="alert"
          className="text-head-sm mt-4 space-y-1 rounded-lg border border-red-300 bg-red-50 px-3 py-2 text-red-700 dark:border-red-800 dark:bg-red-900/20 dark:text-red-300"
        >
          {preview.blockers.map((b) => (
            <li key={b}>{b}</li>
          ))}
        </ul>
      ) : null}
      {join ? (
        <div className="mt-2">
          <ControlButton
            size="S"
            role="secondary"
            disabled={busy !== null}
            onClick={() => onJoin(join)}
          >
            Join {join.name} instead
          </ControlButton>
        </div>
      ) : null}

      <h5 className="text-head-sm mt-4 font-medium text-gray-800 dark:text-gray-300">
        Each link, before → after
      </h5>
      <ul className="text-head-sm mt-1 space-y-1 text-gray-900 dark:text-white">
        {preview.links.map((link) => (
          <li key={link.offer_id}>
            {link.before.name} → {link.after.name}
            <span className="text-head-sm-desc ml-1 text-gray-600 dark:text-gray-400">
              {link.already_in_brand
                ? "already in this brand"
                : `${link.partner} · ${rate(link.highest_rate)}${link.top_brands ? " · in Top Brands" : ""}`}
            </span>
            {link.move_from ? (
              <span className="ml-2">
                <Chip>Move from {link.move_from.brand_name}</Chip>
              </span>
            ) : null}
          </li>
        ))}
      </ul>

      <h5 className="text-head-sm mt-4 font-medium text-gray-800 dark:text-gray-300">
        Main link and rate per country
      </h5>
      <ul className="text-head-sm mt-1 space-y-1 text-gray-900 dark:text-white">
        {preview.main_links.map((m) => (
          <li key={m.country}>
            {m.offer_id
              ? `${m.country}: ${m.name} · ${rate(m.customer_rate)}`
              : `${m.country}: no main link yet (${m.live_links} live ${m.live_links === 1 ? "link" : "links"})`}
          </li>
        ))}
      </ul>

      {sources.length ? (
        <>
          <h5 className="text-head-sm mt-4 font-medium text-gray-800 dark:text-gray-300">
            What the brands they leave lose
          </h5>
          <ul className="text-head-sm mt-1 space-y-2 text-gray-900 dark:text-white">
            {sources.map((source) => (
              <li key={source.brand_id}>
                <p>{sourceSummary(source)}</p>
                {source.consequences.length ? (
                  <ul className="text-head-sm-desc mt-1 list-disc space-y-1 pl-5 text-gray-800 dark:text-gray-300">
                    {source.consequences.map((c) => (
                      <li key={c}>{c}</li>
                    ))}
                  </ul>
                ) : (
                  <p className="text-head-sm-desc mt-1 text-gray-600 dark:text-gray-400">
                    Its main links do not change.
                  </p>
                )}
              </li>
            ))}
          </ul>
        </>
      ) : null}

      <MediaPicker
        kind="logo"
        label="Logo"
        choices={preview.logo_choices}
        selected={preview.brand.logo_offer_id}
        disabled={busy !== null}
        onPick={onPick}
      />
      <MediaPicker
        kind="cover"
        label="Cover"
        choices={preview.cover_choices}
        selected={preview.brand.cover_offer_id}
        disabled={busy !== null}
        onPick={onPick}
      />

      {preview.warnings.length ? (
        <ul className="text-head-sm-desc mt-4 list-disc space-y-1 pl-5 text-gray-800 dark:text-gray-300">
          {preview.warnings.map((w) => (
            <li key={w}>{w}</li>
          ))}
        </ul>
      ) : null}
      <ul className="text-head-sm-desc mt-2 space-y-1 text-gray-600 dark:text-gray-400">
        {preview.unchanged.map((u) => (
          <li key={u}>{u}</li>
        ))}
      </ul>

      <div className="mt-4">
        <ControlButton
          role="primary"
          disabled={blocked || busy !== null}
          onClick={onApply}
        >
          {busy === "apply" ? "Applying…" : "Apply grouping"}
        </ControlButton>
      </div>
    </section>
  );
}

function MediaPicker({
  kind,
  label,
  choices,
  selected,
  disabled,
  onPick,
}: {
  kind: "logo" | "cover";
  label: string;
  choices: BrandGroupingPreview["logo_choices"];
  selected: string | null;
  disabled: boolean;
  onPick: (kind: "logo" | "cover", offerId: string) => void;
}) {
  if (!choices.length) return null;
  return (
    <fieldset className="mt-4">
      <legend className="text-head-sm font-medium text-gray-800 dark:text-gray-300">
        {label} for the brand (from one of the links)
      </legend>
      <div className="mt-1 flex flex-wrap gap-3">
        {choices.map((c) => (
          <label
            key={c.offer_id}
            className="text-head-sm-desc flex items-center gap-2 text-gray-800 dark:text-gray-300"
          >
            <input
              type="radio"
              name={`grouping-${kind}`}
              aria-label={`${label} from ${c.name}`}
              checked={selected === c.offer_id}
              disabled={disabled}
              onChange={() => onPick(kind, c.offer_id)}
            />
            <RemoteOrBlobImage
              className={
                kind === "logo"
                  ? "size-10 rounded object-contain"
                  : "aspect-[1200/410] h-auto w-32 rounded object-cover"
              }
              src={pathImage(c.url, kind === "cover" ? "banner" : undefined)}
              alt={`${label} from ${c.name}`}
              width={kind === "logo" ? 40 : 128}
              height={kind === "logo" ? 40 : 44}
            />
          </label>
        ))}
      </div>
    </fieldset>
  );
}
