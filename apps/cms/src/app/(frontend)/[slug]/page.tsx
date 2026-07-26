import type { Metadata } from 'next'
import Link from 'next/link'
import { notFound } from 'next/navigation'

import { getLearnBrandShell } from '@/lib/learnBrand'
import {
  canonicalLearnArticleUrl,
  extractLearnHeadings,
  getPublishedLearnArticle,
  getPublishedLearnArticles,
  learnArticleCategory,
  learnArticleHref,
  learnReadingMinutes,
  normalizeLearnMarkdown,
  normalizeLearnSummary,
} from '@/lib/learnContent'
import type { LearnArticle } from '@/payload-types'

import { ArticleMarkdown } from '../components/ArticleMarkdown'

export const dynamic = 'force-dynamic'

type ArticlePageProps = {
  params: Promise<{ slug: string }>
}
export async function generateMetadata({ params }: ArticlePageProps): Promise<Metadata> {
  const { slug } = await params
  const article = await getPublishedLearnArticle(slug)
  if (!article) {
    return {
      title: 'Guide not found',
      robots: {
        follow: false,
        index: false,
      },
    }
  }

  const description =
    article.metaDescription || article.hubDesc || `Read ${article.title} on GoGoCash Learn Center.`

  return {
    alternates: {
      canonical: canonicalLearnArticleUrl(article.slug),
    },
    description,
    openGraph: {
      description,
      locale: article.locale === 'th' ? 'th_TH' : 'en_US',
      modifiedTime: article.updatedAt,
      publishedTime: article.createdAt,
      title: article.metaTitle || article.title,
      type: 'article',
      url: canonicalLearnArticleUrl(article.slug),
    },
    title: article.metaTitle || article.title,
  }
}

function safeJsonLd(value: Record<string, unknown>): string {
  return JSON.stringify(value).replace(/</gu, '\\u003c')
}

function formatArticleDate(value: string, locale: 'en' | 'th') {
  return new Intl.DateTimeFormat(locale === 'th' ? 'th-TH' : 'en-GB', {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  }).format(new Date(value))
}

function RelatedGuide({ article }: { article: LearnArticle }) {
  const category = learnArticleCategory(article)
  return (
    <article className="related-card">
      <span>{article.locale === 'th' ? 'ภาษาไทย' : category?.title || 'Guide'}</span>
      <h3>
        <Link href={learnArticleHref(article.slug)}>{article.title}</Link>
      </h3>
      <p>
        {normalizeLearnSummary(article.hubDesc || article.metaDescription) ||
          'A practical GoGoCash guide.'}
      </p>
    </article>
  )
}

