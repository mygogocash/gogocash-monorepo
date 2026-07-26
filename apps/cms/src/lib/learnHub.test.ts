import { describe, expect, it } from 'vitest'

import { filterLearnHubArticles, type LearnHubFilterItem } from './learnHub'

const articles: LearnHubFilterItem[] = [
  {
    category: 'Cashback',
    categorySlug: 'cashback',
    description: 'Track your rewards',
    locale: 'en',
    title: 'How tracking works',
  },
  {
    category: 'Cashback',
    categorySlug: 'cashback',
    description: 'ติดตามเงินคืน',
    locale: 'th',
    title: 'วิธีติดตามเงินคืน',
  },
  {
    category: 'Quest',
    categorySlug: 'quest',
    description: 'Complete tasks',
    locale: 'en',
    title: 'Quest basics',
  },
]

describe('Learn hub filters', () => {
  it('combines locale, category, and text filters', () => {
    expect(
      filterLearnHubArticles(articles, {
        category: 'cashback',
        locale: 'th',
        query: 'เงินคืน',
      }),
    ).toEqual([articles[1]])
  })

  it('keeps all locales and categories when the controls are open', () => {
    expect(
      filterLearnHubArticles(articles, {
        category: 'all',
        locale: 'all',
        query: '',
      }),
    ).toHaveLength(3)
  })
})
