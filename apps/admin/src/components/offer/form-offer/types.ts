import { Offer, OfferRequestForm } from "@/types/api";

export interface FormOfferProps {
  fetchOffers: () => void;
  openModal: boolean | Offer;
  setOpenModal: React.Dispatch<React.SetStateAction<boolean | Offer>>;
  form: OfferRequestForm;
  setForm: React.Dispatch<React.SetStateAction<OfferRequestForm>>;
  isLoading: boolean;
  setIsLoading: React.Dispatch<React.SetStateAction<boolean>>;
  /**
   * Set when this programme is grouped under a brand. Name, brand category,
   * tags, Top Brands and Platform brand are then edited once on that brand
   * page, so this section keeps only the Live switch and the lookup slug.
   */
  brandContext?: { brandName: string; country: string; href: string };
  /**
   * The form is the page itself (a brand's own page): no Edit offer frame,
   * and each section is a card on the page.
   */
  pageLayout?: boolean;
  /**
   * Whether this admin may change the brand. Every section saves through
   * `PATCH /admin/update-offer/:id`, which the API allows for superadmin only,
   * so callers pass `meetsApiRoleFloor(apiRole, "superadmin")`. When false the
   * section Edit buttons are hidden. Defaults to true.
   */
  canEdit?: boolean;
}
