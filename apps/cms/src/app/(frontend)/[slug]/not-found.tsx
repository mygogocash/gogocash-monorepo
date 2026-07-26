import Link from 'next/link'

export default function LearnArticleNotFound() {
  return (
    <section className="site-shell empty-state" aria-labelledby="not-found-title">
      <p className="eyebrow">404 · Guide not found</p>
      <h1 id="not-found-title">That guide is not available.</h1>
      <p>It may still be a draft, or its address may have changed.</p>
      <Link className="button button--primary" href="/">
        Browse all guides
      </Link>
    </section>
  )
}
