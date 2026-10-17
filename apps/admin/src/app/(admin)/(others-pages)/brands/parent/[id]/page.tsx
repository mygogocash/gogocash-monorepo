import BrandParentDetailClient from "@/components/brand/BrandParentDetailClient";

type PageProps = {
  params: Promise<{ id: string }>;
};

export default async function BrandParentDetailPage(props: PageProps) {
  const { id } = await props.params;
  return <BrandParentDetailClient brandId={id} />;
}
