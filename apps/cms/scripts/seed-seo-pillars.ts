/**
 * Upsert bilingual SEO pillar Learn articles into Payload.
 *
 * Usage:
 *   DATABASE_URI=… PAYLOAD_SECRET=… npm run seed:seo-pillars -w @gogocash/cms
 *   DRY_RUN=1 … — print only
 *   PUBLISH=1 … — publish on upsert (default draft)
 */

import 'dotenv/config'

import { getPayload } from 'payload'

import config from '../src/payload.config'
import {
  SEO_PILLAR_ARTICLES,
  SEO_PILLAR_CATEGORY,
} from '../src/lib/seoPillars'

async function main() {
  const dryRun = process.env.DRY_RUN === '1'
  const publish = process.env.PUBLISH === '1'

  if (dryRun) {
    console.log(
      `DRY_RUN · ${SEO_PILLAR_ARTICLES.length} articles · category ${SEO_PILLAR_CATEGORY.slug}`,
    )
    for (const article of SEO_PILLAR_ARTICLES) {
      console.log(`  - [${article.locale}] https://learn.gogocash.co/${article.slug} · ${article.title}`)
    }
    return
  }

  const payload = await getPayload({ config })

  const existingCat = await payload.find({
    collection: 'learn-categories',
    where: { slug: { equals: SEO_PILLAR_CATEGORY.slug } },
    limit: 1,
    overrideAccess: true,
  })

  let categoryId: string | number
  if (existingCat.docs[0]) {
    const updated = await payload.update({
      collection: 'learn-categories',
      id: existingCat.docs[0].id,
      data: {
        title: SEO_PILLAR_CATEGORY.title,
        description: SEO_PILLAR_CATEGORY.description,
        order: SEO_PILLAR_CATEGORY.order,
      },
      overrideAccess: true,
    })
    categoryId = updated.id
  } else {
    const created = await payload.create({
      collection: 'learn-categories',
      data: {
        slug: SEO_PILLAR_CATEGORY.slug,
        title: SEO_PILLAR_CATEGORY.title,
        description: SEO_PILLAR_CATEGORY.description,
        order: SEO_PILLAR_CATEGORY.order,
      },
      overrideAccess: true,
    })
    categoryId = created.id
  }

  let upserted = 0
  for (const article of SEO_PILLAR_ARTICLES) {
    const existing = await payload.find({
      collection: 'learn-articles',
      where: { slug: { equals: article.slug } },
      limit: 1,
      overrideAccess: true,
    })

    const data = {
      title: article.title,
      slug: article.slug,
      metaTitle: article.metaTitle,
      metaDescription: article.metaDescription,
      hubDesc: article.hubDesc,
      content: article.content,
      category: categoryId,
      locale: article.locale,
      order: article.order,
      featured: article.featured,
      ...(publish ? { _status: 'published' as const } : {}),
    }

    if (existing.docs[0]) {
      await payload.update({
        collection: 'learn-articles',
        id: existing.docs[0].id,
        data,
        overrideAccess: true,
      })
    } else {
      await payload.create({
        collection: 'learn-articles',
        data,
        overrideAccess: true,
      })
    }
    upserted += 1
    console.log(`upserted [${article.locale}] ${article.slug}`)
  }

  console.log(`Done · ${upserted} SEO pillar articles · category id ${categoryId}`)
  process.exit(0)
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
