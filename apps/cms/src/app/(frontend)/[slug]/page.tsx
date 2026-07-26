import type { Metadata } from 'next'
import Link from 'next/link'
import { notFound } from 'next/navigation'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'

import {
  canonicalLearnArticleUrl,
  getPublishedLearnArticle,
  learnArticleCategory,
  learnReadingMinutes,
  stripLeadingMarkdownTitle,
} from '@/lib/learnContent'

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
        index: false,
        follow: false,
      },
    }
  }

  const description =
    article.metaDescription || article.hubDesc || `Read ${article.title} on GoGoCash Learn.`

  return {
    title: article.metaTitle || article.title,
    description,
    alternates: {
      canonical: canonicalLearnArticleUrl(article.slug),
    },
    openGraph: {
      type: 'article',
      title: article.metaTitle || article.title,
      description,
      url: canonicalLearnArticleUrl(article.slug),
      locale: article.locale === 'th' ? 'th_TH' : 'en_US',
      modifiedTime: article.updatedAt,
      publishedTime: article.createdAt,
    },
  }
}

function safeJsonLd(value: Record<string, unknown>): string {
  return JSON.stringify(value).replace(/</gu, '\\u003c')
}

export default async function LearnArticlePage({ params }: ArticlePageProps) {
  const { slug } = await params
  const article = await getPublishedLearnArticle(slug)
  if (!article) notFound()

  const category = learnArticleCategory(article)
  const canonical = canonicalLearnArticleUrl(article.slug)
  const description =
    article.metaDescription || article.hubDesc || `Read ${article.title} on GoGoCash Learn.`
  const articleJsonLd = {
    '@context': 'https://schema.org',
    '@type': 'Article',
    headline: article.title,
    description,
    inLanguage: article.locale,
    mainEntityOfPage: canonical,
    datePublished: article.createdAt,
    dateModified: article.updatedAt,
    author: {
      '@type': 'Organization',
      name: 'GoGoCash',
      url: 'https://gogocash.co',
    },
    publisher: {
      '@type': 'Organization',
      name: 'GoGoCash',
      url: 'https://gogocash.co',
    },
  }

  return (
    <div className="article-page" lang={article.locale}>
      <script
        dangerouslySetInnerHTML={{ __html: safeJsonLd(articleJsonLd) }}
        type="application/ld+json"
      />
      <div className="site-shell article-shell">
        <nav className="breadcrumbs" aria-label="Breadcrumb">
          <Link href="/">Learn</Link>
          <span aria-hidden="true">/</span>
          <span>{category?.title || 'Guide'}</span>
        </nav>

        <header className="article-header">
          <p className="eyebrow">
            {article.locale === 'th' ? 'ภาษาไทย' : category?.title || 'GoGoCash guide'}
          </p>
          <h1>{article.title}</h1>
          {article.hubDesc || article.metaDescription ? (
            <p className="article-header__intro">{article.hubDesc || article.metaDescription}</p>
          ) : null}
          <div className="article-header__meta">
            <span>{learnReadingMinutes(article.content)} min read</span>
            <span aria-hidden="true">·</span>
            <time dateTime={article.updatedAt}>
              Updated{' '}
              {new Intl.DateTimeFormat(article.locale === 'th' ? 'th-TH' : 'en-GB', {
                day: 'numeric',
                month: 'long',
                year: 'numeric',
              }).format(new Date(article.updatedAt))}
            </time>
          </div>
        </header>

        <article className="markdown">
          <ReactMarkdown
            components={{
              a: ({ href, children, ...props }) => {
                const external = href?.startsWith('http')
                return (
                  <a
                    {...props}
                    href={href}
                    rel={external ? 'noreferrer noopener' : undefined}
                    target={external ? '_blank' : undefined}
                  >
                    {children}
                  </a>
                )
              },
              h1: ({ children, ...props }) => <h2 {...props}>{children}</h2>,
            }}
            remarkPlugins={[remarkGfm]}
          >
            {stripLeadingMarkdownTitle(article.content, article.title)}
          </ReactMarkdown>
        </article>

        <aside className="article-cta" aria-labelledby="article-cta-title">
          <div>
            <p className="eyebrow">Ready to earn?</p>
            <h2 id="article-cta-title">Put this guide into action.</h2>
            <p>Browse partner shops and start your next tracked cashback trip.</p>
          </div>
          <a className="button button--primary" href="https://gogocash.co">
            Open GoGoCash
          </a>
        </aside>

        <Link className="back-link" href="/">
          <span aria-hidden="true">←</span> Back to all guides
        </Link>
      </div>
    </div>
  )
}
