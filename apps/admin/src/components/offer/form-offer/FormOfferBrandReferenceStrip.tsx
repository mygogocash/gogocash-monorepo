import { RemoteOrBlobImage } from "@/components/common/RemoteOrBlobImage";
import CopyButton from "@/components/ui/CopyButton";
import { Offer, OfferRequestForm } from "@/types/api";
import { pathImage } from "@/utils/helper";
import { resolveAdminPartnerFeedLogoPath } from "@/lib/offerDisplay";
import { getOfferAvailabilityDisplay } from "@/lib/offerAvailabilityDisplay";
import { useObjectUrl } from "@/hooks/useObjectUrl";
import { OFFER_FORM_SECTION_SCROLL_CLASS, sectionSurface } from "./formOfferUi";

export function FormOfferBrandReferenceStrip({
  offer,
  form,
  pageLayout,
}: {
  offer: Offer;
  form: OfferRequestForm;
  pageLayout: boolean;
}) {
  const persistedLogo = resolveAdminPartnerFeedLogoPath(offer);
  const logoDesktopObjectUrl = useObjectUrl(form.logo_desktop);
  const logoMobileObjectUrl = useObjectUrl(form.logo_mobile);
  const logoSrc =
    logoDesktopObjectUrl ??
    logoMobileObjectUrl ??
    pathImage(persistedLogo || null);
  const availability = getOfferAvailabilityDisplay(offer);
  const availabilityValue = availability.clarification
    ? `${availability.availabilityLabel} — ${availability.clarification}`
    : availability.availabilityLabel;

  const meta = [
    { label: "Offer ID", value: offer._id },
    { label: "Lookup slug", value: offer.lookup_value?.trim() || "—" },
    { label: "Category", value: offer.categories?.trim() || "—" },
    { label: "Partner offer name", value: offer.offer_name?.trim() || "—" },
    { label: "Availability", value: availabilityValue },
    {
      label: "Configured country / variant",
      value: availability.configuredCountry,
    },
    {
      label: "Default / fallback country",
      value: availability.fallbackCountry,
    },
  ] as const;

  return (
    <section
      id="offer-section-reference"
      className={sectionSurface(
        `border-brand-200/80 bg-brand-50/40 dark:border-brand-500/30 dark:bg-brand-500/5 rounded-xl border p-4 sm:p-5 ${OFFER_FORM_SECTION_SCROLL_CLASS}`,
        pageLayout,
        "tinted",
      )}
    >
      <div className="flex flex-col gap-1 sm:flex-row sm:items-start sm:justify-between sm:gap-4">
        <div>
          <h4 className="text-lg font-semibold tracking-tight text-gray-900 dark:text-white">
            Brand reference
          </h4>
          <p className="mt-1 max-w-2xl text-sm leading-relaxed text-gray-500 dark:text-gray-400">
            Partner feed snapshot: logo and IDs so you know which merchant row
            you are editing. Nothing here is saved from this form.
          </p>
        </div>
      </div>
      <div className="mt-4 flex flex-col gap-5 sm:flex-row sm:items-start sm:gap-6">
        <div className="flex shrink-0 flex-col gap-1.5">
          <span className="text-xs font-medium text-gray-600 dark:text-gray-400">
            Logo
          </span>
          <div className="shadow-theme-xs flex h-20 w-20 items-center justify-center overflow-hidden rounded-full border border-gray-200 bg-white sm:h-[5.5rem] sm:w-[5.5rem] dark:border-gray-600 dark:bg-gray-900">
            {logoSrc.trim() ? (
              <RemoteOrBlobImage
                src={logoSrc}
                alt="Brand logo"
                width={128}
                height={128}
                className="h-full w-full object-contain"
              />
            ) : (
              <span className="px-1 text-center text-[10px] leading-tight text-gray-400 dark:text-gray-500">
                No image
              </span>
            )}
          </div>
        </div>
        <dl className="grid min-w-0 flex-1 grid-cols-1 gap-x-8 gap-y-4 text-xs sm:grid-cols-2">
          {meta.map(({ label, value }) => {
            const copyable =
              value !== "—" &&
              (label === "Offer ID" ||
                label === "Lookup slug" ||
                label === "Partner offer name" ||
                label === "Category");
            return (
              <div
                key={label}
                className="min-w-0 rounded-lg border border-gray-200/80 bg-white/60 px-3 py-2.5 dark:border-gray-600/60 dark:bg-white/[0.03]"
              >
                <dt className="text-[11px] font-medium text-gray-500 dark:text-gray-400">
                  {label}
                </dt>
                <dd className="mt-1 flex items-start justify-between gap-2 font-mono text-[13px] font-medium break-all text-gray-900 dark:text-gray-100">
                  <span className="min-w-0">{value}</span>
                  {copyable ? (
                    <span className="shrink-0 pt-0.5">
                      <CopyButton value={String(value)} />
                    </span>
                  ) : null}
                </dd>
              </div>
            );
          })}
        </dl>
      </div>
    </section>
  );
}
