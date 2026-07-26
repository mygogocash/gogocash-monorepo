/**
 * Pure helpers for importing https://gogocash.gitbook.io/doc into Learn CMS.
 * Prefer GitBook API page trees (via GITBOOK_API_TOKEN); llms.txt remains a fallback.
 */

import type { GitbookApiPageNode } from './gitbookApi'
import { GITBOOK_SITE_URL } from './gitbookSpace'

export type GitbookLocale = 'en' | 'th'

export type ParsedGitbookEntry = {
  title: string
  /** Public URL on the published site (best-effort) */
  url: string
  /** Path after /doc/ */
  path: string
  /** Top-level section slug (first path segment) */
  categorySlug: string
  /** Display title for the category (top-level page title when known) */
  categoryTitle: string
  /** Public article slug (path with / → -) */
  articleSlug: string
  locale: GitbookLocale
  /** GitBook page id when imported via API (recovers Thai /undefined paths) */
  pageId?: string
  description?: string
  /** Skip only when there is no recoverable content key */
  skip: boolean
  skipReason?: string
}

const GITBOOK_DOC_PREFIX = `${GITBOOK_SITE_URL}/`

export function slugifySegment(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
}

export function pathFromGitbookUrl(url: string): string {
  const trimmed = url.trim()
  if (!trimmed.startsWith(GITBOOK_DOC_PREFIX) && !trimmed.startsWith('https://gogocash.gitbook.io/doc/')) {
    throw new Error(`Unexpected GitBook URL: ${url}`)
  }
  const rest = trimmed.replace(/^https:\/\/gogocash\.gitbook\.io\/doc\//, '')
  return rest.endsWith('.md') ? rest.slice(0, -3) : rest
}

export function inferLocale(path: string, title: string): GitbookLocale {
  const last = path.split('/').pop() ?? ''
  if (last === 'english' || last === 'en') return 'en'
  if (last === 'undefined' || title.trim() === 'ภาษาไทย') return 'th'
  if (/[\u0E00-\u0E7F]/.test(title) || /[\u0E00-\u0E7F]/.test(path)) return 'th'
  return 'en'
}

/** llms.txt-only: skip broken stubs when we cannot fetch by page id. */
export function shouldSkipGitbookPath(path: string): { skip: boolean; reason?: string } {
  if (!path) return { skip: true, reason: 'empty path' }
  if (path.endsWith('/undefined') || path === 'undefined') {
    return { skip: true, reason: 'broken GitBook locale stub (undefined.md) — use API import by pageId' }
  }
  return { skip: false }
}

function stripLocaleSegments(segments: string[], locale: GitbookLocale): string[] {
  const last = segments.at(-1)
  if (locale === 'en' && (last === 'english' || last === 'en')) {
    return segments.slice(0, -1)
  }
  if (locale === 'th' && last === 'undefined') {
    return segments.slice(0, -1)
  }
  return segments
}

export function articleSlugFromPath(path: string, locale: GitbookLocale): string {
  const segments = path.split('/').filter(Boolean)
  const cleaned = stripLocaleSegments(segments, locale)
  const base = cleaned.map(slugifySegment).filter(Boolean).join('-')
  if (locale === 'th' && !base.endsWith('-th')) return `${base}-th`
  return base || 'untitled'
}

export function categorySlugFromPath(path: string): string {
  const first = path.split('/').filter(Boolean)[0]
  return slugifySegment(first || 'uncategorized') || 'uncategorized'
}

export function categoryTitleFromSlug(slug: string): string {
  return slug
    .split('-')
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ')
}

export function displayTitleForPage(title: string, parentTitle: string | undefined, locale: GitbookLocale): string {
  const t = title.trim()
  if ((t === 'ภาษาไทย' || t === 'English' || t === 'english') && parentTitle) {
    return locale === 'th' ? `${parentTitle} (ภาษาไทย)` : `${parentTitle} (English)`
  }
  return t || parentTitle || 'Untitled'
}

function publicUrlForPath(path: string): string {
  const clean = path.replace(/\/undefined$/, '').replace(/\/$/, '')
  return `${GITBOOK_SITE_URL}/${clean}`
}

/**
 * Flatten GitBook API page tree into import entries.
 * Thai pages with slug/path `undefined` are kept when `pageId` is present.
 */
export function flattenGitbookApiPages(roots: GitbookApiPageNode[]): ParsedGitbookEntry[] {
  const entries: ParsedGitbookEntry[] = []

  const walk = (
    nodes: GitbookApiPageNode[],
    parentTitle: string | undefined,
    rootTitle: string | undefined,
    rootSlug: string | undefined,
  ) => {
    for (const node of nodes) {
      const path = String(node.path ?? node.slug ?? '').trim()
      if (!path || !node.id) continue

      const locale = inferLocale(path, node.title)
      const categorySlug = rootSlug
        ? slugifySegment(rootSlug) || categorySlugFromPath(path)
        : categorySlugFromPath(path)
      const categoryTitle =
        rootTitle?.trim() || categoryTitleFromSlug(categorySlug)
      const title = displayTitleForPage(node.title, parentTitle, locale)
      const articleSlug = articleSlugFromPath(path, locale)

      // Groups with only children still import if they have a document body later;
      // listPages returns type document for most sheets.
      entries.push({
        title,
        url: publicUrlForPath(path),
        path,
        categorySlug,
        categoryTitle,
        articleSlug,
        locale,
        pageId: node.id,
        description: node.description,
        skip: false,
      })

      if (Array.isArray(node.pages) && node.pages.length > 0) {
        const nextRootTitle = rootTitle ?? node.title
        const nextRootSlug = rootSlug ?? node.slug ?? path.split('/')[0]
        walk(node.pages, node.title, nextRootTitle, nextRootSlug)
      }
    }
  }

  walk(roots, undefined, undefined, undefined)
  return entries
}

/**
 * Parse GitBook llms.txt link lines (fallback when API token is unset):
 * `- [Title](https://gogocash.gitbook.io/doc/....md)`
 */
export function parseGitbookLlmsTxt(text: string): ParsedGitbookEntry[] {
  const entries: ParsedGitbookEntry[] = []
  const linkRe =
    /^\s*-\s+\[([^\]]+)\]\((https:\/\/gogocash\.gitbook\.io\/doc\/[^)\s]+\.md)\)/gm
  let match: RegExpExecArray | null
  while ((match = linkRe.exec(text)) !== null) {
    const title = match[1].trim()
    const url = match[2].trim()
    let path: string
    try {
      path = pathFromGitbookUrl(url)
    } catch {
      continue
    }
    const skipInfo = shouldSkipGitbookPath(path)
    const locale = inferLocale(path, title)
    const categorySlug = categorySlugFromPath(path)
    const articleSlug = articleSlugFromPath(path, locale)
    entries.push({
      title: displayTitleForPage(title, undefined, locale),
      url,
      path,
      categorySlug,
      categoryTitle: categoryTitleFromSlug(categorySlug),
      articleSlug,
      locale,
      skip: skipInfo.skip,
      skipReason: skipInfo.reason,
    })
  }
  return entries
}

