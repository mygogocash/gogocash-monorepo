import { describe, expect, it } from 'vitest'

import type { LearnArticle, LearnCategory } from '../payload-types'
import {
  canonicalLearnArticleUrl,
  extractLearnHeadings,
  groupLearnArticles,
  normalizeLearnMarkdown,
  normalizeLearnSummary,
  safeLearnHref,
  stripLeadingMarkdownTitle,
} from './learnContent'

function category(overrides: Partial<LearnCategory> = {}): LearnCategory {
  return {
    id: 'category-1',
    title: 'Cashback guides',
    slug: 'cashback-guides',
    description: 'Understand tracking, rewards, and withdrawals.',
    order: 10,
    createdAt: '2026-07-26T00:00:00.000Z',
    updatedAt: '2026-07-26T00:00:00.000Z',
    ...overrides,
  }
}

function article(overrides: Partial<LearnArticle> = {}): LearnArticle {
  return {
    id: 'article-1',
    title: 'How cashback works',
    slug: 'how-cashback-works',
    content: '# How cashback works\n\nStart your shopping trip from GoGoCash.',
    category: category(),
    locale: 'en',
    order: 10,
    createdAt: '2026-07-26T00:00:00.000Z',
    updatedAt: '2026-07-26T00:00:00.000Z',
    _status: 'published',
    ...overrides,
  }
}

describe('Learn public content', () => {
  it('groups populated articles by category order and keeps uncategorized content last', () => {
    const laterCategory = category({
      id: 'category-2',
      order: 20,
      slug: 'rewards',
      title: 'Rewards',
    })
    const sections = groupLearnArticles([
      article({
        id: 'article-2',
        category: laterCategory,
        order: 20,
        slug: 'quest-rewards',
        title: 'Quest rewards',
      }),
      article({ id: 'article-3', category: 'missing-category', order: 30 }),
      article({ id: 'article-1', order: 5 }),
    ])

    expect(sections.map((section) => section.category?.slug ?? null)).toEqual([
      'cashback-guides',
      'rewards',
      null,
    ])
    expect(sections[0]?.articles.map((item) => item.slug)).toEqual(['how-cashback-works'])
  })

  it('removes a duplicate leading Markdown H1 while preserving other headings', () => {
    expect(
      stripLeadingMarkdownTitle(
        '\n# How cashback works\n\nStart here.\n\n## Tracking\n\nKeep reading.',
        'How cashback works',
      ),
    ).toBe('Start here.\n\n## Tracking\n\nKeep reading.')
    expect(stripLeadingMarkdownTitle('# Different title\n\nBody', 'How cashback works')).toBe(
      '# Different title\n\nBody',
    )
  })

  it('builds article canonicals on the dedicated Learn host', () => {
    expect(canonicalLearnArticleUrl('cashback thailand')).toBe(
      'https://learn.gogocash.co/cashback%20thailand',
    )
  })

  it('removes broken GitBook undefined anchors before rendering', () => {
    expect(
      normalizeLearnMarkdown(
        [
          '## Points <a href="#undefined" id="undefined"></a>',
          '',
          'Read [this section](#undefined).',
          '',
          '### โบนัส &lt;a href=&quot;#undefined&quot; id=&quot;undefined&quot;&gt;&lt;/a&gt;',
        ].join('\n'),
      ),
    ).toBe('## Points\n\nRead this section.\n\n### โบนัส')
  })

  it('removes malformed undefined anchors from plain-text summaries', () => {
    expect(
      normalizeLearnSummary(
        'Earn points <a href=" undefined" id="undefined" </a and keep shopping.',
      ),
    ).toBe('Earn points')
    expect(
      normalizeLearnSummary(
        'Track rewards &lt;a href=&quot;#undefined&quot; id=&quot;undefined&quot;&gt;&lt;/a&gt;',
      ),
    ).toBe('Track rewards')
  })

  it('extracts stable unique table-of-contents headings', () => {
    expect(
      extractLearnHeadings('## Tracking & rewards\n\n### Setup\n\n## Tracking & rewards'),
    ).toEqual([
      { depth: 2, id: 'tracking-rewards', label: 'Tracking & rewards' },
      { depth: 3, id: 'setup', label: 'Setup' },
      { depth: 2, id: 'tracking-rewards-2', label: 'Tracking & rewards' },
    ])
  })

  it('ignores heading-like lines inside fenced code blocks', () => {
    expect(
      extractLearnHeadings(
        [
          '## Real section',
          '',
          '```sh',
          '## shell comment, not a heading',
          '```',
          '',
          '~~~md',
          '### Markdown example, not a heading',
          '~~~~',
          '',
          '### Real subsection',
        ].join('\n'),
      ),
    ).toEqual([
      { depth: 2, id: 'real-section', label: 'Real section' },
      { depth: 3, id: 'real-subsection', label: 'Real subsection' },
    ])
  })

  it('rejects unsafe or malformed article links', () => {
    expect(safeLearnHref('javascript:alert(1)')).toBeNull()
    expect(safeLearnHref('#undefined')).toBeNull()
    expect(safeLearnHref('relative-without-a-leading-slash')).toBeNull()
    expect(safeLearnHref('/cashback-guide')).toBe('/cashback-guide')
    expect(safeLearnHref('https://gogocash.co')).toBe('https://gogocash.co')
  })
})
