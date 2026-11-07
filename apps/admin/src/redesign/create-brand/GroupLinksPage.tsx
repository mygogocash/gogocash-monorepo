"use client";

import {
  useQuery,
  useQueryClient,
  type QueryClient,
} from "@tanstack/react-query";
import { useState } from "react";

import {
  brandCountryTabs,
  countryLabel,
} from "@/components/brand/brandPageDisplay";
import { RemoteOrBlobImage } from "@/components/common/RemoteOrBlobImage";
import { usePermissions } from "@/hooks/usePermissions";
import { apiClient } from "@/lib/api";
import { getApiErrorMessage } from "@/lib/getApiErrorMessage";
import { isSuperadminApiRole } from "@/lib/rbac/roles";
import type {
  BrandGroupingInput,
  BrandGroupingPreview,
  BrandGroupingRecord,
} from "@/types/brandGrouping";
import { pathImage } from "@/utils/helper";

import BrandLogo from "../brands/BrandLogo";
import { ErrorLine, SectionHead } from "../brands/parts";
import { formatDateTimeLine } from "../format";
import PageHeader from "../PageHeader";
import Button, { ButtonLink } from "../ui/Button";
import DataTable, { TextCell, type DataTableColumn } from "../ui/DataTable";
import DateTimeCell from "../ui/DateTimeCell";
import FormField from "../ui/FormField";
import Notice from "../ui/Notice";
import StateBlock from "../ui/StateBlock";
import StatusPill from "../ui/StatusPill";

import {
  APPLY_FALLBACK,
  NEW_BRAND,
  appliedSummary,
  groupIntoTargets,
  groupedSummary,
  groupingInput,
  linkLists,
  newRequestId,
  plural,
  rate,
  sourceSummary,
  undoneSummary,
  type BrandRef,
} from "./groupLinksModel";

const TITLE = "Group links into a brand";
const SUBTITLE =
  "Pick a country, choose the links that are the same brand, and preview what customers will see before anything is saved. Every grouping can be undone.";

const FOCUS =
  "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ggc-focus";
const CARD =
  "rounded-ggc-xl border-ggc-line bg-ggc-surface flex flex-col gap-4 border px-5 py-5";
const SUBHEAD = "text-ggc-body text-ggc-ink m-0 font-bold";

type Busy = "preview" | "apply" | "undo" | null;

/**
 * A grouping moves links between brands, so the lists and brand pages change.
 * The app's client does not refetch on mount: a cached list or brand page that
 * is not on screen is dropped, so it loads fresh when it opens, and the ones
 * on screen read again.
 */
function refreshAfterWrite(queryClient: QueryClient) {
  for (const root of ["brand-grouping", "brand-pages"]) {
    queryClient.removeQueries({ queryKey: [root], type: "inactive" });
    void queryClient.invalidateQueries({ queryKey: [root] });
  }
}

/**
 * Group links into a brand (redesign, #3513 slice 2), behind the
 * `create-brand` design-mix piece. Decision 1 A: today's tool
 * (`BrandGroupingClient`, #2875) on the kit, with the same steps, calls and
 * words: country, find links, group into, preview, apply, undo, history.
 * Superadmin only, as the server's `/admin/brand-grouping` routes are.
 */
export default function GroupLinksPage() {
  const { apiRole, countrySet = "all", ready } = usePermissions();

  if (!ready) {
    return (
      <div className="flex flex-col gap-6">
        <PageHeader title={TITLE} icon="link" subtitle={SUBTITLE} />
        <StateBlock variant="loading" shape="rows" count={3} />
      </div>
    );
  }
  if (!isSuperadminApiRole(apiRole)) {
    return (
      <div className="flex flex-col gap-6">
        <PageHeader
          title={TITLE}
          icon="link"
          subtitle="Only a superadmin can group links into a brand."
        />
      </div>
    );
  }
  return <GroupLinksTool countrySet={countrySet} />;
}

