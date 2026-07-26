import type { Metadata } from 'next'

import { getLearnBrandShell } from '@/lib/learnBrand'
import {
  canonicalLearnArticleUrl,
  getPublishedLearnArticles,
  learnArticleCategory,
  learnArticleHref,
  learnPublicOrigin,
  learnReadingMinutes,
  normalizeLearnSummary,
} from '@/lib/learnContent'
import type { LearnArticle } from '@/payload-types'

import { HubArticleCard, LearnHubExplorer, type HubArticle } from './components/LearnHubExplorer'

export const dynamic = 'force-dynamic'

export const metadata: Metadata = {
  title: 'Cashback guides and answers',
  description:
    'Clear GoGoCash guides for earning cashback, tracking rewards, completing Quests, and withdrawing money.',
  alternates: {
    canonical: '/',
  },
  openGraph: {
    description:
      'Clear GoGoCash guides for earning cashback, tracking rewards, completing Quests, and withdrawing money.',
    title: 'GoGoCash Learn Center',
    url: '/',
  },
}
function toHubArticle(article: LearnArticle): HubArticle {
  const category = learnArticleCategory(article)
  return {
    category: category?.title || 'More guides',
    categorySlug: category?.slug || 'more',
    description:
      normalizeLearnSummary(article.hubDesc || article.metaDescription) ||
      'A practical GoGoCash guide.',
    featured: article.featured === true,
    href: learnArticleHref(article.slug),
    locale: article.locale,
    readingMinutes: learnReadingMinutes(article.content),
    title: article.title,
    updatedAt: article.updatedAt,
  }
}

function safeJsonLd(value: Record<string, unknown>): string {
  return JSON.stringify(value).replace(/</gu, '\\u003c')
}

export default async function LearnHubPage() {
  const shell = getLearnBrandShell()
  const articles = await getPublishedLearnArticles()
  const hubArticles = articles.map(toHubArticle)
  const featured = hubArticles.filter((article) => article.featured).slice(0, 3)
  const recentlyUpdated = [...hubArticles]
    .sort((left, right) => Date.parse(right.updatedAt) - Date.parse(left.updatedAt))
    .slice(0, 4)
  const categoryCount = new Set(hubArticles.map((article) => article.categorySlug)).size
  const collectionJsonLd = {
    '@context': 'https://schema.org',
    '@type': 'CollectionPage',
    description:
      'GoGoCash guides for earning cashback, tracking rewards, completing Quests, and withdrawing money.',
    hasPart: articles.slice(0, 50).map((article) => ({
      '@type': 'Article',
      headline: article.title,
      url: canonicalLearnArticleUrl(article.slug),
    })),
    name: 'GoGoCash Learn Center',
    url: learnPublicOrigin(),
  }

  return (
    <>
      <script
        dangerouslySetInnerHTML={{ __html: safeJsonLd(collectionJsonLd) }}
        type="application/ld+json"
      />
      <section className="learn-hero">
        <div className="site-shell learn-hero__inner">
          <div className="learn-hero__copy">
            <p className="eyebrow">GoGoCash Learn Center</p>
            <h1>Turn every shopping trip into smarter cashback.</h1>
            <p>
              Practical answers for earning, tracking, and withdrawing rewards—written for real
              GoGoCash journeys.
            </p>
            <div className="hero-actions">
              <a className="button button--primary" href="#learn-search">
                Search guides
              </a>
              <a className="button button--secondary" href={shell.destinations.home}>
                Start earning
              </a>
            </div>
          </div>
          <aside className="hero-panel" aria-label="Learn Center overview">
            <span className="hero-panel__icon" aria-hidden="true">
              ✦
            </span>
            <strong>Answers that move with you</strong>
            <p>
              From your first click to your first withdrawal, there is a guide for the next step.
            </p>
            <dl>
              <div>
                <dt>{articles.length}</dt>
                <dd>published guides</dd>
              </div>
              <div>
                <dt>{categoryCount}</dt>
                <dd>helpful topics</dd>
              </div>
              <div>
                <dt>EN + TH</dt>
                <dd>local guidance</dd>
              </div>
            </dl>
          </aside>
        </div>
      </section>

      {articles.length === 0 ? (
        <section className="site-shell empty-state" aria-labelledby="empty-title">
          <p className="eyebrow">Coming soon</p>
          <h2 id="empty-title">Fresh guides are being prepared.</h2>
          <p>Check back shortly, or start exploring cashback offers on GoGoCash.</p>
          <a className="button button--primary" href={shell.destinations.home}>
            Visit GoGoCash
          </a>
        </section>
      ) : (
        <>
          {featured.length > 0 ? (
            <section className="site-shell content-section" aria-labelledby="featured-title">
              <div className="section-heading">
                <div>
                  <p className="eyebrow">Start here</p>
                  <h2 id="featured-title">Featured guides</h2>
                  <p>Popular essentials selected by the GoGoCash team.</p>
                </div>
              </div>
              <div className="featured-grid">
                {featured.map((article) => (
                  <HubArticleCard article={article} featured key={article.href} />
                ))}
              </div>
            </section>
          ) : null}

          <section className="site-shell content-section" aria-labelledby="recent-title">
            <div className="section-heading">
              <div>
                <p className="eyebrow">Fresh from the team</p>
                <h2 id="recent-title">Recently updated</h2>
                <p>Current answers, mechanics, and tips for your next earning journey.</p>
              </div>
            </div>
            <div className="recent-grid">
              {recentlyUpdated.map((article) => (
                <HubArticleCard article={article} key={article.href} />
              ))}
            </div>
          </section>

          <LearnHubExplorer articles={hubArticles} />
        </>
      )}
    </>
  )
}
