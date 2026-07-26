import { cache } from 'react'

import type { LearnArticle, LearnCategory } from '../payload-types'

const DEFAULT_LEARN_ORIGIN = 'https://learn.gogocash.co'
const MAX_PUBLIC_ARTICLES = 500

export type LearnSection = {
  category: LearnCategory | null
  articles: LearnArticle[]
}

export function learnPublicOrigin(): string {
  const configured = process.env.PAYLOAD_PUBLIC_SERVER_URL?.trim()
  if (!configured) return DEFAULT_LEARN_ORIGIN

  try {
    return new URL(configured).origin
  } catch {
    return DEFAULT_LEARN_ORIGIN
  }
}

function encodeSlug(slug: string): string {
  return slug
    .split('/')
    .filter(Boolean)
    .map((segment) => encodeURIComponent(segment))
    .join('/')
}

export function canonicalLearnArticleUrl(slug: string): string {
  return `${learnPublicOrigin()}/${encodeSlug(slug)}`
}

export function learnArticleHref(slug: string): string {
  return `/${encodeSlug(slug)}`
}

export function learnArticleCategory(article: LearnArticle): LearnCategory | null {
  return typeof article.category === 'object' ? article.category : null
}

function compareArticles(left: LearnArticle, right: LearnArticle): number {
  return left.order - right.order || left.title.localeCompare(right.title)
}

export function groupLearnArticles(articles: LearnArticle[]): LearnSection[] {
  const sections = new Map<string, LearnSection>()
  const uncategorized: LearnArticle[] = []

  for (const article of [...articles].sort(compareArticles)) {
    const category = learnArticleCategory(article)
    if (!category) {
      uncategorized.push(article)
      continue
    }

    const section = sections.get(category.slug)
    if (section) {
      section.articles.push(article)
    } else {
      sections.set(category.slug, { category, articles: [article] })
    }
  }

  const categorized = [...sections.values()].sort(
    (left, right) =>
      (left.category?.order ?? 0) - (right.category?.order ?? 0) ||
      (left.category?.title ?? '').localeCompare(right.category?.title ?? ''),
  )

  if (uncategorized.length > 0) {
    categorized.push({ category: null, articles: uncategorized })
  }

  return categorized
}

export function stripLeadingMarkdownTitle(content: string, title: string): string {
  const normalized = content.trim()
  const lines = normalized.split('\n')
  const firstLine = lines[0]?.trim()
  if (!firstLine?.startsWith('# ')) return normalized

  const markdownTitle = firstLine.slice(2).trim()
  if (markdownTitle.localeCompare(title.trim(), undefined, { sensitivity: 'base' }) !== 0) {
    return normalized
  }

  return lines.slice(1).join('\n').trim()
}

export function learnReadingMinutes(content: string): number {
  const words = content.trim().split(/\s+/u).filter(Boolean).length
  return Math.max(1, Math.ceil(words / 220))
}

async function getCmsPayload() {
  const [{ getPayload }, { default: config }] = await Promise.all([
    import('payload'),
    import('../payload.config'),
  ])
  return getPayload({ config })
}

async function loadPublishedLearnArticles(): Promise<LearnArticle[]> {
  const payload = await getCmsPayload()
  const result = await payload.find({
    collection: 'learn-articles',
    depth: 1,
    draft: false,
    limit: MAX_PUBLIC_ARTICLES,
    overrideAccess: false,
    sort: 'order',
    where: {
      _status: {
        equals: 'published',
      },
    },
  })

  return result.docs.filter((article) => article._status === 'published')
}

async function loadPublishedLearnArticle(slug: string): Promise<LearnArticle | null> {
  const payload = await getCmsPayload()
  const result = await payload.find({
    collection: 'learn-articles',
    depth: 1,
    draft: false,
    limit: 1,
    overrideAccess: false,
    where: {
      and: [
        {
          slug: {
            equals: slug,
          },
        },
        {
          _status: {
            equals: 'published',
          },
        },
      ],
    },
  })

  const article = result.docs[0]
  return article?._status === 'published' ? article : null
}

export const getPublishedLearnArticles = cache(loadPublishedLearnArticles)
export const getPublishedLearnArticle = cache(loadPublishedLearnArticle)