export default async function LearnArticlePage({ params }: ArticlePageProps) {
  const { slug } = await params
  const [article, allArticles] = await Promise.all([
    getPublishedLearnArticle(slug),
    getPublishedLearnArticles(),
  ])
  if (!article) notFound()

  const shell = getLearnBrandShell()
  const category = learnArticleCategory(article)
  const canonical = canonicalLearnArticleUrl(article.slug)
  const description =
    normalizeLearnSummary(article.metaDescription || article.hubDesc) ||
    `Read ${article.title} on GoGoCash Learn Center.`
  const normalizedContent = normalizeLearnMarkdown(article.content, article.title)
  const headings = extractLearnHeadings(normalizedContent)
  const localeArticles = allArticles.filter((candidate) => candidate.locale === article.locale)
  const currentIndex = localeArticles.findIndex((candidate) => candidate.id === article.id)
  const previous = currentIndex > 0 ? localeArticles[currentIndex - 1] : null
  const next = currentIndex >= 0 ? localeArticles[currentIndex + 1] || null : null
  const related = allArticles
    .filter(
      (candidate) =>
        candidate.id !== article.id &&
        candidate.locale === article.locale &&
        learnArticleCategory(candidate)?.slug === category?.slug,
    )
    .slice(0, 3)
  if (related.length < 3) {
    related.push(
      ...allArticles
        .filter(
          (candidate) =>
            candidate.id !== article.id &&
            candidate.locale === article.locale &&
            !related.some((item) => item.id === candidate.id),
        )
        .slice(0, 3 - related.length),
    )
  }

  const articleJsonLd = {
    '@context': 'https://schema.org',
    '@type': 'Article',
    author: {
      '@type': 'Organization',
      name: 'GoGoCash',
      url: shell.origins.customer,
    },
    dateModified: article.updatedAt,
    datePublished: article.createdAt,
    description,
    headline: article.title,
    inLanguage: article.locale,
    mainEntityOfPage: canonical,
    publisher: {
      '@type': 'Organization',
      name: 'GoGoCash',
      url: shell.origins.customer,
    },
  }

  return (
    <div className="article-page" lang={article.locale}>
      <script
        dangerouslySetInnerHTML={{ __html: safeJsonLd(articleJsonLd) }}
        type="application/ld+json"
      />
      <div className="site-shell article-breadcrumb-shell">
        <nav className="breadcrumbs" aria-label="Breadcrumb">
          <Link href="/">Learn Center</Link>
          <span aria-hidden="true">›</span>
          <Link href="/#all-guides">{category?.title || 'Guide'}</Link>
          <span aria-hidden="true">›</span>
          <span aria-current="page">{article.title}</span>
        </nav>
      </div>

      <header className="site-shell article-header">
        <p className="eyebrow">
          {article.locale === 'th' ? 'ภาษาไทย' : category?.title || 'GoGoCash guide'}
        </p>
        <h1>{article.title}</h1>
        {description ? <p className="article-header__intro">{description}</p> : null}
        <div className="article-header__meta">
          <span>{learnReadingMinutes(normalizedContent)} min read</span>
          <span aria-hidden="true">·</span>
          <time dateTime={article.updatedAt}>
            Updated {formatArticleDate(article.updatedAt, article.locale)}
          </time>
        </div>
      </header>

      {headings.length > 0 ? (
        <details className="site-shell mobile-toc">
          <summary>On this page</summary>
          <nav aria-label="Table of contents">
            {headings.map((heading) => (
              <a className={`toc-depth-${heading.depth}`} href={`#${heading.id}`} key={heading.id}>
                {heading.label}
              </a>
            ))}
          </nav>
        </details>
      ) : null}

      <div className="site-shell article-layout">
        {headings.length > 0 ? (
          <aside className="desktop-toc">
            <strong>On this page</strong>
            <nav aria-label="Table of contents">
              {headings.map((heading) => (
                <a
                  className={`toc-depth-${heading.depth}`}
                  href={`#${heading.id}`}
                  key={heading.id}
                >
                  {heading.label}
                </a>
              ))}
            </nav>
          </aside>
        ) : null}

        <div className="article-main">
          <article className="markdown">
            <ArticleMarkdown content={article.content} title={article.title} />
          </article>

          <aside className="article-cta" aria-labelledby="article-cta-title">
            <div>
              <p className="eyebrow">Ready to earn?</p>
              <h2 id="article-cta-title">Put this guide into action.</h2>
              <p>Browse partner shops and start your next tracked cashback trip.</p>
            </div>
            <a className="button button--primary" href={shell.destinations.brands}>
              Explore brands
            </a>
          </aside>

          <nav className="article-pagination" aria-label="More Learn Center guides">
            {previous ? (
              <Link href={learnArticleHref(previous.slug)}>
                <span>← Previous guide</span>
                <strong>{previous.title}</strong>
              </Link>
            ) : (
              <span />
            )}
            {next ? (
              <Link href={learnArticleHref(next.slug)}>
                <span>Next guide →</span>
                <strong>{next.title}</strong>
              </Link>
            ) : null}
          </nav>
        </div>
      </div>

      {related.length > 0 ? (
        <section className="site-shell related-guides" aria-labelledby="related-title">
          <div className="section-heading">
            <div>
              <p className="eyebrow">Keep learning</p>
              <h2 id="related-title">Related guides</h2>
            </div>
          </div>
          <div className="related-grid">
            {related.map((candidate) => (
              <RelatedGuide article={candidate} key={candidate.id} />
            ))}
          </div>
        </section>
      ) : null}
    </div>
  )
}
