import type { Metadata } from 'next'
import Link from 'next/link'

import {
  getPublishedLearnArticles,
  groupLearnArticles,
  learnArticleCategory,
  learnArticleHref,
  learnReadingMinutes,
} from '@/lib/learnContent'
import type { LearnArticle } from '@/payload-types'

export const dynamic = 'force-dynamic'

export const metadata: Metadata = {
  title: 'Cashback guides and answers',
  description: 'Learn how GoGoCash cashback, rewards, tracking, withdrawals, and Quests work.',
  alternates: {
    canonical: '/',
  },
}

function ArticleCard({ article, featured = false }: { article: LearnArticle; featured?: boolean }) {
  const category = learnArticleCategory(article)

  return (
    <article className={featured ? 'article-card article-card--featured' : 'article-card'}>
      <div className="article-card__meta">
        <span>{article.locale === 'th' ? 'ภาษาไทย' : category?.title || 'Guide'}</span>
        <span aria-hidden="true">·</span>
        <span>{learnReadingMinutes(article.content)} min read</span>
      </div>
      <h3>
        <Link href={learnArticleHref(article.slug)}>{article.title}</Link>
      </h3>
      <p>{article.hubDesc || article.metaDescription || 'A practical GoGoCash guide.'}</p>
      <Link className="article-card__link" href={learnArticleHref(article.slug)}>
        Read guide <span aria-hidden="true">→</span>
      </Link>
    </article>
  )
}

export default async function LearnHubPage() {
  const articles = await getPublishedLearnArticles()
  const sections = groupLearnArticles(articles)
  const featured = articles.filter((article) => article.featured).slice(0, 3)

  return (
    <>
      <section className="hero">
        <div className="site-shell hero__inner">
          <p className="eyebrow">GoGoCash knowledge hub</p>
          <h1>Make every cashback journey count.</h1>
          <p className="hero__intro">
            Straightforward guides to earning, tracking, and withdrawing rewards—without the
            fine-print fog.
          </p>
          <div className="hero__actions">
            <a className="button button--primary" href="#all-guides">
              Explore guides
            </a>
            <a className="button button--secondary" href="https://gogocash.co">
              Shop with GoGoCash
            </a>
          </div>
          <dl className="hero__stats">
            <div>
              <dt>{articles.length}</dt>
              <dd>published guides</dd>
            </div>
            <div>
              <dt>EN + TH</dt>
              <dd>practical help</dd>
            </div>
            <div>
              <dt>Always live</dt>
              <dd>when editors publish</dd>
            </div>
          </dl>
        </div>
      </section>

      {articles.length === 0 ? (
        <section className="site-shell empty-state" aria-labelledby="empty-title">
          <p className="eyebrow">Coming soon</p>
          <h2 id="empty-title">Fresh guides are being prepared.</h2>
          <p>Check back shortly, or start exploring cashback offers on GoGoCash.</p>
          <a className="button button--primary" href="https://gogocash.co">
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
                </div>
              </div>
              <div className="featured-grid">
                {featured.map((article) => (
                  <ArticleCard article={article} featured key={article.id} />
                ))}
              </div>
            </section>
          ) : null}

          <section
            className="site-shell content-section content-section--all"
            id="all-guides"
            aria-labelledby="all-guides-title"
          >
            <div className="section-heading">
              <div>
                <p className="eyebrow">Learn at your pace</p>
                <h2 id="all-guides-title">All guides</h2>
              </div>
              {sections.length > 1 ? (
                <nav className="category-nav" aria-label="Guide categories">
                  {sections.map((section) => (
                    <a
                      href={`#category-${section.category?.slug || 'more'}`}
                      key={section.category?.slug || 'more'}
                    >
                      {section.category?.title || 'More'}
                    </a>
                  ))}
                </nav>
              ) : null}
            </div>

            <div className="guide-sections">
              {sections.map((section) => (
                <section
                  className="guide-section"
                  id={`category-${section.category?.slug || 'more'}`}
                  key={section.category?.slug || 'more'}
                >
                  <div className="guide-section__heading">
                    <h3>{section.category?.title || 'More guides'}</h3>
                    {section.category?.description ? <p>{section.category.description}</p> : null}
                  </div>
                  <div className="article-grid">
                    {section.articles.map((article) => (
                      <ArticleCard article={article} key={article.id} />
                    ))}
                  </div>
                </section>
              ))}
            </div>
          </section>
        </>
      )}
    </>
  )
}
