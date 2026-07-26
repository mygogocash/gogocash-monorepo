/**
 * Import GoGoCash GitBook space into Payload learn-* collections.
 *
 * Primary source: GitBook API (listPages + getPageById markdown)
 *   Requires GITBOOK_API_TOKEN — preserves stable page ids and can read all
 *   content available to that GitBook user.
 * Fallback: public llms.txt index + published GitBook MCP for `/undefined`
 * Thai pages. Set GITBOOK_MCP_DISABLED=1 to retain the legacy skip behavior.
 *
 * Usage:
 *   GITBOOK_API_TOKEN=… npm run seed:learn-from-gitbook -w @gogocash/cms
 *   DRY_RUN=1 GITBOOK_API_TOKEN=… npm run seed:learn-from-gitbook -w @gogocash/cms
 *   PUBLISH=1 …  — publish on upsert (default draft)
 *
 * Space defaults: see src/lib/gitbookSpace.ts (org XBOW0lbQBGPONEGmpmFV / space W1hAeEGPXD0ZWI9rIIBz)
 */

import 'dotenv/config'

import { getPayload } from 'payload'

import config from '../src/payload.config'
import { fetchGitbookPageMarkdown, listGitbookSpacePages } from '../src/lib/gitbookApi'
import {
  categoryTitleFromSlug,
  flattenGitbookApiPages,
  hubDescFromMarkdown,
  markdownFromGitbookMcpResponse,
  normalizeGitbookMarkdown,
  parseGitbookLlmsTxt,
  recoverGitbookMcpLocaleEntries,
  type ParsedGitbookEntry,
} from '../src/lib/gitbookImport'
import { GITBOOK_SITE_URL, resolveGitbookSpaceId } from '../src/lib/gitbookSpace'

const DEFAULT_LLMS = `${GITBOOK_SITE_URL}/llms.txt`
const DEFAULT_MCP = `${GITBOOK_SITE_URL}/~gitbook/mcp`
type ImportSource = 'api' | 'llms' | 'llms-mcp'

async function fetchText(url: string): Promise<string> {
  const res = await fetch(url, {
    headers: { Accept: 'text/plain, text/markdown, */*' },
  })
  if (!res.ok) {
    throw new Error(`Fetch failed ${res.status} for ${url}`)
  }
  return res.text()
}

async function loadEntries(): Promise<{
  source: ImportSource
  entries: ParsedGitbookEntry[]
}> {
  if (process.env.GITBOOK_API_TOKEN?.trim()) {
    const spaceId = resolveGitbookSpaceId()
    console.log(`GitBook API · space ${spaceId}`)
    const tree = await listGitbookSpacePages(spaceId)
    return { source: 'api', entries: flattenGitbookApiPages(tree) }
  }

  const llmsUrl = process.env.GITBOOK_LLMS_URL || DEFAULT_LLMS
  console.log(`GITBOOK_API_TOKEN unset — falling back to ${llmsUrl}`)
  const llms = await fetchText(llmsUrl)
  const entries = parseGitbookLlmsTxt(llms)

  if (process.env.GITBOOK_MCP_DISABLED === '1') {
    return { source: 'llms', entries }
  }

  const recovered = recoverGitbookMcpLocaleEntries(entries)
  const recoveredCount = recovered.filter(
    (entry, index) => entries[index]?.skip && !entry.skip,
  ).length
  console.log(
    `GitBook MCP fallback · ${process.env.GITBOOK_MCP_URL || DEFAULT_MCP} · recover ${recoveredCount}`,
  )
  return { source: 'llms-mcp', entries: recovered }
}

async function upsertCategory(
  payload: Awaited<ReturnType<typeof getPayload>>,
  slug: string,
  title: string,
  order: number,
) {
  const existing = await payload.find({
    collection: 'learn-categories',
    where: { slug: { equals: slug } },
    limit: 1,
    overrideAccess: true,
  })
  const data = {
    slug,
    title: title || categoryTitleFromSlug(slug),
    order,
    description: `Imported from GitBook · ${title || slug}`,
  }
  if (existing.docs[0]) {
    await payload.update({
      collection: 'learn-categories',
      id: existing.docs[0].id,
      data,
      overrideAccess: true,
    })
    return String(existing.docs[0].id)
  }
  const created = await payload.create({
    collection: 'learn-categories',
    data,
    overrideAccess: true,
  })
  return String(created.id)
}

