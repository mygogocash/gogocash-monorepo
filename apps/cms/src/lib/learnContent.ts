import { cache } from 'react'

import type { LearnArticle, LearnCategory } from '../payload-types'

const DEFAULT_LEARN_ORIGIN = 'https://learn.gogocash.co'
const MAX_PUBLIC_ARTICLES = 500
const UNSAFE_LINK_PROTOCOL = /^(?:data|javascript|vbscript):/iu
const UNDEFINED_ANCHOR =
  /(?:<a\b[^>]*(?:href\s*=\s*["']?#undefined["']?|id\s*=\s*["']?undefined["']?)[^>]*>\s*<\/a>|&lt;a\b[\s\S]*?(?:#undefined|id=(?:&quot;|["'])?undefined)[\s\S]*?&gt;\s*&lt;\/a&gt;)/giu
const MALFORMED_UNDEFINED_ANCHOR =
  /(?:<a\b(?=[^\n]{0,320}\bundefined\b)[^\n]{0,320}(?:<\/a\s*>?|$)|&lt;a\b(?=[^\n]{0,320}\bundefined\b)[^\n]{0,320}(?:&lt;\/a&gt;|$))/giu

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
  const normalized = normalizeLearnMarkdown(content)
  const thaiCharacters = normalized.match(/[\u0E00-\u0E7F]/gu)?.length ?? 0
  const words = normalized
    .replace(/[\u0E00-\u0E7F]/gu, ' ')
    .trim()
    .split(/\s+/u)
    .filter(Boolean).length
  return Math.max(1, Math.ceil((words + thaiCharacters / 4) / 220))
}

export type LearnHeading = {
  depth: 2 | 3
  id: string
  label: string
}

function plainHeadingLabel(value: string): string {
  return value
    .replace(/!\[([^\]]*)\]\([^)]*\)/gu, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/gu, '$1')
    .replace(/[*_~`]/gu, '')
    .replace(/<[^>]+>/gu, '')
    .replace(/\s+/gu, ' ')
    .trim()
}

export function learnHeadingId(value: string): string {
  const ascii = plainHeadingLabel(value)
    .normalize('NFKD')
    .toLowerCase()
    .replace(/[\u0300-\u036f]/gu, '')
    .replace(/[^\p{Letter}\p{Number}]+/gu, '-')
    .replace(/^-+|-+$/gu, '')
  return ascii || 'section'
}

export function extractLearnHeadings(content: string): LearnHeading[] {
  const seen = new Map<string, number>()
  const headings: LearnHeading[] = []
  let fence: { character: '`' | '~'; length: number } | null = null

  for (const line of normalizeLearnMarkdown(content).split('\n')) {
    const fenceMatch = /^ {0,3}(`{3,}|~{3,})/u.exec(line)
    if (fenceMatch) {
      const marker = fenceMatch[1]
      const character = marker[0] as '`' | '~'

      if (!fence) {
        fence = { character, length: marker.length }
      } else if (character === fence.character && marker.length >= fence.length) {
        fence = null
      }
      continue
    }
    if (fence) continue

    const match = /^(#{2,3})\s+(.+?)\s*#*\s*$/u.exec(line.trim())
    if (!match) continue
    const label = plainHeadingLabel(match[2])
    if (!label) continue
    const base = learnHeadingId(label)
    const count = (seen.get(base) ?? 0) + 1
    seen.set(base, count)
    headings.push({
      depth: match[1].length as 2 | 3,
      id: count === 1 ? base : `${base}-${count}`,
      label,
    })
  }

  return headings
}

/**
 * GitBook occasionally emits empty anchors with an `undefined` fragment beside
 * headings. Remove those source artefacts before Markdown parsing and turn
 * broken `#undefined` links back into readable text.
 */
export function normalizeLearnMarkdown(content: string, title?: string): string {
  const withoutArtifacts = content
    .replace(/\r\n?/gu, '\n')
    .replace(UNDEFINED_ANCHOR, '')
    .replace(MALFORMED_UNDEFINED_ANCHOR, '')
    .replace(/\[([^\]]+)\]\(\s*#undefined(?:\s+["'][^"']*["'])?\s*\)/giu, '$1')
    .replace(/\]\(\s*(?:javascript|data|vbscript):[^)]*\)/giu, '](#)')
    .replace(/[ \t]+\n/gu, '\n')
    .replace(/\n{3,}/gu, '\n\n')
    .trim()

  return title ? stripLeadingMarkdownTitle(withoutArtifacts, title) : withoutArtifacts
}

/**
 * Hub descriptions and metadata bypass ReactMarkdown, so normalize them into
 * plain text before they reach cards, article intros, or JSON-LD.
 */
export function normalizeLearnSummary(value: string | null | undefined): string {
  return normalizeLearnMarkdown(value ?? '')
    .replace(/<[^>]*>/gu, ' ')
    .replace(/&lt;[^&]*?&gt;/giu, ' ')
    .replace(/&(?:nbsp|#160);/giu, ' ')
    .replace(/\s+/gu, ' ')
    .trim()
}

export function safeLearnHref(href: string | undefined): string | null {
  const value = href?.trim()
  if (!value || value === '#' || /^#?undefined$/iu.test(value)) return null
  if (UNSAFE_LINK_PROTOCOL.test(value)) return null
  if (
    value.startsWith('/') ||
    value.startsWith('#') ||
    value.startsWith('mailto:') ||
    value.startsWith('https://') ||
    value.startsWith('http://')
  ) {
    return value
  }
  return null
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
