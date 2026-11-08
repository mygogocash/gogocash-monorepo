"use client";

import { useRef, useState } from "react";

import { RemoteOrBlobImage } from "@/components/common/RemoteOrBlobImage";
import { useObjectUrl } from "@/hooks/useObjectUrl";
import { formatDate } from "@/lib/dateFormat";
import { getApiErrorMessage } from "@/lib/getApiErrorMessage";
import type { BrandMediaFile, BrandPageView } from "@/types/brandPages";
import { pathImage } from "@/utils/helper";

import Button from "../../ui/Button";
import { ErrorLine, SectionHead } from "../parts";

/** "shopee-th-square.webp · 1,024 × 1,024 px · 25 KB · 22/10/2026" — skip blanks. */
function mediaFileLine(file: BrandMediaFile | null | undefined): string | null {
  if (!file) return null;
  const parts: string[] = [];
  if (file.name) parts.push(file.name);
  if (file.width != null && file.height != null) {
    parts.push(
      `${file.width.toLocaleString("en-US")} × ${file.height.toLocaleString("en-US")} px`,
    );
  }
  if (file.size_bytes != null && file.size_bytes > 0) {
    const kb = Math.max(1, Math.round(file.size_bytes / 1024));
    parts.push(`${kb.toLocaleString("en-US")} KB`);
  }
  if (file.uploaded_at) {
    const day = formatDate(file.uploaded_at, "");
    if (day) parts.push(day);
  }
  return parts.length ? parts.join(" · ") : null;
}

type Kind = "logo" | "banner";

const WORDS: Record<Kind, { title: string; save: string; caption: string }> = {
  logo: {
    title: "Square logo",
    save: "Save logo",
    caption: "Brand cards across the app, cut to a circle in round spots.",
  },
  banner: {
    title: "Cover (optional)",
    save: "Save cover",
    caption: "The banner on the brand page · 1,200 × 410 px.",
  },
};

/**
 * Each image fills its bordered tile's inside on both axes, so Next never
 * sees one side changed and not the other (#5705, as `BrandLogo`).
 */
function Preview({ kind, src }: { kind: Kind; src: string }) {
  const box =
    kind === "logo"
      ? "h-[72px] w-[72px] rounded-ggc-lg"
      : "h-[72px] w-[210px] rounded-ggc-lg";
  if (!src) {
    return (
      <span
        aria-hidden="true"
        className={`${box} border-ggc-line bg-ggc-subtle shrink-0 border`}
      />
    );
  }
  return (
    <span className="flex shrink-0 items-center gap-3">
      <span
        className={`${box} border-ggc-line bg-ggc-surface flex items-center justify-center overflow-hidden border`}
      >
        <RemoteOrBlobImage
          src={src}
          alt=""
          width={kind === "logo" ? 72 : 210}
          height={72}
          className={
            kind === "logo"
              ? "h-full w-full object-contain"
              : "h-full w-full object-cover"
          }
        />
      </span>
      {kind === "logo" ? (
        <span className="rounded-ggc-pill border-ggc-line flex h-[72px] w-[72px] items-center justify-center overflow-hidden border">
          <RemoteOrBlobImage
            src={src}
            alt=""
            width={72}
            height={72}
            className="h-full w-full object-cover"
          />
        </span>
      ) : null}
    </span>
  );
}

