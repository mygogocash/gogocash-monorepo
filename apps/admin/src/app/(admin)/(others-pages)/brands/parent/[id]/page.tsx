import BrandParentDetailClient from "@/components/brand/BrandParentDetailClient";
import { isAdminDesignMixOn } from "@/config/adminDesignMix";
import {
  awaitPageDynamicProps,
  type DefaultAppPageProps,
} from "@/lib/nextAppPageProps";
import NoOfferBrandsPage from "@/redesign/no-offer-brands/NoOfferBrandsPage";

type PageProps = DefaultAppPageProps & {
  params: Promise<{ id: string }>;
};

export default async function BrandParentDetailPage(props: PageProps) {
  await awaitPageDynamicProps(props);
  const { id } = await props.params;
  // Redesign page 30 (#4217): open Link a program for this parent.
  if (isAdminDesignMixOn("no-offer-brands")) {
    return <NoOfferBrandsPage initialLinkBrandId={id} />;
  }
  return <BrandParentDetailClient brandId={id} />;
}