function GroupLinksTool({
  countrySet,
}: {
  countrySet: "all" | readonly string[];
}) {
  const queryClient = useQueryClient();
  // The admin's markets; Worldwide has no country to group in.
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
  const [busy, setBusy] = useState<Busy>(null);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<BrandGroupingRecord | null>(null);

  const searchTrim = search.trim();
  const countryName = countryLabel(country);

  const links = useQuery({
    queryKey: ["brand-grouping", "links", country, searchTrim],
    queryFn: () =>
      apiClient.getBrandPages({
        country,
        limit: 100,
        ...(searchTrim ? { search: searchTrim } : {}),
      }),
  });
  // Brands from every market (`GET /brand` with no country), so a link can
  // join one with no links here yet.
  const allBrands = useQuery({
    queryKey: ["brand-grouping", "brands", searchTrim],
    queryFn: () =>
      apiClient.listCanonicalBrands({
        limit: 100,
        ...(searchTrim ? { search: searchTrim } : {}),
      }),
  });
  const history = useQuery({
    queryKey: ["brand-grouping", "history", country],
    queryFn: () => apiClient.listBrandGroupings(country),
  });

  const rows = links.data?.data ?? [];
  const { loose, movable, brandOfLink } = linkLists(rows, target);
  const targets = groupIntoTargets({
    rows,
    marketComplete: links.isSuccess && links.data.total <= rows.length,
    otherBrands: allBrands.data?.data ?? [],
    chosen,
    countryName,
  });

  const reset = () => {
    setPreview(null);
    setPreviewInput(null);
    setRequestId(null);
    setError(null);
  };

  const buildInput = (
    picks: { logo?: string; cover?: string; brandId?: string } = {},
  ): BrandGroupingInput =>
    groupingInput({
      country,
      picked,
      target: picks.brandId ?? target,
      brandName,
      logoPick: picks.logo ?? logoPick,
      coverPick: picks.cover ?? coverPick,
    });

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
      refreshAfterWrite(queryClient);
    } catch (e) {
      // A timeout may still have saved; the same request id makes a retry safe.
      setError(getApiErrorMessage(e, APPLY_FALLBACK));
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
      refreshAfterWrite(queryClient);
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

  const changeCountry = (code: string) => {
    setCountry(code);
    setPicked([]);
    setChosen(null);
    setLogoPick(undefined);
    setCoverPick(undefined);
    reset();
  };

  const changeTarget = (id: string) => {
    const name = targets.find((t) => t.id === id)?.name ?? id;
    setChosen(id === NEW_BRAND ? null : { _id: id, name });
    // Its own links are no longer offered, so they are not chosen.
    setPicked((prev) =>
      prev.filter((offerId) => brandOfLink.get(offerId) !== id),
    );
    reset();
  };

  const canPreview =
    picked.length > 0 && (target !== NEW_BRAND || brandName.trim().length > 0);

  const historyColumns: DataTableColumn<BrandGroupingRecord>[] = [
    {
      key: "when",
      header: "When",
      width: "112px",
      cell: (record) => <DateTimeCell value={record.applied_at} />,
    },
    {
      key: "grouping",
      header: "Grouping",
      width: "minmax(0, 1.6fr)",
      cell: (record) => <TextCell strong>{groupedSummary(record)}</TextCell>,
    },
    {
      key: "by",
      header: "By",
      width: "minmax(0, 1fr)",
      cell: (record) => <TextCell>{record.applied_by.label}</TextCell>,
    },
    {
      key: "undo",
      header: "Undo",
      hideHeader: true,
      width: "96px",
      align: "end",
      cell: (record) =>
        record.status === "applied" ? (
          <Button
            variant="secondary"
            size="sm"
            disabled={busy !== null}
            onClick={() => void undo(record._id)}
          >
            Undo
          </Button>
        ) : (
          <StatusPill status="Undone" />
        ),
    },
  ];

  return (
    <div className="flex flex-col gap-6">
      <PageHeader title={TITLE} icon="link" subtitle={SUBTITLE} />

      <div
        role="group"
        aria-label="Country"
        className="border-ggc-line flex flex-wrap items-end gap-x-6 border-b"
      >
        {tabs.map((tab) => {
          const current = tab.code === country;
          return (
            <button
              key={tab.code}
              type="button"
              aria-pressed={current}
              onClick={() => changeCountry(tab.code)}
              className={`font-ggc text-ggc-body -mb-px border-0 border-b-2 bg-transparent px-0 pb-2.5 ${
                current
                  ? "border-ggc-accent text-ggc-ink font-bold"
                  : "text-ggc-ink-muted hover:text-ggc-ink border-transparent font-medium"
              } ${FOCUS}`}
            >
              {tab.name}
            </button>
          );
        })}
      </div>

      <div className={CARD}>
        <FormField
          className="max-w-md"
          label="Find links"
          type="search"
          autoComplete="off"
          value={search}
          placeholder="e.g. Shopee"
          onChange={(e) => setSearch(e.target.value)}
        />

        <fieldset className="m-0 flex min-w-0 flex-col gap-2 border-0 p-0">
          <legend className={`${SUBHEAD} mb-2 p-0`}>
            {`Links with no brand in ${countryName}`}
          </legend>
          {links.isPending ? (
            <StateBlock
              variant="loading"
              shape="rows"
              count={3}
              label="Loading links"
            />
          ) : links.isError ? (
            <StateBlock
              variant="error"
              what="links"
              reason={getApiErrorMessage(
                links.error,
                "The links could not be loaded.",
              )}
              onRetry={() => void links.refetch()}
            />
          ) : loose.length === 0 ? (
            <StateBlock
              variant="empty"
              title="No links without a brand match."
            />
          ) : (
            <LinkChoices
              links={loose.map((link) => ({
                offerId: link.offerId,
                name: link.name,
                caption: `${link.partner} · ${rate(link.customerRate)}${link.worldwide ? " · worldwide" : ""}`,
              }))}
              picked={picked}
              onToggle={togglePick}
            />
          )}
        </fieldset>

        {links.isSuccess ? (
          <fieldset className="m-0 flex min-w-0 flex-col gap-2 border-0 p-0">
            <legend className={`${SUBHEAD} mb-1 p-0`}>
              {`Links already in a brand in ${countryName}`}
            </legend>
            <p className="text-ggc-body text-ggc-ink-muted m-0">
              A chosen link moves out of its brand. The preview says what that
              brand loses before anything is saved.
            </p>
            {movable.length === 0 ? (
              <StateBlock
                variant="empty"
                title="No links in another brand match."
              />
            ) : (
              <LinkChoices
                links={movable.map((link) => ({
                  offerId: link.offerId,
                  name: link.name,
                  caption: `in ${link.brandName} · ${link.partner}`,
                }))}
                picked={picked}
                onToggle={togglePick}
              />
            )}
          </fieldset>
        ) : null}

        <div className="grid max-w-2xl gap-4 sm:grid-cols-2">
          <div className="flex min-w-0 flex-col gap-1.5">
            <FormField
              as="select"
              label="Group into"
              value={target}
              options={[
                { value: NEW_BRAND, label: "A new brand" },
                ...targets.map((t) => ({ value: t.id, label: t.label })),
              ]}
              onChange={(e) => changeTarget(e.target.value)}
            />
            {allBrands.isError ? (
              <ErrorLine>
                Brands from other countries could not be loaded.
              </ErrorLine>
            ) : null}
          </div>
          {target === NEW_BRAND ? (
            <FormField
              label="New brand name"
              value={brandName}
              maxLength={80}
              onChange={(e) => {
                setBrandName(e.target.value);
                reset();
              }}
            />
          ) : null}
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <Button
            disabled={!canPreview || busy !== null}
            onClick={() => void runPreview(buildInput())}
          >
            {busy === "preview" ? "Previewing…" : "Preview"}
          </Button>
          {/* A search can hide links already chosen; say how many are. */}
          <span className="text-ggc-body text-ggc-ink-muted tabular-nums">
            {`${plural(picked.length, "link", "links")} chosen`}
          </span>
        </div>

        {error ? <ErrorLine>{error}</ErrorLine> : null}
        {done ? (
          <div className="flex flex-wrap items-center gap-2">
            <div className="min-w-0 flex-[1_1_320px]">
              <Notice tone="confirmation">
                {done.status === "applied"
                  ? appliedSummary(done)
                  : undoneSummary(done)}
              </Notice>
            </div>
            {done.status === "applied" ? (
              <>
                <ButtonLink
                  size="sm"
                  href={`/brands/brand/${done.brand_id}/${done.country}`}
                >
                  Open brand page
                </ButtonLink>
                <Button
                  variant="secondary"
                  size="sm"
                  disabled={busy !== null}
                  onClick={() => void undo(done._id)}
                >
                  Undo
                </Button>
              </>
            ) : null}
          </div>
        ) : null}
      </div>

      {preview ? (
        <PreviewSection
          preview={preview}
          busy={busy}
          onPick={pickMedia}
          onJoin={joinBrand}
          onApply={() => void apply()}
        />
      ) : null}

      <section
        aria-labelledby="grouping-history-title"
        className="flex flex-col gap-3"
      >
        <SectionHead
          id="grouping-history-title"
          title={`Recent groupings in ${countryName}`}
        />
        {history.isPending ? (
          <StateBlock
            variant="loading"
            shape="rows"
            count={3}
            label="Loading recent groupings"
          />
        ) : history.isError ? (
          <StateBlock
            variant="error"
            what="recent groupings"
            reason={getApiErrorMessage(history.error)}
            onRetry={() => void history.refetch()}
          />
        ) : history.data.data.length === 0 ? (
          <StateBlock variant="empty" title="No groupings yet." />
        ) : (
          <DataTable
            title={`Recent groupings in ${countryName}`}
            columns={historyColumns}
            rows={history.data.data}
            rowKey={(record) => record._id}
            minWidth={640}
            stacked={{
              // A brand is grouped into more than once: the time tells two
              // groupings apart, and the kit numbers any still shared.
              title: (record) =>
                `${groupedSummary(record)}, ${formatDateTimeLine(record.applied_at)}`,
              titleColumn: "grouping",
              facts: ["when", "by"],
              action: "undo",
            }}
          />
        )}
      </section>
    </div>
  );
}

