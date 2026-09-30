import type { FormOfferProps } from "./types";
import { useOfferFormCore } from "./useOfferFormCore";
import { useOfferCommission } from "./useOfferCommission";
import { useProductTypeDraft } from "./useProductTypeDraft";
import { usePolicyEditor } from "./usePolicyEditor";
import { useTrackingPeriodEditor } from "./useTrackingPeriodEditor";
import { useMediaEditor } from "./useMediaEditor";
import { useTrackingEditor } from "./useTrackingEditor";
import { useBrandEditor } from "./useBrandEditor";
import { useCashbackEditor } from "./useCashbackEditor";
import { useUpsizeEditor } from "./useUpsizeEditor";

/**
 * All of FormOffer's state, derived values and section save handlers.
 *
 * Composes one hook per concern in a fixed order (core first, then the section
 * editors that read it) and returns them as a single flat model that the
 * section components destructure.
 */
export function useOfferForm(props: FormOfferProps) {
  const core = useOfferFormCore(props);
  const commission = useOfferCommission(core);
  const productTypes = useProductTypeDraft(core);
  const policy = usePolicyEditor(core);
  const trackingPeriod = useTrackingPeriodEditor(core);
  const media = useMediaEditor(core);
  const tracking = useTrackingEditor(core);
  const brand = useBrandEditor(core);
  const cashback = useCashbackEditor({ ...core, ...commission });
  const upsize = useUpsizeEditor({ ...core, ...commission });
  return {
    canEdit: props.canEdit ?? true,
    ...core,
    ...commission,
    ...productTypes,
    ...policy,
    ...trackingPeriod,
    ...media,
    ...tracking,
    ...brand,
    ...cashback,
    ...upsize,
  };
}

export type OfferFormModel = ReturnType<typeof useOfferForm>;
