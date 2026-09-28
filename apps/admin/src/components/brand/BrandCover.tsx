"use client";

import { useState, type ReactNode } from "react";

import Input from "@/components/form/input/InputField";
import { RemoteOrBlobImage } from "@/components/common/RemoteOrBlobImage";
import { ControlButton } from "@/components/ui/control/Control";
import { useObjectUrl } from "@/hooks/useObjectUrl";

export type BrandMediaFiles = { logo: File | null; banner: File | null };

const NO_FILES: BrandMediaFiles = { logo: null, banner: null };

/** A refused upload, in words an admin can act on. */
function mediaSaveError(error: unknown): string {
  const err = error as {
    status?: number;
    message?: unknown;
    response?: { status?: number; data?: { message?: unknown } };
  } | null;
  const status = err?.status ?? err?.response?.status;
  if (status === 503) {
    return "Images can't be saved right now: image storage isn't available. Nothing was changed.";
  }
  const message = err?.response?.data?.message ?? err?.message;
  return typeof message === "string" && message.trim()
    ? message
    : "Could not save. Please try again.";
}

/** Label + help line, the same as the Logos & media fields of a link. */
function MediaFieldLabel({
  htmlFor,
  label,
  description,
}: {
  htmlFor: string;
  label: string;
  description: string;
}) {
  return (
    <div className="mb-1.5">
      <label
        htmlFor={htmlFor}
        className="text-head-sm font-medium text-gray-800 dark:text-gray-300"
      >
        {label}
      </label>
      <p className="text-head-sm-desc text-gray-600 dark:text-gray-400">
        {description}
      </p>
    </div>
  );
}

/**
 * Top of a brand's page: cover, logo and name, the way the app shows them,
 * with Edit to replace the logo and cover in place. Shared by the brand page
 * and the page of a brand with one link, so both look and work the same.
 */
