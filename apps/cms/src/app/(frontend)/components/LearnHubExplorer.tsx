'use client'

import { useMemo, useState } from 'react'
import { useEffect } from 'react'

import { filterLearnHubArticles } from '@/lib/learnHub'

export type HubArticle = {
  category: string
  categorySlug: string
  description: string
  featured: boolean
  href: string
  locale: 'en' | 'th'
  readingMinutes: number
  title: string
  updatedAt: string
}

function ArticleCard({ article, featured = false }: { article: HubArticle; featured?: boolean }) {
  return (
    <article className={featured ? 'guide-card guide-card--featured' : 'guide-card'}>
      <div className="guide-card__meta">
        <span>{article.locale === 'th' ? 'ภาษาไทย' : article.category}</span>
        <span aria-hidden="true">·</span>
        <span>{article.readingMinutes} min read</span>
      </div>
      <h3>
        <a href={article.href}>{article.title}</a>
      </h3>
      <p>{article.description}</p>
      <a className="guide-card__link" href={article.href}>
        Read guide <span aria-hidden="true">→</span>
      </a>
    </article>
  )
}

export function LearnHubExplorer({ articles }: { articles: HubArticle[] }) {
  const [query, setQuery] = useState('')
  const [category, setCategory] = useState('all')
  const [locale, setLocale] = useState<'all' | 'en' | 'th'>('all')
  useEffect(() => {
    const saved = window.localStorage.getItem('gogocash_learn_language')
    let active = true
    queueMicrotask(() => {
      if (active && (saved === 'en' || saved === 'th')) setLocale(saved)
    })
    const syncLanguage = (event: Event) => {
      const next = (event as CustomEvent<string>).detail
      if (next === 'en' || next === 'th') setLocale(next)
    }
    window.addEventListener('gogocash:learn-language-changed', syncLanguage)
    return () => {
      active = false
      window.removeEventListener('gogocash:learn-language-changed', syncLanguage)
    }
  }, [])
  const categories = useMemo(
    () =>
      [...new Map(articles.map((article) => [article.categorySlug, article.category])).entries()]
        .filter(([slug]) => slug !== 'more')
        .sort((left, right) => left[1].localeCompare(right[1])),
    [articles],
  )
  const filtered = useMemo(
    () => filterLearnHubArticles(articles, { category, locale, query }),
    [articles, category, locale, query],
  )

  return (
    <section
      aria-labelledby="all-guides-title"
      className="site-shell content-section content-section--all"
      id="all-guides"
    >
      <div className="section-heading section-heading--explorer">
        <div>
          <p className="eyebrow">Learn at your pace</p>
          <h2 id="all-guides-title">Explore all guides</h2>
          <p>Search by topic or browse a focused collection.</p>
        </div>
        <label className="learn-search" id="learn-search">
          <span aria-hidden="true">⌕</span>
          <span className="sr-only">Search Learn Center</span>
          <input
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Search Learn Center"
            type="search"
            value={query}
          />
        </label>
      </div>

      <div className="filter-toolbar">
        <div className="filter-chips" aria-label="Filter guides by category">
          <button
            aria-pressed={category === 'all'}
            onClick={() => setCategory('all')}
            type="button"
          >
            All guides
          </button>
          {categories.map(([slug, label]) => (
            <button
              aria-pressed={category === slug}
              key={slug}
              onClick={() => setCategory(slug)}
              type="button"
            >
              {label}
            </button>
          ))}
        </div>
        <div className="locale-filter" aria-label="Filter guides by language">
          {(
            [
              ['all', 'All languages'],
              ['en', 'English'],
              ['th', 'ไทย'],
            ] as const
          ).map(([value, label]) => (
            <button
              aria-pressed={locale === value}
              key={value}
              onClick={() => setLocale(value)}
              type="button"
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      <p aria-live="polite" className="results-count">
        {filtered.length} {filtered.length === 1 ? 'guide' : 'guides'}
      </p>
      {filtered.length > 0 ? (
        <div className="guide-grid">
          {filtered.map((article) => (
            <ArticleCard article={article} key={article.href} />
          ))}
        </div>
      ) : (
        <div className="filter-empty">
          <span aria-hidden="true">⌕</span>
          <h3>No guides match that search.</h3>
          <p>Try another phrase or choose a different category.</p>
          <button
            className="button button--secondary"
            onClick={() => {
              setCategory('all')
              setLocale('all')
              setQuery('')
            }}
            type="button"
          >
            Clear filters
          </button>
        </div>
      )}
    </section>
  )
}

export { ArticleCard as HubArticleCard }
