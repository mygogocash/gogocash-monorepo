import { describe, expect, it } from 'vitest'

import type { LearnArticle, LearnCategory } from '../payload-types'
import {
  canonicalLearnArticleUrl,
  groupLearnArticles,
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
})
