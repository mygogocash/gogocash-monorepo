"use client";

import { OfferFullscreenCardShell } from "./OfferFullscreenCardShell";
import { FormOfferBrandReferenceStrip } from "./form-offer/FormOfferBrandReferenceStrip";
import { OfferFormSectionNav } from "./form-offer/OfferFormSectionNav";
import { FormOfferHeader } from "./form-offer/FormOfferHeader";
import { BrandSection } from "./form-offer/BrandSection";
import { CashbackSection } from "./form-offer/CashbackSection";
import { UpsizeSection } from "./form-offer/UpsizeSection";
import { MediaSection } from "./form-offer/MediaSection";
import { TrackingSection } from "./form-offer/TrackingSection";
import { TrackingPeriodSection } from "./form-offer/TrackingPeriodSection";
import { PolicySection } from "./form-offer/PolicySection";
import type { FormOfferProps } from "./form-offer/types";
import { READ_ONLY_NOTICE_CLASS } from "./form-offer/formOfferUi";
import { useOfferForm } from "./form-offer/useOfferForm";

/**
 * Edit form for one offer (brand programme). State, validation and the
 * per-section saves live in `useOfferForm`; each section renders from
 * `form-offer/`.
 */
const FormOffer = (props: FormOfferProps) => {
  const model = useOfferForm(props);
  const { openModal, offer, form, inBrand, pageLayout, canEdit } = model;

  if (!openModal) return null;

  return (
    <OfferFullscreenCardShell
      bare={pageLayout}
      afterHeader={
        <OfferFormSectionNav
          showReference={Boolean(offer)}
          showMedia={!inBrand && !pageLayout}
        />
      }
      header={<FormOfferHeader model={model} />}
    >
      <>
        {offer ? (
          <FormOfferBrandReferenceStrip
            offer={offer}
            form={form}
            pageLayout={pageLayout}
          />
        ) : null}

        {canEdit ? null : (
          <p role="note" className={READ_ONLY_NOTICE_CLASS}>
            Only a Super Admin can change this brand&apos;s details.
          </p>
        )}

        <BrandSection model={model} />

        {/* Cashback management, product types & upsize promotion */}
        <CashbackSection model={model} />

        {/* Upsize event — its own section, separate from Cashback Management */}
        <UpsizeSection model={model} />

        {/* Logos & media: on a brand's own page they are edited on its header. */}
        {!inBrand && !pageLayout ? <MediaSection model={model} /> : null}

        {/* Brand-level partner tracking (#1203/#1204) */}
        <TrackingSection model={model} />

        <TrackingPeriodSection model={model} />

        {/* Policy (T&C source) — read-only by default; per-section Edit/Save. */}
        <PolicySection model={model} />
      </>
    </OfferFullscreenCardShell>
  );
};

export default FormOffer;
