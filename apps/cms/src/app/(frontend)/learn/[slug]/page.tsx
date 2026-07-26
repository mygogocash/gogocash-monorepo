import { redirect } from 'next/navigation'

type LegacyArticlePageProps = {
  params: Promise<{ slug: string }>
}

export default async function LegacyLearnArticlePage({ params }: LegacyArticlePageProps) {
  const { slug } = await params
  redirect(`/${encodeURIComponent(slug)}`)
}
