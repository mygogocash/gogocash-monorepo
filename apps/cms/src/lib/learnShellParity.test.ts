import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

import { brandShellLayout } from '@gogocash/brand-shell'

const stylesPath = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../app/(frontend)/styles.css',
)

describe('Learn chrome shell parity with customer home', () => {
  it('styles.css > given desktop chrome tokens > then matches brandShellLayout (1440 + 120/56 pad)', () => {
    const css = fs.readFileSync(stylesPath, 'utf8')

    expect(css).toContain(`--shell: ${brandShellLayout.contentMaxWidth}px`)
    expect(css).toContain(`--shell-pad-max: ${brandShellLayout.headerPaddingMax}px`)
    expect(css).toContain(`--shell-pad-min: ${brandShellLayout.headerPaddingMin}px`)
    expect(css).toMatch(
      /\.header-shell[\s\S]*?padding-inline:\s*var\(--shell-pad\)/,
    )
    expect(css).toMatch(/\.site-shell,\s*\n\.header-shell,\s*\n\.footer-shell/)
    expect(css).not.toContain('--shell: 1280px')
    expect(css).not.toMatch(
      /\.header-shell[\s\S]{0,120}width:\s*min\(var\(--shell\),\s*calc\(100% - 3rem\)\)/,
    )
  })

  it('styles.css > given learn footer top > then mirrors Expo footer brand/column flex metrics', () => {
    const css = fs.readFileSync(stylesPath, 'utf8')
    expect(css).toMatch(/\.footer-brand\s*\{[^}]*max-width:\s*384px/)
    expect(css).toMatch(/\.footer-brand\s*\{[^}]*min-width:\s*220px/)
    expect(css).toMatch(/\.footer-columns\s*\{[^}]*gap:\s*4rem/)
    expect(css).not.toMatch(
      /\.footer-top\s*\{[^}]*grid-template-columns:\s*minmax\(180px/,
    )
  })
})
