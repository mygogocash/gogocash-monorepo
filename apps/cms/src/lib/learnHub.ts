export type LearnHubFilterItem = {
  category: string
  categorySlug: string
  description: string
  locale: 'en' | 'th'
  title: string
}

export function filterLearnHubArticles<T extends LearnHubFilterItem>(
  articles: T[],
  {
    category,
    locale,
    query,
  }: {
    category: string
    locale: 'all' | 'en' | 'th'
    query: string
  },
): T[] {
  const normalized = query.trim().toLocaleLowerCase(locale === 'th' ? 'th-TH' : 'en-GB')
  return articles.filter((article) => {
    const categoryMatch = category === 'all' || article.categorySlug === category
    const localeMatch = locale === 'all' || article.locale === locale
    const queryMatch =
      !normalized ||
      `${article.title} ${article.description} ${article.category}`
        .toLocaleLowerCase(locale === 'th' ? 'th-TH' : 'en-GB')
        .includes(normalized)
    return categoryMatch && localeMatch && queryMatch
  })
}
