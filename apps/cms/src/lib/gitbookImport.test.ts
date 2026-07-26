import { describe, expect, it } from 'vitest'

import {
  articleSlugFromPath,
  categorySlugFromPath,
  displayTitleForPage,
  flattenGitbookApiPages,
  hubDescFromMarkdown,
  inferLocale,
  markdownFromGitbookMcpResponse,
  parseGitbookLlmsTxt,
  pathFromGitbookUrl,
  recoverGitbookMcpLocaleEntries,
  shouldSkipGitbookPath,
  slugifySegment,
} from './gitbookImport'

describe('gitbookImport', () => {
  it('slugifySegment > given spaced title > then kebab-cases', () => {
    expect(slugifySegment('Learn Center')).toBe('learn-center')
  })

  it('pathFromGitbookUrl > given .md url > then strips prefix and extension', () => {
    expect(
      pathFromGitbookUrl(
        'https://gogocash.gitbook.io/doc/learn-center/how-to-register.md',
      ),
    ).toBe('learn-center/how-to-register')
  })

  it('shouldSkipGitbookPath > given undefined stub without API > then skips', () => {
    expect(shouldSkipGitbookPath('learn-center/how-to-register/undefined').skip).toBe(
      true,
    )
  })

  it('inferLocale > given ภาษาไทย title > then th', () => {
    expect(inferLocale('learn-center/how-to-register/undefined', 'ภาษาไทย')).toBe('th')
  })

  it('articleSlugFromPath > given nested en path > then drops english segment', () => {
    expect(articleSlugFromPath('learn-center/how-to-register/english', 'en')).toBe(
      'learn-center-how-to-register',
    )
  })

  it('articleSlugFromPath > given undefined th path > then strips undefined and suffixes -th', () => {
    expect(
      articleSlugFromPath(
        'promotion-campaign/gogocash-quest-and-leaderboard-campaign-mechanics-06-2026/undefined',
        'th',
      ),
    ).toBe('promotion-campaign-gogocash-quest-and-leaderboard-campaign-mechanics-06-2026-th')
  })

  it('categorySlugFromPath > given nested path > then first segment', () => {
    expect(categorySlugFromPath('promo-code/shopee-exclusive-coupon')).toBe('promo-code')
  })

  it('displayTitleForPage > given ภาษาไทย child > then uses parent title', () => {
    expect(
      displayTitleForPage('ภาษาไทย', 'GoGoCash Quest (06/2026)', 'th'),
    ).toBe('GoGoCash Quest (06/2026) (ภาษาไทย)')
  })

  it('flattenGitbookApiPages > keeps Thai undefined paths when pageId present', () => {
    const entries = flattenGitbookApiPages([
      {
        id: 'root1',
        title: 'Learn Center',
        path: 'learn-center',
        slug: 'learn-center',
        pages: [
          {
            id: 'reg',
            title: 'How to register?',
            path: 'learn-center/how-to-register',
            slug: 'how-to-register',
            pages: [
              {
                id: 'th1',
                title: 'ภาษาไทย',
                path: 'learn-center/how-to-register/undefined',
                slug: 'undefined',
                pages: [],
              },
              {
                id: 'en1',
                title: 'English',
                path: 'learn-center/how-to-register/english',
                slug: 'english',
                pages: [],
              },
            ],
          },
        ],
      },
    ])
    expect(entries.every((e) => !e.skip)).toBe(true)
    const th = entries.find((e) => e.pageId === 'th1')
    expect(th?.locale).toBe('th')
    expect(th?.articleSlug).toBe('learn-center-how-to-register-th')
    expect(th?.categoryTitle).toBe('Learn Center')
    expect(entries.find((e) => e.pageId === 'en1')?.articleSlug).toBe(
      'learn-center-how-to-register',
    )
  })

  it('parseGitbookLlmsTxt > given sample index > then extracts entries and skips stubs', () => {
    const sample = `
# GoGoCash
- [About Us](https://gogocash.gitbook.io/doc/about-us.md)
- [How to register?](https://gogocash.gitbook.io/doc/learn-center/how-to-register.md)
- [ภาษาไทย](https://gogocash.gitbook.io/doc/learn-center/how-to-register/undefined.md)
- [English](https://gogocash.gitbook.io/doc/learn-center/how-to-register/english.md)
`
    const entries = parseGitbookLlmsTxt(sample)
    expect(entries).toHaveLength(4)
    expect(entries.filter((e) => e.skip)).toHaveLength(1)
    expect(entries.find((e) => e.path === 'about-us')?.categorySlug).toBe('about-us')
  })

  it('recoverGitbookMcpLocaleEntries > given undefined Thai child > then restores it with parent title', () => {
    const entries = parseGitbookLlmsTxt(`
- [How to register?](https://gogocash.gitbook.io/doc/learn-center/how-to-register.md)
- [ภาษาไทย](https://gogocash.gitbook.io/doc/learn-center/how-to-register/undefined.md)
`)
    const recovered = recoverGitbookMcpLocaleEntries(entries)
    const thai = recovered.find((entry) => entry.locale === 'th')

    expect(thai?.skip).toBe(false)
    expect(thai?.title).toBe('How to register? (ภาษาไทย)')
    expect(thai?.articleSlug).toBe('learn-center-how-to-register-th')
  })

  it('markdownFromGitbookMcpResponse > given SSE tool result > then returns markdown', () => {
    const body = [
      'event: message',
      `data: ${JSON.stringify({
        method: 'notifications/progress',
        params: { progress: 1 },
      })}`,
      'event: message',
      `data: ${JSON.stringify({
        result: {
          content: [{ type: 'text', text: '# ภาษาไทย\n\nเนื้อหา' }],
        },
        jsonrpc: '2.0',
        id: 1,
      })}`,
    ].join('\n')

    expect(markdownFromGitbookMcpResponse(body)).toBe('# ภาษาไทย\n\nเนื้อหา')
  })

  it('hubDescFromMarkdown > given long body > then truncates', () => {
    const desc = hubDescFromMarkdown(`${'word '.repeat(80)}`, 40)
    expect(desc.length).toBeLessThanOrEqual(40)
    expect(desc.endsWith('…')).toBe(true)
  })
})