function LinkChoices({
  links,
  picked,
  onToggle,
}: {
  links: ReadonlyArray<{ offerId: string; name: string; caption: string }>;
  picked: readonly string[];
  onToggle: (offerId: string) => void;
}) {
  return (
    <ul className="m-0 grid list-none gap-2 p-0 sm:grid-cols-2">
      {links.map((link) => {
        const checked = picked.includes(link.offerId);
        return (
          <li key={link.offerId} className="min-w-0">
            <label
              className={`rounded-ggc-lg flex cursor-pointer items-start gap-3 border px-3 py-2.5 ${
                checked
                  ? "border-ggc-accent-tint-line bg-ggc-accent-tint"
                  : "border-ggc-line bg-ggc-surface"
              }`}
            >
              <input
                type="checkbox"
                className="accent-ggc-accent mt-0.5 size-4 shrink-0"
                checked={checked}
                onChange={() => onToggle(link.offerId)}
              />
              <span className="flex min-w-0 flex-col gap-0.5">
                <span className="text-ggc-body text-ggc-ink font-medium [overflow-wrap:anywhere]">
                  {link.name}
                </span>
                <span className="text-ggc-caption text-ggc-ink-muted">
                  {link.caption}
                </span>
              </span>
            </label>
          </li>
        );
      })}
    </ul>
  );
}