/**
 * Promote broken Thai `/undefined` llms.txt entries when the published GitBook
 * MCP is available. The parent page supplies a descriptive title, while the
 * existing locale-aware slug helper already gives the article a stable `-th`
 * suffix.
 */
export function recoverGitbookMcpLocaleEntries(
  entries: ParsedGitbookEntry[],
): ParsedGitbookEntry[] {
  const byPath = new Map(entries.map((entry) => [entry.path, entry]))

  return entries.map((entry) => {
    if (
      !entry.skip ||
      entry.locale !== 'th' ||
      !entry.path.endsWith('/undefined')
    ) {
      return entry
    }

    const parentPath = entry.path.replace(/\/undefined$/, '')
    const parent = byPath.get(parentPath)

    return {
      ...entry,
      title: displayTitleForPage(entry.title, parent?.title, entry.locale),
      skip: false,
      skipReason: undefined,
    }
  })
}

/** Extract concatenated text content from a GitBook MCP SSE response. */
export function markdownFromGitbookMcpResponse(body: string): string {
  let sawDataEvent = false

  for (const line of body.split('\n')) {
    if (!line.startsWith('data:')) continue
    sawDataEvent = true

    const payload = JSON.parse(line.slice('data:'.length).trim()) as {
      error?: { message?: string }
      result?: {
        content?: Array<{ type?: string; text?: string }>
        isError?: boolean
      }
    }

    if (payload.error?.message) {
      throw new Error(`GitBook MCP error: ${payload.error.message}`)
    }

    if (!payload.result) continue

    const markdown = payload.result?.content
      ?.filter((item) => item.type === 'text' && item.text)
      .map((item) => item.text)
      .join('\n\n')
      .trim()

    if (payload.result?.isError || !markdown) {
      throw new Error('GitBook MCP returned no page content')
    }

    return markdown
  }

  throw new Error(
    sawDataEvent
      ? 'GitBook MCP returned no page content'
      : 'GitBook MCP returned no data event',
  )
}

/** Strip leading H1 that duplicates the title; keep remaining markdown. */
export function normalizeGitbookMarkdown(markdown: string, title: string): string {
  const lines = markdown.replace(/\r\n/g, '\n').split('\n')
  if (lines[0]?.startsWith('# ')) {
    const h1 = lines[0].slice(2).trim()
    if (!title || h1.toLowerCase() === title.toLowerCase() || h1.length > 0) {
      lines.shift()
      while (lines[0] === '') lines.shift()
    }
  }
  return lines.join('\n').trim()
}

export function hubDescFromMarkdown(markdown: string, max = 180): string {
  const plain = markdown
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/!\[[^\]]*\]\([^)]+\)/g, ' ')
    .replace(/\[[^\]]*\]\([^)]+\)/g, ' ')
    .replace(/[#>*_`~-]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  if (plain.length <= max) return plain
  return `${plain.slice(0, max - 1).trimEnd()}…`
}
