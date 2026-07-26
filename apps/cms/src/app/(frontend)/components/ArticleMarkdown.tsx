import type { ReactNode } from 'react'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'

import { learnHeadingId, normalizeLearnMarkdown, safeLearnHref } from '@/lib/learnContent'

function nodeText(value: ReactNode): string {
  if (typeof value === 'string' || typeof value === 'number') return String(value)
  if (Array.isArray(value)) return value.map(nodeText).join('')
  if (value && typeof value === 'object' && 'props' in value) {
    return nodeText((value as { props?: { children?: ReactNode } }).props?.children)
  }
  return ''
}

export function ArticleMarkdown({ content, title }: { content: string; title: string }) {
  const seen = new Map<string, number>()
  const headingId = (children: ReactNode) => {
    const base = learnHeadingId(nodeText(children))
    const count = (seen.get(base) ?? 0) + 1
    seen.set(base, count)
    return count === 1 ? base : `${base}-${count}`
  }

  return (
    <ReactMarkdown
      components={{
        a: ({ href, children, ...props }) => {
          const safeHref = safeLearnHref(href)
          if (!safeHref) return <>{children}</>
          const external = /^https?:\/\//u.test(safeHref)
          return (
            <a
              {...props}
              href={safeHref}
              rel={external ? 'noreferrer noopener' : undefined}
              target={external ? '_blank' : undefined}
            >
              {children}
            </a>
          )
        },
        h1: ({ children, ...props }) => (
          <h2 {...props} id={headingId(children)}>
            {children}
          </h2>
        ),
        h2: ({ children, ...props }) => (
          <h2 {...props} id={headingId(children)}>
            {children}
          </h2>
        ),
        h3: ({ children, ...props }) => (
          <h3 {...props} id={headingId(children)}>
            {children}
          </h3>
        ),
        img: ({ alt, src, ...props }) => {
          const safeSrc = safeLearnHref(typeof src === 'string' ? src : undefined)
          if (!safeSrc || safeSrc.startsWith('#') || safeSrc.startsWith('mailto:')) return null
          return <img {...props} alt={alt || ''} loading="lazy" src={safeSrc} />
        },
        table: ({ children, ...props }) => (
          <div className="table-scroll" tabIndex={0}>
            <table {...props}>{children}</table>
          </div>
        ),
      }}
      remarkPlugins={[remarkGfm]}
      skipHtml
    >
      {normalizeLearnMarkdown(content, title)}
    </ReactMarkdown>
  )
}
