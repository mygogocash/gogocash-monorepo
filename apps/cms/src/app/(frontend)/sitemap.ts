import type { MetadataRoute } from 'next'

import {
  canonicalLearnArticleUrl,
  getPublishedLearnArticles,
  learnPublicOrigin,
} from '@/lib/learnContent'

export const dynamic = 'force-dynamic'

export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const articles = await getPublishedLearnArticles()

  return [
    {
      url: learnPublicOrigin(),
      changeFrequency: 'daily',
      priority: 1,
    },
    ...articles.map((article) => ({
      url: canonicalLearnArticleUrl(article.slug),
      lastModified: article.updatedAt,
      changeFrequency: 'weekly' as const,
      priority: article.featured ? 0.9 : 0.7,
    })),
  ]
}
