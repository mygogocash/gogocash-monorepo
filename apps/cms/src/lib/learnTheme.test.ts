import { describe, expect, it } from 'vitest'

import { brandColorsToCssVariables, resolveLearnTheme } from './learnTheme'

describe('learnTheme', () => {
  it('resolveLearnTheme > given dark cookie > then resolves dark without system scheme', () => {
    expect(resolveLearnTheme('gogocash_theme=dark')).toBe('dark')
    expect(resolveLearnTheme('gogocash_theme=light')).toBe('light')
    expect(resolveLearnTheme('')).toBe('light')
  })

  it('brandColorsToCssVariables > given dark > then emits brand-shell dark background', () => {
    expect(brandColorsToCssVariables('dark')['--background']).toBe('#0F1110')
    expect(brandColorsToCssVariables('light')['--primary']).toBe('#00CC99')
  })
})