function PreviewSection({
  preview,
  busy,
  onPick,
  onJoin,
  onApply,
}: {
  preview: BrandGroupingPreview;
  busy: Busy;
  onPick: (kind: "logo" | "cover", offerId: string) => void;
  onJoin: (brand: BrandRef) => void;
  onApply: () => void;
}) {
  const blocked = preview.blockers.length > 0;
  const join = preview.join_brand;
  const sources = preview.sources ?? [];
  return (
    <section aria-labelledby="grouping-preview-title" className={CARD}>
      <SectionHead
        id="grouping-preview-title"
        title="What customers will see"
      />
      <div className="flex items-center gap-3">
        <BrandLogo name={preview.brand.name} logo={preview.brand.logo} />
        <div className="flex min-w-0 flex-col gap-0.5">
          <p className="text-ggc-body text-ggc-ink m-0 font-bold">
            {`${preview.brand.name}${preview.brand.is_new ? " (new brand)" : ""}`}
          </p>
          <p className="text-ggc-caption text-ggc-ink-muted m-0">
            {`Countries on the brand page: ${preview.markets.after.join(", ") || "none"}`}
          </p>
        </div>
      </div>

      {blocked ? (
        <ul role="alert" className="m-0 flex list-none flex-col gap-1 p-0">
          {preview.blockers.map((blocker) => (
            <li key={blocker} className="text-ggc-body text-ggc-danger">
              {blocker}
            </li>
          ))}
        </ul>
      ) : null}
      {join ? (
        <div>
          <Button
            variant="secondary"
            size="sm"
            disabled={busy !== null}
            onClick={() => onJoin(join)}
          >
            {`Join ${join.name} instead`}
          </Button>
        </div>
      ) : null}

      <div className="flex flex-col gap-2">
        <h3 className={SUBHEAD}>Each link, before → after</h3>
        <ul className="m-0 flex list-none flex-col gap-1.5 p-0">
          {preview.links.map((link) => (
            <li
              key={link.offer_id}
              className="flex flex-wrap items-center gap-x-2 gap-y-1"
            >
              <span className="text-ggc-body text-ggc-ink">
                {`${link.before.name} → ${link.after.name}`}
              </span>
              <span className="text-ggc-caption text-ggc-ink-muted">
                {link.already_in_brand
                  ? "already in this brand"
                  : `${link.partner} · ${rate(link.highest_rate)}${link.top_brands ? " · in Top Brands" : ""}`}
              </span>
              {link.move_from ? (
                <StatusPill
                  label={`Move from ${link.move_from.brand_name}`}
                  tone="warning"
                />
              ) : null}
            </li>
          ))}
        </ul>
      </div>

      <div className="flex flex-col gap-2">
        <h3 className={SUBHEAD}>Main link and rate per country</h3>
        <ul className="text-ggc-body text-ggc-ink m-0 flex list-none flex-col gap-1 p-0">
          {preview.main_links.map((m) => (
            <li key={m.country}>
              {m.offer_id
                ? `${m.country}: ${m.name} · ${rate(m.customer_rate)}`
                : `${m.country}: no main link yet (${plural(m.live_links, "live link", "live links")})`}
            </li>
          ))}
        </ul>
      </div>

      {sources.length ? (
        <div className="flex flex-col gap-2">
          <h3 className={SUBHEAD}>What the brands they leave lose</h3>
          <ul className="m-0 flex list-none flex-col gap-2 p-0">
            {sources.map((source) => (
              <li key={source.brand_id} className="flex flex-col gap-1">
                <p className="text-ggc-body text-ggc-ink m-0">
                  {sourceSummary(source)}
                </p>
                {source.consequences.length ? (
                  <ul className="text-ggc-caption text-ggc-ink-muted m-0 list-disc pl-5">
                    {source.consequences.map((line) => (
                      <li key={line}>{line}</li>
                    ))}
                  </ul>
                ) : (
                  <p className="text-ggc-caption text-ggc-ink-muted m-0">
                    Its main links do not change.
                  </p>
                )}
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      <MediaChoices
        kind="logo"
        label="Logo"
        choices={preview.logo_choices}
        selected={preview.brand.logo_offer_id}
        disabled={busy !== null}
        onPick={onPick}
      />
      <MediaChoices
        kind="cover"
        label="Cover"
        choices={preview.cover_choices}
        selected={preview.brand.cover_offer_id}
        disabled={busy !== null}
        onPick={onPick}
      />

      {preview.warnings.map((warning) => (
        <Notice key={warning} tone="rule">
          {warning}
        </Notice>
      ))}
      {preview.unchanged.length ? (
        <ul className="text-ggc-caption text-ggc-ink-muted m-0 flex list-none flex-col gap-1 p-0">
          {preview.unchanged.map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ul>
      ) : null}

      <div>
        <Button disabled={blocked || busy !== null} onClick={onApply}>
          {busy === "apply" ? "Applying…" : "Apply grouping"}
        </Button>
      </div>
    </section>
  );
}

function MediaChoices({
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
    <fieldset className="m-0 flex min-w-0 flex-col gap-2 border-0 p-0">
      <legend className={`${SUBHEAD} mb-2 p-0`}>
        {`${label} for the brand (from one of the links)`}
      </legend>
      <div className="flex flex-wrap gap-3">
        {choices.map((choice) => (
          <label
            key={choice.offer_id}
            className="flex cursor-pointer items-center gap-2"
          >
            <input
              type="radio"
              name={`grouping-${kind}`}
              className="accent-ggc-accent m-0 size-4 shrink-0"
              aria-label={`${label} from ${choice.name}`}
              checked={selected === choice.offer_id}
              disabled={disabled}
              onChange={() => onPick(kind, choice.offer_id)}
            />
            <span className="rounded-ggc-md border-ggc-line bg-ggc-surface overflow-hidden border">
              <RemoteOrBlobImage
                className={
                  kind === "logo"
                    ? "size-10 object-contain"
                    : "aspect-[1200/410] h-auto w-32 object-cover"
                }
                src={pathImage(
                  choice.url,
                  kind === "cover" ? "banner" : undefined,
                )}
                alt=""
                width={kind === "logo" ? 40 : 128}
                height={kind === "logo" ? 40 : 44}
              />
            </span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}