async function upsertArticle(
  payload: Awaited<ReturnType<typeof getPayload>>,
  entry: ParsedGitbookEntry,
  categoryId: string,
  markdown: string,
  order: number,
  publish: boolean,
) {
  const body = normalizeGitbookMarkdown(markdown, entry.title)
  const hubDesc =
    entry.description?.trim() || hubDescFromMarkdown(body)
  const data = {
    title: entry.title,
    slug: entry.articleSlug,
    metaTitle: entry.title,
    metaDescription: hubDesc,
    hubDesc,
    content: body || entry.title,
    category: categoryId,
    locale: entry.locale,
    order,
    featured: false,
    gitbookPath: entry.path,
    gitbookPageId: entry.pageId || undefined,
    ...(publish ? { _status: 'published' as const } : { _status: 'draft' as const }),
  }

  // Prefer stable GitBook page id when re-importing
  if (entry.pageId) {
    const byPage = await payload.find({
      collection: 'learn-articles',
      where: { gitbookPageId: { equals: entry.pageId } },
      limit: 1,
      overrideAccess: true,
      draft: true,
    })
    if (byPage.docs[0]) {
      await payload.update({
        collection: 'learn-articles',
        id: byPage.docs[0].id,
        data,
        overrideAccess: true,
        draft: !publish,
      })
      return 'updated' as const
    }
  }

  const existing = await payload.find({
    collection: 'learn-articles',
    where: { slug: { equals: entry.articleSlug } },
    limit: 1,
    overrideAccess: true,
    draft: true,
  })

  if (existing.docs[0]) {
    await payload.update({
      collection: 'learn-articles',
      id: existing.docs[0].id,
      data,
      overrideAccess: true,
      draft: !publish,
    })
    return 'updated' as const
  }

  await payload.create({
    collection: 'learn-articles',
    data,
    overrideAccess: true,
    draft: !publish,
  })
  return 'created' as const
}

async function fetchGitbookMcpPage(url: string): Promise<string> {
  const endpoint = process.env.GITBOOK_MCP_URL || DEFAULT_MCP
  const res = await fetch(endpoint, {
    method: 'POST',
    headers: {
      Accept: 'application/json, text/event-stream',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: `import-${Date.now()}`,
      method: 'tools/call',
      params: {
        name: 'getPage',
        arguments: {
          url: url.replace(/\.md$/, ''),
        },
      },
    }),
  })
  if (!res.ok) {
    throw new Error(`GitBook MCP failed ${res.status} for ${url}`)
  }
  return markdownFromGitbookMcpResponse(await res.text())
}

async function resolveMarkdown(
  entry: ParsedGitbookEntry,
  source: ImportSource,
): Promise<string> {
  if (source === 'api' && entry.pageId) {
    const page = await fetchGitbookPageMarkdown(entry.pageId)
    return page.markdown
  }
  if (source === 'llms-mcp' && entry.path.endsWith('/undefined')) {
    return fetchGitbookMcpPage(entry.url)
  }
  return fetchText(entry.url.endsWith('.md') ? entry.url : `${entry.url}.md`)
}

async function main() {
  const dryRun = process.env.DRY_RUN === '1'
  const publish = process.env.PUBLISH === '1'

  if (!dryRun) {
    if (!process.env.PAYLOAD_SECRET) {
      throw new Error('PAYLOAD_SECRET is required')
    }
    if (!process.env.DATABASE_URI && !process.env.DATABASE_URL) {
      throw new Error('DATABASE_URI (or DATABASE_URL) is required')
    }
  } else if (process.env.GITBOOK_API_TOKEN?.trim()) {
    // dry-run API path only needs the token
  }

  const { source, entries } = await loadEntries()
  const actionable = entries.filter((e) => !e.skip)
  const skipped = entries.filter((e) => e.skip)

  console.log(
    `Source=${source} · pages ${entries.length} · import ${actionable.length} · skip ${skipped.length}`,
  )
  for (const s of skipped.slice(0, 12)) {
    console.log(`  skip ${s.path}: ${s.skipReason}`)
  }

  const thaiViaApi = actionable.filter((e) => e.locale === 'th' && e.pageId).length
  if (source === 'api') {
    console.log(`Thai pages recoverable via pageId: ${thaiViaApi}`)
  }

  const categoryMeta = new Map<string, { title: string; order: number }>()
  for (const e of actionable) {
    if (!categoryMeta.has(e.categorySlug)) {
      categoryMeta.set(e.categorySlug, {
        title: e.categoryTitle,
        order: categoryMeta.size,
      })
    }
  }

  if (dryRun) {
    console.log(
      'DRY_RUN=1 — categories:',
      [...categoryMeta.entries()].map(([slug, m]) => `${slug}(${m.title})`).join(', '),
    )
    console.log(
      'Sample:',
      actionable
        .slice(0, 8)
        .map((e) => `${e.articleSlug}[${e.locale}]${e.pageId ? `#${e.pageId.slice(0, 6)}` : ''}`)
        .join(', '),
    )
    return
  }

  const payload = await getPayload({ config })
  const categoryIds = new Map<string, string>()

  for (const [slug, meta] of categoryMeta) {
    const id = await upsertCategory(payload, slug, meta.title, meta.order)
    categoryIds.set(slug, id)
    console.log(`category ${slug} (${meta.title}) → ${id}`)
  }

  let created = 0
  let updated = 0
  let failed = 0

  for (let i = 0; i < actionable.length; i++) {
    const entry = actionable[i]
    const categoryId = categoryIds.get(entry.categorySlug)
    if (categoryId == null) {
      failed++
      continue
    }
    try {
      const markdown = await resolveMarkdown(entry, source)
      const result = await upsertArticle(
        payload,
        entry,
        categoryId,
        markdown,
        i,
        publish,
      )
      if (result === 'created') created++
      else updated++
      console.log(`${result} ${entry.articleSlug} (${entry.locale})`)
    } catch (err) {
      failed++
      console.error(`fail ${entry.articleSlug}:`, err)
    }
  }

  console.log(`Done. created=${created} updated=${updated} failed=${failed} publish=${publish}`)
  process.exit(failed > 0 ? 1 : 0)
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
