import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const stylesPath = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../app/(frontend)/styles.css',
)

function readRuleBlock(css: string, selector: string): string {
  const start = css.indexOf(selector)
  expect(start, `missing selector ${selector}`).toBeGreaterThanOrEqual(0)
  const open = css.indexOf('{', start)
  const close = css.indexOf('}', open)
  return css.slice(open + 1, close)
}

describe('Learn styles theme chrome', () => {
  it('styles.css > given dark-mode chrome > then footer and header use surface tokens not hardcoded white', () => {
    const css = fs.readFileSync(stylesPath, 'utf8')

    const footer = readRuleBlock(css, '.learn-footer')
    expect(footer).toMatch(/background:\s*var\(--surface\)/)
    expect(footer).not.toMatch(/background:\s*white\b/)
    expect(footer).not.toMatch(/background:\s*#fff/i)

    const header = readRuleBlock(css, '.learn-header')
    expect(header).toMatch(/background:\s*(?:color-mix\([^)]+var\(--surface\)|var\(--surface\))/)
    expect(header).not.toMatch(/255,\s*255,\s*255/)
  })

  it('styles.css > given shared chrome surfaces > then avoid bare white backgrounds', () => {
    const css = fs.readFileSync(stylesPath, 'utf8')
    const chromeSelectors = [
      '.customer-search',
      '.guide-card',
      '.learn-footer',
      '.article-page',
    ]

    for (const selector of chromeSelectors) {
      const block = readRuleBlock(css, selector)
      expect(block, selector).not.toMatch(/background:\s*white\b/)
    }
  })

  it('styles.css > given article body copy > then uses theme ink/link tokens', () => {
    const css = fs.readFileSync(stylesPath, 'utf8')
    const markdown = readRuleBlock(css, '.markdown')
    expect(markdown).toMatch(/color:\s*var\(--ink\)/)
    expect(markdown).not.toMatch(/color:\s*#334e46/)

    const markdownLinks = readRuleBlock(css, '.markdown a')
    expect(markdownLinks).toMatch(/color:\s*var\(--link\)/)
  })
})
