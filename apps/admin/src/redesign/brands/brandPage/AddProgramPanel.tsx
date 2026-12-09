"use client";

import { useQuery } from "@tanstack/react-query";
import { useMemo, useState, type FormEvent } from "react";

import {
  brandCountryTabs,
  countryLabel,
} from "@/components/brand/brandPageDisplay";
import { apiClient } from "@/lib/api";
import { getApiErrorMessage } from "@/lib/getApiErrorMessage";
import { cryptoRandomBase36 } from "@/lib/securityPrimitives";
import type {
  BrandGroupingInput,
  BrandGroupingPreview,
} from "@/types/brandGrouping";
import type { BrandListRow } from "@/types/brandPages";

import Button from "../../ui/Button";
import DetailPanel, { DetailPanelSection } from "../../ui/DetailPanel";
import FormField from "../../ui/FormField";
import Notice from "../../ui/Notice";
import StatusPill from "../../ui/StatusPill";

export type AddProgramPanelProps = {
  open: boolean;
  brandId: string;
  brandName: string;
  /** Open tab code (`TH` or `ALL`). */
  pageView: string;
  onClose: () => void;
  /** Called after a successful apply so the page can reload list + history. */
  onAdded: () => void;
};

type Candidate = {
  offerId: string;
  name: string;
  partner: string;
  brandId: string | null;
  brandName: string | null;
};

function newRequestId(): string {
  const uuid = globalThis.crypto?.randomUUID?.();
  if (uuid) return uuid;
  return `req-${Date.now().toString(36)}-${cryptoRandomBase36(8)}`;
}

function candidatesFromRows(
  rows: readonly BrandListRow[],
  targetBrandId: string,
): Candidate[] {
  const out: Candidate[] = [];
  const seen = new Set<string>();
  for (const row of rows) {
    if (row.kind === "programme" && row.offer_id) {
      if (seen.has(row.offer_id)) continue;
      seen.add(row.offer_id);
      const programme = row.programmes[0];
      out.push({
        offerId: row.offer_id,
        name: programme?.name ?? row.name,
        partner: programme?.partner ?? "",
        brandId: null,
        brandName: null,
      });
      continue;
    }
    if (row.kind === "brand" && row.brand_id) {
      if (row.brand_id === targetBrandId) continue;
      for (const programme of row.programmes) {
        if (seen.has(programme.offer_id)) continue;
        seen.add(programme.offer_id);
        out.push({
          offerId: programme.offer_id,
          name: programme.name,
          partner: programme.partner,
          brandId: row.brand_id,
          brandName: row.name,
        });
      }
    }
  }
  return out;
}

/**
 * Add program side panel (#3983): find one link by name or offer ID, preview
 * the brand-grouping change for this brand, then apply. Superadmin-only on
 * the brand page. Reuses POST /admin/brand-grouping/preview + apply.
 */
