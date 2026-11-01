import BrandParentsListClient from "@/components/brand/BrandParentsListClient";
import { isAdminDesignMixOn } from "@/config/adminDesignMix";
import {
  awaitPageDynamicProps,
  type DefaultAppPageProps,
} from "@/lib/nextAppPageProps";
import NoOfferBrandsPage from "@/redesign/no-offer-brands/NoOfferBrandsPage";

export default async function BrandParentsPage(props: DefaultAppPageProps) {
  await awaitPageDynamicProps(props);
  // Redesign page 30 (#4217), behind NEXT_PUBLIC_ADMIN_DESIGN_MIX=no-offer-brands.
  if (isAdminDesignMixOn("no-offer-brands")) return <NoOfferBrandsPage />;
  return <BrandParentsListClient />;
}
