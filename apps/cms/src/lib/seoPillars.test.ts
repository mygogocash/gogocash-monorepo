import { describe, expect, it } from 'vitest'

import {
  SEO_PILLAR_ARTICLES,
  SEO_PILLAR_CATEGORY,
  articleJsonLd,
  faqJsonLd,
} from './seoPillars'

describe('seoPillars', () => {
  it('includes EN and TH hubs for each pillar intent', () => {
    const slugs = SEO_PILLAR_ARTICLES.map((a) => a.slug).sort()
    expect(slugs).toEqual(
      [
        'cashback',
        'cashback-th',
        'credit-card-rewards',
        'credit-card-rewards-th',
        'earn-and-save',
        'earn-and-save-th',
        'online-shopping',
        'online-shopping-th',
      ].sort(),
    )
    expect(SEO_PILLAR_CATEGORY.slug).toBe('seo-pillars')
  })

  it('builds FAQPage JSON-LD with Question entities', () => {
    const article = SEO_PILLAR_ARTICLES.find((a) => a.slug === 'cashback')
    expect(article).toBeTruthy()
    const json = faqJsonLd(article!.faqs)
    expect(json['@type']).toBe('FAQPage')
    expect(Array.isArray(json.mainEntity)).toBe(true)
    expect((json.mainEntity as unknown[]).length).toBeGreaterThan(0)
  })

  it('builds Article JSON-LD pointing at the dedicated Learn host', () => {
    const article = SEO_PILLAR_ARTICLES.find((a) => a.slug === 'cashback-th')!
    const json = articleJsonLd(article)
    expect(json['@type']).toBe('Article')
    expect(json.inLanguage).toBe('th')
    expect(json.mainEntityOfPage).toBe('https://learn.gogocash.co/cashback-th')
  })

  it('embeds FAQ headings in markdown content for the public Learn renderer', () => {
    for (const article of SEO_PILLAR_ARTICLES) {
      expect(article.content).toContain('## FAQ')
      expect(article.content).toContain(article.faqs[0]!.question)
      expect(article.metaDescription.length).toBeGreaterThan(40)
    }
  })
})