export default function AddProgramPanel({
  open,
  brandId,
  brandName,
  pageView,
  onClose,
  onAdded,
}: AddProgramPanelProps) {
  const needsCountry = pageView === "ALL";
  const countryOptions = brandCountryTabs("all")
    .filter((tab) => tab.code !== "GLOBAL")
    .map((tab) => ({ value: tab.code, label: tab.name }));

  const [country, setCountry] = useState(
    needsCountry ? (countryOptions[0]?.value ?? "TH") : pageView,
  );
  const [search, setSearch] = useState("");
  const [picked, setPicked] = useState<Candidate | null>(null);
  const [preview, setPreview] = useState<BrandGroupingPreview | null>(null);
  const [previewInput, setPreviewInput] = useState<BrandGroupingInput | null>(
    null,
  );
  const [requestId, setRequestId] = useState<string | null>(null);
  const [busy, setBusy] = useState<"preview" | "apply" | null>(null);
  const [error, setError] = useState<string | null>(null);

  const effectiveCountry = needsCountry ? country : pageView;
  const searchTrim = search.trim();
  const searchActive = open && searchTrim.length > 0;

  const linksQ = useQuery({
    queryKey: [
      "brand-page",
      "add-program",
      "links",
      effectiveCountry,
      searchTrim,
    ],
    queryFn: () =>
      apiClient.getBrandPages({
        country: effectiveCountry,
        limit: 50,
        search: searchTrim,
      }),
    enabled: searchActive,
  });

  const candidates = useMemo(
    () => candidatesFromRows(linksQ.data?.data ?? [], brandId),
    [linksQ.data?.data, brandId],
  );

  function resetFlow() {
    setPicked(null);
    setPreview(null);
    setPreviewInput(null);
    setRequestId(null);
    setError(null);
  }

  function handleClose() {
    resetFlow();
    setSearch("");
    onClose();
  }

  async function runPreview(offerId: string) {
    const input: BrandGroupingInput = {
      country: effectiveCountry,
      offer_ids: [offerId],
      brand_id: brandId,
    };
    setBusy("preview");
    setError(null);
    try {
      const next = await apiClient.previewBrandGrouping(input);
      setPreview(next);
      setPreviewInput(input);
      setRequestId(newRequestId());
    } catch (e) {
      setPreview(null);
      setPreviewInput(null);
      setRequestId(null);
      setError(getApiErrorMessage(e, "Could not preview. Please try again."));
    } finally {
      setBusy(null);
    }
  }

  async function pickCandidate(candidate: Candidate) {
    setPicked(candidate);
    setSearch("");
    await runPreview(candidate.offerId);
  }

  async function apply() {
    if (!previewInput || !requestId || !preview) return;
    if (preview.blockers.length > 0) return;
    setBusy("apply");
    setError(null);
    try {
      await apiClient.applyBrandGrouping(
        previewInput,
        requestId,
        preview.plan_hash,
      );
      resetFlow();
      setSearch("");
      onAdded();
      onClose();
    } catch (e) {
      setError(
        getApiErrorMessage(
          e,
          "Could not confirm the program was added. Press Add again: it will not add twice.",
        ),
      );
    } finally {
      setBusy(null);
    }
  }

  const linkPreview = preview?.links[0] ?? null;
  const sources = preview?.sources ?? [];
  const blocked = Boolean(preview && preview.blockers.length > 0);
  const canAdd =
    Boolean(preview && previewInput && requestId) &&
    !blocked &&
    busy !== "apply";

  return (
    <DetailPanel
      open={open}
      title="Add program"
      density="compact"
      onClose={handleClose}
      closeLabel="Close add program"
      recordId={`${brandId}:${effectiveCountry}`}
      footer={
        <div className="flex flex-wrap items-center justify-end gap-2">
          <Button
            type="button"
            variant="secondary"
            disabled={busy !== null}
            onClick={handleClose}
          >
            Cancel
          </Button>
          <Button
            type="button"
            disabled={!canAdd || busy !== null}
            onClick={() => void apply()}
          >
            {busy === "apply" ? "Adding…" : "Add program"}
          </Button>
        </div>
      }
    >
      <form
        className="flex flex-col gap-5"
        onSubmit={(event: FormEvent) => {
          event.preventDefault();
          if (canAdd) void apply();
        }}
      >
        <DetailPanelSection title="Country">
          {needsCountry ? (
            <FormField
              as="select"
              label="Country"
              options={countryOptions}
              value={country}
              disabled={busy !== null}
              help="The All tab has no one country. Pick which market this program joins."
              onChange={(event) => {
                setCountry(event.target.value);
                resetFlow();
              }}
            />
          ) : (
            <p className="text-ggc-body text-ggc-ink m-0">
              {countryLabel(pageView)}
            </p>
          )}
        </DetailPanelSection>

        <DetailPanelSection title="Find a link">
          <div className="flex flex-col gap-3">
            <p className="text-ggc-caption text-ggc-ink-muted m-0">
              {`Adding to ${brandName}. Search by program name or offer ID. A link that is not in the admin yet goes through Create brand.`}
            </p>
            {!picked ? (
              <>
                <FormField
                  label="Find a link"
                  value={search}
                  placeholder="Name or offer ID"
                  disabled={busy !== null}
                  onChange={(event) => {
                    setSearch(event.target.value);
                    setError(null);
                  }}
                />
                {searchActive ? (
                  <ul
                    aria-label="Link matches"
                    className="border-ggc-line m-0 flex list-none flex-col gap-1 border p-0"
                  >
                    {linksQ.isLoading ? (
                      <li className="text-ggc-caption text-ggc-ink-muted px-3 py-2">
                        Searching…
                      </li>
                    ) : candidates.length === 0 ? (
                      <li className="text-ggc-caption text-ggc-ink-muted px-3 py-2">
                        No links match that search in{" "}
                        {countryLabel(effectiveCountry)}.
                      </li>
                    ) : (
                      candidates.map((candidate) => (
                        <li key={candidate.offerId} className="m-0">
                          <button
                            type="button"
                            className="font-ggc text-ggc-body text-ggc-ink hover:bg-ggc-subtle w-full px-3 py-2 text-left"
                            disabled={busy !== null}
                            onClick={() => void pickCandidate(candidate)}
                          >
                            <span className="font-medium">
                              {candidate.name}
                            </span>
                            <span className="text-ggc-caption text-ggc-ink-muted block">
                              {[
                                candidate.partner,
                                candidate.brandName
                                  ? `in ${candidate.brandName}`
                                  : "no brand yet",
                              ]
                                .filter(Boolean)
                                .join(" · ")}
                            </span>
                          </button>
                        </li>
                      ))
                    )}
                  </ul>
                ) : null}
              </>
            ) : (
              <div className="flex flex-col gap-2">
                <p className="text-ggc-body text-ggc-ink m-0 font-medium">
                  {picked.name}
                </p>
                <p className="text-ggc-caption text-ggc-ink-muted m-0">
                  {[
                    picked.partner,
                    picked.brandName
                      ? `Now in ${picked.brandName}`
                      : "No brand yet",
                    `Offer ${picked.offerId}`,
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                </p>
                <Button
                  type="button"
                  variant="text"
                  size="sm"
                  disabled={busy !== null}
                  onClick={resetFlow}
                >
                  Choose a different link
                </Button>
              </div>
            )}
          </div>
        </DetailPanelSection>

        {error ? (
          <p role="alert" className="text-ggc-body text-ggc-danger m-0">
            {error}
          </p>
        ) : null}

        {busy === "preview" && !preview ? (
          <p className="text-ggc-body text-ggc-ink-muted m-0">
            Previewing the change…
          </p>
        ) : null}

        {preview ? (
          <DetailPanelSection title="Preview">
            <div className="flex flex-col gap-3">
              {linkPreview ? (
                <div className="flex flex-col gap-1">
                  <span className="text-ggc-body text-ggc-ink font-medium">
                    {linkPreview.name}
                  </span>
                  <span className="text-ggc-caption text-ggc-ink-muted">
                    {linkPreview.before.brand_name
                      ? `Now in ${linkPreview.before.brand_name} → ${brandName}`
                      : `No brand yet → ${brandName}`}
                  </span>
                  {linkPreview.move_from ? (
                    <StatusPill
                      label={`Moves from ${linkPreview.move_from.brand_name}`}
                      tone="warning"
                    />
                  ) : null}
                </div>
              ) : null}

              {sources.map((source) => (
                <div key={source.brand_id} className="flex flex-col gap-1">
                  <p className="text-ggc-body text-ggc-ink m-0 font-medium">
                    {source.name}
                  </p>
                  {source.consequences.length > 0 ? (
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
                </div>
              ))}

              {preview.warnings.map((warning) => (
                <Notice key={warning} tone="rule">
                  {warning}
                </Notice>
              ))}

              {preview.blockers.map((blocker) => (
                <p
                  key={blocker}
                  role="alert"
                  className="text-ggc-body text-ggc-danger m-0"
                >
                  {blocker}
                </p>
              ))}
            </div>
          </DetailPanelSection>
        ) : null}
      </form>
    </DetailPanel>
  );
}
