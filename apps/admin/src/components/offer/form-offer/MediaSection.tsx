import { RemoteOrBlobImage } from "@/components/common/RemoteOrBlobImage";
import Input from "../../form/input/InputField";
import SecondaryButton from "../../ui/button/SecondaryButton";
import { Offer } from "@/types/api";
import { pathImage } from "@/utils/helper";
import { resolveAdminSquareLogoUploadPath } from "@/lib/offerDisplay";
import {
  FieldLabel,
  OFFER_FORM_SECTION_SCROLL_CLASS,
  sectionSurface,
} from "./formOfferUi";
import type { OfferFormModel } from "./useOfferForm";

/** Logo and banner uploads with their own Edit / Save. */
export function MediaSection({ model }: { model: OfferFormModel }) {
  const {
    canEdit,
    openModal,
    form,
    setForm,
    pageLayout,
    logoDesktopUrl,
    bannerUrl,
    offer,
    persistedBannerPath,
    editingMedia,
    savingMedia,
    mediaSaveError,
    setMediaSaveError,
    beginEditMedia,
    cancelEditMedia,
    saveMediaEdit,
  } = model;
  return (
    <section
      id="offer-section-media"
      className={sectionSurface(
        `space-y-4 rounded-xl border border-gray-200 bg-gray-50/50 p-4 sm:p-5 dark:border-gray-800 dark:bg-white/[0.02] ${OFFER_FORM_SECTION_SCROLL_CLASS}`,
        pageLayout,
      )}
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <h4 className="text-lg font-semibold tracking-tight text-gray-900 dark:text-white">
          Logos & media
        </h4>
        {!editingMedia ? (
          canEdit ? (
            <SecondaryButton onClick={beginEditMedia} disabled={!offer}>
              Edit
            </SecondaryButton>
          ) : null
        ) : (
          <div className="flex flex-wrap items-center gap-2">
            <SecondaryButton onClick={cancelEditMedia} disabled={savingMedia}>
              Cancel
            </SecondaryButton>
            <SecondaryButton
              variant="blue"
              onClick={() => void saveMediaEdit()}
              disabled={savingMedia}
            >
              {savingMedia ? "Saving…" : "Save"}
            </SecondaryButton>
          </div>
        )}
      </div>
      <p className="text-sm text-gray-500 dark:text-gray-400">
        {editingMedia
          ? "Upload a square logo for product/brand cards and a wide banner for the brand page hero."
          : "Current images. Click Edit to replace them."}
      </p>
      {mediaSaveError ? (
        <p
          role="alert"
          className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm font-medium text-red-700 dark:border-red-800 dark:bg-red-950/30 dark:text-red-300"
        >
          {mediaSaveError}
        </p>
      ) : null}

      <div>
        <FieldLabel
          label="Logo"
          description="Square (1:1), minimum 144 × 144 px — shown on product/brand cards across the app."
        />
        <div className="flex flex-wrap items-start gap-4">
          {editingMedia && (
            <div className="w-[320px] max-w-full shrink-0">
              <Input
                type="file"
                name="logo_desktop"
                onChange={(e) => {
                  const file = e.target.files?.[0] || null;
                  setMediaSaveError(null);
                  setForm((prev) => ({
                    ...prev,
                    logo_desktop: file,
                    logo_mobile: null,
                  }));
                }}
              />
            </div>
          )}
          {(form.logo_desktop ||
            resolveAdminSquareLogoUploadPath(openModal as Offer)) && (
            <RemoteOrBlobImage
              src={
                logoDesktopUrl ??
                pathImage(resolveAdminSquareLogoUploadPath(openModal as Offer))
              }
              alt="Preview"
              width={256}
              height={256}
              className="h-32 w-32 rounded-lg border border-gray-200 object-contain dark:border-gray-600"
            />
          )}
        </div>
      </div>

      <div>
        <FieldLabel
          label="Banner"
          description="Wide 1,200 × 410 ratio — shown as the banner on the brand/shop detail page."
        />
        <div className="flex flex-wrap items-start gap-4">
          {editingMedia && (
            <div className="w-[320px] max-w-full shrink-0">
              <Input
                type="file"
                name="banner"
                onChange={(e) => {
                  const file = e.target.files?.[0] || null;
                  setMediaSaveError(null);
                  setForm((prev) => ({
                    ...prev,
                    banner: file,
                    banner_mobile: null,
                    logo_circle: null,
                  }));
                }}
              />
              <p className="mt-1.5 text-xs text-gray-500 dark:text-gray-400">
                Requested size: 1,200 × 410 px (W × H).
              </p>
            </div>
          )}
          {(form.banner || persistedBannerPath) && (
            <RemoteOrBlobImage
              src={bannerUrl ?? pathImage(persistedBannerPath, "banner")}
              alt="Preview"
              width={1200}
              height={410}
              className="aspect-[1200/410] h-auto w-[250px] shrink-0 rounded-lg border border-gray-200 object-cover dark:border-gray-600"
            />
          )}
        </div>
      </div>
    </section>
  );
}