function MediaRow({
  kind,
  current,
  source,
  fileMeta,
  canEdit,
  onSave,
}: {
  kind: Kind;
  current: string;
  source: string;
  fileMeta?: BrandMediaFile | null;
  canEdit: boolean;
  onSave: (kind: Kind, file: File) => Promise<void>;
}) {
  const details = mediaFileLine(fileMeta);
  const inputRef = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const pendingUrl = useObjectUrl(file);
  const words = WORDS[kind];

  const save = async () => {
    if (!file) return;
    setSaving(true);
    setError(null);
    try {
      await onSave(kind, file);
      setFile(null);
    } catch (e) {
      setError(getApiErrorMessage(e, "The image could not be saved."));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="flex flex-col gap-1.5">
      <span className="text-ggc-body text-ggc-ink font-medium">
        {words.title}
      </span>
      <div className="rounded-ggc-xl border-ggc-line flex flex-wrap items-center gap-4 border p-3">
        <Preview kind={kind} src={pendingUrl || current} />
        <span className="flex min-w-0 flex-[1_1_200px] flex-col gap-0.5">
          <span className="text-ggc-body text-ggc-ink [overflow-wrap:anywhere]">
            {file ? file.name : (details ?? source)}
          </span>
          {file ? (
            <span className="text-ggc-caption text-ggc-ink-faint">
              Not saved yet
            </span>
          ) : details ? (
            <span className="text-ggc-caption text-ggc-ink-faint">
              {source}
            </span>
          ) : null}
        </span>
        {canEdit ? (
          <span className="ml-auto flex flex-wrap gap-2">
            <input
              ref={inputRef}
              type="file"
              accept="image/*"
              aria-label={`Pick a new ${kind === "logo" ? "square logo" : "cover"}`}
              className="sr-only"
              tabIndex={-1}
              onChange={(event) => {
                setError(null);
                setFile(event.target.files?.[0] ?? null);
                event.target.value = "";
              }}
            />
            {file ? (
              <>
                <Button
                  variant="secondary"
                  size="header"
                  disabled={saving}
                  onClick={() => setFile(null)}
                >
                  Cancel
                </Button>
                <Button
                  size="header"
                  disabled={saving}
                  onClick={() => void save()}
                >
                  {saving ? "Saving…" : words.save}
                </Button>
              </>
            ) : (
              <Button
                variant="secondary"
                size="header"
                onClick={() => inputRef.current?.click()}
              >
                Replace
                <span className="sr-only">
                  {" "}
                  {kind === "logo" ? "square logo" : "cover"}
                </span>
              </Button>
            )}
          </span>
        ) : null}
      </div>
      {error ? <ErrorLine>{error}</ErrorLine> : null}
      <span className="text-ggc-caption text-ggc-ink-faint">
        {words.caption}
      </span>
    </div>
  );
}

/**
 * The brand's own square logo and cover, saved once for every program
 * (`POST /brand/:id/media`). Replace picks a file and shows it; Save sends
 * it. Who may replace each follows today's page: `brands:manage`, narrowed by
 * the API's `media_edit` (a country admin may get the logo of a worldwide
 * brand but not its cover).
 */
export default function LogoCoverSection({
  page,
  canEditLogo,
  canEditCover,
  onSave,
}: {
  page: BrandPageView;
  canEditLogo: boolean;
  canEditCover: boolean;
  onSave: (kind: Kind, file: File) => Promise<void>;
}) {
  const fromMain = "From the main link: the brand has none of its own yet";
  return (
    <section
      aria-labelledby="brand-media-title"
      className="flex flex-col gap-3"
    >
      <SectionHead
        id="brand-media-title"
        title="Logo and cover"
        description="GoGoCash keeps its own copy, shown on every program in every country."
      />
      <div className="rounded-ggc-xl border-ggc-line flex flex-col gap-4 border p-4">
        <MediaRow
          kind="logo"
          current={page.media.logo ? pathImage(page.media.logo) : ""}
          source={
            page.media.logo
              ? page.media.logo_is_brand
                ? "The brand's own logo"
                : fromMain
              : "No logo yet"
          }
          fileMeta={page.media.logo_file}
          canEdit={canEditLogo}
          onSave={onSave}
        />
        <MediaRow
          kind="banner"
          current={
            page.media.cover ? pathImage(page.media.cover, "banner") : ""
          }
          source={
            page.media.cover
              ? page.media.cover_is_brand
                ? "The brand's own cover"
                : fromMain
              : "No cover yet"
          }
          fileMeta={page.media.cover_file}
          canEdit={canEditCover}
          onSave={onSave}
        />
      </div>
    </section>
  );
}