export default function BrandCover({
  name,
  cover,
  logo,
  coverEmpty,
  badge,
  title,
  subtitle,
  footer,
  savedWhere,
  canEdit = false,
  canEditCover = true,
  onSaveMedia,
}: {
  /** For image descriptions. */
  name: string;
  /** Ready-to-show image addresses; empty when there is none. */
  cover: string;
  logo: string;
  coverEmpty: string;
  badge?: ReactNode;
  title: ReactNode;
  subtitle: ReactNode;
  footer: ReactNode;
  /** Says where a save lands, shown above the upload boxes. */
  savedWhere: string;
  canEdit?: boolean;
  /** False when this admin may change the logo only (#2876). */
  canEditCover?: boolean;
  onSaveMedia?: (files: BrandMediaFiles) => Promise<void>;
}) {
  const [editing, setEditing] = useState(false);
  const [files, setFiles] = useState<BrandMediaFiles>(NO_FILES);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const pickedLogo = useObjectUrl(files.logo);
  const pickedCover = useObjectUrl(files.banner);

  const begin = () => {
    setFiles(NO_FILES);
    setError(null);
    setEditing(true);
  };

  const save = async () => {
    if (!onSaveMedia) return;
    setSaving(true);
    setError(null);
    try {
      await onSaveMedia(files);
      setEditing(false);
      setFiles(NO_FILES);
    } catch (e) {
      setError(mediaSaveError(e));
    } finally {
      setSaving(false);
    }
  };

  const pick = (key: keyof BrandMediaFiles) => (file: File | null) => {
    setError(null);
    setFiles((prev) => ({ ...prev, [key]: file }));
  };

  return (
    <section className="overflow-hidden rounded-2xl border border-gray-200 bg-white dark:border-gray-800 dark:bg-white/[0.03]">
      <div className="relative flex aspect-[1200/410] w-full items-center justify-center bg-gray-100 dark:bg-white/[0.04]">
        {cover ? (
          <RemoteOrBlobImage
            className="h-full w-full object-cover"
            src={cover}
            alt={`${name} cover`}
            width={1200}
            height={410}
          />
        ) : (
          <p className="text-head-sm text-gray-600 dark:text-gray-400">
            {coverEmpty}
          </p>
        )}
        {badge}
      </div>
      <div className="flex flex-col gap-4 px-6 pb-5 sm:flex-row sm:items-end sm:justify-between">
        <div className="flex items-end gap-4">
          <div className="shadow-theme-md relative -mt-9 rounded-2xl border border-gray-200 bg-white p-1 dark:border-gray-800 dark:bg-gray-900">
            {logo ? (
              <RemoteOrBlobImage
                className="size-18 rounded-xl object-contain"
                src={logo}
                alt={`${name} logo`}
                width={72}
                height={72}
              />
            ) : (
              <div className="text-head-lg flex size-18 items-center justify-center rounded-xl bg-gray-100 font-semibold text-gray-600 dark:bg-white/[0.06] dark:text-gray-400">
                {name.slice(0, 1).toUpperCase()}
              </div>
            )}
          </div>
          <div>
            {title}
            {subtitle}
          </div>
        </div>
        {editing ? (
          <div className="flex gap-2">
            <ControlButton
              role="secondary"
              onClick={() => setEditing(false)}
              disabled={saving}
            >
              Cancel
            </ControlButton>
            <ControlButton
              role="primary"
              onClick={() => void save()}
              disabled={saving || (!files.logo && !files.banner)}
            >
              {saving ? "Saving…" : "Save changes"}
            </ControlButton>
          </div>
        ) : canEdit && onSaveMedia ? (
          <ControlButton
            role="secondary"
            onClick={begin}
            aria-label={canEditCover ? "Edit logo and cover" : "Edit logo"}
          >
            Edit
          </ControlButton>
        ) : null}
      </div>

      {editing ? (
        <div className="space-y-4 border-t border-gray-200 px-6 py-5 dark:border-gray-800">
          <p className="text-head-sm text-gray-600 dark:text-gray-400">
            {savedWhere}
          </p>
          {error ? (
            <p
              role="alert"
              className="text-head-sm rounded-lg border border-red-300 bg-red-50 px-3 py-2 text-red-700 dark:border-red-800 dark:bg-red-900/20 dark:text-red-300"
            >
              {error}
            </p>
          ) : null}
          <div>
            <MediaFieldLabel
              htmlFor="brand-media-logo"
              label="Logo"
              description="Square (1:1), minimum 144 × 144 px — shown on product/brand cards across the app."
            />
            <div className="flex flex-wrap items-start gap-4">
              <div className="w-[320px] max-w-full shrink-0">
                <Input
                  id="brand-media-logo"
                  type="file"
                  name="logo"
                  accept="image/*"
                  onChange={(e) => pick("logo")(e.target.files?.[0] || null)}
                />
              </div>
              {pickedLogo || logo ? (
                <RemoteOrBlobImage
                  src={pickedLogo ?? logo}
                  alt="Logo preview"
                  width={256}
                  height={256}
                  className="h-32 w-32 rounded-lg border border-gray-200 object-contain dark:border-gray-600"
                />
              ) : null}
            </div>
          </div>
          {canEditCover ? (
            <div>
              <MediaFieldLabel
                htmlFor="brand-media-cover"
                label="Cover"
                description="Wide 1,200 × 410 ratio — shown as the banner on the brand/shop detail page."
              />
              <div className="flex flex-wrap items-start gap-4">
                <div className="w-[320px] max-w-full shrink-0">
                  <Input
                    id="brand-media-cover"
                    type="file"
                    name="banner"
                    accept="image/*"
                    onChange={(e) =>
                      pick("banner")(e.target.files?.[0] || null)
                    }
                  />
                  <p className="text-head-sm-desc mt-1.5 text-gray-600 dark:text-gray-400">
                    Requested size: 1,200 × 410 px (W × H).
                  </p>
                </div>
                {pickedCover || cover ? (
                  <RemoteOrBlobImage
                    src={pickedCover ?? cover}
                    alt="Cover preview"
                    width={1200}
                    height={410}
                    className="aspect-[1200/410] h-auto w-[250px] shrink-0 rounded-lg border border-gray-200 object-cover dark:border-gray-600"
                  />
                ) : null}
              </div>
            </div>
          ) : (
            <p className="text-head-sm-desc text-gray-600 dark:text-gray-400">
              Only HQ or a region lead can change the cover of a worldwide
              brand.
            </p>
          )}
        </div>
      ) : (
        <div className="text-head-sm-desc flex flex-wrap gap-x-8 gap-y-1 border-t border-gray-200 px-6 py-3 text-gray-600 dark:border-gray-800 dark:text-gray-400">
          {footer}
        </div>
      )}
    </section>
  );
}
