import type { MetadataRoute } from 'next'

import { learnPublicOrigin } from '@/lib/learnContent'

export default function robots(): MetadataRoute.Robots {
  return {
    rules: {
      userAgent: '*',
      allow: '/',
      disallow: ['/admin/', '/api/', '/auth/', '/graphql-playground/'],
    },
    sitemap: `${learnPublicOrigin()}/sitemap.xml`,
  }
}
